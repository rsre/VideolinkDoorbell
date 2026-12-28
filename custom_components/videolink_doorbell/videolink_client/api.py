"""Small async client for the API used by the Videolink web console."""

from __future__ import annotations

import asyncio
import json
import logging
import math
import secrets
import struct
import time
import zlib
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import quote, urlencode, urlsplit

from aiohttp import (
    ClientError,
    ClientResponse,
    ClientResponseError,
    ClientSession,
    ClientTimeout,
)

_LOGGER = logging.getLogger(__name__)

from .native_talk import (
    BaichuanHeader,
    NativeMixFrame,
    NativeTalkAuthError,
    NativeTalkChannel,
    TalkConfig,
)


class VideolinkError(Exception):
    """Base Videolink client error."""


class VideolinkInvalidHostError(VideolinkError):
    """Raised when the supplied host is invalid."""


class VideolinkAuthError(VideolinkError):
    """Raised when camera authentication fails."""


class VideolinkConnectionError(VideolinkError):
    """Raised when the camera cannot be reached."""


@dataclass(slots=True)
class DeviceInfo:
    """Identity returned by GetDevInfo."""

    name: str
    model: str
    serial: str
    firmware: str
    uid: str = ""


class VideolinkClient:
    """Client matching the camera web console's token-based CGI API."""

    _TIMEOUT = ClientTimeout(total=15)
    MAX_JSON_BYTES = 1024 * 1024
    MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024

    @staticmethod
    async def _read_limited(response: ClientResponse, limit: int) -> bytes:
        """Bound decoded response bytes, including compressed HTTP bodies."""
        encoding = response.headers.get("Content-Encoding", "identity").lower()
        if encoding not in ("identity", "gzip", "deflate"):
            raise VideolinkError("Camera returned an unsupported content encoding")
        decoder = None if encoding == "identity" else zlib.decompressobj(
            zlib.MAX_WBITS | (16 if encoding == "gzip" else 0)
        )
        data = bytearray()
        try:
            async for chunk in response.content.iter_chunked(65536):
                if decoder is not None:
                    # max_length caps expansion before allocation, even for a
                    # highly compressed response in a single network chunk.
                    chunk = decoder.decompress(chunk, limit - len(data) + 1)
                if len(data) + len(chunk) > limit:
                    raise VideolinkError("Camera response exceeds size limit")
                data.extend(chunk)
            if decoder is not None and (not decoder.eof or decoder.unused_data):
                raise VideolinkError("Camera returned invalid compressed data")
        except zlib.error:
            raise VideolinkError("Camera returned invalid compressed data") from None
        return bytes(data)

    def __init__(
        self,
        session: ClientSession,
        host: str,
        username: str,
        password: str,
        *,
        port: int = 443,
        verify_ssl: bool = False,
    ) -> None:
        self._session = session
        self.host = self._normalize_host(host)
        self.username = username
        self.password = password
        self.port = port
        self.verify_ssl = verify_ssl
        self._token: str | None = None
        self._token_expires = datetime.min.replace(tzinfo=UTC)
        self._rtmp_port: int | None = None
        self._login_lock = asyncio.Lock()
        self._native_talk: NativeTalkChannel | None = None
        self._native_talk_lock = asyncio.Lock()
        self._tone_lock = asyncio.Lock()
        self._snapshot_lock = asyncio.Semaphore(2)
        self._native_talk_owner: str | None = None

    async def logout(self) -> None:
        """Release this client's CGI token without closing the shared session."""
        token, self._token = self._token, None
        if token is not None:
            try:
                async with asyncio.timeout(5):
                    await self._request([{"cmd": "Logout", "action": 0, "param": {}}], token)
            except (VideolinkError, TimeoutError):
                _LOGGER.debug("CGI logout did not complete")

    @staticmethod
    def _normalize_host(host: str) -> str:
        """Validate and normalize a hostname or IP address without a path."""
        raw_host = host.strip()
        if not raw_host:
            raise VideolinkInvalidHostError("Host is required")
        try:
            parsed = urlsplit(raw_host if "://" in raw_host else f"//{raw_host}")
        except ValueError:
            raise VideolinkInvalidHostError("Host is invalid") from None
        if (
            parsed.scheme not in ("", "http", "https")
            or parsed.username is not None
            or parsed.password is not None
            or parsed.path not in ("", "/")
            or parsed.query
            or parsed.fragment
        ):
            raise VideolinkInvalidHostError("Host must be a hostname or IP address without a path")
        try:
            parsed_port = parsed.port
        except ValueError:
            raise VideolinkInvalidHostError("Host contains an invalid port") from None
        if parsed_port is not None:
            raise VideolinkInvalidHostError("Enter the HTTPS port in the separate port field")
        if parsed.hostname is None:
            raise VideolinkInvalidHostError("Host is invalid")
        return parsed.hostname

    @property
    def url_host(self) -> str:
        """Return the host formatted for use in a URL."""
        return f"[{self.host}]" if ":" in self.host else self.host

    @property
    def base_url(self) -> str:
        """Return the camera HTTPS origin."""
        suffix = "" if self.port == 443 else f":{self.port}"
        return f"https://{self.url_host}{suffix}"

    async def _request(
        self, commands: list[dict[str, Any]], token: str | None = None
    ) -> list[dict[str, Any]]:
        cmd = commands[0]["cmd"]
        params = {"cmd": cmd}
        if token:
            params["token"] = token
        try:
            async with self._session.post(
                f"{self.base_url}/cgi-bin/api.cgi",
                params=params,
                json=commands,
                ssl=self.verify_ssl,
                timeout=self._TIMEOUT,
                allow_redirects=False,
                auto_decompress=False,
            ) as response:
                response.raise_for_status()
                if 300 <= response.status < 400:
                    raise VideolinkConnectionError("Camera CGI redirects are not allowed")
                payload = json.loads(await self._read_limited(response, self.MAX_JSON_BYTES))
        except ClientResponseError as err:
            if err.status in (401, 403):
                raise VideolinkAuthError(f"{cmd} authentication rejected") from None
            raise VideolinkConnectionError(f"{cmd} HTTP request failed ({err.status})") from None
        except (ClientError, TimeoutError, ValueError) as err:
            # aiohttp exceptions retain the request URL, including its token.
            # Neither the public error nor its traceback may expose that URL.
            raise VideolinkConnectionError(
                f"{cmd} request failed ({type(err).__name__})"
            ) from None
        if (
            not isinstance(payload, list)
            or not payload
            or not all(isinstance(item, dict) for item in payload)
        ):
            raise VideolinkError("Camera returned an invalid API response")
        return payload

    async def login(self) -> None:
        """Authenticate using the same Login command as the web console."""
        payload = await self._request(
            [
                {
                    "cmd": "Login",
                    "action": 0,
                    "param": {
                        "User": {"userName": self.username, "password": self.password}
                    },
                }
            ]
        )
        result = payload[0]
        if result.get("code") != 0:
            error = result.get("error", {})
            detail = (
                error.get("detail", "Login failed")
                if isinstance(error, dict)
                else "Login failed"
            )
            raise VideolinkAuthError(detail)
        value = result.get("value", {})
        if not isinstance(value, dict):
            raise VideolinkAuthError("Camera returned invalid login data")
        token_data = value.get("Token", {})
        if not isinstance(token_data, dict):
            raise VideolinkAuthError("Camera returned invalid login token data")
        token = token_data.get("name")
        if not isinstance(token, str) or not token:
            raise VideolinkAuthError("Camera did not return a login token")
        try:
            lease = max(60, int(token_data.get("leaseTime", 3600)))
            expires = datetime.now(UTC) + timedelta(seconds=lease - 30)
        except (OverflowError, TypeError, ValueError):
            self._token = None
            raise VideolinkError("Camera returned an invalid token lifetime") from None
        self._token = token
        self._token_expires = expires

    async def ensure_login(self) -> str:
        """Return a valid API token, renewing it shortly before expiry."""
        if self._token is None or datetime.now(UTC) >= self._token_expires:
            async with self._login_lock:
                if (
                    self._token is None
                    or datetime.now(UTC) >= self._token_expires
                ):
                    await self.login()
        assert self._token is not None
        return self._token

    async def validate_credentials(self) -> None:
        """Check current credentials when a second transport cannot reconnect."""
        async with self._login_lock:
            await self.login()

    def _invalidate_token(self, token: str) -> None:
        """Preserve a newer login if a concurrent request failed late."""
        if self._token == token:
            self._token = None

    async def command(
        self, cmd: str, param: dict[str, Any] | None = None
    ) -> dict[str, Any]:
        """Run one authenticated CGI command, retrying once after token expiry."""
        for attempt in range(2):
            token = await self.ensure_login()
            try:
                payload = await self._request(
                    [{"cmd": cmd, "action": 0, "param": param or {}}], token
                )
            except VideolinkAuthError:
                self._invalidate_token(token)
                if attempt == 0:
                    continue
                raise
            result = payload[0]
            if result.get("code") == 0:
                value = result.get("value", {})
                if not isinstance(value, dict):
                    raise VideolinkError(f"{cmd} returned invalid data")
                return value
            error = result.get("error", {})
            if not isinstance(error, dict):
                raise VideolinkError(f"{cmd} failed")
            if error.get("rspCode") == -6:
                self._invalidate_token(token)
                if attempt == 0:
                    continue
                raise VideolinkAuthError("Session expired")
            raise VideolinkError(error.get("detail", f"{cmd} failed"))
        raise VideolinkAuthError("Session expired")

    async def device_uid(self) -> str:
        """Read the camera UID independently of the firmware-reported serial."""
        value = await self.command("GetP2p")
        p2p = value.get("P2p")
        if not isinstance(p2p, dict):
            raise VideolinkError("Camera returned invalid UID information")
        uid = p2p.get("uid")
        if uid is None:
            return ""
        if not isinstance(uid, str):
            raise VideolinkError("Camera returned invalid UID information")
        return uid.strip()

    async def device_info(self) -> DeviceInfo:
        """Read camera identity."""
        value = await self.command("GetDevInfo")
        info = value.get("DevInfo", value)
        if not isinstance(info, dict) or any(
            not isinstance(field_value, str)
            for key in ("name", "model", "serial", "firmVer")
            if (field_value := info.get(key)) is not None
        ):
            raise VideolinkError("Camera returned invalid device information")
        return DeviceInfo(
            name=info.get("name") or info.get("model") or "Videolink Camera",
            model=info.get("model") or "Unknown",
            serial=info.get("serial") or "",
            firmware=info.get("firmVer") or "",
        )

    async def snapshot(self, channel: int) -> bytes:
        """Fetch a JPEG through the console's authenticated Snap endpoint."""
        async with self._snapshot_lock:
            return await self._snapshot(channel)

    async def _snapshot(self, channel: int) -> bytes:
        for attempt in range(2):
            token = await self.ensure_login()
            params = {
                "cmd": "Snap",
                "channel": str(channel),
                "rs": secrets.token_hex(8),
                "token": token,
            }
            try:
                async with self._session.get(
                    f"{self.base_url}/cgi-bin/api.cgi",
                    params=params,
                    ssl=self.verify_ssl,
                    timeout=self._TIMEOUT,
                    allow_redirects=False,
                    auto_decompress=False,
                ) as response:
                    response.raise_for_status()
                    if 300 <= response.status < 400:
                        raise VideolinkConnectionError("Camera snapshot redirects are not allowed")
                    data = await self._read_limited(response, self.MAX_SNAPSHOT_BYTES)
            except ClientResponseError as err:
                if err.status in (401, 403):
                    self._invalidate_token(token)
                    if attempt == 0:
                        continue
                    raise VideolinkAuthError("Snapshot authentication rejected") from None
                raise VideolinkConnectionError(f"Snapshot HTTP request failed ({err.status})") from None
            except (ClientError, TimeoutError) as err:
                raise VideolinkConnectionError(
                    f"Snapshot request failed ({type(err).__name__})"
                ) from None
            if data.startswith(b"\xff\xd8"):
                return data
            self._invalidate_token(token)
            if attempt == 1:
                raise VideolinkError("Camera did not return a JPEG snapshot")
        raise VideolinkError("Camera did not return a JPEG snapshot")

    async def flv_url(self, channel: int, stream: str) -> str:
        """Build the same authenticated FLV preview URL as the web console."""
        if self._rtmp_port is None:
            value = await self.command("GetNetPort")
            net_port = value.get("NetPort", value)
            try:
                self._rtmp_port = int(net_port.get("rtmpPort", 1935))
            except (AttributeError, TypeError, ValueError) as err:
                raise VideolinkError("Camera returned an invalid RTMP port") from err
        token = await self.ensure_login()
        query = urlencode(
            {
                "token": token,
                "port": self._rtmp_port,
                "app": "bcs",
                "stream": f"channel{channel}_{stream}.bcs",
            }
        )
        return f"{self.base_url}/flv?{query}"

    def rtsp_backchannel_url(self, channel: int, stream: str, rtsp_port: int) -> str:
        """Build the complete secondary RTSP producer with ONVIF backchannel."""
        return self._rtsp_url(channel, stream, rtsp_port, backchannel=True)

    def rtsp_url(self, channel: int, stream: str, rtsp_port: int) -> str:
        """Build the normal RTSP preview URL without talkback parameters."""
        return self._rtsp_url(channel, stream, rtsp_port, backchannel=False)

    def _rtsp_url(
        self, channel: int, stream: str, rtsp_port: int, *, backchannel: bool
    ) -> str:
        """Build a camera RTSP URL, optionally enabling the ONVIF backchannel."""
        username = quote(self.username, safe="")
        password = quote(self.password, safe="")
        url = (
            f"rtsp://{username}:{password}@{self.url_host}:{rtsp_port}/"
            f"{'Preview' if backchannel else 'h264Preview'}_"
            f"{channel + 1:02d}_{stream}"
        )
        return f"{url}#backchannel=1#transport=udp" if backchannel else url

    async def native_talk_start(
        self,
        channel: int,
        *,
        owner: str | None = None,
        require_owner: bool = False,
        take_over: bool = False,
        mix_frame_callback: Callable[[NativeMixFrame], None] | None = None,
    ) -> TalkConfig:
        """Open and configure the experimental native Baichuan talk path."""
        async with self._native_talk_lock:
            if require_owner and (owner is None or self._native_talk_owner != owner):
                raise VideolinkConnectionError("Native talk session is no longer active")
            if self._native_talk_owner is not None and self._native_talk_owner != owner:
                if not take_over or owner is None:
                    raise VideolinkError("Native talk is already in use by another card")
                previous = self._native_talk
                try:
                    if previous is not None:
                        await previous.stop()
                except Exception:
                    _LOGGER.debug("Unable to stop the previous native talk session", exc_info=True)
                finally:
                    self._native_talk = None
                    self._native_talk_owner = None
            if self._native_talk is None:
                self._native_talk = NativeTalkChannel(
                    self.host,
                    self.username,
                    self.password,
                    channel=channel,
                    mix_frame_callback=mix_frame_callback,
                )
                try:
                    await self._native_talk.start()
                except (Exception, asyncio.CancelledError) as err:
                    try:
                        await self._native_talk.stop()
                    finally:
                        self._native_talk = None
                        self._native_talk_owner = None
                    if isinstance(err, NativeTalkAuthError):
                        raise VideolinkAuthError("Native camera authentication rejected") from None
                    raise
            elif self._native_talk.failed:
                try:
                    await self._native_talk.restart()
                except NativeTalkAuthError:
                    raise VideolinkAuthError("Native camera authentication rejected") from None
            self._native_talk_owner = owner
            assert self._native_talk.talk_config is not None
            return self._native_talk.talk_config

    async def native_talk_audio(self, pcm16le: bytes, *, wait: bool = True, owner: str | None = None) -> None:
        """Encode and send exactly one negotiated PCM talk frame."""
        if self._native_talk is None:
            raise VideolinkConnectionError("Native talk session is not active")
        await self.native_talk_start(
            self._native_talk.channel, owner=owner, require_owner=owner is not None
        )
        channel = self._native_talk
        if channel is None:
            raise VideolinkConnectionError("Native talk session is not active")
        try:
            if wait:
                await channel.send_pcm(pcm16le)
            else:
                completion = await channel.enqueue_pcm(pcm16le)
                # The WebSocket command acknowledges enqueueing, not camera
                # playback. Consume a later worker exception so asyncio does
                # not report an unhandled Future exception.
                completion.add_done_callback(
                    lambda future: None if future.cancelled() else future.exception()
                )
        except RuntimeError as err:
            raise VideolinkConnectionError(str(err)) from err

    async def native_talk_tone(self, channel: int, *, seconds: float = 2.0, owner: str | None = None) -> None:
        """Generate and send a test tone without browser audio/WebSocket frames."""
        if not math.isfinite(seconds) or not 0 < seconds <= 10:
            raise VideolinkError("Tone duration must be between zero and ten seconds")
        if self._tone_lock.locked():
            raise VideolinkError("A test tone is already running")
        async with self._tone_lock:
            await self._native_talk_tone(channel, seconds=seconds, owner=owner)

    async def _native_talk_tone(self, channel: int, *, seconds: float, owner: str | None) -> None:
        await self.native_talk_start(
            channel, owner=owner, require_owner=owner is not None
        )
        if self._native_talk is None or self._native_talk.talk_config is None:
            raise VideolinkConnectionError("Native talk session is not active")
        talk = self._native_talk
        config = talk.talk_config
        assert config is not None
        config.validate()
        total_samples = int(seconds * config.sample_rate)
        frame_size = config.length_per_encoder
        samples = [
            int(10000 * math.sin(2 * math.pi * 440 * index / config.sample_rate))
            for index in range(total_samples)
        ]
        if len(samples) % frame_size:
            samples.extend([0] * (frame_size - len(samples) % frame_size))
        deadline = time.perf_counter()
        for offset in range(0, len(samples), frame_size):
            pcm = struct.pack(
                f"<{frame_size}h", *samples[offset : offset + frame_size]
            )
            await asyncio.sleep(max(0.0, deadline - time.perf_counter()))
            await talk.send_pcm(pcm)
            deadline += frame_size / config.sample_rate
        # Keep talk open while the camera plays its buffered audio.
        await asyncio.sleep(3.0)

    async def native_talk_set_mix_callback(self, callback: Callable[[NativeMixFrame], None] | None, *, owner: str | None = None) -> None:
        """Set the consumer for validated native mix audio."""
        if self._native_talk_owner != owner:
            raise VideolinkError("Native talk belongs to another card")
        if self._native_talk is None or not self._native_talk.active:
            raise VideolinkConnectionError("Native talk session is not active")
        self._native_talk.set_mix_callback(callback)

    def native_talk_set_raw_callback(self, callback: Callable[[BaichuanHeader, bytes, bytes], None] | None, *, owner: str) -> None:
        """Observe native receive frames for an explicitly opted-in owner."""
        if self._native_talk_owner != owner or self._native_talk is None:
            raise VideolinkConnectionError("Native talk session is no longer active")
        self._native_talk.set_raw_callback(callback)

    def native_talk_mix_diagnostics(self, *, owner: str) -> dict:
        """Read mix counters from the caller's active native session."""
        if self._native_talk_owner != owner or self._native_talk is None:
            raise VideolinkConnectionError("Native talk session is no longer active")
        return self._native_talk.mix_diagnostics()

    def native_talk_decrypt_wire_prefix(self, payload: bytes, *, owner: str) -> bytes:
        """Return at most 64 decrypted bytes for an opted-in capture owner."""
        if self._native_talk_owner != owner or self._native_talk is None:
            raise VideolinkConnectionError("Native talk session is no longer active")
        return self._native_talk.decrypt_wire_prefix(payload)

    async def native_talk_stop(self, *, owner: str | None = None) -> None:
        """Stop and close the experimental native talk path."""
        async with self._native_talk_lock:
            if owner is not None and self._native_talk_owner != owner:
                return
            if self._native_talk is not None:
                session = self._native_talk
                try:
                    await session.stop()
                finally:
                    self._native_talk = None
                    self._native_talk_owner = None

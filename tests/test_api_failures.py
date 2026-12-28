"""Exercise malformed CGI payloads, HTTP authentication and timeout recovery."""

import asyncio
import json
import sys
import traceback
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import ClassVar

import pytest
from aiohttp import ClientResponseError, RequestInfo
from multidict import CIMultiDict, CIMultiDictProxy
from yarl import URL

sys.path.insert(0, str(Path(__file__).parents[1] / "custom_components/videolink_doorbell"))
from videolink_client import api

LOGIN = [{"code": 0, "value": {"Token": {"name": "new-secret-token", "leaseTime": 3600}}}]
DEVICE = [{"code": 0, "value": {"DevInfo": {"name": "Front", "model": "Model", "serial": "serial", "firmVer": "FW"}}}]


class Response:
    headers: ClassVar[dict] = {}

    def __init__(self, payload=None, *, status=200, failure=None, raw_json=None):
        self.content = self
        self.payload = payload
        self.status = status
        self.failure = failure
        self.raw_json = raw_json

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_args):
        pass

    def raise_for_status(self):
        if self.status >= 400:
            url = URL("https://camera.local/cgi-bin/api.cgi?token=old-secret-token")
            request = RequestInfo(url, "POST", CIMultiDictProxy(CIMultiDict()), url)
            raise ClientResponseError(request, (), status=self.status)

    async def iter_chunked(self, _size):
        if self.failure:
            raise self.failure
        yield (self.payload if isinstance(self.payload, bytes) else
               (self.raw_json.encode() if self.raw_json is not None else json.dumps(self.payload).encode()))

    async def json(self, **_kwargs):
        if self.failure:
            raise self.failure
        return json.loads(self.raw_json) if self.raw_json is not None else self.payload

    async def read(self):
        if self.failure:
            raise self.failure
        return self.payload


class Session:
    def __init__(self, *responses):
        self.responses = iter(responses)
        self.calls = []

    def request(self, url, **kwargs):
        self.calls.append(kwargs)
        return next(self.responses)

    post = get = request


def client_for(*responses):
    client = api.VideolinkClient(Session(*responses), "camera.local", "user", "password")
    client._token = "old-secret-token"
    client._token_expires = datetime.now(UTC) + timedelta(hours=1)
    return client


@pytest.mark.asyncio
@pytest.mark.parametrize("payload", [
    None, {}, [], [None], ["invalid"], [{"code": 0, "value": []}],
    [{"code": 0, "value": {"DevInfo": []}}],
])
async def test_malformed_device_responses_raise_api_error_and_recover(payload):
    client = client_for(Response(payload), Response(DEVICE))
    with pytest.raises(api.VideolinkError):
        await client.device_info()
    assert (await client.device_info()).serial == "serial"


@pytest.mark.asyncio
@pytest.mark.parametrize("field", ["name", "model", "serial", "firmVer"])
async def test_malformed_device_field_is_rejected_before_entity_setup(field):
    client = client_for(Response([{"code": 0, "value": {"DevInfo": {field: ["invalid"]}}}]))
    with pytest.raises(api.VideolinkError, match="device information"):
        await client.device_info()


@pytest.mark.asyncio
async def test_optional_null_device_fields_use_safe_defaults():
    client = client_for(Response([{"code": 0, "value": {"DevInfo": {
        "name": None, "model": None, "serial": None, "firmVer": None,
    }}}]))
    assert await client.device_info() == api.DeviceInfo("Videolink Camera", "Unknown", "", "")


@pytest.mark.asyncio
@pytest.mark.parametrize("uid,expected", [("uid-value", "uid-value"), (" uid ", "uid"), (None, ""), ("", "")])
async def test_device_uid_uses_get_p2p(uid, expected):
    client = client_for(Response([{"code": 0, "value": {"P2p": {"uid": uid}}}]))
    assert await client.device_uid() == expected
    assert client._session.calls[0]["json"] == [{"cmd": "GetP2p", "action": 0, "param": {}}]


@pytest.mark.asyncio
@pytest.mark.parametrize("value", [{}, {"P2p": []}, {"P2p": {"uid": 123}}, {"P2p": {"uid": ["bad"]}}])
async def test_malformed_uid_response_is_rejected(value):
    client = client_for(Response([{"code": 0, "value": value}]))
    with pytest.raises(api.VideolinkError, match="UID information"):
        await client.device_uid()


@pytest.mark.asyncio
async def test_invalid_json_is_sanitized_and_next_request_recovers():
    client = client_for(Response(raw_json="{old-secret-token"), Response(DEVICE))
    with pytest.raises(api.VideolinkConnectionError) as caught:
        await client.device_info()
    assert "old-secret-token" not in "".join(traceback.format_exception(caught.value))
    assert (await client.device_info()).serial == "serial"


@pytest.mark.asyncio
@pytest.mark.parametrize("token_data", [None, [], {}, {"name": []}, {"name": True},
                                        {"name": "token", "leaseTime": None},
                                        {"name": "token", "leaseTime": float("inf")},
                                        {"name": "token", "leaseTime": 10**30}])
async def test_malformed_login_does_not_poison_future_authentication(token_data):
    client = client_for(Response([{"code": 0, "value": {"Token": token_data}}]), Response(LOGIN))
    client._token = None
    with pytest.raises(api.VideolinkError):
        await client.ensure_login()
    assert await client.ensure_login() == "new-secret-token"


@pytest.mark.asyncio
@pytest.mark.parametrize("status", [401, 403])
async def test_login_http_authentication_failure_is_sanitized(status):
    client = client_for(Response(status=status))
    client._token = None
    with pytest.raises(api.VideolinkAuthError) as caught:
        await client.ensure_login()
    assert "secret-token" not in "".join(traceback.format_exception(caught.value))
    assert len(client._session.calls) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("status", [401, 403])
@pytest.mark.parametrize("snapshot", [False, True])
@pytest.mark.parametrize("persistent", [False, True])
async def test_http_authentication_refreshes_once_then_recovers_or_raises(status, snapshot, persistent):
    retry = Response(status=status) if persistent else Response(b"\xff\xd8jpeg" if snapshot else DEVICE)
    client = client_for(Response(status=status), Response(LOGIN), retry)
    if persistent:
        with pytest.raises(api.VideolinkAuthError) as caught:
            await (client.snapshot(0) if snapshot else client.device_info())
        assert "secret-token" not in "".join(traceback.format_exception(caught.value))
        assert client._token is None
    elif snapshot:
        assert await client.snapshot(0) == b"\xff\xd8jpeg"
    else:
        assert (await client.device_info()).serial == "serial"
    assert len(client._session.calls) == 3
    assert client._session.calls[1]["json"][0]["cmd"] == "Login"


@pytest.mark.asyncio
@pytest.mark.parametrize("snapshot", [False, True])
@pytest.mark.parametrize("http_error", [False, True])
async def test_late_rejection_does_not_invalidate_refreshed_token(snapshot, http_error):
    started = asyncio.Event()
    release = asyncio.Event()

    class DelayedResponse(Response):
        async def __aenter__(self):
            started.set()
            await release.wait()
            return self

    rejected = b"expired" if snapshot else [{"code": 1, "error": {"rspCode": -6}}]
    client = client_for(
        DelayedResponse(rejected, status=403 if http_error else 200),
        Response(status=401), Response(LOGIN), Response(DEVICE),
        Response(b"\xff\xd8jpeg" if snapshot else DEVICE),
    )
    pending = asyncio.create_task(client.snapshot(0) if snapshot else client.device_info())
    await started.wait()
    try:
        await client.device_info()
    finally:
        release.set()
    await pending
    calls = client._session.calls
    assert [call["params"]["cmd"] for call in calls].count("Login") == 1
    assert calls[-1]["params"]["token"] == "new-secret-token"


@pytest.mark.asyncio
@pytest.mark.parametrize("snapshot", [False, True])
async def test_timeout_is_connection_failure_and_next_request_recovers(snapshot):
    success = b"\xff\xd8jpeg" if snapshot else DEVICE
    client = client_for(Response(failure=TimeoutError("old-secret-token")), Response(success))
    with pytest.raises(api.VideolinkConnectionError) as caught:
        await (client.snapshot(0) if snapshot else client.device_info())
    assert "old-secret-token" not in "".join(traceback.format_exception(caught.value))
    assert client._session.calls[0]["timeout"].total == 15
    if snapshot:
        assert await client.snapshot(0) == success
    else:
        assert (await client.device_info()).serial == "serial"

@pytest.mark.asyncio
@pytest.mark.parametrize("status", [301, 302, 307, 308])
@pytest.mark.parametrize("snapshot", [False, True])
async def test_redirects_are_rejected_without_following(status, snapshot):
    client = client_for(Response(status=status))
    with pytest.raises(api.VideolinkConnectionError, match="redirects"):
        await (client.snapshot(0) if snapshot else client.login())
    assert client._session.calls[0]["allow_redirects"] is False
    assert len(client._session.calls) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("snapshot", [False, True])
async def test_decoded_http_response_limit(snapshot):
    client = client_for(Response(b"\xff\xd8" + bytes(100) if snapshot else DEVICE))
    client.MAX_JSON_BYTES = client.MAX_SNAPSHOT_BYTES = 10
    with pytest.raises(api.VideolinkError, match="size limit"):
        await (client.snapshot(0) if snapshot else client.device_info())

@pytest.mark.asyncio
async def test_logout_clears_token_and_does_not_close_shared_session():
    client = client_for(Response([{"code": 0}]))
    await client.logout()
    assert client._token is None
    assert client._session.calls[0]["params"]["cmd"] == "Logout"
    assert client._session.calls[0]["params"]["token"] == "old-secret-token"
    await client.logout()
    assert len(client._session.calls) == 1


@pytest.mark.asyncio
async def test_concurrent_tone_is_rejected_without_starting_another_session():
    from unittest.mock import AsyncMock
    client = client_for()
    client.native_talk_start = AsyncMock()
    async with client._tone_lock:
        with pytest.raises(api.VideolinkError, match="already running"):
            await client.native_talk_tone(0)
    client.native_talk_start.assert_not_awaited()

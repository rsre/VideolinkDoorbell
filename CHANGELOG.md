# Changelog

All notable changes are documented here. This project follows Semantic Versioning.

## [0.14.4] - 2026-12-29

- Dashboard card 0.13.18 plays the melody once whenever a kiosk URL with
  `ring=true` opens or reloads, regardless of doorbell history. Plain URLs
  stay silent on open. Timestamp-only links keep their existing checks.

## [0.14.3] - 2026-12-29

- Dashboard card 0.13.17 rechecks fresh ring requests when the kiosk wakes
  and retries doorbell pairing when Home Assistant supplies event details late.
  The card allows one second for suspended audio to resume and records a press
  as played only after the melody starts. Stream diagnostics show the selected
  doorbell and the reason for a silent automatic ring.

## [0.14.2] - 2026-12-28

- Dashboard card 0.13.16 supports `?ring=true` for kiosk automations. It checks
  for a doorbell press within 10 seconds and avoids replaying a press already
  heard in the same tab. Existing `ring_timestamp` links still work.

## [0.14.1] - 2026-12-28

- Dashboard card 0.13.15 accepts an encoded `ring_timestamp` in the kiosk
  dashboard URL. A matching press within 10 seconds plays the melody once
  when the automation navigates to the dashboard. Manual visits and reloads
  in the same tab stay silent.

## [0.14.0] - 2026-12-28

- Bundle dashboard card 0.13.14. The visible kiosk plays a 10-second melody
  once per new doorbell press. Opening the dashboard manually stays silent.
- Match the camera to its Doorbell event entity automatically or set
  `ring_entity` explicitly. Popup automations can pass the triggering event
  timestamp with `ring_timestamp` to play the chime when the popup opens.
- Support Home Assistant 2026.11's built-in two-way audio control through the
  existing go2rtc RTSP backchannel with either FLV or RTSP video. Reflect
  backchannel registration failures and recovery in the camera capabilities.
- Stop late microphone tracks after a quick release and second press, retry
  rejected WebRTC offers, and restore streaming after a quick tab switch.
- Preserve refreshed camera sessions when older requests fail concurrently.
- Align the baseline Bluetooth test dependency with Home Assistant 2026.10.4
  and update PyAV to 19.0.2 in the test environments.

## [0.13.0] - 2026-10-27

- Add dashboard card 0.13.11 with a kiosk style: video, a ring on first display,
  hold-to-talk, a configurable Home Assistant button proxy, and read-only mute
  status. Handle blocked autoplay and resume listening after kiosk PTT.
- Add a **Play ring** debug button to test the kiosk chime with a direct user
  gesture, resuming suspended browser audio when needed.
- Repeat the kiosk ring every two seconds until PTT or the configured button
  acknowledges it. Stop playback immediately on acknowledgement or card cleanup.
- Display kiosk audio status as an SVG speaker or crossed speaker over the
  video's top-right corner, with an accessible label and status tooltip.
- Show ring sound errors in a red warning bar over the bottom of the video feed.
- Automatic and debug ringing continue until acknowledged or the card is closed
  or hidden, with no timeout.
- Size kiosk video to its native aspect ratio at full card width, and stack the
  two controls vertically with larger 96px touch targets.
- Anchor kiosk controls to the bottom of the available screen below the Home
  Assistant header, preserving the video aspect ratio and safe-area spacing.
- Reuse the attached video stream while pressing and releasing kiosk PTT to
  avoid resetting playback and flashing the video.

## [0.12.64] - 2026-10-24

- Add a bounded, timestamped PTT trace to the card's debug diagnostics, including
  captured Space events, shortcut rejection reasons, microphone startup and
  cleanup. Include card version and current PTT availability and state in copied
  diagnostics. Bundle dashboard card 0.12.61 with an updated cache version.

## [0.12.63] - 2026-10-22

- Hold Space anywhere outside text fields and other controls in the active Home
  Assistant tab to talk, then release it to turn the microphone off. Preserve
  microphone cleanup on tab changes, window blur and card removal.
- Bundle dashboard card 0.12.60 and refresh the HACS resource cache version.

## [0.12.62] - 2026-10-18

- Leave **Verify CGI HTTPS certificate** unchecked by default for new setups;
  preserve explicitly saved certificate settings.
- Remove the legacy-entry rejection hook and its custom migration warning.
  Camera identity continues to use UID; serial-based entries are not migrated.
- Mock the UID request in the browser lifecycle fixture.

## [0.12.61] - 2026-10-18

- Use the camera UID returned by `GetP2p` for config entries, devices and entities,
  and validate it during setup, reconfiguration and reauthentication. Changes to
  the `GetDevInfo` serial no longer prevent setup.
- Require removing and re-adding existing serial-based entries. Config entry
  version 5 uses UID identities without legacy migration.
- Redact UIDs from integration diagnostics and add regressions for missing,
  malformed and mismatched UIDs, duplicate setup and serial changes.

## [0.12.60] - 2026-10-16

### Fixed

- Clear the consumed one-time shutdown listener before closing entry resources,
  preventing `Unable to remove unknown job listener` errors when Home Assistant
  stops. Normal integration unload still removes its pending listener.
- Add a regression test using Home Assistant's event bus to verify shutdown
  closes device resources exactly once without listener removal errors.

## [0.12.59] - 2026-10-16

### Fixed

- Build Reolink's module-scoped SSL context (`ssl.create_default_context` ->
  `load_default_certs`) and import this package's subscription and stream
  modules in Home Assistant's import executor instead of on the event loop,
  removing the `Detected blocking call to load_default_certs` warning. The
  doorbell subscription and stream objects are still created lazily.
- Load the native AES cipher objects at module import so two-way-audio sessions
  no longer import the `cryptography` native extension lazily on the event loop.

## [0.12.58] - 2026-10-15

- Use automatic video card height in Sections dashboards so video and controls
  do not overlap the following section, including full-height 4:3 streams.
  Preserve the compact audio-only layout and explicit dashboard row overrides.
- Bundle dashboard card 0.12.59 and refresh the HACS resource cache version.
- Add Chromium geometry regressions using the shipped Home Assistant dashboard
  at mobile and desktop widths, with 16:9 and 4:3 streams in scaled and full
  modes. Verify that the old fixed-row layout fails these checks.
- Run dashboard layout checks alongside browser lifecycle tests in CI and
  document how to run them locally.

## [0.12.57] - 2026-10-13

- Block CGI redirects, validate setup hardware identity,
  recover revoked stream tokens and camera availability, release microphones
  immediately, retain native session identities, and recover displaced owners.
- Bound decoded HTTP responses, native frame reads, audio formats, encoded PCM,
  concurrent tones, snapshots, and raw capture frame counts.
- Default new CGI configurations to verified TLS, label its CGI-only scope explicitly,
  retain form settings on errors, and release temporary/runtime CGI sessions.
- Update the standalone client to 0.1.1 and aiohttp minimum to 3.14.3; bundle card
  0.12.58 with lifecycle fixes and disabled RTSP controls for failed providers.
- Add real TLS/TCP/browser regressions, complete config-flow coverage, protocol
  type checking, stable/development Core CI, minimum dependency coverage, and
  scheduled advisory checks. Document transport limits, hardware validation,
  removal, channel zero, and browser AEC; make legacy tools configurable.
- Media TLS enforcement remains outside the CGI verification setting; native
  and RTSP talk retain their documented protocol security limitations.

## [0.12.56] - 2026-10-01

### Fixed

- Recover browser native-talk sessions after Home Assistant WebSocket loss,
  including loss before a subscription acknowledgement. Release microphone
  capture and stale session tokens, and preserve ownership during card takeover.
- Preserve valid audio-only WebRTC SDP and retain the RTSP backchannel when
  camera orientation is configured.
- Validate malformed CGI metadata, authentication tokens and token lifetimes;
  recover expired credentials and refresh active stream sources after renewal.
- Roll back forwarded platforms after setup failure or cancellation, bound
  native startup/shutdown and frame reads, and clean up entry-owned resources.
- Preserve camera identity during migrations, reconfiguration and
  reauthentication; reject native commands for unloaded or disabled cameras.
- Redact authenticated URLs from API errors and handle fragmented RTSP replies.

### Added

- Redacted standard Home Assistant diagnostics, a translated doorbell name and
  wrong-device abort message, and `reolink_aio` integration debug logging.
- Regression tests for interrupted native negotiation, CGI failures and
  timeouts, resumed doorbell rings, migrations, platform rollback and camera
  restart recovery. Chromium tests exercise the real HA WebSocket endpoint and
  run in a dedicated CI job.
- An independently buildable dashboard card distribution. This release bundles
  card version `0.12.57` and also provides its standalone ZIP.

### Changed

- Centralize lifecycle, doorbell subscriptions, bounded native captures and
  stream source ownership in config-entry runtime services.
- Separate the HACS frontend installer from the device backend and extract an
  independently buildable protocol client, retained in the HACS integration.
- Allow `reolink-aio>=0.21.15` to follow Home Assistant's shared dependency
  instead of forcing an exact version. Verify compatibility with 0.21.17.

## [0.12.55] - 2026-09-28

### Added

- Add a Doorbell event entity that emits Home Assistant's standard `ring`
  event on visitor button presses received over Baichuan TCP push.
- Keep the event listener active independently of the dashboard card and
  document how to use the event in automations.

## [0.12.54] - 2026-09-25

### Fixed

- Honor `mute_while_talking` for native talk instead of force-unmuting the
  speaker during microphone capture; restore listening after push-to-talk.
  Request browser echo cancellation for local playback when full duplex is
  explicitly enabled.

## [0.12.53] - 2026-09-25

### Added

- Add an explicit private capture option for the first 64 decrypted bytes of
  incoming talk frames, to identify the SDK wrapper without exporting keys or
  full decrypted audio.
- Decode the observed `202/200` native mix container into its two 2048-byte
  PCM regions, with strict metadata and waveform guards before playback.
- Report mix PCM RMS, clipping, rejected frames, and non-silent frames in the
  acoustic benchmark for on-device quality validation.
- Add an opt-in `--save-mix-wav` benchmark capture of the decoded card playback
  signal, saved with owner-only file permissions.

### Fixed

- Play the mix callback's far-end (doorbell microphone) PCM. The near-end
  buffer is the local outgoing talk signal; filtering and playing it caused
  metallic self-audio. Keep the Python LMS filter off the playback path.

## [0.12.52] - 2026-09-25

### Changed

- Buffer raw receives in Home Assistant during timing trials and fetch them
  afterward, with a 16 MiB cap and dropped-frame count.
- Keep unknown 202/200 wire payloads out of PCM playback; native audio input
  continues to use WebRTC until SDK-compatible decoding is verified.
- Match stop responses by command ID, bound unsolicited response storage, and
  recover when the native receive task fails.
- Use receive-only WebRTC audio in native-talk mode to avoid a silent outbound
  PCMU stream.
- Require camera control permission for native talk WebSocket commands and
  expose only counts from an AES-CFB wire-format probe (no decrypted audio).
- Bound native command waits and match open/stop acknowledgements so stale
  unsolicited messages cannot hang or satisfy the wrong command.
- Preserve an opted-in raw capture callback if the native session reconnects.

## [0.12.51] - 2026-09-24

### Added

- Optional `--dump-raw-received` acoustic benchmark capture. It saves each
  post-subscription native receive frame to a private JSONL file with header
  metadata and base64 extension/payload bytes for later protocol inspection.

## [0.12.50] - 2026-09-24

### Added

- Native mix diagnostics count raw camera messages, talk-frame matches, parsed
  PCM frames, callback forwards, and WebSocket events during each acoustic
  benchmark run. The report includes camera message IDs/response codes and
  reader errors without storing audio payloads or credentials.

## [0.12.49] - 2026-09-24

### Changed

- Watch native mix frame delivery throughout the card session, and report when
  frames are still absent during an active push-to-talk attempt.
- Show the age of the last native mix frame in card diagnostics.

## [0.12.48] - 2026-09-24

### Changed

- Native-talk cards prefer native mixed camera audio once playable frames arrive,
  falling back to WebRTC if the mix starts silent, is unavailable, or stops.
- Added native-mix availability, frame counts, and playback state to the card's
  debug diagnostics.
- Log a deduplicated console warning in debug mode explaining why native mix
  audio fell back to WebRTC.

## [0.12.47] - 2026-09-24

### Added

- Show the selected incoming audio source, outgoing talk path, and mute state
  in the card's debug diagnostics.

## [0.12.46] - 2026-09-24

### Fixed

- Kept FLV/WebRTC camera audio audible in native-talk mode when an inbound
  WebRTC audio track is present; native mix playback remains the fallback.

## [0.12.45] - 2026-09-23

### Fixed

- Let a newly started native-talk card claim the camera session from an older
  card or benchmark, while rejecting late audio and stop requests from the
  previous owner.

## [0.12.44] - 2026-09-23

### Added

- Added a repeatable native-talk acoustic benchmark with per-run recordings,
  latency and tone-continuity reports, and Home Assistant local-account login.

### Fixed

- Bounded native talk audio buffering to prevent stale speech from playing late.
- Fixed native mix playback and card session ownership and cleanup.
- Made benchmark authentication work with system DNS when optional DNS packages
  are incompatible, and report older integration versions clearly.
- Aligned the integration version and card cache version with the release tag.

## [0.12.19] - 2026-09-19

### Added

- Added a native-talk UI test-tone button for verifying camera speaker output
  without microphone permission.

### Fixed

- Prevented WebSocket acknowledgement latency from making native audio choppy
  by pipelining browser frames and serializing camera writes.
- Accepted native talk-ability XML returned in the Baichuan extension field.

## [0.12.18] - 2026-09-18

### Fixed

- Simplified native talk ability negotiation to always use the verified native
  request path, matching the diagnostic probe and avoiding the generic
  `VideoInput` response on affected firmware.

## [0.12.17] - 2026-09-18

### Fixed

- Fixed native talk subscription cleanup causing unhandled WebSocket promise
  rejections during two-way audio.
- Disabled automatic resubscription for the custom native-talk command and
  improved native WebSocket error reporting.

## [0.12.16] - 2026-09-17

### Fixed

- Fixed native talk startup by separating the open command response from the
  subsequent mix-audio event subscription, preventing frontend reloads caused
  by interleaved WebSocket messages.

## [0.12.15] - 2026-09-17

### Fixed

- Fixed native mix-audio playback handling for Home Assistant's unwrapped
  WebSocket subscription event payloads.

## [0.12.14] - 2026-09-17

### Added

- Added the opt-in `native_talk` path using the camera's native Baichuan
  AudioTalkOpen flow, ADPCM audio, and mix-audio callback playback.
- Added lifecycle handling for cleaned mix PCM playback while muting duplicate
  WebRTC audio during native talk.

## [0.12.9] - 2026-09-17

### Added

- Added inbound and outbound WebRTC audio codec clock-rate and channel-count
  diagnostics to distinguish the browser leg from the camera-facing leg.
- Preserved the unpacked Reolink firmware payloads and audio/backchannel findings
  under `firmware/`.

## [0.12.8] - 2026-09-17

### Changed

- Route microphone audio through the already-active silent WebRTC sender track
  instead of replacing the track at PTT start, reducing sender startup delay.

## [0.12.7] - 2026-09-17

### Changed

- Use UDP for the RTSP/ONVIF audio backchannel to reduce transport head-of-line
  blocking and lower live speech latency.

## [0.12.6] - 2026-09-17

### Fixed

- Kept the WebRTC/RTSP audio backchannel alive with a silent audio track between
  push-to-talk presses so short messages are not delayed in the camera queue.

## [0.12.5] - 2026-09-17

### Changed

- Reduced WebRTC backchannel latency by preferring camera-compatible G.711
  codecs, requesting 10 ms audio packetization, and explicitly enabling the
  RTSP backchannel.
- Added WebRTC transport and codec diagnostics for separating browser/network
  delay from camera-side speaker delay.

## [0.12.4] - 2026-09-17

### Fixed

- Persisted the bundled Lovelace card as a module resource for storage-mode
  dashboards, while retaining the frontend-module fallback for YAML dashboards.
- Migrated the legacy card resource URL and bumped the frontend cache version.

## [0.12.3] - 2026-09-16

### Fixed

- Kept device registry identifiers tied to the persisted config entry.
- Prevented duplicate setup entries for the same host, port, and channel.

## [0.12.0] - 2026-09-10

### Added

- Added validated reconfiguration and reauthentication flows.
- Added Python API/compatibility tests and frontend card tests to CI.

### Fixed

- Made token renewal concurrency-safe and retried snapshots after session expiry.
- Validated camera hosts, including IPv6 URL formatting.
- Prevented stale WebRTC startup operations, buffered early ICE candidates, and
  added bounded reconnection after connection failures.
- Preserved active media across presentation-only card edits and added additional
  safeguards for releasing push-to-talk microphone capture.
- Included the channel in config-entry identity so multiple device channels can
  be configured independently.

### Changed

- Isolated the private go2rtc multi-producer compatibility boundary and removed
  unconditional FFmpeg debug logging.
- Pinned CI actions to immutable revisions and added automated unit-test jobs.
- Renamed the frontend source file to match the public card name.

## [0.11.0] - 2026-09-10

### Added

- Added a `hide_video` camera-card setting for compact audio-only operation.

### Changed

- Replaced the separate camera and audio cards with one `custom:videolink-doorbell`
  card. Existing dashboard configurations must be updated to the new card type.

## [0.10.0] - 2026-09-10

### Added

- Added a `full` video-fit mode that sizes the card to the stream's native aspect
  ratio without cropping, stretching, or letterboxing.

### Changed

- The video-fit editor control is now a dropdown with shorter option labels and
  Scaled selected by default.

## [0.9.0] - 2026-09-10

### Added

- Added a `video_fit` camera-card setting with cropped (`cover`), scaled
  (`contain`), and stretched (`fill`) display modes.

## [0.8.0] - 2026-09-10

### Added

- Added a `hide_controls` camera-card setting that hides both the mute and
  push-to-talk buttons.

## [0.7.1] - 2026-09-09

### Fixed

- Made diagnostic report text selectable and added a copy button with a text
  selection fallback when clipboard access is unavailable.

## [0.7.0] - 2026-09-09

### Added

- Added an opt-in `debug` card setting with live WebRTC connection, RTT, jitter,
  jitter-buffer, codec, packet, microphone acquisition, track attachment, and
  first-outbound-packet diagnostics.

## [0.6.0] - 2026-09-09

### Changed

- The PTT button now shows a loading spinner while the WebRTC stream connects
  and while browser microphone capture is being assigned.
- PTT remains unavailable until the stream is ready and changes to the talking
  state only after its microphone track has been attached.

## [0.5.2] - 2026-09-09

### Changed

- Reverted persistent Lovelace resource creation. The cards are again exposed
  through Home Assistant's extra-module registration when the integration loads.

## [0.5.1] - 2026-09-08

### Fixed

- Persist the bundled cards as a Lovelace module resource so both cards appear
  in the picker after installing or reinstalling the integration.
- Retain automatic extra-module registration as a fallback for YAML dashboards.

## [0.5.0] - 2026-09-08

### Added

- Added the bundled `custom:videolink-doorbell-audio-card` for camera audio and
  push-to-talk without loading or rendering a video stream.

### Changed

- Renamed the integration, domain, component directory, frontend resource, card
  elements, documentation, and repository to **Videolink Doorbell**. Existing
  installations must remove the old integration, install this release, re-add
  their camera, and update dashboard card types.

## [0.4.3] - 2026-09-08

### Added

- Added a `disable_popup` card setting to disable opening Home Assistant's native
  camera dialog when the video is clicked.

## [0.4.2] - 2026-09-08

### Added

- Detect insecure browser contexts, show a persistent HTTPS requirement warning,
  and disable push-to-talk when microphone capture cannot be securely requested.

## [0.4.1] - 2026-09-08

### Changed

- Streams now always start muted. Push-to-talk keeps inbound sound muted during
  transmission, then automatically enables it on release for the response.
- Removed the `start_unmuted` card setting.

## [0.4.0] - 2026-09-08

### Added

- Added visual-editor and YAML settings to hide the card title and request unmuted
  playback on load.
- Clicking the video now opens Home Assistant's native camera more-info dialog.

### Removed

- Removed the card's dedicated fullscreen button.

## [0.3.2] - 2026-09-08

### Changed

- Temporarily mute inbound camera audio while push-to-talk is active to prevent
  feedback, then restore the speaker's previous mute state on release.

## [0.3.1] - 2026-09-08

### Fixed

- Register the complete Videolink RTSP producer so go2rtc can discover and negotiate
  its ONVIF `sendonly` PCMU backchannel track. The previous audio-only media filter
  could omit the camera-speaker backchannel.

## [0.3.0] - 2026-09-08

### Added

- Bundled Videolink Doorbell Camera Lovelace card with native Home Assistant WebRTC
  signaling, hold-to-talk microphone control, speaker mute, and fullscreen.
- Automatic frontend module registration; no separate card repository or dashboard
  resource installation is required.

## [0.2.0] - 2026-09-08

### Added

- Added a secondary RTSP audio producer with go2rtc backchannel support while
  retaining the authenticated web-console FLV stream as the primary video source.

## [0.1.1] - 2026-09-08

### Fixed

- Fixed config-flow loading by defining the integration's channel key locally.
- Replaced RTSP playback with the authenticated FLV endpoint used by the camera's
  original web console.

## [0.1.0] - 2026-09-08

### Added

- Home Assistant UI configuration flow.
- Videolink web-console CGI authentication and automatic token renewal.
- Authenticated JPEG camera snapshots.
- Native main and sub RTSP live streams with audio support.
- Configurable channel, HTTPS port, RTSP port, and TLS verification.
- HACS metadata and automated HACS/Hassfest validation.

[0.12.3]: https://github.com/rsre/VideolinkDoorbell/compare/v0.12.0...v0.12.3
[0.12.4]: https://github.com/rsre/VideolinkDoorbell/compare/v0.12.3...v0.12.4
[0.12.0]: https://github.com/rsre/VideolinkDoorbell/compare/v0.11.0...v0.12.0
[0.11.0]: https://github.com/rsre/VideolinkDoorbell/compare/v0.10.0...v0.11.0
[0.10.0]: https://github.com/rsre/VideolinkDoorbell/compare/v0.9.0...v0.10.0
[0.9.0]: https://github.com/rsre/VideolinkDoorbell/compare/v0.8.0...v0.9.0
[0.8.0]: https://github.com/rsre/VideolinkDoorbell/compare/v0.7.1...v0.8.0
[0.7.1]: https://github.com/rsre/VideolinkDoorbell/compare/v0.7.0...v0.7.1
[0.7.0]: https://github.com/rsre/VideolinkDoorbell/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/rsre/VideolinkDoorbell/compare/v0.5.2...v0.6.0
[0.5.2]: https://github.com/rsre/VideolinkDoorbell/compare/v0.5.1...v0.5.2
[0.5.1]: https://github.com/rsre/VideolinkDoorbell/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/rsre/VideolinkDoorbell/compare/v0.4.3...v0.5.0
[0.4.3]: https://github.com/rsre/VideolinkDoorbell/compare/v0.4.2...v0.4.3
[0.4.2]: https://github.com/rsre/VideolinkDoorbell/compare/v0.4.1...v0.4.2
[0.4.1]: https://github.com/rsre/VideolinkDoorbell/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/rsre/VideolinkDoorbell/compare/v0.3.2...v0.4.0
[0.3.2]: https://github.com/rsre/VideolinkDoorbell/compare/v0.3.1...v0.3.2
[0.3.1]: https://github.com/rsre/VideolinkDoorbell/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/rsre/VideolinkDoorbell/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/rsre/VideolinkDoorbell/compare/v0.1.1...v0.2.0
[0.1.1]: https://github.com/rsre/VideolinkDoorbell/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/rsre/VideolinkDoorbell/releases/tag/v0.1.0

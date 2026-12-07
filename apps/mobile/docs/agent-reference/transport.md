# Mobile transport and restore

The device list discovers desktops over mDNS through the local `modules/lan-browser`
Expo module (`_superone._tcp`, matched to a pairing by the `roomId` TXT key) and probes
reachability without a raw socket: the relay's `/status` room endpoint for the cloud
route, and an HTTP GET against the desktop LAN server — which answers `426 Upgrade
Required` — for the local one. The native module is optional at import; a dev client
built before it existed degrades to relay-only discovery. Both the probe and the
LAN socket are plain `http://` / `ws://`, so the release Android build needs
`android:usesCleartextTraffic="true"` on the *main* manifest — Expo only writes it into
the debug variants, which is why LAN worked in the dev client and silently fell back to
relay in the `internal` APK. `expo-build-properties` in `app.json` owns that flag; iOS
already allows it through ATS `NSAllowsLocalNetworking`.
**The desktop's LAN port is ephemeral** (`port: 0`), so the address stored at pairing
time is dead after the next desktop launch and mDNS is the only way to the live one —
and neither platform re-resolves a Bonjour name it has already reported: Android's
`DiscoveryListener` fires `onServiceFound` once and a one-shot `resolveService` answers
from the system's mDNS cache (which can still hold the old SRV), `NWBrowser` on iOS
never revisits a result whose TXT is unchanged. So the Android module keeps a
`ServiceInfoCallback` per service (API 34+, `onServiceUpdated` carries the new port),
a `reset` refresh (mount, foreground, pull-to-refresh) **restarts** the browse rather
than reusing it, and `LanServiceCache` keeps *every* address a room is advertised at —
after an unclean desktop restart the dead port sits beside the live one (often under
`name (2)`) until its record expires — and discovery probes all of them. Terminal
input uses controlled native RPCs and output uses topic streams; neither uses
application-envelope ACKs. The separate terminal
document embeds xterm.js, prefers the patched WebGL renderer, falls back to canvas,
and reports input and bounded resize messages to RN.

## QR selection

`screens/qr-scanner.tsx` collects QR detections and supports choosing an image
from the photo library as a fallback. A lone camera code submits once no other
code has appeared for `QR_AUTO_SELECT_MS`; a lone photo code submits immediately.
With several codes, numbered targets appear and the user taps one; when the scene
drops back to one code, the window restarts. The scanner does not filter
payloads by business purpose; its caller owns parsing and routing. Targets stay
alive for `QR_CANDIDATE_TTL_MS`, twice the settle window, so one Android detection
can still commit when the next frame is slow; they then clear on resize, camera
failure or app backgrounding. Because a resize clears targets, nothing beside the
preview may change size with the scanner state; the hint keeps a fixed two-line
height, and camera controls (photo library, 1×/2× zoom, flashlight) float inside
the preview. No QR payload appears in labels or logs.

On Android, the local `modules/qr-scanner` (`SuperOneQrScanner`) Expo module runs
OpenCV's `wechat_qrcode` CNN detector and super-resolution engine (`WeChatQRCode`
2.6.0) on a dedicated background executor over CameraX (`PreviewView` in
`COMPATIBLE` mode with `Preview` + `ImageAnalysis` only, capped at 1080p, upright
`toBitmap()` conversion, tap-to-focus, pinch/double-tap zoom, and periodic center
AF/AE metering). Both Android (`WeChatQRCode`) and iOS (`Vision`) implement
`scanImageAsync` for gallery QR decoding; iOS and older un-rebuilt dev clients
fall back to `expo-camera`. Android geometry tests run with
`./gradlew :superone-qr-scanner:testDebugUnitTest` from `apps/mobile/android`.

## Relay transport invariants

- `RelayClient` owns exactly one active socket. Connecting through LAN replaces relay,
  and connecting through relay replaces LAN.
- A stored mesh credential and experimental value `'1'` make that handshake
  version 2 ([relay-crypto.md](../../../../docs/architecture/relay-crypto.md#mesh-channel)).
  `startPhoneMeshJoin` calls `persistPhoneMeshJoin` only after the pairing room
  returns this phone's signed entry. Absent, or any other stored value, the
  handshake stays version 1. There is no native phone X25519 or Ed25519 backend.
- With a mesh credential, the active client's `routeRpc` hook
  (`createPhoneDirectCalls`, wired in `mobile-app.tsx`) may send a read for an
  environment behind the desktop to that member itself, over a second client
  opened by `dialPhoneMeshMember`. That client carries reads only, restores
  nothing and is not redialed; the hook falls back to the active client. Rules:
  [remote-node-service.md](../../../../docs/architecture/remote-node-service.md)
  (Which way a call goes).
- Every socket runs the channel handshake with this phone's own pairing credential
  ([relay-crypto.md](../../../../docs/architecture/relay-crypto.md#phone-link));
  requests wait for it, and a relay phone repeats it on each `peer_connected`.
  `kicked` (removed device, or a pairing from before per-device keys) clears the
  saved pairing's `keyId`, so the device row reads Re-pair Required and only a new
  QR pairing reconnects it.
- Open/reconnect starts event buffering before restore. Session restore then runs
  atomic `session.load` → control acquisition → topic subscription from the
  snapshot cursor → release. A native recovery signal triggers that same path.
- Transport loss retries with bounded backoff until it succeeds or a manual connection
  retires the previous connection. Manual disconnect, device replacement and unmount
  clear the client/controller references and connection snapshot before closing the
  transport. A retired controller cannot be restarted by a stale foreground callback;
  foreground recovery requires an owned client. Cancellation also fences pending route
  discovery, peer probes and restore entry so late results cannot revive an old connection.
  Every redial asks discovery for the route first
  (`DeviceDiscovery.resolveLan` re-probes the LAN candidates, ignoring earlier
  verdicts) and dials the relay when none answers — never the address of the first
  dial, which goes stale while the phone is backgrounded and would retry forever.
  A restore the host *answers* with an error (`RestoreRejectedError`: session gone,
  locked, denied) settles the connection and returns to the workspace instead of
  redialling. The loop logs `[reconnect]` lines (route, state, retry reason), and
  list sync logs `[sidebar]` lines, in release builds too. Both are also held in
  `diagnostic-log.ts` (1,000 lines, kept across disconnects) and uploaded with
  `client.appendMobileLog` while connected and on backgrounding; the desktop writes them
  to `mobile.log` beside `main.log` (`dev-mobile.log` in dev), stamped with the
  phone's clock. Fields are transport and sync facts only.
  A reopened socket is still `reconnecting`: publish `connected` and
  the new epoch only after rehydrate releases the buffer. **An open relay socket says
  nothing about the desktop** — the relay accepts a lone mobile as a mailbox — so a
  reopened *relay* socket asks `/status` before restoring; a desktop that is away parks
  the connection as `offline` (socket held, loop stopped, device row shows discovery's
  verdict) and the desktop's next `handshake` runs the restore. `peer_disconnected` is
  the same `offline`. A `peer_connected` with no `peer_disconnected` before it is a
  desktop that redialled before the relay saw its old socket close; it dropped every
  event meanwhile, so it is `reconnecting` until its handshake restores. That
  handshake restart is internal. A read still waiting for a channel follows the
  new one. A request already on the wire is cancelled so restore can run again on
  the new channel, and the phone does not show `channel restarted` as an error.
  A
  handshake-driven restore completes only on the channel it started on: a handshake
  that lands mid-restore runs it again, and a failed one retries with the same
  bounded backoff until the desktop leaves or the socket drops, since nothing else
  is guaranteed to arrive on the open socket. Without the probe every restore retry burned a request timeout
  and painted `Reconnecting…` for a desktop that was simply off. LAN never probes: there
  the desktop *is* the socket peer. Re-send the current connection
  snapshot whenever the Chat WebView reports `ready` after a renderer reload.
- Opening and creating sessions share the client's single event buffer, so only one
  restore runs at a time. A newer switch aborts the in-flight restore. That restore
  still releases the buffer, and the newer switch starts only after the release.
  The cancelled switch does not surface a status error or clear the session the
  newer switch is opening. Validate new-session worktree input before disposing
  the current session grant and stream; on a transition failure that is not a
  cancellation, dispose the incomplete runtime and reopen the workspace drawer
  instead of leaving a stale chat detail active.
- Released buffers assign the runtime epoch. Live batches from older epochs are
  dropped, and a cancelled restore must not commit over the newer one.
- Script-fatal errors and native iOS/Android WebView process exits reload and
  hydrate the chat document, bounded to two reloads per 10-second window.
- Transcript paints use `TranscriptDelivery`: one unacknowledged projection plus
  one coalesced latest snapshot. The document emits `transcriptApplied`; a missing
  receipt retries the same projection after 1s, including the final idle paint.
  Only acknowledged paints can be followed by a diff. Hydrates supersede pending
  work; the document acknowledges duplicates without reapplying them. Keep native
  permission state updates outside this document queue.
- Envelopes are never ACKed. The secure channel orders and deduplicates sealed
  frames (a replayed or reordered frame fails to open), so the client ignores the
  envelope `seq` the relay still stamps for older phones. Frames from an earlier
  connection are unreadable and never replayed; every new connection restores.
- The desktop LAN server keeps one socket per device, like the relay: a completed
  channel handshake closes the device's older sockets, and only the last socket closing reports the
  device offline. LAN has no heartbeat, so a suspended phone's socket otherwise
  outlives its redial and unsubscribes the new connection when it finally closes.
- Development builds log only decrypted `AgentEvent.type` values, never event payloads
  or pairing secrets.
- Host replies are bound to the relay socket and send generation the request arrived
  on (`apps/desktop/src/main/remote/remote-control-service.ts`); a reply that finishes
  encoding after a reconnect is dropped, never sent on the new socket.
- Never carry audio frames on the relay chat-event path: each inbound message re-arms
  a Durable Object alarm and wakes it (`apps/relay/src/relay-session.ts`). Audio
  needs its own channel.

Envelope framing, compression and host event coalescing are described in
[mobile-remote-control.md](../../../../docs/architecture/mobile-remote-control.md).
Measure payload changes with `bun apps/desktop/scripts/benchmark-mobile-payload.ts`
(synthetic fixtures, no network).

## Phone-side caches

Session Markdown links use a preparation route with its own event buffer, so
target restore does not pause source traffic. A verified paired desktop is
prepared through current discovery; a CLI environment is reached through the
paired desktop's authenticated gateway. Connection hooks are adopted only at
commit. Failed candidates unsubscribe themselves without retiring the source.
Routed events and removal notifications include the execution environment, and
same-ID traffic from another host is ignored. Composer and transcript keys also
include the routed environment within a pairing. See
[session-links.md](../../../../docs/features/session-links.md) for the contract,
supported existing-session operations and device-level verification boundary.

- Derived caches are keyed by pairing and wiped on Forget: `workspace-cache.v1.<pairing>`
  in MMKV (`persisted-workspace.ts`) and the per-pairing disk pool behind
  `file-preview-cache-store.ts`, which also holds transcripts. Formats are versioned;
  a missing, corrupt or obsolete entry is a cache miss, never an error. Pairings and
  draft outboxes live under other keys.
- A persisted transcript drops the unfinished tail (`dropIncompleteTail`), keeps a
  contiguous newest suffix (≤200 messages / 8 MiB) and recomputes `cursor` /
  `hasMore` for the oldest retained message (`transcript-cache-policy.ts`). Reusing
  the pre-trim cursor would skip the trimmed messages.


## Foreground Codex voice

`src/voice/use-mobile-voice.ts` owns one app-lifetime `MobileVoiceService`, not a
ChatRuntime or navigation screen. Its raw `onArrived` consumer receives directed
signaling even while a chat restore buffers transcript traffic. `relay-voice-control`
uses the paired desktop's authenticated control transport; native media connects
from the phone to the upstream WebRTC endpoint. No audio frames ride relay events.
A call retains its session lease independently of the chat topic and navigation.
The host renews only the admitted grant; takeover/revocation ends the call.
Disconnect keeps that grant for the eight-second recovery grace, then tears down
the call and releases it. Raw signals bypass the transcript restore buffer.

Only real AppState `background` stops capture. Permission sheets can produce
`inactive` on iOS and must not cancel microphone authorization. Capture resolving
after cancellation stops every track and releases the native MediaStream. Ready
requires connected native media with a live remote audio track and host acceptance;
SDP application and `realtime_started` do not mark the call ready. Media/control
loss has an eight-second recovery bound; a changed host epoch ends the call.
See [mobile voice](../../../../docs/features/mobile-codex-realtime-voice.md).
## Desktop compatibility

The authenticated phone-link handshake reports the app version, protocol and
canonical environment id. Before an RPC, `PhoneProtocol` requires desktop
0.73.0-alpha.1 or later and generation 3. Unknown or unsupported hosts produce
the native desktop-upgrade sheet; the pairing remains saved. A newer native
handshake never continues a legacy restore or reuses its compression history.
Production sheet states (required, busy and retry with a long device name) are
also in the native preview's Update gallery; light/dark and English/Chinese
use the production component.

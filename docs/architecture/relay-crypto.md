# Relay crypto

End-to-end encryption between a paired desktop host and the phone. The relay
only sees ciphertext. Every phone holds its own channel secret; phone frames use
the [encrypted channel](#node-encrypted-channel) below, the same construction
the node link uses ([phone link](#phone-link)). The static-key primitives live in
`apps/desktop/src/main/remote/remote-control-crypto.ts` (WebCrypto) and
`packages/relay-client/src/crypto.ts`; both must produce and accept the same
bytes, which the golden vectors pin.

## Static-key primitives

- `deriveKeys`: HKDF-SHA-256, empty salt, info `channel-key` / `aes-key`, 256-bit output.
- AES-256-GCM with a 12-byte random IV: `base64(IV || ciphertext || tag)`. Only
  the pairing exchange uses this, under the QR's temporary key.
- Room id: first 32 hex characters of SHA-256(channel key). The host room is
  derived from the host root (`RemoteDeviceConfig.masterSecret`).
- Relay file requests: HMAC-SHA-256 over `${role}:${timestamp}` with the host
  room's channel key; the relay checks it and the `files/<room>/` key prefix.
- Push requests (`/push/send`) are signed the same way, desktop role only. They
  carry the phone's Expo push token, which the phone gave the desktop over its
  encrypted channel, and a title and body the relay, Expo and Apple or Google
  read in clear: the desktop puts only the bot's name and a fixed line there
  (docs/features/bots.md §Reaching the user). The relay adds `EXPO_ACCESS_TOKEN`
  and forwards; it stores no token.
- Files: chunked envelope, format `0x02`, sealed under `deriveKeys(phone secret)`
  of the phone that sends or receives it; each chunk's AAD is
  `${channelKeyHex}:${r2Key}:${index}` with that phone's channel key.
- Files staged for a phone are named from that phone's channel key, the
  conversation, the path and the file's size and mtime, so one file version
  occupies one object per phone and conversation. `/files/upload-url` answers
  `exists` while that object is younger than `FILE_STAGING_MAX_AGE_HOURS`, the
  bucket's lifecycle expiry, and the desktop then skips the upload.

## Pairing

The desktop shows a QR with a one-time channel id and a 32-byte temporary key.
The phone sends `pair_request { code, mobileDeviceId, deviceName }` sealed under
the temporary key through the relay's pairing room; after the user confirms the
code, the desktop answers `pair_response` under the same key with
`{ credential: { keyId, secretHex }, roomId, hostName, relayUrl }`. The key id is
16 fresh random bytes (hex); the secret is the issued channel secret below,
derived from the root, so the desktop stores only the key id
(`paired_devices.channel_key_id`). The root never leaves the desktop. Removing a
device deletes its key id, so its secret no longer resolves; re-pairing issues a
new key id.

Pairings made before per-device secrets carried the root itself. The desktop
rotates such a root once (`RemoteDeviceConfig.channelScheme`), and lists rows
without a key id as needing re-pair; the phone marks saved pairings without
`keyId`/`roomId` the same way. A phone receiving a `pair_response` with a bare
`masterSecret` reports that the desktop must be updated.

Desktop pairing through a phone uses the same room and temporary-key sealing
with its own frames; see
[remote-node-service.md §11.5](remote-node-service.md#115-desktop-pairing-through-a-phone).
The six-digit codes come from a CSPRNG (`generatePairCode`).

## Crypto backends

`packages/relay-client/src/crypto-backend.ts` isolates AES-GCM and base64. The
default is `@noble/ciphers` (pure JS, used by tests and Node). Pure-JS AES-GCM is
too slow on Hermes for attachments, so the phone installs an OpenSSL-backed
implementation from `react-native-quick-crypto` at startup
(`apps/mobile/src/native-crypto.ts`). A backend changes speed, never bytes.

## Host application framing

After AES-GCM opening, a host application frame is `flag:u8`, the original JSON
byte length as `u32be`, then raw JSON or raw DEFLATE
(`packages/shared/src/remote-payload.ts`). The five-byte header is
inside the authenticated plaintext. JSON is capped at 32 MiB, and ciphertext or
chunk assembly at the matching base64 bound. Unknown flags, corrupt data, size
mismatches and oversize frames are rejected. LAN and relay use this one contract;
after the protocol-generation handshake the wire framing adds its dictionary,
history and fragment flags
([remote-node-service.md](remote-node-service.md#wire-framing)). The host
compresses with Node zlib (`packages/runtime/src/server/wire-compression.ts`),
the phone with `fflate` (`packages/relay-client/src/phone-protocol.ts`).
Compression sits inside
the encrypted payload, so relay envelopes and control messages are unaffected.

When and how the host decides to compress, and the rest of the phone ↔ host
protocol, are in [mobile-remote-control.md](mobile-remote-control.md).

## Node encrypted channel

Node traffic between desktops, and phone traffic to its host, uses a
per-connection channel keyed by a pairing secret that is exchanged out of band
and never sent over the network. Implementation:
`packages/relay-client/src/secure-channel.ts` (noble, so it also runs on
Hermes); the Node `ws` client half is
`packages/runtime/src/server/secure-channel-client.ts`. Where node servers use
it is described in [remote-node-service.md §11.3](remote-node-service.md).

- Keys: `deriveKeys(secret)` from above gives the HMAC key (`channel-key`) and the
  base key (`aes-key`). A node derives each pairing's secret as
  HMAC-SHA-256(root, `superone-channel/v1|secret|${keyId}`).
- Handshake, JSON text frames with `v: 1`:
  1. client → `channel_hello { keyId, nonce }` (32 random bytes, hex)
  2. node → `channel_challenge { nonce, proof }`
  3. client → `channel_proof { proof }`

  Each proof is HMAC-SHA-256(HMAC key,
  `superone-channel/v1|${role}|${keyId}|${clientNonce}|${serverNonce}`) with role
  `server` or `client`, compared in constant time. The client checks the node's
  proof before it reveals its own. A wrong secret or an unknown key id fails the
  same way.
- Direction keys: HKDF-SHA-256(base key, salt `clientNonce || serverNonce`, info
  `superone-channel/v1|c2s` or `|s2c`, 32 bytes). They are fresh per connection,
  so a frame captured on one connection fails authentication on any other.
- Frames, binary: `IV(12) || AES-256-GCM(seq:u64be || JSON)` with AAD
  `superone-channel/v1`. Each direction numbers its frames from 1, and the
  receiver rejects any sequence number that is not higher than the last one it
  accepted (replay, reorder). The node's first frame is `channel_ready`.

Frame bodies are bytes (`sealChannelBytes`). The node channel's bodies are JSON
until the generation handshake and wire frames after it
([remote-node-service.md](remote-node-service.md#wire-framing)).

## Mesh channel

A member that has joined a mesh speaks version 2
(`packages/relay-client/src/mesh-channel.ts`) instead of the pairing HMAC.
The label is `superone-channel/v2`. The phone keeps `@noble/curves` and
`@noble/ciphers`. A desktop or CLI node installs `node:crypto` through
`setCryptoBackend`. There is no native phone X25519 or Ed25519 backend.

The experimental mesh setting stays off until a host turns it on. A phone
sends this handshake only when that stored value is `'1'` and a version-2
credential is present. Otherwise it stays on version 1.

- Hello, JSON text, no `type` field: `{ v: 2, meshId, to, nonce, eph, rosterHead? }`.
  `nonce` and `eph` are hex. `rosterHead` is this member's roster hash, omitted
  when it has no roster yet.
- Challenge: `{ v: 2, nonce, eph, sealed }`. The sealed body is the server's
  Ed25519 signature over the server domain of the transcript.
- Proof: `{ v: 2, sealed }`, the client's signature and its roster chain. The
  proof has no `meshId`. A host that restarts a slot on every `v: 2` frame
  would discard the proof; it restarts only on a hello.
- `channel_ready` is the first sealed frame. `status` is `ok`, `suspended`,
  `paused`, `removed`, or `unknown_member`. `suspended` and `paused` keep the
  socket. `removed` closes it only when the signed removal verifies. A removal
  the member cannot verify is not terminal. `unknown_member` keeps the socket.

The transcript hashes `meshId`, `to`, both nonces and both ephemeral public
keys. Direction keys are HKDF-SHA-256 of the X25519 shared secret under
`superone-channel/v2`. An all-zero peer public key fails before a channel
exists. Each direction still numbers frames from 1.

Rosters move only toward an accepted peer, and only when the hashes differ.
The server puts its roster on `channel_ready` when `status` is `ok` and the
client's `rosterHead` is missing or different. The node client then sends one
sealed `{ type: 'mesh_roster', roster, rosterHead }` the other way. The phone
link does not send that extra frame: the roster for the accepted peer is
already inside `channel_ready`, and a frame between it and the link handshake
desynchronizes the phone channel. The sealed proof bytes do not include
`rosterHead`.

On the phone link the ready frame is hex in `{ type: 'channel', data }`. The
next frame is the base64 link `handshake`. The desktop admits a version-2
hello only while its mesh acceptor is enabled.

## Phone link

`packages/relay-client/src/phone-link.ts` (phone, `RelayClient`) and
`apps/desktop/src/main/remote/phone-link-host.ts` (host, LAN server and relay
connection) run the channel above over JSON text envelopes:

- Handshake: `{ type: 'channel', msg }` carries hello, challenge and proof. A
  challenge echoes the hello's nonce in `hello`, so the phone ignores one for an
  older hello. The host resolves the key id to the paired device; over the relay
  that device must also own the relay slot the hello came from. An unknown or
  revoked key id is answered with `kicked`. The host resolves the key id again
  when the proof arrives and before running each command, so a device removed
  mid-handshake, or while its channel is open, is refused; removing a device
  also closes its pending handshakes and channels. After the proof the host sends
  `{ type: 'channel', data }`, a sealed `handshake` frame (host name, LAN
  addresses, and `host { appVersion, protocol, environmentId }`: its release,
  protocol generation and canonical environment id, as authentic as the
  pairing); only then does the phone send requests.
- Protocol transport containers keep their envelopes, and `data` is one sealed
  channel frame, base64. The sealed
  body is `headerLen:u16be || header JSON || payload`; the header names the kind
  (and request id), so a relabelled frame fails. Application traffic uses the native
  protocol frame described below in both directions. The header is capped at
  1 KiB (`REMOTE_LINK_HEADER_MAX_BYTES`).
- Protocol frames: a sealed `rpc` header carries one node-protocol frame
  (JSON before the generation handshake, wire frames after it, as on the node
  channel). The phone sends them in `command` envelopes; the host answers in
  `terminal` envelopes addressed to that phone, which the relay forwards
  as-is. Each link (LAN socket, relay slot) is one protocol connection, opened
  on its first `rpc` frame and closed with the link
  (`apps/desktop/src/main/node-host/phone-endpoint.ts`).
- Channels are per connection. A LAN socket handshakes once; a relay phone
  handshakes when its socket opens and again whenever the relay announces the
  desktop (`peer_connected`). The host seals each event once per phone channel
  and addresses relay copies to that phone alone; responses are bound to the
  channel their command arrived on. Replayed, reordered or tampered frames fail:
  a LAN socket is closed, a relay command is dropped.
- The channel's sequence numbers are the only ordering and deduplication: the
  phone ignores the envelope `seq` and sends no ACK. Frames sealed for an
  earlier connection cannot be opened, so nothing is replayed; the phone
  restores the session on each new connection (see
  [mobile-remote-control.md](mobile-remote-control.md)).
- The relay (`apps/relay/src/relay-session.ts`) forwards and keeps nothing. For
  phones built before the channel only, it still stamps each `event` with a
  `seq` contiguous per phone socket and answers `replay` with `reset`; remove
  both once those phones are gone.
- Cleartext control frames remain: `kicked`, `desktop_shutdown`,
  `peer_connected` / `peer_disconnected`. Anyone who knows the room id
  (any paired phone, including a removed one) can still send them or occupy a
  relay slot: the relay does not authenticate room members. They cannot read or
  forge frames.

The desktop installs a `node:crypto` AES-GCM backend for the shared code and
loads it lazily, outside the startup chunk.

## Node channel over the relay

`packages/runtime/src/server/relay-node-link.ts` carries the node encrypted
channel through the same relay, in the phone link's `channel` envelope:

- Room: `desktop` is the node; the room id is the first 32 hex characters of
  HMAC-SHA-256(channel root, `superone-channel/v1|relay-room`). Every client
  connection opens its own `mobile` slot `node-<uuid>`, so one connection's
  frames never mix with another's.
- Frames: a handshake text frame travels as `{ type: 'channel', msg }`; a sealed
  binary channel frame as base64 `data`, split into parts of at most
  `REMOTE_RESPONSE_CHUNK_CHARS` with `more: true` on all but the last. Frame
  bytes are unchanged; the assembled frame is capped at the node's 12 MiB
  WebSocket limit.
- Closing: the node ends a slot with `{ type: 'kicked', code, reason }`; a client
  slot also closes on `peer_connected`, `peer_disconnected` and
  `desktop_shutdown`, since the node's channel for it is gone.
- The relay sees the room id, slot ids, the key id in the hello and frame sizes.
  Room membership is not authenticated (see the phone link above).

## Golden vectors

- [`relay-crypto-vectors.json`](../../packages/relay-client/src/fixtures/relay-crypto-vectors.json):
  pairing derivation, payload and chunked-file ciphertexts. Checked by
  `apps/desktop/src/main/remote/remote-control-crypto.golden.test.ts` and
  `packages/relay-client/src/crypto.test.ts`.
- [`host-payload-v1.json`](../../packages/relay-client/src/fixtures/host-payload-v1.json):
  raw and deflated host application frames (sealed under a fixed static key for
  the fixture). No test reads it since `host-payload.test.ts` was removed.
- [`secure-channel-vectors.json`](../../packages/relay-client/src/fixtures/secure-channel-vectors.json):
  issued secret derivation, handshake proofs, direction keys, a sealed JSON frame
  and a sealed phone link frame with fixed nonces and IVs. Checked, including
  against `node:crypto`, by `secure-channel.test.ts` and `phone-link.test.ts`.
  The `v2` object is the mesh channel: transcript, direction keys, the sealed
  proof and a `channel_ready` frame. `mesh-channel.test.ts` checks those bytes,
  including the proof, with the noble backend and with `node:crypto`.

The master secret is the test fixture `'0123456789abcdef'.repeat(8)`. Ciphertexts
contain random IVs, so regenerating changes every value: recapture only when an
algorithm parameter changes, and then update both implementations together.

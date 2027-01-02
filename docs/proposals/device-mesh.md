# Device mesh and capability sharing

Status: draft · Updated: 2027-01-01
Plan: [device-mesh.md](../plans/device-mesh.md)

Two kinds of mesh share this design. A **personal** mesh (§5.3) is what the
product creates: devices with roles and no grants to manage. A **managed**
mesh has an owner, admins and a grant for each capability; its code is kept
for shared use in a company, and no new one can be created for now. Where a
section does not name the kind, §5.3 wins for a personal mesh.

Scope: every SuperOne device a person owns joins a mesh. Each device declares
the capabilities it offers and which mesh members may use each one. A phone or a
desktop then controls every device that admits it, and an agent session on one
device can use a browser, a simulator, a model or a terminal that another device
offers. Covers identity, the encrypted channel, routing, the capability model,
authorization, the agent-facing contract, session files and the UI.

Related: [remote-node-service.md](../architecture/remote-node-service.md),
[mobile-remote-control.md](../architecture/mobile-remote-control.md),
[relay-crypto.md](../architecture/relay-crypto.md),
[session-sync-zone.md](../architecture/session-sync-zone.md),
[ai-gateway.md](ai-gateway.md), [multi-host-sidebar.md](multi-host-sidebar.md).

## 1. Model

```mermaid
flowchart LR
  P[Phone<br/>consumes] --- M((Mesh<br/>identity · routes · grants))
  D[Desktop<br/>consumes + provides] --- M
  N[CLI node<br/>provides] --- M
  G[GPU server<br/>provides] --- M
```

- **Member.** One device with one key pair and one membership entry.
  "Controller" and "executor" are roles a member plays, not device types: a
  desktop plays both, a phone mostly consumes, a CLI node mostly provides.
- **Capability.** A typed service a member offers: hosting agent sessions, a
  file system, a terminal, a browser, an iOS simulator, speech transcription.
  The capability is the unit of advertisement, authorization and UI.
- **Consumer.** Either a person through a UI (remote control, dictation) or an
  agent through a tool call. Both go through the same grant check.
- **Grant.** A provider-local record: member X may use capability Y here.
  Static configuration, no runtime prompt.
- **Effective capabilities.** What a member can use is what it offers itself
  plus what other members grant it, and it may grant both on to a member it
  trusts. Node B opens Codex sessions to desktop A. A then has its own
  capabilities and B's Codex. A phone that A grants everything controls Codex
  sessions on B through A, without B knowing the phone. Chains may be longer:
  if B also holds a capability of node D and passes it to A, the phone uses it
  by the chain through A and B. Each member on the way decides what it passes
  on.

## 2. Today (verified 2026-11-14)

| Piece | State |
|---|---|
| Protocol | Phone, controller desktop and CLI node share generation-3 RPC, topic streams and control leases. |
| Phone reach | A phone connects only to a paired desktop. `createPhoneRpcRouter` forwards to nodes that desktop controls, with the desktop as lease delegate (`apps/desktop/src/main/node-host/routed-phone-rpc.ts`). No multi-environment view on the phone. |
| Keys | A node, and a desktop's node host, has one Ed25519 instance key (`packages/runtime/src/server/identity.ts`); it signs access tokens and its fingerprint is what clients pin. A controller desktop generates a separate device key for each pairing (`node-connection-manager.ts`). The phone has no asymmetric key. |
| Channel | Keyed by a pairing secret exchanged out of band; both sides prove it with HMACs over fresh nonces (`packages/relay-client/src/secure-channel.ts`). Revoking a client session does not revoke its channel secret. |
| Capabilities | `EnvironmentCapabilities.methods` (RPC methods), `harnessIds`, three flags, `machine`. Resources such as a browser or a simulator are not described. |
| Authorization | Ten `AUTH_SCOPES`; every pairing is issued all of them. One method can need different scopes by topic kind (`topic.subscribe`) or payload (`mcpApps.request`). |
| Control and tools | `session.acquireControl` re-addresses the session's Host Actions to the client that took control (`rpc-dispatch.ts`). The phone runs no Host Action consumer; it is safe today only because the desktop holds the lease on its behalf. |
| Cross-device tools | A Host Action is addressed to the session's controller client session (`host_actions.controller_client_session_id`), which polls, claims and answers. For a node session this runs browser, Computer Use, device, media, speech, mini-app and built-in tools on the controlling desktop. |
| Session files | `artifact.*` admits only that controller, and `put` / `delete` also need the session lease (`packages/runtime/src/server/rpc-artifacts.ts`). The provider half (delivery record, eager push, worker) lives in the desktop. |
| Serving a phone | The node server serves every client with the `desktop` surface (`node-server.ts`). Phone projection is applied by the routing desktop. A desktop's node listener runs only while it has a controller. Seen state and phone logs are methods of the paired desktop (`client.*` in `apps/desktop/src/main/remote/phone-methods.ts`). Phone push is not built; the notification channel reserves it for the relay. |
| Relay rooms | A node's room id is an HMAC of its channel root, known only to paired devices. A new `desktop` socket replaces the current one without authentication (`apps/relay/src/relay-session.ts`). |
| Agent addressing | Archive, layout and collaboration tools take `environmentId` for the environment their target lives in; omitted means the calling session's host. Capability tools take none. |

Three descriptions of "what this device can do" exist side by side: the RPC
method list, the Host Action tool groups and the auth scopes.

## 3. Goals

- A new device joins once and is known to every member.
- Each provider decides, per member and per capability, what is allowed.
- A phone controls many devices at once, each over the shortest route its
  grants allow (§9).
- An agent names the device a capability call targets.
- A new capability is added by registering it, not by building a new channel.
- Provider credentials never leave the provider.

## 4. Non-goals

- Sharing with other people's devices. The grant model allows it later.
- Automatic placement or load balancing across members.
- High availability or failover of a session between members.
- Mounting a remote file system. File access stays an RPC capability.
- Screen, camera and microphone streaming in the first phases.
- Third-party node implementations.
- Isolating one capability from another inside a member where the capability
  itself runs code there (§8).

## 5. Identity and membership

- **Mesh key.** Every member has one Ed25519 key, used only for signing, that
  identifies it on the channel. For a desktop or a CLI node it is the instance
  key it already has. The phone gains one in its secure store. The per-pairing
  device keys of today's controller desktops are pairing credentials, not mesh
  keys.
- **Roster key.** An owner or admin signs roster records with a second key,
  named in its entry. The instance key is a plain file that any process of
  that user can read, a local agent session included, so it must not carry the
  power to admit and remove devices. The roster key lives in the OS keychain
  (desktop safeStorage, the phone's secure store) and each use is confirmed on
  that device. A CLI node has no keychain; it can be an admin only with its
  roster key in a file, and `superone mesh` says so. A desktop or phone
  offers a public roster key in its join request and keeps the private half
  in its keychain, so the owner can later make it an admin without another
  admission; the owner is offered Make Admin only for a member that did.
- **One active managed mesh per device.** A device serves and dials members
  of one managed mesh at a time, next to any number of personal ones (§5.3).
  Joining another managed mesh keeps the previous one as a profile
  (§5.1), so the device can return to it without a code. A device can take
  the members it manages along when it joins or leaves (§5.2).
- **Membership entry.** `{ typ, meshId, key, rosterKey?, environmentId, name,
  kind, admin, routes?, epoch, issuer, issuedAt }`, signed by its issuer.
  Signatures cover a typed domain prefix (`superone-mesh/v1|entry|…`), so a
  mesh signature can never be read as an access token or a connection proof,
  and the reverse. An `environmentId` that a valid entry with another key
  already uses is refused.
- **Owner.** The device that creates the mesh is its owner, and `meshId` is its
  key fingerprint. Only the owner issues admin entries and removes admins. An
  admin admits and removes ordinary members. The owner can hand ownership to
  another member with a signed handover. Handovers are numbered and carry
  `keep` like an admin removal. The old key can sign twice, so for one number
  a member accepts the first handover it sees, and on seeing a second it stops
  accepting roster changes and tells the person. An owner device lost without
  a handover cannot be replaced: the mesh is created again. A stolen owner
  device has no remedy inside the mesh either: the person deletes its grants
  on each provider and creates the mesh again. A recovery key would change
  both (§16). The UI says so when the mesh is created and offers the handover
  on the owner's device page.
- **Admins hold access by default.** The owner and every admin hold `access`
  on every member without a written grant: each provider reads the role from
  the roster. Removing an admin ends it on each member the removal reaches.
  The device itself still has the last word (§8): it can block an admin's
  `access` or any capability, and no admin can lift that.
- **Roster.** The set of signed entries and removals. A removal names a key
  and an epoch and beats the entry with that epoch. Readmitting the device
  issues the next epoch, so a mistaken removal does not force the device to
  reset its identity. No global ordering is needed, and two admins may write
  concurrently.
- **Removing an admin.** The owner's removal carries `keep`, the entries and
  removals that admin signed which stay valid. Everything else it signed,
  before or after, is void. A lost admin phone does not evict the devices it
  admitted, and a stolen one can neither admit nor remove anybody. By default
  `keep` holds everything the admin signed that the owner's device knows,
  removals included, so removing an admin does not bring back a device it had
  removed. Two removals of one admin keep the union of their lists; to drop
  something kept, the owner removes it by itself.
- **Joining.** An owner or admin opens a one-time pairing room on the relay
  with a six-digit code and hands it to the new device in one of three forms,
  chosen by the kind of device being added:
  - **Phone:** a QR that carries the room and the code. Scanning it in front
    of the admin's screen is the confirmation.
  - **SSH host:** the admin's desktop connects over SSH as it does to add a
    node today and runs `superone mesh join` there with the room and the code.
    The SSH login authenticates the host.
  - **Desktop:** a link to share and, shown apart from it, the code. The
    link alone does not admit anybody; the person types the code on the
    joining desktop. The same dialog shows the link as a QR for an admin
    phone that joins a desktop on its behalf (§5.2).

  The new device signs its join request, which names the room, to prove it
  holds the key it presents. The admin checks the code and the signature,
  signs the entry and returns the roster.
- **Existing pairings.** There is no conversion. A device already paired with
  a member joins with a code like any other device. Its Remote Control
  pairings stay independent of its membership and are removed in Remote
  Control settings.
- **Removal.** The removing device delivers the roster to every member,
  dialing each by its route hints, a phone included. Each
  member closes the removed device's sockets and leases and deletes the grants
  it gave it. A device admitted again later starts with no grants. The Devices screen shows which
  members have not confirmed a removal yet. A member refuses a passed-on call
  whose chain names a removed device.

A provider the removal has not reached still honours its local grants for
that device, for as long as nobody delivers it. A provider can always delete
those grants itself. Entries do
not expire: what a member may do is bounded by the grants each provider keeps,
not by the age of its entry.

### 5.1 Mesh profiles

For managed meshes. Personal ones are all active together (§5.3).

- A device keeps one profile per mesh it has joined: the roster as last
  synced, its own entry and, for an owner or admin, its roster key. Exactly
  one profile is active. Joining, switching and leaving archive the active
  one; leaving activates the most recent archived profile, if any. The
  mesh selector lists archived profiles to return to or forget; only Forget
  deletes one, its roster key included.
- A device answers the mesh channel only for its active mesh. A hello for an
  archived mesh is refused like one from a stranger, and the device does not
  dial members of an archived mesh.
- **Returning without a code.** Switching to an archived profile needs no
  admission: the device's entry in that roster is still valid unless an
  admin removed it meanwhile. On its first connection it syncs the roster
  as every member does. If the synced roster removes it, the profile is
  dropped and the device must join again by code.
- An owner that switches away keeps its mesh: the other members go on
  working with each other, nobody can admit or remove members until the
  owner (or an admin) returns, and the owner's roster key stays in its
  keychain. Owner and admin actions are offered only in the active profile.
- Grants stay keyed by member key, not by mesh. They are inert while that
  member is not in the active roster, and apply again when both sides are in
  one mesh. Removal by an admin still deletes them (§5).

### 5.2 Moving members between meshes

For managed meshes. A device joins a personal mesh without leaving another,
so nothing has to move.

A device may move another member only if it is an owner or admin of the mesh
that member trusts for the instruction (the member's active mesh for a join,
and the profile it returns to for a leave) and the member has not blocked its
`access` (§8). Holding `access` there, it could already grant the new mesh's
members anything on that device. The moved
device verifies the role on the signed instruction, which only the roster key
can sign, and shows a notification afterwards. A moved member's profile
records who moved it. Removing the admin later does not reach a device it
already moved.

- **Joining with members.** Desktop A joins mesh D by link and code. Before
  sending its request, A offers the members of its active mesh it may move,
  all selected by default. A asks each selected member over the mesh channel
  for a join request naming D's room and code; the member signs one only for
  an instruction that meets the conditions above. A sends its own request with
  the carried ones. D's admitter checks the code once, verifies every request
  and signs an entry for each. A then sends D's roster to the
  carried members, which archive their profile of A's mesh and switch. A member
  offline at that moment is not moved; the Devices screen lists it.
- **Joining on behalf of a desktop.** An admin phone of desktop B's mesh scans
  the QR in the Add Desktop dialog of an owner or admin of mesh D, picks B and
  enters the code. The phone signs an instruction with its roster key and
  delivers it to B over the route of §9. B checks the
  conditions above and runs the join itself, alone. The phone stays in its
  mesh.
- **Leaving with members.** A device leaving its active mesh chooses one of:
  - **Alone.** Only this device switches back. The confirmation lists the
    members that the rest of the mesh then cannot reach, because every route
    to them forwards through this device (§9).
  - **With the members it brought.** Each member that this device carried in
    switches back to the profile it archived then.

  Leaving does not remove anybody's entry from the mesh left behind; there
  the leavers show as offline until an admin removes them, and each keeps an
  archived profile to return to without a code.

### 5.3 Personal meshes

- **Roles.** Each device is a Controller, a Worker or both, and always at
  least one. A may use B when A is a Controller and B is a Worker; that gives
  everything B offers, `access` included. There are no grants, blocks or
  passed-on steps to set, and writing a grant is refused.
- **Defaults.** A computer starts as both, a host added over SSH as a Worker
  only, and a phone is always a Controller only. A host is often on the public
  internet, so taking it over must not open the other devices.
- **Who changes a role.** Only another managing device gives Controller, signed
  in the roster. A device can give up its own, unless no other device could
  then manage the mesh; it replaces and destroys its roster key as it does, and
  from then on only another controller can restore the role. Worker is the
  device's own setting, is announced to the others and is changed by nobody
  else. A device that was taken over can therefore not give itself back what it
  lost. Giving up Controller on a device that is already taken over is no
  protection, since its key may have been copied: another device has to take
  the role away or remove it.
- **Managing.** Every Controller desktop and phone admits and removes devices
  and sets Controller. They are equals: there is no owner and no handover, and
  the mesh survives losing the device that created it. A node never manages.
- **Removal.** What a removed device signed counts only when the removal names
  it. Two managers that remove each other are both out, so a stolen device can
  at worst take one remover along and never stay.
- **Identity.** `meshId` is a hash over the kind, the creator's key and its
  roster key, so neither the kind nor the creator can be changed later. A join
  request names the kinds its sender can read; one that leaves out `personal`
  is refused with a request to update.
- **Several at once.** Each personal mesh has its own roster, roster key,
  settings and database under `secrets/meshes/<meshId>/`, and all are online
  together. The hello names the mesh, so what a device may do in one is never
  read in another. Leaving one keeps it to return to without a code.
- **Limit.** A Controller runs code on a Worker as that device. If the Worker
  is a Controller in a second mesh, that code can use its role there. A device
  lent to somebody else should be Worker only in the other meshes it is in.

## 6. Mesh channel

Two members that never exchanged a secret need a channel. Version 2 of the
encrypted channel keeps the three handshake messages and the frame format of
version 1 and replaces the pairing secret with a signed ephemeral
Diffie-Hellman exchange (the SIGMA-I pattern).

```
C → S  channel_hello     { v: 2, meshId, to, nonce, eph }
S → C  channel_challenge { v: 2, nonce, eph, sealed({ sig }) }
C → S  channel_proof     { v: 2, sealed({ chain, sig }) }
S → C  channel_ready     { status, rosterHead }        (first sealed frame)
```

- `to` is the fingerprint of the member the client dials. `nonce` is 32 random
  bytes. `eph` is a fresh X25519 public key.
- `shared = X25519(own eph private, peer eph)`. An all-zero result is refused.
- `th = SHA-256("superone-channel/v2" | meshId | to | nonce_c | eph_c | nonce_s | eph_s)`.
- Four keys come from HKDF-SHA-256 with `shared` as input, `nonce_c || nonce_s`
  as salt and info `superone-channel/v2|<name>|<th>`: `hs-s2c`, `hs-c2s`,
  `s2c`, `c2s`.
- The server signs `"superone-channel/v2|server|" + th` with its mesh key and
  seals the signature under `hs-s2c`. The client verifies it with the roster
  key for `to` before it reveals anything.
- The client signs `"superone-channel/v2|client|" + th` and seals the signature
  with `chain`: its entry, every issuer entry up to the owner, and the
  handovers since the mesh was created. A server
  whose roster is stale can then verify the client from the mesh root.
- A sealed handshake blob is `IV(12) || AES-256-GCM(JSON)` with `th` as AAD.
- After the handshake, frames are exactly version 1's:
  `IV(12) || AES-256-GCM(seq:u64be || body)` under `c2s` / `s2c`, with the
  version label as AAD and strictly increasing sequence numbers.
- `channel_ready` carries a status and the hash of the server's roster:

  | Status | Meaning | Client |
  |---|---|---|
  | `ok` | Accepted | Continues |
  | `suspended`, `paused` | The member or all access is switched off here | Keeps its entry, backs off, retries |
  | `removed` | The server holds a removal for this entry, and sends it | Verifies the signed removal, then stops; terminal |
  | `unknown_member` | The chain does not verify in the server's terms | Sends its roster, retries once |

  The two sides exchange rosters only when their roster hashes differ. A
  server sends its roster only to a client it has accepted; a client it does
  not know may send its own.

What this gives:

| Property | How |
|---|---|
| Mutual authentication | Each side signs the transcript with its mesh key. |
| No identity misbinding | The transcript binds `meshId`, the dialed member and both ephemeral keys. |
| Forward secrecy | Only ephemeral keys enter the key derivation. Version 1 has none. |
| Client privacy | The relay and a forwarding member see `to` and frame sizes, not who is calling. |
| Keys stay signing-only | No conversion of Ed25519 keys to X25519, and every signature has its own domain prefix. |

Consequences:

- **No second authentication.** The handshake proves the mesh key on every
  connection, which is what pairing tokens, refresh credentials, access tokens
  and WebSocket tickets do together today. A mesh connection goes from
  `channel_ready` straight to the generation handshake, one round trip less,
  which costs about 0.55 s over the relay. What the token layer also carried is
  kept explicitly: suspend and pause are checked at every handshake and close
  live sockets when switched, and the status codes above keep "retry later"
  apart from "terminal".
- **Client session.** The node keeps one client session row per member, keyed
  by mesh key fingerprint, for leases and controller records.
- **Relay room.** A member's room id is the hash of its mesh public key. The
  relay admits the room's owner socket only after a challenge signed by that
  key, which it can check against the room id without knowing the roster.
  Deriving the room from a public value would otherwise let anyone who has
  seen the fingerprint replace the owner socket.
- **Cost before authentication.** One X25519 and one signature per hello,
  inside the existing 30 s handshake timer, rate-limited per source address:
  by the member on direct links and by the relay on its side, so one source
  cannot use up a room.
- **Primitives.** Desktop and CLI use `node:crypto`. The phone uses
  `@noble/curves`, from the same family as the `@noble/ciphers` and
  `@noble/hashes` it already ships, behind the existing `CryptoBackend`
  switch so a native implementation can replace it if measurement asks for it.
- **Vectors.** Fixed keys, nonces and IVs pin every derived key, both
  signatures and one sealed frame in `secure-channel-vectors.json`, checked
  against `node:crypto` as version 1 is.

Rejected: a Noise pattern with static Diffie-Hellman keys. It needs X25519
identity keys, so either a second key per device or converting the signing key.

## 7. Capabilities

A capability is declared once in a shared registry and names everything that
belongs to it:

```ts
interface CapabilityDefinition {
  id: string              // 'browser', 'terminal', 'speech.transcribe'
  shapes: CapabilityShape[]
  methods: MethodRule[]   // RPC methods it covers
  tools: string[]         // agent tool names it backs
  scopes: string[]        // dimensions a grant may narrow: 'harness', 'deviceKind', 'model'
  fullTrust: boolean      // using it can run code as this member (§8)
}

/** A method, or one case of a method that depends on its input. */
type MethodRule = string | { method: string; when: string }

type CapabilityShape = 'rpc' | 'topic' | 'invocation' | 'transfer' | 'media'
```

- A method whose rights depend on its input maps per case: `topic.subscribe`
  by topic kind, `mcpApps.request` by operation. The registry holds the
  discriminator, not the call sites.
- Some methods are authorized by a binding, not by a grant: the Host Action
  poll, claim, renew and respond calls of a target, and the artifact calls of
  a peer (§11). The registry marks them so. A method can be both:
  `artifact.stat`, `get` and `list` are allowed by the `session` grant for a
  viewer and by the binding for a peer.

A member's descriptor lists what it offers, with a state and attributes:

```ts
interface OfferedCapability {
  id: string
  state: 'available' | 'unavailable'
  reason?: string                       // 'no display', 'Xcode not installed'
  attributes?: Record<string, unknown>  // harness ids, device kinds, model ids
  origin?: string                       // the member that provides it; absent for its own
  path?: string[]                       // members it is passed on through, provider first
}
```

Shapes are the only transports. A capability combines them:

| Shape | Meaning | Exists as |
|---|---|---|
| `rpc` | Request and response | Node RPC |
| `topic` | Subscribed stream with cursor recovery | Topic hub |
| `invocation` | Durable call with deadline, claim and replay policy | Host Action channel |
| `transfer` | Bytes owed to another member, tracked until delivered | Session sync zone |
| `media` | Realtime audio or video | Realtime voice signaling |

Initial catalog. "Controller desktop" means: for an agent on a node session,
through a Host Action on the desktop that controls it.

| Group | Capability | Shapes | Today |
|---|---|---|---|
| Control | `session` (attributes: harnesses) | rpc, topic | Served to controllers |
| | `project`, `fs.read`, `fs.write`, `git` | rpc, topic | Served to controllers |
| | `terminal` | rpc, topic | Served to controllers |
| | `settings`, `provider`, `automation` | rpc, topic | Served to controllers |
| | `access` (edit this member's grants) | rpc | `access:manage` scope |
| GUI | `browser` | invocation, transfer | Controller desktop |
| | `computer` | invocation, transfer | Controller desktop |
| | `device` (attributes: iOS simulator, Android, mirror) | invocation, transfer | Controller desktop |
| AI | `speech.transcribe`, `speech.generate` | rpc, invocation, transfer | Local for people; controller desktop for agents |
| | `media.image`, `media.video` | rpc, invocation, transfer | Local for people; controller desktop for agents |
| | `model.chat` (attributes: model ids) | rpc | Local proxy only |
| App | `miniapp`, `mcpApps`, `widget` | invocation, rpc | Controller desktop and `mcpApps.*` |
| Machine | `machine` (hardware, usage) | rpc | Descriptor and `environment.usage` |
| Routing | `forward` (carry frames to a member it can reach) | rpc | Routed phone path |

Rules:

- The registry is the one table. The dispatcher's method list, the agent tool
  list and the grant check all read it, so they cannot drift.
- `capabilities.methods` stays as the protocol compatibility gate. A capability
  is offered only if its methods are served.
- A provider may switch an offered capability off for everyone.
- A capability's `scopes` are the attribute dimensions a grant can narrow:
  `session` by harness, `device` by device kind, `model.chat` by model. For
  every method of such a capability the registry states one of three. The
  value is read from the input, after defaults are resolved, so a
  `session.create` that names no harness is judged by the one it would get.
  Or the results are filtered: lists, the session-list topic, the environment
  event stream. Or the method is unavailable under a narrowed grant: bulk
  cleanup, drafts. A member that passes a narrowed capability on filters what
  it relays in the same way.
- Every capability is classified as full-trust or not, with the reason (§8).
- What a member shows to a given client is its own capabilities plus the ones
  it passes on to that client, each with its `origin` and `path`.

## 8. Authorization

- A provider keeps grants in its own database: `(member, capability, scope)`,
  where the scope may narrow the capability along its dimensions (only the
  Codex harness, only the iOS simulator, only one model) and is "everything"
  when absent. A capability method is allowed if and only if a grant covers
  it. A binding-authorized method is allowed if and only if the binding
  exists. There is no prompt, no "allow once" and no pending state.
- **Passing on.** A member may grant a capability it holds from another
  member, whole or narrowed further, exactly as it grants its own, and the
  receiver may pass it on again. "Everything" on a member includes what it
  holds from others, except `access`, which is only ever granted by name. The
  rules that keep chains sound:
  - Each member decides only its own step. B chooses whether A gets D's
    capability; D chose only that B gets it. On a call through B it checks
    only B; on a direct call it checks the whole chain.
  - Every step is signed. The granter signs a delegation that names the
    capability, the scope and the receiver. An offer is the chain of these
    from the provider, and a member accepts it only after checking every
    signature and that the scopes only narrow. Nobody can offer a capability
    it was not given.
  - Authority follows the chain; the traffic takes the route §9 chooses. A
    call goes one of two ways. **Direct calls are deferred** until members
    share a backend account system: until then every passed-on call goes
    hop by hop, and the direct design below is kept for that phase.
    - **Hop by hop.** Every member on the chain checks its own grant for its
      caller and then calls the next one as itself, adding the caller to the
      chain it reports. The provider knows its direct caller for certain; the
      rest of the chain in its activity log is what that caller reports, and
      is shown as such. Unlike forwarding, each hop is its own channel, so a
      member that passes a capability on can read and change what goes
      through it. The UI names the members a passed-on capability goes
      through.
    - **Direct.** The consumer connects to the provider as itself and
      presents the signed chain. The provider checks every signature, that
      the first step is its own grant, and that the scopes only narrow. It
      then enforces the intersection itself, filtering lists and the shared
      feed as a middle member would, and logs the consumer as its caller with
      the verified chain. The members on the chain do not see the traffic.
  - Scopes only narrow along a chain: the phone gets the intersection of what
    D gave B, B gave A and A gave the phone.
  - A member limits what it passes on only by what it signs: a narrower
    scope in a registered dimension, or withdrawal. A provider refuses a
    direct chain that carries a scope key it does not enforce.
  - A member ignores an offer whose chain already contains itself, so a loop
    cannot form, and a capability exists only while a chain back to its
    provider does.
  - Removing a grant anywhere on the chain cuts off everything behind it.
    Hop by hop, every call passes through that member, so this is at once. A
    direct connection lives on a lease that the chain renews:
    - The provider signs a voucher for its own step, stamped with its own
      clock. Each member asks its granter for the current voucher over the
      link it holds toward the provider, and adds its signature for the
      exact signed step it granted. A member signs only while that step is
      its current grant and it is not suspended, paused or switched off.
    - The consumer presents the vouchers when it opens the direct connection
      and every 10 s. The provider serves the chain for 30 s after its stamp,
      then closes the connection and ends the leases held under it. It
      refuses a stamp from the future or from an earlier start.
    - A member that withdraws a step also sends the signed withdrawal toward
      the provider, and each member passes it up. The provider then closes
      at once.
    - So a dropped link, a middle member that is off, or a lost withdrawal
      ends a direct connection within 30 s. The relay can only delay a
      voucher, which ends the connection sooner.
  - For a full-trust capability, cutting off is not the whole story: its
    holder may have used it to stay on the provider (a grant written through
    `access`, a process started through `terminal`), and withdrawing the step
    does not undo that. The grant matrix shows who wrote each grant.
  - When a member holds the same capability by several paths, it uses the
    shortest reachable one whose scope covers the call, and offers onward the
    union of what its paths cover.
  - Each hop adds its link's delay, about 0.55 s per call where a hop goes
    over the relay, which is why a chain whose route has a relay leg is used
    directly (§9). The UI shows the path, so a slow device is explainable.
- A new member starts with no grants anywhere.
- The `access` capability lets its holder read and edit the provider's grants
  remotely. Owners and admins hold it on every member (§5), so a person can
  configure a headless node from an admin phone. Other members receive it
  only by name.
- **The device has the last word.** Limits set on the device itself, in its
  own UI or with `superone mesh` on that machine, are never written through
  the mesh:
  - switching off a capability it offers, which makes it unavailable to every
    member;
  - blocking a capability for one member, `access` included, which also ends
    an admin's implicit `access` there.

  What a member may use is its grants, or its role, minus these limits.
  Holders of `access` can narrow further but cannot lift a limit; the matrix
  shows those rows as locked by the device. "Copy grants from" applies one
  member's grants to another.
- The grant check replaces the scope check for mesh sessions. Legacy pairings
  keep their scopes, each of which maps to a set of capabilities.
- An agent call is made by the member that hosts the session, and that member
  is the one checked. The session and its controller travel with the call for
  the provider's activity log. No provider checks the controller as well: the
  host reports it, so the check could not be relied on.
- A forwarding member carries sealed frames only. The provider authenticates
  the originating member end to end, so a forwarder gains no rights and is not
  a lease delegate.
- Tool approval inside a session (permission mode, device control requests) is
  the consumer's own safety layer. A confirmation a provider's tool raises is
  shown to the session's controller through the session host (§11.1).

Two limits of the model, stated instead of hidden:

- **Full-trust capabilities.** `session`, `terminal`, `fs.write`, `project`,
  `git`, `automation`, `provider`, `settings`, `access`, `computer` and
  `miniapp` let their holder run code as the provider, read its keys, or
  change where its credentials are sent. Computer Use can drive a terminal, a
  mini-app brings its own code, and a project can be opened on any path. Such
  a holder can use the provider's mesh key and therefore every grant the
  provider has elsewhere. Granting one of them is trusting that device, and
  every device it passes the capability on to, completely on this provider.
  The UI marks them and says so. The others (`browser`, `device`, the AI
  capabilities, `machine`, `fs.read`, `forward`) are separable from each
  other, provided the evidence recorded with the registry holds, for example
  that the browser cannot read the provider's local files.
- **Narrowing is not sandboxing.** A `session` grant narrowed to Codex decides
  which harness may be started, not what its agent may do on the provider.
- **Local limits hold only against remote edits.** A member granted
  `terminal`, `settings` or another full-trust capability can change the
  device's files, its limits included. Locking a capability means leaving
  those off as well.
- **An admin is trusted by every member.** Holding `access` on every member
  that has not blocked it, a lost or compromised admin device controls those
  members until its removal arrives. On the channel it authenticates with its mesh key, the instance key
  that any process of that user on the device can read (§5); the roster key
  only guards roster changes. Appoint as admins only devices trusted that far.

## 9. Routing

- Each member signs its own route hints with its member key and exchanges
  them with its offers: the private or Tailscale IP address and port of its
  listener, and its relay URL and room. They are kept in memory, not in the
  roster, so members on different versions still agree on the roster; the
  newest `issuedAt` wins. A member dials a direct hint only when it is a
  private or Tailscale IP literal, and a relay hint only on a relay it already
  knows, so a hint cannot send it to an arbitrary host. A hint only says where
  to try: the mesh channel still proves who answers. Every member that
  exchanges offers learns the others' private addresses.
- A member that offers any capability keeps its listener and its relay room up
  while it is in a mesh. A desktop's listener no longer depends on having a
  controller. A CLI node owns a relay room too, so a member can reach it
  through the relay without passing through the desktop that added it.
- A member that offers `forward` also publishes which members it reaches and
  over which kind of link (LAN, Tailscale, SSH, relay).
- **Route choice.** A consumer picks the route with the fewest relay legs,
  then the fewest hops, then the lowest measured latency. A direct LAN,
  Tailscale or SSH link has no relay leg; a direct relay link has one; a
  forwarded route adds the legs of both of its links. It tries routes in
  that order and keeps the first that answers.
- Example: desktop A reaches node B over public SSH and desktop C through the
  relay, and A and D meet through the relay. D reaches C and B directly through
  their relay rooms, one relay leg each, not through A (two). If B is reachable
  only over A's Tailscale, D reaches B through A: one relay leg and one
  Tailscale link.
- Forwarding gives reach, not rights: the consumer needs its own grant on the
  target, or a chain that passes one on.
- **Passed-on capabilities.** Deferred with direct calls (§8): until then a
  passed-on call always goes hop by hop. The intended rule: the consumer
  calls hop by hop (§8) while that
  route has no relay leg, so every link on the chain is LAN, Tailscale or
  SSH. Once the hop-by-hop route has a relay leg, that cost is paid anyway:
  the consumer calls the provider directly, by the route choice above, with
  at most one relay leg and the chain as its authority, if the provider
  serves the methods the call needs and enforces every scope on the chain.
  Otherwise, or when the provider cannot be reached directly, it stays hop
  by hop. While it calls directly, the consumer keeps its link to its
  granter, which carries the vouchers (§8).
- Each connection applies the delivery policy of its own link, so a member
  that relays re-serves at the tier of each side. A consumer that connects
  through a forwarder says so when it opens the connection, and the host
  treats that link as relayed. The surface comes from the client's entry
  (`kind`), so every host applies the phone projection to a phone itself.
- **A phone routes like any member.** It connects to each member whose
  devices it shows or uses, by the route choice above, and closes a
  connection that stays idle. A direct connection needs the phone's own grant
  on that member; without one, the phone uses the member's capabilities
  that another member passes on to it, by the rule for passed-on
  capabilities above. A desktop serves the phone's method family from the
  first slice; a node does from the phase after (§15), because today it
  serves none of the methods the phone's lists, files and attachments use.
  Until then a phone reaches a node through a desktop that passes it on.

## 10. Agent contract

- `environmentId` on a tool names the environment the call addresses. For
  archive, layout and collaboration tools that is where the target session
  lives, as today. For a capability tool it is the member that runs the tool.
  Omitted means the member that hosts the session in both cases. There is no
  per-session binding table.
- `environment_get_info` lists mesh members with their offered capabilities and
  whether the calling member holds each grant.
- A tool whose capability the host lacks is advertised only when some member
  both offers it and grants the host. Its description says that `environmentId`
  is required.
- A call to a member that does not offer the capability, or does not grant it,
  fails with one explicit error that names the members that would accept it.
- For a targeted call, an agent-chosen output directory is refused. Outputs
  land in the provider's own directory of the session zone (§11.3).
- Built-in tools that need no GUI are always available, because the session
  host runs them (§11.1).

Behavior change: a session on a CLI node no longer gets its controller's
browser, Computer Use, devices, media and speech generation implicitly. Its
agent names the desktop. This takes effect with the GUI phase (§15). Until
then such a call goes to the session's executor as today, and fails at once
when that desktop has no live consumer.

## 11. Invocations and session files across members

Today one desktop plays three roles for a node session. The mesh separates
them:

| Role | Does | Today |
|---|---|---|
| Session host (H) | Runs the agent; its zone is authoritative | The node |
| Provider (P) | Runs a tool; owes the files it wrote to H | The controlling desktop |
| Viewer (C) | Shows the transcript and its files | The controlling desktop and its phones |

The delivery record already says "this file is owed to the member this session
belongs to", so its schema, phase machine, identity rules R1–R7, holders,
worker and invariants E090-1 to E090-6 do not change
([session-sync-zone.md §8](../architecture/session-sync-zone.md#8-the-delivery-record)).
What changes is who may be the provider, how H authorizes it, and one error the
uploader must classify (§11.2).

### 11.1 Invocation

- **Control is not execution.** Holding a session's control lease no longer
  makes a member the executor of its Host Actions. An action is addressed only
  to a member that runs a Host Action consumer. A phone that takes control
  re-addresses nothing and cancels nothing, and a session a phone creates has
  no executor until a desktop takes part. An action addressed to an executor
  with no live consumer fails at once with an explicit error, never at its
  deadline.
- **Built-in tools.** The tools of today's `superone` group are sorted one by
  one into four classes; that table is the first deliverable of the work.
  - *Static* (manuals): run on the session host from the shared runtime.
  - *Host-store* (configuration, the session archive with rename, tag and
    cleanup, automations, widget templates): run on the session host against
    its own stores, behind ports each host implements. A read and its
    matching write are always in the same class. For a node session this
    changes whose data they act on: the controlling desktop's today, the
    node's afterwards.
  - *Desktop-resource* (media and speech generation, mini-apps, MCP Apps,
    terminal tabs): targeted capabilities like the browser.
  - *Desktop-specific* (window layout, the collaboration mailbox of the parent
    that launched a remote child): stay addressed to that desktop whoever
    holds control.
- **A provider that holds no grant from the session host's member directly.**
  A targeted action for a capability the session host holds through a chain
  still runs on the provider, which dials the session host back to claim it.
  Authority stays hop by hop: for each action, the session host sends a wake
  that names the action along the chain, each member forwards it only while
  its own step is valid, and the provider claims only actions a wake it
  received from its direct caller named. A withdrawn step or a middle member
  that is gone stops the next action; one already claimed runs to its end.
  Only the action and its files travel over the dial-back connection.
- **Control through another member.** When C controls a session on H through
  A (§8, passing on), A holds the lease on H with C as its delegate, as a
  desktop does for its phone today, and Host Actions stay addressed to A. In
  a longer chain the member that calls H directly holds the lease, and the
  delegate it names is the rest of the chain. Topic streams and session files
  are re-served hop by hop the same way. Desktop-specific built-in tools
  (window layout) work only when the member that calls H directly is the
  desktop being used; through a relaying member they fail at once. Until the
  GUI phase, desktop-resource tools of such a session run on the member that
  calls H directly, which may not be the desktop in front of the person.
  The lease is named by the chain, not by the route: when C calls H
  directly (§9), A still holds it with C as its delegate, so moving between
  routes is not a takeover, and Host Actions stay addressed to the same
  executor. Only topic streams and session files reach C directly instead of
  being re-served.
- **Target.** For a targeted call, the action is addressed to the provider's
  client session instead of the controller's. Only the target may poll, claim
  or see it.
- **Wake.** H dials P and sends `invocation.wake`. P checks that it grants H an
  invocation capability, then connects to H and runs its existing Host Action
  consumer on that connection: poll, claim, execute, respond. P keeps the
  connection while it has outstanding actions or files still owed to H.
- **Grant check.** P claims only tools whose capability it grants to H, and
  answers anything else with the not-granted error. H does not judge P's
  grants; it reports what P advertises.
- **Confirmations.** A confirmation the tool needs (a device control request,
  a media generation approval) is raised as a session interaction on H and
  answered by the session's controller. The provider raises it through a
  binding-authorized call, and the action's deadline does not run while the
  confirmation is pending. A tool whose confirmation cannot be routed fails
  closed.
- **Unreachable provider.** If P does not claim within the action's deadline,
  the action fails as `unavailable` and the agent is told which member did not
  answer.
- **Controller change.** Re-addressing on a controller change applies only to
  controller-addressed actions.

The provider dials back rather than receiving the call on H's connection
because the provider must reach H anyway to deliver files, and the whole
existing consumer, executor, eager push and worker then run unchanged.

### 11.2 Artifact access for a provider

- **Peer binding.** When H creates the first targeted action for session S and
  provider P, it records `(S, P)` in the same transaction. The binding lasts
  until the session is deleted or P is removed from the mesh.
- **Write.** A peer may `artifact.put` only under `<producer>/<its tag>/`
  (§11.3). H checks the tag against the caller's key. It needs no session
  lease, because the lease belongs to the controller and the peer's right
  comes from the action the session issued.
- **Read.** A peer may `stat`, `get` and `list` its own directory and the zone
  paths named in the arguments of actions it has claimed. H records those
  paths when it creates the action. This is what input mapping needs, and it
  keeps attachment originals and other providers' files out of reach. A saved
  flow stored on the provider that names session files it was not handed
  cannot read them.
- **Wake.** `session.notifyArtifactCompleted` is accepted only for a file H
  recorded as committed by that peer, and once per file. The names a peer may
  give files and directories are limited to a plain character set, because
  they reach the agent as text.
- **Never.** `artifact.delete`, and any path outside the above.
- **Create-only.** A peer's `put` never replaces a file. H refuses when the
  transfer opens if the target exists, and checks again in the same
  synchronous step as the rename. The refusal is a distinct `conflict` that
  tells the uploader nothing was committed, so the delivery ends as abandoned
  and is not mistaken for a lost commit.
- **Controller.** The controller keeps today's rights through its `session`
  grant and the lease, for attachment originals.

### 11.3 The provider's zone

- **One host per directory.** `.owner` names the member that hosts the session.
  A marker that names anyone else, `local` included, is never overwritten, and
  the call is refused. Two hosts can share a session id after a node directory
  is cloned, and a remote caller must not be able to claim a local session's
  directory by naming its id.
- **Provider directory.** For a session hosted elsewhere, a provider writes
  under `<producer>/<providerTag>/`, where the tag is the first sixteen hex
  characters of its key fingerprint. Two providers of one session then do not
  share a directory, which a per-provider record cannot rule out on its own
  (two browsers downloading `report.pdf`). Local sessions keep `<producer>/`.
  The relative path is the same on both sides, so path translation stays a
  prefix replacement.
- **Members as environments.** Every roster member appears in the local
  environment registry, matched by the `environmentId` in its entry. A member
  that was a paired environment keeps its connection id, so delivery rows,
  `.owner` and `remote-media://` URLs stay valid.
- **Reclaim.** The sweep asks H whether the session is gone. H answers a peer.
  Only a deleted session is gone; an ended binding is not, because the
  provider's tombstone is permanent and would refuse the session if H's agent
  called again. An unreachable H still means keep.

### 11.4 Viewers

- **Admission.** `artifact.stat`, `get` and `list` admit the controller, a
  peer within its limits, and any member with the `session` grant. A phone
  connected directly to H can then read session files while a desktop holds
  control.
- **Paths.** A pushed or deferred file is named in the transcript by its path
  on H, and a viewer resolves it through the lazy mirror from H. With no
  delivery row for the path, the mirror behaves as it does for any node file.
- **Local means produced here.** A viewer treats a path as its own file only
  when it produced that file for that session, not because the path lies under
  its zone root. Two Macs with the same user name have the same root.
- **Files that never reached H.** An abandoned or non-final file keeps its
  provider path. A viewer that is not that provider shows it as held on the
  provider, by name.
- **States.** The tool result already separates deferred, stopped and
  retry-required files. A viewer shows them as arriving, failed and needing a
  retry on the provider, so a stopped file does not look as if it were still
  on its way.
- An original the reply did not name stays on the provider only. No viewer
  holds a path to it, as today.

This makes the "multiple controllers, untested" limit of the sync zone a
supported and tested path. It also gives up one reason the zone was chosen:
the phone does fetch a screenshot from the session host when it is connected
to that host. Through a desktop that passes the host on it reads the desktop's
copy, as today.

### 11.5 Where the provider half lives

It stays in the desktop while only desktops provide file-producing
capabilities (browser, Computer Use, devices, and today's media and speech
tools). It moves to `packages/runtime` when a CLI node first offers one to
agents. Dictation does not use the zone.

## 12. Human-facing consumption

- **Remote control.** A desktop lists sessions, terminals and files of every
  member that grants it the control capabilities. A phone lists those of
  every member it holds a grant on or that a member passes on to it.
- **Control between members.** A member that holds a grant on the host is a
  principal of its own there, and a member that reaches it through another
  member is that member's delegate, whether its calls go through that member
  or directly (§9). Taking a session another principal holds
  is explicit and names the holder, as between two controller desktops today.
- **Client state.** A session's seen state belongs to the session and is kept
  by its host. `client.markSeen` through a chain is passed on to the host, so
  what is read is the same whichever way the phone connects. Phone logs are
  kept by one member, the phone's log home, chosen in its settings and by
  default the member that admitted it. Every host serves the `client.*` methods from the shared
  runtime. Phone push stays where the notification channel already places it,
  with the relay, and is not built here: a phone that is not connected learns
  nothing, and a connected one learns only about members it is connected to.
- **Service use.** A feature that needs a service picks its provider in that
  device's settings. Example: dictation on the phone uses `speech.transcribe`
  from the GPU server; the audio goes to that member and the text comes back.
- **Models.** `model.chat` and the other AI capabilities are the AI gateway's
  routing core reached by a mesh member. A member appears as one more upstream;
  the key stays on the provider and usage is recorded per consuming member.
  This part waits for the AI gateway proposal to be accepted.

## 13. UI

Personal mesh (desktop):

- The header is a mesh selector: the meshes this device is in, the ones it
  left, New Mesh and Join Mesh.
- The star map keeps its routes and cards. An arrow points from a Controller
  to a Worker; two devices that use each other have none.
- A device opens the side drawer: roles, available resources, connection, and
  Remove Device (Leave Mesh on this one). Roles are also chosen when a device
  is added or joins.

Managed mesh, kept as it is:

Phone:

- The workspace list groups by project or by device, with the rules the desktop
  sidebar settled: checkouts of one repository merge, and a session row names
  its device only when that device is offline.
- Starting a session picks the device in the same chip that picks the checkout,
  through the shared `{ environmentId, selection }` contract.
- A Devices screen replaces My Devices: each member with kind, version and
  offered capabilities, its connection state and route (direct, relay, or
  through which member). A member the phone has no grant on and nobody
  passes on says so.
- When a member cannot be reached on one route, the phone switches to the
  next route on its own; the route shown changes, the devices listed do not.

Phone and desktop:

- **Devices.** The roster, add device, remove device. On the owner's device:
  appointing and removing admins, and handing ownership over. Removing an
  admin lists what it admitted and what it removed; by default all of it
  stays as it is. A removal shows which members have confirmed it.
  Archived profiles are in the mesh selector, to return to or forget (§5.1).
- **Add device** (desktop). The menu has two groups. The first adds a device
  to this device's active mesh and is enabled only for an owner or admin:
  Add Phone (QR), Add SSH Host (SSH, then `superone mesh join`) and Add
  Desktop (link and code, plus the QR for an admin phone), as in §5. The
  second, Join Another Mesh, takes a link and a code and lists the members
  this device may bring along (§5.2). Leaving offers the two choices of
  §5.2. Remote Control pairing and plain SSH nodes stay in this menu only
  while the Device Mesh setting is off.
- **Join a desktop** (phone). Scanning an Add Desktop QR lists the desktops
  this phone may move (§5.2); the person picks one and enters the code.
- **This device.** A switch per offered capability, a matrix of members by
  capabilities for its grants, and the suspend switch per member. Blocking a
  cell here locks it, admins' implicit `access` included (§8).
- **Another device.** The same matrix, editable when this device holds `access`
  there. "Copy grants from" speeds up a new member. The matrix shows who wrote
  each grant.
- **Passed on.** A capability held from another member names the members it
  is passed on through, and whether its traffic goes through them, who can
  then see it, or directly to the provider.
- **Full trust.** Full-trust capabilities are marked in the matrix, with one
  sentence on what granting them means.
- **Denied.** A capability that is not granted shows as unavailable with the
  provider's name and the reason. Nothing asks for it at runtime.
- **In a session.** A tool row that ran elsewhere names its device
  ("Browser · Mac mini"), and its files show the states of §11.4.
- **On the provider.** An activity log names the members, sessions and
  controllers that used its capabilities.

Every new or changed surface ships Storybook stories for loading, empty,
offline, denied, needs-upgrade, long-roster and narrow states.

## 14. Decisions

| Question | Decision |
|---|---|
| Kinds of mesh | Personal (roles, all managers equal, several online at once) is the only kind created now. Managed (owner, admins, grants) stays in the code for company use; existing ones keep working and are not converted. |
| Membership | Device-signed mesh. No account, works on a LAN with no cloud. One active managed mesh per device; the others are kept as profiles and rejoined without a code while the entry stands. |
| Moving members | An owner or admin may take members along when joining or leaving a mesh, and an admin phone may join a desktop to another mesh. Leaving removes no entry. |
| Channel | Version 2: signed ephemeral Diffie-Hellman over mesh keys; frames unchanged. It also authenticates the member, so mesh connections carry no tokens. |
| Pairing credentials | Independent of membership. Every device joins by code; nothing is converted or revoked on joining. |
| Relay rooms | The relay authenticates a room's owner by its mesh key. |
| Reach | Fewest relay legs, then fewest hops. Any member that offers `forward` carries frames when that route is shorter than every direct one. CLI nodes own relay rooms. |
| Who picks the provider for an agent call | The agent, with `environmentId`. Omitted means the session's host. No binding table. |
| Authorization | Per member and per capability, optionally narrowed by scope, configured on the provider. No runtime confirmation. Limits set on the device itself cannot be lifted remotely, by admins included. |
| Passing on | A member may grant on what it holds from others, over any number of hops. Each member controls its own step and signs it. Hop by hop the provider checks only its caller. A chain-held targeted action is authorized by a wake that names it, forwarded hop by hop. Deferred until a backend account system: when the route through the chain has a relay leg, the consumer calls the provider directly with the chain, and the provider checks all of it. A direct connection lives on vouchers the chain renews: a withdrawal closes it at once, a dropped link within 30 s. `access` is granted only by name. |
| Entry expiry | None. Grants on each provider bound what a member may do. |
| Default grants | None for ordinary members. The owner and admins hold `access` on every member through their role, unless that member blocks it. |
| Principal of an agent call | The member that hosts the session. No check of the controller. |
| Client state | Seen state on the session host; phone logs on the phone's log home. |
| Control and execution | Separate. Taking control does not re-address Host Actions. |
| Built-in tools | Static and host-store ones run on the session host; desktop-resource ones become targeted capabilities; desktop-specific ones stay addressed to that desktop. |
| Roster authority | One owner device appoints and removes admins and can hand ownership over. Roster records are signed with a key kept in the OS keychain, not the instance key. Removal is by key and epoch, deletes the device's grants, and allows readmission. |
| Invocation delivery | The session host wakes the provider; the provider dials back and uses the existing poll, claim and respond. |
| Session files | Roles split into host, provider and viewer. The delivery record is unchanged. A provider writes only its own directory, reads only what its actions name, and never replaces a file. |
| Phone connection | Like any member: one connection per member in use, by the route choice of §9. Desktops serve phones first, nodes in the next phase. |
| First slice | Phone multi-device control. |
| Device types | None. Roles follow from offered capabilities and grants. |
| Credentials | Stay on the provider, within the full-trust limit of §8. |

Superseded when this is accepted:

- "A phone connects only to its paired desktop; the desktop routes"
  ([unified-remote-protocol.md](unified-remote-protocol.md) §7). The phone
  connects to every member it uses, by the shortest route its grants allow.
  Routing through a member as its delegate remains for what that member passes
  on, while that route has no relay leg (§9).
- "Client-scoped state … are methods and topics of the desktop endpoint the
  phone pairs with, not of every environment"
  ([unified-remote-protocol.md](unified-remote-protocol.md) §7).
- "GUI-bound tools of a node session run on the controlling desktop"
  ([remote-node-service.md §12.3](../architecture/remote-node-service.md#123-session-control)).
- "Pairing is the trust boundary" for mesh members
  ([remote-node-service.md §12.4](../architecture/remote-node-service.md#124-provider-credentials)).
- "Authorisation is the Host Action controller binding" for `artifact.*`
  ([session-sync-zone.md §5.2](../architecture/session-sync-zone.md#52-artifact-rpcs)).
- "The phone never needs a desktop-proxies-node path" as a reason for the zone
  ([session-sync-zone.md §2](../architecture/session-sync-zone.md#2-decision)).
- A desktop's node host running only while it has a controller
  ([remote-node-service.md §11.5](../architecture/remote-node-service.md#115-desktop-pairing-through-a-phone)).
- "A controller desktop … may delegate only to the phones it relays" and
  phones having no takeover
  ([remote-node-service.md §9.4](../architecture/remote-node-service.md#94-fenced-control-leases),
  and the Control row of [unified-remote-protocol.md](unified-remote-protocol.md) §7).
- `session.notifyArtifactCompleted` being controller-bound
  ([session-sync-zone.md §5.3](../architecture/session-sync-zone.md#53-session-rpcs-claim-renewal-and-the-completion-wake)).
- A relay room id derived from the channel root, for mesh members
  ([remote-node-service.md §11.4](../architecture/remote-node-service.md#114-relay)).
- Built-in tools of a node session acting on the controlling desktop's
  settings, archive and templates.

## 15. Phases

1. **Foundation.** Capability registry, mesh keys, roster, the version 2
   channel, mesh sessions, grants, admission by code, and the
   built-in tools that move to the session host.
2. **Phone multi-device control.** The phone connects to every desktop
   member it uses by the shortest route, passing on, forwarding between
   members, the grouped workspace, the
   device picker and the Devices screens.
   Also mesh profiles, the Add Device menu by device kind and moving members
   (§5.1, §5.2), and route choice by relay legs with relay rooms for CLI nodes
   (§9).
3. **A node serves phones.** The method family the phone uses, served
   from the shared runtime by a CLI node, with its transport and discovery.
4. **AI services.** `speech.transcribe` for dictation across members, then the
   remaining AI capabilities with the AI gateway.
5. **GUI capabilities across members.** `environmentId` on capability tools,
   targeted invocations, peer bindings and the provider zone rules.
6. **Workspace capabilities for agents.** File and terminal tools that target
   another member.
7. **Later.** The phone as a provider: a physical device other members
   control, with its camera, microphone, notifications and location as
   capabilities. It would be reached through a member it is connected to,
   since a phone keeps no listener. Also media streams and other people's devices.

## 16. Open questions

1. **A recovery key for the owner.** Created with the mesh and kept off the
   devices (printed or in a password manager), it would be a second authority
   that can replace a lost or stolen owner. Without it both cases end in
   creating the mesh again.
2. **Lease timing.** Renewal every 10 s and a 30 s lease are proposed, not
   measured on a phone over a relay leg.
3. **Keeping traffic in view.** A member that wants to read what it passes on
   cannot forbid direct calls. A signed "through me only" mark on a step would
   do it; it waits for a use.

## 17. Acceptance

- A phone that joined once lists and controls, in one view, sessions on
  desktop A and on the two nodes A holds grants for. With A switched off, it
  still reaches desktop B without pairing again, and, once nodes serve phones,
  each node it holds a grant on, each over its shortest route.
- A member reaches a node that is reachable only through another desktop's SSH
  tunnel by forwarding, and that desktop cannot read the traffic.
- Removing a grant on a provider makes the capability unavailable to that
  member at once, in the UI and in tool errors, with no prompt anywhere.
- A removed member is refused by every member the removal has been delivered
  to, over the mesh channel and over every pairing it declared when it
  joined. The Devices screen shows any member not reached yet.
- Node B grants desktop A only Codex sessions. A starts a Codex session on B
  and is refused a Claude one. A phone that A grants everything controls that
  session through A; B's log names A, and the phone as A reports it; the
  phone has no grant on B and is refused when it dials B without A's signed
  step. A session
  list read under the narrowed grant shows no Claude session.
- Node D grants B a capability, B passes it to A, and A to the phone, all on
  one LAN. The phone uses it through A and B, and D's log shows B and the chain B reports.
  B withdrawing its step removes the capability from A and from the phone at
  once. An offer B invents without D's signed step, and one that would loop
  back to a member already on its chain, are both ignored.
- Deferred with direct calls: the same chain, with the phone reaching A over
  the relay: the phone calls
  D directly with one relay leg. D's log names the phone and the verified
  chain, and A and B see none of the traffic. B withdrawing its step closes
  the phone's connection to D at once; B going offline closes it within
  30 s.
- Dictation on the phone runs on a model served by another member.
- An agent on a CLI node drives the browser on one desktop and the simulator on
  another in one turn and reads both screenshots, while a phone that is
  neither provider views the same screenshots.
- Desktop A, owner of a mesh with node B and desktop C, joins mesh D by link
  and code and brings B and C along with one code. D reaches C and B through
  their relay rooms with one relay leg each; with B reachable only over A's
  Tailscale, D reaches B through A. A leaves D with the members it brought,
  and A, B and C work together again in A's mesh without a code; D lists them
  as offline.
- After A leaves alone, B and C leave D and switch back to A's mesh without a
  code, unless A removed them meanwhile, in which case they are told to join
  again.
- An admin phone of desktop B's mesh scans the Add Desktop QR on an owner of
  mesh D and enters the code; B joins D and shows a notification. A phone
  that is not an admin cannot move it.
- Appointing phone P as admin lets it edit the grants of every member without
  a written grant; removing P as admin ends that on every member it reaches.
- Node B blocks P's `access` and switches off `browser` on its own machine. P,
  still an admin, can neither edit B's grants, turn `browser` back on, nor move
  B; B's matrix shows both as locked by B.
- Opening an Add Desktop link without its code admits nobody.

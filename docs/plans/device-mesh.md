# Device mesh and capability sharing

Status: planned · Updated: 2026-11-14
Goal: Every device joins one mesh, declares its capabilities and grants, and a phone controls all devices its entry reaches; later slices let any member use another member's AI, GUI and workspace capabilities.
Proposal: [device-mesh.md](../proposals/device-mesh.md)
Long-term docs affected: [remote-node-service.md](../architecture/remote-node-service.md), [mobile-remote-control.md](../architecture/mobile-remote-control.md), [relay-crypto.md](../architecture/relay-crypto.md), [session-sync-zone.md](../architecture/session-sync-zone.md), [widgets.md](../features/widgets.md), [terminal-agent-tools.md](../features/terminal-agent-tools.md), [layout-control.md](../features/layout-control.md), [session-links.md](../features/session-links.md), `apps/mobile/docs/agent-reference/transport.md`, `apps/mobile/docs/agent-reference/workspace.md`

Work starts when the proposal is accepted.

## Starting point (verified 2026-11-14)

- Phone, controller desktop and CLI node share generation-3 RPC, topics and
  leases. The phone reaches other environments only through
  `createPhoneRpcRouter` (`apps/desktop/src/main/node-host/routed-phone-rpc.ts`)
  and `routed-phone-grants.ts`, with the desktop as lease delegate. The router
  is built for one hop: the delegate is one string, it refuses `client.*`,
  `composer.*` and the Host Action claim and respond calls, and
  `routed-phone-delivery.ts` keeps reducer state per phone connection.
- The phone depends on about 45 methods that only the desktop's phone endpoint
  serves (`apps/desktop/src/main/remote/phone-methods.ts`: session list pages,
  files, attachments, environment list, harness options). `packages/runtime`
  and `apps/cli` implement none of them. The phone speaks the phone link's
  envelope protocol; a node speaks the node channel. The CLI node does not
  advertise over mDNS.
- The encrypted channel is keyed by an out-of-band pairing secret
  (`packages/relay-client/src/secure-channel.ts`,
  `packages/runtime/src/server/secure-channel-client.ts`). `SecureChannel`
  itself only takes a send key and a receive key. `packages/relay-client`
  depends on `@noble/ciphers` and `@noble/hashes`.
- Keys: a node and a desktop's node host have one instance key, a 0600 PEM
  file (`packages/runtime/src/server/identity.ts`), which signs access tokens
  through `createSignedToken` with no domain prefix
  (`packages/runtime/src/crypto/crypto-util.ts`). A controller desktop
  generates a device key per pairing (`node-connection-manager.ts`,
  `generateDeviceKeyPair`) and keeps it in the safeStorage blob. The phone has
  no asymmetric key; its legacy identity is its device id and channel key id.
- Node auth: `packages/runtime/src/server/auth-service.ts`, scopes in
  `packages/shared/src/environment/auth.ts`, phone method scopes in
  `apps/desktop/src/main/remote/phone-method-scopes.ts`. Every pairing gets all
  scopes. `topic.subscribe` and `mcpApps.request` need different scopes by
  input. Suspend and pause are enforced when tickets and tokens are checked.
- `session.create` records the creator as controller with every tool group
  (`rpc-session-create.ts`), and `session.acquireControl` calls
  `rebindHostActionController` for whoever took control (`rpc-dispatch.ts`).
  Neither `apps/mobile` nor `packages/relay-client` has a Host Action consumer.
- Host Actions are addressed by `host_actions.controller_client_session_id`
  (`packages/runtime/src/session/host-action-store.ts`,
  `host-action-channel.ts`), with a 120 s deadline and a 60 s claim. The
  desktop consumer runs one loop per remote connection
  (`apps/desktop/src/main/environment/remote-host-action-consumer.ts`). Their
  poll, claim, renew and respond calls need `session:operate`.
- Built-in tools of a node session run on the controlling desktop against its
  own stores: configuration through `app-settings-service`, the session
  archive through the desktop database, widget templates in the desktop's
  home, and several ask for confirmation through `host-confirm-registry`
  (`apps/desktop/src/main/mcp/`).
- Several `session.*` methods name no single session (`list`, `listPinned`,
  `listSettled`, `searchTitle`, `cleanup`, `events`), and the `sessionList`
  topic spans all harnesses.
- `project.open` accepts any host path (`rpc-dispatch.ts`).
- `artifact.*` admits only the session's controller, and `put` / `delete` need
  the lease (`packages/runtime/src/server/rpc-artifacts.ts#admit`). The commit
  is an unconditional `renameSync`, and `put` creates parent directories
  anywhere in the session zone (`packages/runtime/src/workspace/artifact-zone.ts`).
  The uploader resynchronizes only on a `conflict` that carries
  `expectedOffset` (`apps/desktop/src/main/environment/artifact-transfer.ts`).
- `.owner` writes a node's id over any earlier marker, `local` included
  (`apps/desktop/src/main/environment/zone-owner.ts`). A session tombstone is
  never deleted (`apps/desktop/src/main/db/db-session-deliveries.ts`).
- The session file resolver treats any path under the local zone root as a
  local file (`apps/desktop/src/main/environment/session-file-resolver.ts`).
- The node server serves every client with `surface: 'desktop'`
  (`packages/runtime/src/server/node-server.ts`). A desktop's node listener
  runs only while it has a controller (`reconcileNodeHost`).
- The relay replaces a room's `desktop` socket on a new connection without
  authentication, and does not authenticate client slots
  (`apps/relay/src/relay-session.ts`).
- Phone push is not built; the notification channel reserves it for the relay
  (`apps/desktop/src/main/notifications/notification-channel.ts`).
- The desktop already has a multi-host catalog and sidebar behind
  `experimentalRemoteNodesEnabled` ([multi-host-sidebar.md](multi-host-sidebar.md)).

## Gate

One experimental mesh setting exists on desktop, phone and CLI node (a config
key there). Every step lands behind it. Each slice removes it for its own
surface after that slice's review: steps 1–8 together, then 9, 10, 11 and 12
each.

## Steps

Steps 0–5 are the foundation, 6–8 the first slice.

### 0. Measurement

- **Handshake cost on the phone.** Time the version 2 handshake (one X25519
  key generation, one agreement, one signature, and the verifications of a
  three-entry chain) with `@noble/curves` on Hermes on a mid-range Android
  phone and an iPhone. If it exceeds 150 ms, add X25519 and Ed25519 to the
  native backend (`apps/mobile/src/native-crypto.ts`) before step 3.
- **Relay.** Confirm that the relay's runtime can verify an Ed25519 signature.
- Acceptance: both results recorded under Progress.

### 1. Capability registry

- Add `packages/shared/src/environment/capability-registry.ts` with
  `CapabilityDefinition`, the catalog in proposal §7, `capabilityOf(method,
  input)`, `capabilityOfTool` and `servesCapability`.
- Authorization per method: by a capability grant, by a binding, or by either
  (`artifact.stat`, `get`, `list`; `session.notifyArtifactCompleted`).
  Input-dependent methods map per case: `topic.subscribe` by topic kind,
  `mcpApps.request` by operation.
- Scope per method of a scoped capability, one of: read from the input after
  defaults are resolved; filter the results; unavailable under a narrowed
  grant. Start with `session` by harness and cover every `session.*` method,
  the `session` and `sessionList` topics, `collaboration.*` and drafts.
- Full-trust classification for every capability, each with its reason.
  Gather the evidence for the ones claimed separable: whether the browser can
  read local files, what Computer Use can drive, what `fs.read` can reach.
- Add `capabilities.offered: OfferedCapability[]` to the descriptor. The
  runtime derives it from the served methods and host-supplied probes
  (display present, Xcode, adb, configured speech models).
- Map each legacy scope to its capabilities, so `hasScope` call sites can move
  to one `isAllowed(session, capability)` helper.
- Tests: every `SHARED_RPC_METHODS` entry, every extension method and every
  Host Action tool has exactly one authorization rule; every method of a
  scoped capability has a scope mode; every capability has a full-trust value
  and a reason; an unmapped addition fails; the legacy scope each method needs
  today equals the scope its capability maps back to.
- Acceptance: no behavior change; `environment_get_info` returns `offered` for
  the local desktop and a CLI node.

### 2. Keys and roster

- Mesh key: the instance key on desktop and CLI; a new Ed25519 key in the
  secure store on the phone.
- Roster key for an owner or admin: generated on appointment, kept in desktop
  safeStorage or the phone's secure store, used only after a confirmation on
  that device. On a CLI node it is a file, with a warning.
- Add `packages/runtime/src/mesh/`: entries, removals, handovers and
  delegations signed over typed domain prefixes (not `createSignedToken`);
  validity from the owner; refusal of a reused
  `environmentId`; removal by key and epoch; readmission at the next epoch;
  `keep` on admin removal and on handover, merged by union; numbered
  handovers with the freeze on a conflicting second one; a roster store with
  a roster hash; signed route hints. A Metro-safe verifier lives in
  `packages/shared` for the phone.
- Access-token verification rejects any body that carries a mesh `typ`.
- RPC: `mesh.roster` (read) and `mesh.sync` (exchange).
- CLI: `superone mesh create | status | leave | admin add | admin remove |
  handover`.
- Tests, on rosters built directly from signed fixtures: merge is commutative
  and idempotent; a removal beats the entry of its epoch and not the next
  one; an admin's entry or removal is void once the owner removed that admin
  without keeping it, and a removal it had issued stays when kept; an admin
  cannot issue or remove an admin; a record signed with an instance key
  instead of a roster key is rejected; two handovers with one number freeze
  the roster; a forged, cross-mesh or wrong-domain signature is rejected; a
  mesh signature does not verify as an access token.
- Acceptance: three roster stores fed the same fixtures in different orders
  report the same members and the same roster hash.

### 3. Mesh channel, sessions and grants

Channel (proposal §6):

- Extend `CryptoBackend` (`packages/relay-client/src/crypto-backend.ts`) with
  X25519 and Ed25519. Default: `@noble/curves`, a new dependency of
  `packages/relay-client`. The desktop installs `node:crypto` where it
  installs its AES-GCM backend (`phone-link-host.ts`); the CLI node gets the
  same install at startup.
- Add the version 2 handshake beside version 1 in `secure-channel.ts`:
  `startMeshClientHandshake` and `acceptMeshClientHello`, both returning the
  existing `SecureChannel`. The frame label becomes a constructor argument.
- `secure-channel-client.ts` and `node-server.ts` choose the handshake by `v`.
  A version 2 server resolves the client from the sealed chain, handovers
  included. `channel_ready` carries the status and roster hash of proposal
  §6, and the socket skips `auth` and `attach`. A `removed` status carries
  the signed removal. A server sends its roster only to an accepted client.
- Phone link host (`apps/desktop/src/main/remote/phone-link-host.ts`) and
  `packages/relay-client/src/phone-link.ts` accept the same handshake in the
  `channel` envelope.
- Relay (`apps/relay/src/relay-session.ts`,
  `packages/runtime/src/server/relay-node-link.ts`): a mesh room id is the
  hash of the member's public key; the relay admits its owner socket only
  after a challenge signed by that key, and limits hellos per source address.
  Pairing-secret rooms are unchanged.
- Golden vectors in `secure-channel-vectors.json`, checked against
  `node:crypto`. Tests: wrong server key, replayed hello, tampered `eph`,
  chain from another mesh, removed client, all-zero shared secret and a
  reflected signature each fail before any frame is accepted; each
  `channel_ready` status is produced and handled as specified; a `removed`
  status without a valid removal does not make the client give up; an unknown
  client receives no roster; a relay owner socket without the signature is
  refused; one source cannot exhaust a room.

Sessions and grants:

- `AuthService`: one client session row per member, keyed by mesh key
  fingerprint, created on the first accepted version 2 handshake and marked as
  a mesh session. No pairing token, refresh credential, access token or ticket.
  Suspend and pause are checked at the handshake and close live sockets when
  switched.
- Add `capability_grants(member_fingerprint, origin_member, capability_id,
  scope_json, written_by)` to `packages/runtime/src/db/schema.ts` and a grant
  service beside the lease service. `origin_member` is empty for the member's
  own capability. Add `capability_activity` for the provider's log, with the
  caller and the chain it reports.
- Enforce in `packages/runtime/src/server/rpc-dispatch.ts`: for a mesh session,
  the method's authorization rule and scope mode from the registry, including
  result filtering for lists, the session-list topic and the event stream;
  scopes for a legacy session. Apply the same check to the desktop's phone
  endpoint, replacing `phone-method-scopes.ts` for mesh sessions.
- `project.open` for a mesh session refuses the node home and key
  directories.
- `access.listGrants` and `access.setGrants`, gated by `access`. "Everything"
  never includes `access`. A provider setting switches an offered capability
  off for everyone.
- Removing a grant closes the affected topic streams and sockets and ends
  leases held through it. A roster removal also deletes the device's grants.
- Removal delivery: the removing member dials every member by its route hints
  and delivers the roster; `mesh.deliverRemoval` lets a phone ask its entry to
  do so; each member records which members confirmed.
- Tests: a mesh session with no grants completes the handshake, exchanges the
  roster and nothing else; each capability gates exactly its methods and
  cases, including a `terminal` topic refused under a `session` grant; under
  a `session` grant narrowed to Codex, creating, sending to and reading a
  Claude session is refused, a create without a harness is judged by the
  default it would get, and lists, the session-list topic and the event
  stream show no Claude session; revoking mid-stream ends the stream with an
  explicit error; a readmitted device has no grants.
- Acceptance: in the lab, with rosters and grants seeded by a development
  command, desktop A controls desktop B as a mesh member with only `fs.read`
  and `session` narrowed to Codex, and everything else answers the explicit
  not-granted error.

### 4. Admission

- Reuse the pairing room and six-digit confirmation
  (`packages/relay-client/src/pair-room.ts`, `desktop-pair.ts`,
  `apps/mobile/src/screens/desktop-pairing.tsx`). The room carries out the new
  device's public key, name and a signature over the room transcript, and
  carries back the signed entry and roster. The admitting admin receives
  `access` on the new device.
- Create-mesh and join entry points on desktop Settings, the phone, and
  `superone mesh join`. Creating a mesh states what losing the owner device
  means.
- Existing Remote Control pairings are not converted. Every device, paired or
  not, joins by code; its pairings stay independent of its membership.
- Stories for the create, join and confirm screens on phone and desktop,
  including error and expired-code states.
- Acceptance: a phone and desktops A and B join A's mesh by code, a CLI node
  joins by `superone mesh join`; all four show the same roster.

### 5. Member hosts and built-in tools

Member hosts:

- **Surface.** `node-server.ts` takes the surface from the client's entry
  (`kind`).
- **Listener.** A desktop that is a mesh member and offers any capability
  keeps its node listener and relay room up (`reconcileNodeHost`).
- **Control is not execution.** `session.create` and `session.acquireControl`
  make a client the executor only when it declares a Host Action consumer.
  The session records its executor separately from its lease holder. An
  action addressed to an executor with no live consumer fails at once.
- **Control between members.** Takeover between two principals is explicit and
  names the holder.
- **Viewer file access.** `rpc-artifacts.ts#admit` lets a member with the
  `session` grant call `artifact.stat`, `get` and `list` without being the
  controller. `session-file-resolver.ts` treats a path as local only when
  this member produced it for that session.
- **Client state.** Move `client.markSeen`, `client.markUnseen` and
  `client.appendLog` (`apps/desktop/src/main/remote/phone-methods.ts`) into
  the shared runtime. Seen state is stored by the session's host.

Built-in tools, in three parts:

- **5a. Classification.** A table of every tool in the `superone` group and
  the other controller-run groups (`apps/desktop/src/main/mcp/`,
  `packages/shared/src/environment/host-action-*-descriptors.ts`): its class
  (static, host-store, desktop-resource, desktop-specific), the stores and
  Electron APIs it touches, and whether it asks for confirmation. A read and
  its write share a class. The table goes into the capability registry and is
  reviewed before code moves.
- **5b. Static tools.** Move manuals into `packages/runtime`, served by the
  CLI node and the desktop domain from the same code, with no Host Action.
- **5c. Host-store tools.** One port per family (configuration, session
  archive with rename, tag and cleanup, automations, widget templates),
  implemented by the desktop over its stores and by the CLI node over its
  own. Confirmations become session interactions. Each family is sized from
  the table and lands separately.

- Tests: a phone that takes control of a node session, and one that creates a
  session there, cancel and re-address nothing; a static tool answers on the
  node with no desktop connected; `config_read` after `config_apply` on a
  node session reads what was written; a desktop-resource or desktop-specific
  tool with no live executor fails at once, never at the deadline; every
  tool is in exactly one class; two desktops with the same zone root viewing
  one node session do not read each other's paths as local; a non-controller
  member with `session` reads a zone file and cannot write one.
- Acceptance: a development client with a phone entry drives a session on a
  CLI node with no desktop connected; a turn that calls `read_manual` and
  `config_read` completes without a Host Action, and one that calls a browser
  tool is told at once that no desktop is taking part.

### 6. Phone connects to any desktop member

The phone keeps a single connection, to its entry. In this step the entry is
a desktop, and the phone keeps its phone-link transport and method family.

- The phone link accepts the version 2 handshake (step 3), so the phone
  connects to any desktop member without a pairing.
- Entry selection: the saved pairings list becomes the list of desktop members
  the phone may connect to. Choosing one replaces the connection, as switching
  the paired desktop does now. When the entry is unreachable the phone offers
  the others and does not switch by itself.
- Caches are keyed by entry and environment, where they are keyed by pairing
  and routed environment today.
- Tests: switching the entry disposes the old connection's feeds and leaves no
  cross-entry cache hit for two environments with equal session ids.
- Acceptance: the phone connects to desktop A, then to desktop B, without a
  scan, and on each sees that desktop's sessions and the nodes it routes to
  today.

### 7. Forwarding and passing on

**7a. Forwarding (reach, between desktops and nodes).**

- Add the `forward` capability: a member opens a tunnel to a target it can
  reach and carries sealed frames both ways, with a byte budget per tunnel.
- The consumer runs its version 2 channel through the tunnel and tells the
  host the link is relayed. The forwarder holds no keys and no lease. The
  consumer needs its own grant on the target.
- Tests: a forwarder cannot decrypt or inject; closing the forwarder surfaces
  as a route change, and the consumer realigns from its cursor.
- Acceptance: desktop B controls a CLI node reachable only through desktop
  A's SSH tunnel, with A's logs showing ciphertext only.

**7b. Passing on, one hop, any member.**

- Generalize `createPhoneRpcRouter` and `routed-phone-grants.ts` from "a
  paired phone to a node this desktop controls" to "any member to a
  capability this member holds from another", and move it into
  `packages/runtime`. The router checks the caller's grant row with that
  `origin_member` and its scope, filters lists and the shared feed per
  downstream scope, and calls the provider as itself with the caller as
  delegate.
- Signed delegations: granting a held capability signs a delegation; a member
  accepts an offer only after verifying the chain from the provider and that
  scopes only narrow. The descriptor a member serves to a client lists the
  passed-on capabilities with `origin`, scope and `path`.
- `client.markSeen` for a passed-on session is passed to its host.
- Tests: the caller is refused a passed-on capability outside its scope; an
  offer without the provider's signed step is ignored; the provider's log
  names the caller and marks the rest as reported; removing the provider's
  grant cuts the delegate off at once and withdraws the offer; `access` is
  not passed on by "everything".
- Acceptance: a node grants desktop A only Codex sessions; a phone that A
  grants everything controls a Codex session on the node through A, sees no
  Claude session in any list, and is refused when it dials the node.

**7c. Passing on, several hops.**

- The delegate a lease names and the chain a call reports become lists. Lease
  proofs, control-loss notices and idempotency keys nest per hop.
- Transcript windows, detail subscriptions and summarized content are
  re-served per hop: a middle member that received only summaries fetches
  detail from the next hop on demand.
- Path choice: the shortest reachable path whose scope covers the call;
  offers onward carry the union of what the paths cover; an offer whose chain
  contains the member itself is dropped; a call whose chain names a removed
  member is refused.
- Tests: scopes narrowed at two hops yield their intersection; a call that a
  longer path covers and a shorter one does not takes the longer one;
  removing a grant at any hop cuts off every member behind it and withdraws
  their offers; two members that grant each other everything form no loop and
  offer nothing without a provider; a three-hop session survives a middle
  member's reconnect with its transcript window and an open detail intact.
- Acceptance: node D grants only node B; B passes it to desktop A; A to the
  phone. The phone controls a session on D through A and B.

### 8. Multi-device UI

- Phone workspace (`apps/mobile/docs/agent-reference/workspace.md`): group by
  project or device with the merge rule of
  [multi-host-sidebar.md](multi-host-sidebar.md) decisions 2 and 3; device
  state on the group header; a row names its device only when it is offline.
- Entry: the Devices screen marks the entry, lists the members reached
  through it, and offers "Connect to this device" on the other desktops.
- New session: device row in the checkout chip, using
  `{ environmentId, selection }`.
- Devices screens on phone and desktop: roster, add and remove; on the
  owner's device, appoint and remove admins and hand ownership over, with the
  list of what a removed admin admitted and removed; which members confirmed
  a removal; this device's offered-capability switches, grant matrix and
  per-member suspend switch; another device's matrix when `access` is held;
  "copy grants from"; full-trust capabilities marked; a scope editor per
  grant; who wrote each grant; rows for the capabilities this device holds
  from others, with their origin and the members they go through.
- Denied and unavailable states name the provider and the reason.
- Provider activity log on desktop, with the reported part of a chain marked.
- i18n keys in `packages/shared/src/i18n`.
- Stories: roster (empty, one, long), device detail (online, offline, needs
  upgrade, no access, suspended), grant matrix (narrow, many members,
  full-trust marked, narrowed scope, passed-on rows), admin removal,
  handover, pending removal, grouped workspace, device picker, denied
  capability, activity log, in light and dark.
- Acceptance: the proposal's first six acceptance items pass on real devices,
  the node-entry part of the first excepted. Review of steps 2–4 and 7
  recorded under Progress; the gate is removed for control between members.

### 9. A node as a phone's entry

- Decide per method of `phone-methods.ts` whether it moves into
  `packages/runtime` behind a port, is replaced by a native node method the
  phone calls instead, or is unavailable on a node entry. Record the table
  here before code moves.

  | Method | On a node entry |
  |---|---|
  | `session.restore` | Moves into `packages/runtime`. Returns this node's sessions with the phone projection (`compactChatCoreState`). |
  | `session.list` | Moves. Each row's state uses the same phone projection. |
  | `session.send` | Moves behind the node send port. |
  | `session.attachment` | Moves behind the node upload port. Audio and file bytes stay in the request. |
  | `client.markSeen`, `client.markUnseen`, `client.appendLog` | Already served by the shared node RPC. The phone-entry adapter does not add a second handler. |
  | `environment.descriptor`, `environment.health` | Native node RPC. Not a phone extension. |
  | `client.pairNode`, `client.mintNodeCode` | Unavailable. Desktop pairing. No entry point. |
  | `composer.*`, `session.voice*` | Unavailable. Desktop composer and voice. No entry point. |
  | `mcpApps.*`, `widget.saveTemplate`, `files.videoPoster`, `environment.favicon`, `git.setDefaultClonePath` | Unavailable. Desktop surfaces. No entry point. |
  | `media.listProviders` | Unavailable. Not served. |
- Serve the phone link's envelope and the moved methods from the CLI node, on
  LAN and through its relay room, with the phone projection.
- Discovery: the CLI node advertises over mDNS, or the phone relies on the
  roster's route hints; choose with the transport work.
- The Devices screen offers "Connect to this device" on nodes, and lists what
  a node entry lacks.
- Tests: the phone restores, lists, sends and uploads an attachment against a
  CLI node; a method the node does not serve hides its entry point.
- Acceptance: the phone connects to a CLI node that holds a relay room, with
  no desktop running, and drives a session there.

### 10. AI services

- Serve `speech.transcribe` to members from
  `apps/desktop/src/main/speech/service.ts`, moving what a CLI node needs into
  `packages/runtime`. Audio goes up in the request; the text comes back.
- Dictation provider setting on phone and desktop: this device, or a member
  that offers and grants the capability, directly or passed on. Stories for
  the setting, including the unavailable provider.
- `speech.generate`, `media.*` and `model.chat` wait for
  [ai-gateway.md](../proposals/ai-gateway.md) to be accepted and planned; they
  are not part of this step's acceptance.
- Acceptance: phone dictation is transcribed by a model on another member; with
  the grant removed the setting shows that member as unavailable.

### 11. GUI capabilities across members

Each sub-step keeps the existing Host Action and sync-zone suites green. The
delivery record, its phase machine and rules R1–R7 are not edited.

**11a. Tools and discovery.**

- Add `environmentId` to browser, computer, device, media, speech, mini-app
  and terminal-tab tools (`packages/shared/src/environment/host-action-*-descriptors.ts`,
  `apps/desktop/src/main/mcp/`).
- Build each session's tool list from the mesh as proposal §10 describes.
- Extend `environment_get_info` with members, offered capabilities and the
  caller's grants.
- A targeted call with an agent-chosen output directory is refused with a
  message that names the provider's directory.

**11b. Targeted invocation on the session host.**

- `host_actions.controller_client_session_id` becomes the executing client
  session. `requestHostAction` takes a target member and resolves it to that
  member's client session. `claim`, `poll` and the change log admit only the
  action's target. `rebind` (`rebindSessionController`) skips targeted actions.
- At creation the host records the zone paths named in the action's arguments.
- Add `invocation.wake`. The session host dials the target and sends it when
  it enqueues a targeted action with no live consumer from that member.
- A desktop that hosts the session enqueues through the same channel in its
  domain instead of running the tool in process.
- Confirmations: a binding-authorized `invocation.raiseInteraction` lets the
  provider raise a session interaction on the host. The action's deadline and
  claim do not run while it is pending. Without that route the tool fails
  closed.
- Tests: a non-target member cannot claim, poll or see the action; a
  controller change leaves a targeted action untouched; an unanswered wake
  fails the action as `unavailable` at its deadline; a device control request
  from a provider is answered by the controller after more than the action's
  deadline and the action still completes.

**11c. Provider side.**

- On `invocation.wake`, check grants, connect to the caller and start the
  consumer and the transfer worker for that connection
  (`environment-host.ts`). Stop them when nothing is outstanding and no
  delivery is live, after an idle period.
- `host-action-executor.ts` checks the tool's capability against the grants
  for the calling member before it runs anything, answers not-granted, and
  writes the activity log.
- Tests: a wake from a member with no invocation grant opens no connection; a
  granted `browser` with an ungranted `computer` runs one and refuses the
  other.

**11d. Artifact access for a peer.**

- Add `session_artifact_peers(session_id, client_session_id, created_at)` and
  `peer_artifacts(session_id, client_session_id, relative_path, woken)` to
  the node schema. The first is written in the transaction that creates the
  first targeted action for that pair; the second at each peer commit. Remove
  both with the session and with the member.
- `rpc-artifacts.ts#admit` for a peer: `put` only under
  `<producer>/<its tag>/`, with names from the plain character set, without
  the lease; `stat`, `get`, `list` only there and on the paths recorded for
  actions it claimed; `delete` refused. `session.notifyArtifactCompleted`
  only for a path in `peer_artifacts`, once.
- `artifact-zone.ts`: for a peer, refuse an existing target when the transfer
  opens, and again in the same synchronous step as the rename, with a
  `conflict` detail that says nothing was committed.
- `artifact-transfer.ts` and the transfer worker: that refusal ends the
  delivery as abandoned in the phase it reached; it is never recorded as
  "commit unverified".
- Reclaim: the host answers a peer's "is this session gone", and only a
  deleted session is gone.
- Tests: a peer of session S cannot read, list or write session T; cannot
  write outside its own directory; cannot read an attachment original or
  another provider's file it was not handed; cannot wake the agent for a file
  it did not commit, or twice for one it did; cannot reach `.owner` or
  `.parts`; a member removed mid-upload is refused the next chunk.

**11e. Provider zone rules.**

- `zone-owner.ts`: never overwrite a marker that names anyone else, `local`
  included; refuse the call. Test with two hosts that share a session id, and
  with a remote caller naming a local session's id.
- `media-output-paths.ts#producerDir`: `<producer>/<providerTag>/` for a
  session hosted on another member. Test two providers downloading the same
  file name in one session.
- Roster members in `environment-registry.ts`, matched by `environmentId`,
  keeping the connection id of a member that was a paired environment.

**11f. Viewers.**

- `session-file-resolver.ts`: a provider path that never reached the host
  resolves to "held on that provider".
- Tool rows name the device that ran them, and show deferred, stopped and
  retry-required files as three different states. Stories for each.
- Tests: desktop C views a screenshot that provider P took for a session on
  host H, before and after a deferred upload lands.

- Acceptance: the proposal's last acceptance item, on three real machines and
  a phone. Review of 11b and 11d recorded under Progress.

### 12. Workspace capabilities for agents

- Route `terminal_*` tools by `environmentId` to another member's `terminal`
  capability.
- Add file read and write tools that target another member's `fs.read` and
  `fs.write`, with the caps the RPC already enforces.
- Acceptance: an agent on desktop A starts a build in a terminal on a CLI node
  and reads the resulting log file, with both grants required.

### 13. Fold into long-term docs

- Move the mesh, capability, grant, passing-on and routing contracts into
  `remote-node-service.md`, the phone changes into `mobile-remote-control.md`
  and the mobile manuals, the version 2 handshake and vectors into
  `relay-crypto.md`, the host, provider and viewer roles with the peer rules
  into `session-sync-zone.md`, and the new home of built-in tools into the
  feature docs listed at the top. Correct the `RoutedPhoneRpcRouter` name in
  `mobile-remote-control.md` on the way.
- Point code comments at those documents. Delete this plan and the proposal.

### 14. Close the live routing gaps

A live run on 2026-12-06 (a desktop and a CLI node in one mesh, the node
session controlled by the desktop) showed that the step 11 and 12 pieces are
tested in isolation but not connected end to end:

- A desktop reaches a node over its pairing (version 1 channel), not a mesh
  channel. The paired device key is not the member key, so the node could
  not tell which member its controller is.
- The session host read its own `capability_grants` rows (what it grants a
  member) as what that member offers it. Nothing told a session host what
  another member grants it: the pass-on fabric and `invocation.wake` /
  `connectInvocation` have no production caller.
- A grant could be written only on the desktop that shows the Devices page;
  a CLI node kept only the `access` row from joining.
- A desktop session host runs every mesh-targeted tool in process and
  ignores `environmentId`; a desktop target refuses routed `terminal_*`.
- `files_read` and `files_write` exist only in routing tables and tests.

Slices, one pull request each, in order:

- **A. Member binding and peer reports.** Over the paired connection the
  desktop signs `mesh.bind` with its member key (bound to the host and its
  client session). The host keeps the pairing's own authorization and routes
  that member's targeted actions to that client session. Each side then
  learns what the other offers and grants it: the desktop reads the host's
  own descriptor row, and reports its own with `mesh.offers` after every
  connect and after a grant, offer or block change. The session host builds
  tool advertisement, `targetAccepts` and claim grants from these reports
  (`packages/runtime/src/mesh/peer-links.ts`). The Devices page edits what a
  connected member grants this desktop with `access.listGrants` /
  `access.setGrants` on that member.
- **C. Desktop session host routing.** A desktop that hosts the session
  sends a targeted call to a node over the node's RPC instead of running it
  in process.
- **D. Terminals across members.** Routed `terminal_*` runs on the target's
  own PTYs under `terminal:operate`, with the approval raised on the session
  host.
- **E, deferred.** `files_read` and `files_write` are not agent tools, and no
  host serves `fs.read` / `fs.write`; they exist only in the routing table
  (`packages/runtime/src/mesh/target.ts`) and its tests. Routed terminals (D)
  already read and write another member's files, one approved command at a
  time. Adding the two tools is a new agent tool surface, left for later.
- **F. Collaboration launches from a node.** A node session asks its
  controller desktop to launch on another machine, checked against that
  machine's `agent` grant. Today the mailbox lives with a desktop parent, the
  desktop knows no parent on another machine, request and start need a live
  local parent, and launch planning runs git in the parent's folder. Smallest
  design, in two or three pull requests:
  1. The node forwards `session_collab_list_agents` to its controller, which
     answers with its machines, each filtered by the `agent` grant.
  2. A node session that launches on another machine moves its whole mailbox
     to the controller (refused when it already has channels on the node), and
     forwards request, start, detach, send and retrieve there. The desktop's
     grant config gains a remote parent endpoint, `remoteCollabTarget`
     resolves it, and wakes reach it with `sendToRemoteSession`.
  3. The confirmation opens on the node session through a new
     `session.requestAgentsConfirm` RPC. Grant creation and the launch
     re-check stay on the desktop. Repository facts come from the parent node
     (project snapshot, `git` status); the clone URL is the node checkout's
     `origin`, and a launch without one is refused. The forwarded request
     outlives the 120-second Host Action deadline, as `session_cleanup` does.
  Implemented in one change (see Progress). The parent endpoint is a hidden
  session row in a hidden per-machine project, so no schema change was
  needed. Instead of moving the whole mailbox, the session's mailbox is
  split: launches on its own node stay there, so channels on the node no
  longer block it. A request mixing the two is refused. Link mode and
  launching on the controller desktop itself stay refused for a node session.
- **B. Dial-back for held capabilities.** `invocation.wake` and
  `connectInvocation`, so a session's targeted Host Action reaches a
  provider the session host holds only through a chain, with no connection
  between them. Its own slice, after member dialing (a member dials another
  member's mesh room by key): the session host wakes the provider through
  the chain, the provider dials back and claims the action. The provider's
  grant check on the target side stays fail-closed, and its activity log
  names the session host and the chain. Covered by tests.

Acceptance: the step 12 acceptance, run from both a desktop session and a node
session, with the grants set from the Devices page.

## Verification

- Scoped unit tests per step, run from the affected workspace.
- Lab: `scripts/desktop-node-lab.ts` with a dev desktop, an alpha desktop and a
  local CLI node on one machine, each with its own `SUPERONE_HOME`.
- Devices: one phone, two desktops and two Linux nodes across LAN, Tailscale
  and relay-only networks, for steps 6–11.
- Wire cost: `apps/desktop/src/main/stream/wire-baseline.test.ts` must hold for
  a phone connected to a desktop over the version 2 channel.
- Reviews are a second reader going through the listed negative tests and the
  limits stated in proposal §6 and §8; the outcome is recorded under Progress.

## Progress

Local slices are in behind the experimental mesh setting. The setting stays default off: desktop settings, the CLI node settings, and the phone helper `experimentalMeshFromStored` (true only for stored `'1'`). The current contracts are also in the long-term docs named at the top. This plan and the proposal stay, because second-reader review, phone Hermes timing, and proposal §17 multi-machine acceptance were not run.

- Relay Ed25519. `apps/relay/src/mesh-owner.test.ts` signs with `node:crypto` and verifies with WebCrypto `verifyMeshOwnerProof`. The mesh room id is the full SHA-256 hex (64 characters). A bad signature closes `1008` and does not replace the live owner. The ninth hello from one source in 60 seconds is `429`. Pairing rooms are unchanged. The channel transcript re-run exited 0 (2 mesh-owner tests, plus 45 relay session tests). That pass is only this relay check.
- Phone Hermes timing of the version 2 handshake was not measured and is not passed. No mid-range Android device or iPhone was available, so no number is recorded. No native X25519 or Ed25519 backend was added. The phone path stays on `@noble/curves`.
- Second-reader review was not run and is not passed. Proposal §17 multi-machine acceptance (a phone, two desktops, two Linux nodes, LAN, Tailscale, and relay-only) was not run and is not passed.
- Roster merge, handover freeze, access-token separation, and CLI `mesh create`, `status`, and `leave` are tested, including the warning that the roster key is a file. `mesh leave` deletes the sqlite roster row as well as the file, so the next read does not publish the roster back. `mesh join` reuses the pairing room: the new device signs the room transcript, the admin sends the roster back, and a code that does not match or is not six digits records nothing. The CLI prints the roster-key warning. Without the room flags it says the command needs the pairing room and a six-digit code.
- The version 2 handshake, golden vectors, node-server accept, and mesh session upsert are tested. Grant dispatch covers an empty grant, a Codex-narrowed session (create, read, send, lists, the session-list topic, and the event stream), the default harness `claude`, a mid-stream revoke (`grant revoked`, socket close 4003, lease revoke), readmission with no grants, `project.open` refusing the node home and its key directory, and "everything" excluding `access`. A caller that is not a mesh session still uses today's scope checks.
- Admission is tested in `packages/runtime/src/server/admission.test.ts` and the desktop zone resolver in `apps/desktop/src/main/environment/session-file-resolver.test.ts` (14 tests). Joining reuses `generatePairCode` and `newPairRoomKeys`; the new device signs the room transcript; the admitting admin is stored with only `access` on the new device and receives no grant on the admin. A roster file older than the sqlite row is rewritten by the next roster read. A phone creates a session and takes control without rebinding host actions. Takeover between two mesh principals must name the holder. `browser_snapshot` and `layout_act` with no live executor reject as `no live executor` / `unavailable` before any host-action row, well under the deadline. `read_manual` answers on the session host. `config_read` after an allowed `config_apply` returns the written document; a missing confirmation route writes nothing. Every tool in `HOST_ACTION_SUPERONE_TOOL_DESCRIPTORS` is one of static, host-store, desktop-resource, or desktop-specific, and a `*_read` shares its class with `*_apply` / `*_write`. A non-controller member with `session` can `artifact.stat`, `get`, and `list`, and `artifact.put` is forbidden. A zone path is local only for the member that produced it. `client.markSeen`, `client.markUnseen`, and `client.appendLog` are served from the shared runtime and stored on the session host. The RPC surface is `phone` only when the mesh entry kind is `phone`. A desktop or node member that offers a capability keeps the listener up with no controller; a phone does not. The legacy (non-mesh) acquire-control rebind is unchanged.
- Forwarding, pass-on, the single phone entry, the devices UI and its stories, shared mesh translations, a CLI node as a phone entry, and `speech.transcribe` are tested in `packages/runtime/src/mesh/cross-member.test.ts` (6 tests) and `packages/runtime/src/server/capability-scope-parity.test.ts` (2 tests). The forwarder holds no keys and no lease. Pass-on checks each hop's grant, drops a chain that already names the member, refuses a removed member, records the direct caller and a reported chain, withdraws offers behind a revoked grant, intersects scopes, and prefers the shortest covering path. Two members that grant each other everything form no loop and offer nothing without `provide`. `access` is not passed on by `*`. `client.markSeen` for a passed-on session is delivered to the session host. The phone keeps one connection, drops the previous entry's cache, and does not switch itself when an entry is unreachable. The node phone entry serves `session.restore`, `session.list`, `session.send`, and `session.attachment` with `compactChatCoreState` and has no entry point for the methods the step 9 table leaves on the desktop. `speech.transcribe` returns text when granted; `speech.generate`, `media.image`, `media.video`, and `model.chat` are not served. Colocated stories import the production screens. `packages/ui/src/components/mesh/MeshDevicesScreen.stories.tsx` sets `component` to `MeshDevicesScreen`. `apps/mobile/src/screens/mesh-devices-screen.stories.tsx` renders `./mesh-devices-screen`. `SettingsLayout.stories.tsx` renders production `SettingsLayout`, which mounts `MeshDevicesSettingsPage`, and that page renders the same UI screen. Each of these states is a story (light and dark through the toolbar): roster empty, one, and long; device detail online, offline, needs-upgrade, no-access, and suspended; grant rows that are narrow, many, full-trust, and passed-on; admin removal; handover; pending removal; grouped workspace; device picker; denied capability; activity log; and an unavailable dictation provider. Copy is `meshDevicesEn` and `meshDevicesZh`. Desktop Storybook's dev server indexed these UI stories and the settings Devices stories. `storybook build` did not finish: Rollup rejects the `iife` worker format in `@extend-ai/react-xlsx`, which is outside these stories. The phone stories are React Native and are not in that Storybook; the phone story test renders them. Settings mounts the desktop Devices tab and the phone Devices section, including dictation, only while the experimental setting is on. The default stays off. The desktop phone RPC router stays in place; the runtime fabric is the shipped pass-on entry the tests drive.
- Targeted host actions, peer artifacts, the zone owner, producer directories, and `environmentId` routing are tested. `packages/runtime/src/mesh/targeted.test.ts` drives the host-action store and channel: only the target polls, claims, and sees the action; rebind leaves it; an unanswered wake fails as `unavailable` and names the member; an omitted `environmentId` stays on the session host; an agent output directory is refused; `files_read` and `terminal_exec` land on the target; `files_write` without `fs.write` names who would accept it (`none`). A claim carries that member's grants. `desktopHostActionExecutor` runs `browser_snapshot` under a `browser` grant and refuses `computer_click` before any tool work. `invocation.wake` opens no connection without the grant. A provider confirmation on the node session host is a `permission` interaction the controller answers with `respondPermission`; the deadline does not run and claim is refused while it is pending; after the controller allows it, past the original deadline, the action still completes. With no confirmation route the tool fails closed. The desktop session host opens that confirmation as a `permission` interaction (`mesh_confirmation`) and settles it from the controller's permission response. While experimental mesh is off, or this desktop is not in a mesh, `environmentId` stays an ordinary argument. A peer `artifact.put` is create-only under `<producer>/<tag>/` with no lease; `stat`, `get`, and `list` stay in that directory or on a handed path; `delete`, another session, an attachment original, `.owner`, `.parts`, and another provider's file are refused. `session.notifyArtifactCompleted` wakes once for a committed file. A create-only conflict says nothing was committed; the transfer worker abandons that delivery and does not record commit unverified. A removed member is refused the next chunk. A zone `.owner` marker that names anyone else, `local` included, is not overwritten. Two providers of one file name land in `download/<tag>/`. A provider path that has not reached the host resolves as `held`. `terminal_*` keeps `terminal:operate`; `files_read` and `files_write` keep `workspace:read` and `workspace:write`. The run is in the cross-member transcript (`runtime_exit:0`, `desktop_exit:0`).
- The phone wire-cost budget was re-run on a version 2 channel. `apps/desktop/src/main/stream/wire-baseline.test.ts` still measures the sealed production sender, and the fixture handshakes with `startMeshClientHandshake` / `acceptMeshClientHello` (`node:crypto`) before any application frame. The recorded live, load, history, and detail budgets still pass. The transcript is `wire-baseline.log` (`desktop_exit:0`).
- Capability-tool schemas for browser, computer, device, media, speech, mini-app, and terminal tabs declare optional `environmentId`. A session tool list built from the mesh advertises a tool the host lacks only when some member offers it and grants the host, and that description says `environmentId` is required. `environment.descriptor` lists mesh members with what they offer and what the caller holds, and `environment_get_info` carries that as text so the hardware table stays one TOON table. Devices stories cover create, join, confirm, error, expired code, and the deferred, stopped, and retry-required file states, in light and dark, on the desktop screen and on the phone screen. The desktop settings Devices tab and the phone settings section mount those screens, including dictation, only while the experimental setting is on. The default stays off.
- Production LAN and relay phone links pass a mesh acceptor into `PhoneHandshake`. A version-2 hello is admitted only while that acceptor is enabled; the relay restarts a slot on a mesh hello and still accepts the version-2 proof that follows. The phone client's `startHandshake` is version 2 when experimental mesh is on and a stored channel credential is present. Scanning or opening a `superone://mesh` pairing QR runs `startPhoneMeshJoin`. When that room returns a roster that includes this phone's signed entry, `persistPhoneMeshJoin` writes the version-2 credential and the experimental stored value. The next dial sends a version-2 hello. A roster without that signed entry stores nothing. That join run is `phone-join.log` (`mobile_exit:0`). The gating suites were re-run after that path and exited 0: roster, channel, grants, admission, cross-member (the phone dial file is 4 tests), wire baseline, and CLI. Without that record, or while the setting is off, the handshake stays version 1. There is no native X25519 or Ed25519 backend. A removal the phone cannot verify keeps the relay socket; a verified removal closes it. The node channel sends its roster only to an accepted peer whose hash differs, and the client sends its own roster on that same condition. The desktop session host routes a provider confirmation through the session permission interaction. The run is `phone-handshake.log` (`runtime_exit:0`, `relay_client_exit:0`, `desktop_exit:0`, `mobile_exit:0`), including wire-baseline, admission, and host-action. The gap retest is `skeptic-gaps.log` (`relay_client_exit:0`, `runtime_exit:0`, `mobile_exit:0`).
- Step 13 copied the contracts that are true in the code now into the long-term docs named at the top: the mesh, grants, pass-on and routing into `remote-node-service.md` §19, the phone handshake into `mobile-remote-control.md` and the mobile transport and workspace manuals, the version-2 channel and its vectors into `relay-crypto.md`, and the peer provider and viewer rules into `session-sync-zone.md` §5.5. `RoutedPhoneRpcRouter` in those manuals is now `createPhoneRpcRouter`. Code comments that described the phone entry, pass-on and peer artifacts point at those documents. The plan and the proposal are not deleted: the experimental setting is still default off, and the three items below were not run. The comment-only change is covered by `cross-member.test.ts` and `mesh-channel.test.ts` in `step13-docs.log` (`runtime_exit:0`, `relay_client_exit:0`).
- Profiles and member moves (proposal §5.1, §5.2, §9 route choice) are in behind the same setting. Leaving, joining and removal archive the active mesh under `secrets/mesh-profiles/<meshId>/` and restore the latest profile; Switch and Forget are on the Devices screen and `superone mesh profiles|switch|forget`. Local limits (`mesh-preferences.json`) cap every grant, admins' implicit `access` included, and tightening them revokes live sessions (`local-limits.test.ts`, `roster.test.ts`). A desktop or phone offers a roster key when it joins, and the owner's Make Admin uses it. `mesh.move` (prepare, commit, leave, run) carries the members a desktop may move into another mesh, returns the ones it brought when it leaves with them, and runs the join an admin phone signs for a desktop of its mesh; the instruction is checked against the trusted roster, its age and the member's `access` block (`admission.test.ts` "moving members between meshes"). `route-choice.ts` orders routes by relay legs, hops, then latency and lists who becomes unreachable when a member leaves (`route-choice.test.ts`). A CLI node that joined with a relay route keeps its own relay room (`relay-room.test.ts`). UI tests are in `UnifiedMeshRemotePage.test.tsx` and `mesh-join-desktop-sheet.test.tsx`; stories `LeaveMeshDialog`, `LeaveMeshAloneOnly`, `LeaveMeshLoading`, `JoinAnotherMeshBringAlong`, `AddDesktopAdminPhoneQr`, `MakeAdminMenu`, `MemberLockedByDevice` and `ArchivedMeshProfiles`. Limits: the unreachable list uses the links this desktop knows (direct connections and the relay rooms in the roster); members move over this desktop's existing environment connections, not yet the mesh channel; the phone adds direct links only to desktops; none of this was run across machines.
- Step 14 A (PR #383): `mesh.bind` / `mesh.offers` and the desktop peer sync. `peer-links.test.ts` covers the bind proof's refusals (another client, expired, another host, not a member, forged), bind and report over `dispatchRpc`, and unknown capability ids dropped. `mesh-peer-sync.test.ts` drives the desktop sync against a second real node home through `dispatchRpc` and its `environment.descriptor`. The Devices panel is `MeshRemoteGrantsPanel.stories.tsx`. Limits: reports live in memory; over the pairing the node applies pairing scopes, so what a node lets a desktop use is checked by the desktop against the node's report.
- Step 14 C: a desktop session host routes a targeted call naming another member through its Host Action channel (`mesh-target-route.test.ts`: queued for the member and never run in process, a refusal returned as the tool error, this desktop and its aliases stay local, a call already run for another session host stays local). Targets are members bound to this desktop; a node this desktop dialed offers no browser, computer or device capability, so those calls are refused with its report.
- Step 14 D, node to desktop: a node session's `terminal_*` naming another member is a Host Action (deadline 150 s, past `terminal_wait_for`'s 120 s). The desktop runs it on its own PTYs only for a claim with mesh grants from a member in its roster that this desktop granted Agent, and asks the session host through `invocation.raiseInteraction` before every `run` / `attach`. Saved rules do not apply (`apps/cli/src/terminal/agent-tools.test.ts`, `host-action-executor.test.ts`). Desktop to node: `terminal.tool` on the node (`agent-tools.test.ts` drives it through `dispatchRpc`: approval first, nothing runs until approved, a changed command is refused, Agent not granted or no bound member is refused), and `mesh-terminal-route.test.ts` on the desktop.
- Step 14 F: a node session launches on another machine through its controller desktop (contract in `remote-node-service.md` §13.1 and §19). Node: `apps/cli/src/session/collab-mailbox-forward.test.ts` (request forwarded as an `unsafe` Host Action with the long deadline instead of refused; the mailbox shared on approval, also with channels already on the node; not shared when not approved; a launch on the node after that runs there with no Host Action; a mixed request refused; start and detach routed by launch and child; a send to a child on the node stays there, one to a child elsewhere goes to the desktop, one without `to` goes to both; retrieve merges both mailboxes and splits `from`; refused before asking with the mesh off, no controller, or as a child of a session on the node; under another controller the node's mail still reads and the rest names the desktop; list merges the desktop's machines). `apps/cli/src/session/collaboration.test.ts` gives a continued session's successor its `mailboxHost` and its children on the node; on the desktop, `collaboration-node-parent.test.ts` continues the node parent through `continueRemoteChild` and a child's mail wakes the successor. `packages/runtime/src/session/host-action.test.ts` withdraws the action-bound confirm card when the action ends and refuses another client or session; `git-worktree.test.ts` reports unpushed work with and without an upstream. Desktop: `collaboration-mesh-check.test.ts` (refused with the mesh off, a caller outside the roster, no `agent` grant, a target report without `agent` offered or granted, or a throwing check; allowed when all hold); `collaboration-node-parent.test.ts` (remote parent resolution, hidden endpoint project, child to parent wake and retrieve, forged environment refused, approve/start/wake end to end, mesh refusal with no card or grant, a grant withdrawn during the card, an action ended with the card open creates no grant even for a late accept, no `origin` or no unpushed count refused, launches on the desktop itself, on the caller's own node and links refused, list filtered); `host-action-executor.test.ts` routes the four tools to the node-session path. The node records the launchIds the desktop approved: a launch on the node starts with no desktop connected and no Host Action, a recorded one starts on the desktop, a launchId held on both sides starts nothing, and a request reusing the other side's launchId is refused in either direction (`collab-mailbox-forward.test.ts`); the record moves with a continuation (`collaboration.test.ts`). A node session links a session with a split mailbox and the link carries mail both ways without the desktop (`collaboration.test.ts`). Limits: not run across machines; a continuation not made through the desktop leaves the desktop's channels on the old session; the routing tests use a fake owner lookup, and the real one is covered by the continuation test.
- Passing on in production (proposal §8, §9), first step: one scope module (`packages/shared/src/environment/capability-scope.ts`) replaces the four copies in the registry, the delegation chain check, the pass-on fabric and the grant store. A scope key the capability does not register fails closed when a grant is written, when it is enforced and when a chain is accepted (`capability-scope.test.ts`, `capability-registry.test.ts`, `roster.test.ts`, `local-limits.test.ts`). The fabric's tests now use the `agent` capability, the only one with a `harness` dimension.
- Passing on, second step: grants are read by origin. `listCapabilityGrants(home, member)` stays "what this device grants of its own", so a passed-on row never admits a call on the middle member itself; `listPassedOnGrants` and `effectivePassedOnGrants` read the steps, with local limits applied. `replaceCapabilityGrants` compares before and after for the origin it replaces, so removing or narrowing a step ends the member's streams; removing a member drops the steps passed on from it. `environment.descriptor` reports what the caller holds from the enforced grants (`grants.test.ts`, `admission.test.ts`).
- Passing on, third step: signed steps. `writeMeshGrants` signs a `MeshDelegation` for every grant and stores it in `capability_grants.delegation_json`; a step passed on from another member is refused unless it is held (`not_held`). `mesh.offers` carries chains in both directions, and `recordMeshPeerReport` keeps only those `acceptOfferChain` verifies. `meshOfferChains` builds what a member is offered: own steps, and held chains with this device's step added. A host tells its bound paired clients with `mesh_offers_changed`; the desktop exchanges again with its connected members, leaving out the member whose own report was the cause. Tests drive real node homes in one mesh (`delegations.test.ts`: stored step, onward grant refused until held and when wider, forged, widened and looping chains ignored, `access` only by name, narrowing and a closed link withdraw what is behind, the push and the unbind on close; `mesh-peer-sync.test.ts` on the desktop). Limits: held chains live in memory with the reports; a phone reads what it holds from the descriptor and does not verify chains yet; no call is re-dispatched yet.
- Passing on, fourth step: the router is shared. `createPhoneRpcRouter` and its control, grant and delivery helpers moved from the desktop to `packages/runtime/src/mesh/member-router.ts` as `createMemberRpcRouter`, with the next hop as a link port (`MemberLink`: the host's RPC client to another environment and its feed there). The desktop passes its connected environments as before. A CLI node now opens a route per connection too (`openRoute` on the runtime node server); it holds no link yet, so an envelope for another environment is still answered `environment_mismatch` before any other check (`member-router.test.ts`). No behaviour changed; the desktop router tests run against the moved code.
- Passing on, fifth step: routed calls follow the chain. A host admits a member's call for another environment by a step it passes on from that provider, or by `*`, and in both cases only inside a chain it holds from the provider (`route-authority.ts`); a named grant of the host's own capability no longer routes, and a target outside the roster is reached only by `*`. A pairing is not a chain, so the node must grant the desktop the capability first (a node grants only `access` when it joins). Migration for a mesh phone that reached a node through its desktop: on the Devices page grant `agent` on the node to the desktop, then pass it on to the phone or grant the phone everything. The call goes to the granter, so D→B→A→phone is re-dispatched one hop at a time and D logs B. A middle member enforces a narrowed step itself: session calls by the harness it reads from the next hop, three row lists cut, non-session calls sent on, the rest refused (`narrowedRouteMode` in the registry). Withdrawal is by member and provider (`watchMeshSteps`): the route closes, the socket stays, and bound paired clients are covered. `mesh.*` is never routed. Tests on real node homes through `createConnectionRpc` and `dispatchRpc` (`member-route-authority.test.ts`: several hops and the provider's log, narrowing by a middle member, one-hop streams, withdrawal before and after the report, a closed link answering `unavailable`, a narrowed `topic.update`, no chain, outside the roster, paired clients, an open stream closed for one provider only; `capability-registry.test.ts` for every narrowed mode). Limits: streams and control over more than one hop are refused; under a narrowed step the session-list topic and the paged `sessionList.*` reads are refused, so a phone's sidebar feed for that environment stays empty until the passing member filters feeds too (not run on a real phone); a narrowed list is paged from the provider's first 500 rows; a CLI node still has no outbound link, so node-as-middle on real devices waits for member dialing.
- Passing on, sixth step: the reported chain. An RPC envelope may carry `reported`, the members the call came through before its sender; the member router adds its caller to it on every call it sends on. The provider logs its authenticated direct caller with that list, for mesh clients and for a bound paired member (the desktop a node is paired with), and each member on the way logs its own caller with the provider. The list is logged only: a caller that names others gains nothing and is named after them, and a malformed list reads as none (`member-route-authority.test.ts`, `mesh-grant.test.ts`).
- Passing on, seventh step: the Devices page. The desktop's devices view reports what it holds from other members (`held`, from the verified chains), and the grant editor's pass-on section lists only those origins and capabilities, writes a step at the held scope, keeps `access` out of the whole-device switch, shows the path through every member with the receiver last, marks a closed link, and marks a step no chain covers. A refused step (`not_held`) is told in words. Stories: `apps/desktop/src/renderer/src/components/mesh/MeshGrantsEditor.stories.tsx` (held from a node, access only, narrowed to Codex, through another member, link closed, no longer held, step wider than held, nothing held, many origins in a narrow column), each with a play function that `MeshGrantsEditor.stories.test.tsx` runs; light, dark and the narrow column were also rendered headless. `mesh-devices-view.test.ts` builds the view on real node homes. Limits: the phone's Devices screen shows passed-on rows and their path but does not edit them; the path always reads hop by hop, since direct calls do not exist yet.
- Member dialing, first step (proposal §9): a CLI node opens its own mesh-channel links. `connectMeshMember` is a runtime RPC client over a version-2 channel signed with the member key; `createMeshMemberLinks` dials members by the relay their roster entry names (room = member key), exchanges `mesh.offers` (`exchangeMeshOffers`, now shared with the desktop's peer sync), keeps a link to a member it holds something from, redials at once on 4003, and backs off otherwise. The CLI node's member router resolves next hops over these links and answers `environment_mismatch` only for environments outside its mesh. Tests on real listeners over loopback (`member-links.test.ts`): three nodes and a phone client, D→B→A→phone through real sockets with D logging B and `[phone, A]`; D's withdrawal reaching A through B's redial; a capability told of with no own link answering `unavailable` with nothing sent; a member whose listener answers `removed` dialed once; a listener with a stale roster taking the second dial; nothing dialed once settled; a member reached through a relay room with the production dialer against the in-process test relay (one relay leg, nothing readable crosses the relay, a dropped transport withdraws nothing and the link returns); route order. Limits: not run on real devices or against the deployed relay; a member publishes no LAN or Tailscale hint yet, so every dialed link has one relay leg; the desktop does not dial (it keeps its pairing links); a dialed link carries calls only, each with one 60 s deadline, so a long clone or worktree call sent on can time out. A node now answers an envelope for another member's environment through its router (`forbidden` or `unavailable`) where it answered `environment_mismatch`.
- Member dialing, second step (proposal §9): route hints. This differs from the proposal's wording in two ways, both decided: hints are not published "with the roster entry" but signed by the member and exchanged in `mesh.offers`, held in memory; and a listener is named by a private or Tailscale address literal, not by a LAN name. A member signs where it can be reached (`route-hints.ts`: its listener's private and Tailscale addresses, its relay) with its member key, and hints are exchanged and passed on in `mesh.offers`, outside the roster. They are not a roster record because a member that does not know a record type rejects it and the roster hash covers `routes`, so old and new members would not converge; and an entry's `routes` are signed by the admin, not the member. `createMeshMemberLinks` now dials a member's listeners first (together, 3 s each, with a per-address backoff) and its relay rooms after, and moves a relay link to a listener when one answers without setting anything aside. A relay only a hint names is dialed when the device already knows it. The CLI node and the desktop's node host publish their hints. Tests: `route-hints.test.ts` (address rules, signing and handing on, forgeries and replays, which addresses are kept past the cap, removal, the change notice, no hints to a phone, the keeper, route lists) and `member-links.test.ts` (a relay link moving to the listener with a routed call answered and nothing revoked or unreachable on the way; a member learning another's address from a third and dialing it there first, with the exchange settling; a listener that refuses, and one that accepts and stays silent, neither replacing the relay link nor delaying it past the 3 s it is given). Limits: not run on real devices, a real LAN or a tailnet (the tests map private addresses to loopback listeners); hints are in memory; a desktop with no roster route is dialed by a node only where the node's own entry names the same relay or the desktop's listener is reachable; the desktop still does not dial; the member router orders paths by hops and does not compare relay legs across next hops; a phone neither publishes nor receives hints; an address is an IP literal, not the LAN name the proposal lists.
- Dial-back, first step (step 14 B, proposal §11.1): a provider held by a direct grant. A session host addresses a targeted action by liveness (`resolveMeshTarget`, shared by the CLI node and the desktop): the bound pairing session while it is connected, else the member's mesh-channel session, which it first asks to connect. The CLI node sends `invocation.wake` over its own member link and queues the action only after the answer; a failed wake fails the call at once with `unavailable`. `invocation.wake` now needs a member identity, checks the grant for every caller, and answers `unavailable` where no `connectInvocation` exists (it answered `connected: true` with nothing behind it). The desktop implements `connectInvocation`: `MemberInvocations` dials the session host with the member key (`dialMeshMember`, shared with the node's links), runs the existing consumer and executor on that connection, and takes no session lease. The target-side check is closed: every action on a member connection is checked against the desktop's own grants, a caller that cannot be placed in the mesh is refused, a narrowed grant covers no tool, and only member-addressed tools run there. Tests: `targeted.test.ts` (wake before queueing, failing at once, no wake for a connected consumer, the resolver, the wake handler, narrowed grants), `member-links.test.ts` (wake over a real link and the provider dialing back as itself; `unavailable` without a consumer), `member-invocations.test.ts` (a real listener as session host: dialed with the member key, an action claimed, run and answered, the gateway and confirmation link, redial after a close, refusals), `host-action-executor.test.ts` and `mesh-peer-grants.test.ts` (the closed checks). `targeted.test.ts` also drives the session host's real dispatch as the dialed-back member, which that host grants nothing: poll, claim, renew, confirm, a file under its own directory, respond. Limits: no run with a real session and real tools end to end, and none on real devices; the connection stays open after the mesh is switched off (calls are refused); the session host still advertises a tool whose grant is narrowed, and the provider refuses it.
- Direct calls, first step (proposal §8): the provider's side of the lease. `vouchers.ts` holds the three signed records (voucher, countersign, withdrawal), the check of a presented chain with its vouchers (`acceptMeshLease`), and the leases a connection holds. `mesh.chain` presents a chain on a mesh channel; `mesh.withdraw` takes a member's signed withdrawal. A lease serves only calls that read (`chainServesCall` in the capability registry), on the connection it was presented on, in `denyMeshGrant` and the topic feed's filter; terminals, tunnels, session files, `invocation.wake` and `access.*` still read the member's own grants only. The activity log gained a column for the verified chain. Tests (`member-route-authority.test.ts`, real node homes through `createConnectionRpc` and `dispatchRpc`): reads served and logged with the verified chain, everything else refused, a second connection of the same member refused, a pairing refused; a three-step chain needing both countersignatures and logged provider side first; two chains presented at once, each call logged with the one that serves it; a `*` chain with a narrowed middle step cut on a list, on a call that names a session and on the provider's own feed; a lease adding to the member's own narrowed grant; the first step taken back, a member withdrawing (stale voucher refused, fresh one served, the withdrawal sent again ending nothing, a withdrawal for every receiver, one naming a key outside the roster refused), a member leaving the mesh; the lease running out at 30 s after the last stamp with the stream closed and the connection still exchanging offers; a lease found ended while a call is judged, told after the refusal; and each refusal of `acceptMeshLease`. `capability-registry.test.ts` lists what a chain serves. Where this differs from the proposal's wording: session files do not reach the consumer directly yet, since `artifact.*` is admitted by its own rule, and stay hop by hop with everything that is not a read. The provider does not close the connection when a lease ends, since the same channel carries offers and the member's own grants; it closes the streams and refuses calls. A withdrawal names the receiver, not one signed step, and bars the vouchers stamped before it arrived instead of the step for good, so no clock but the provider's is compared. The Devices page shows it from the fourth step.
- Direct calls, second step (proposal §8): the members' side of the lease. `mesh.vouch` answers a member that asks for the voucher of a chain it holds through this host (`vouchMeshChain`): the provider stamps, each member in between asks its own granter over the link it has (`MeshUpstream`: the node's member links, the desktop's connected environments) and countersigns, and each answers only for a chain it offers the caller now. The answer carries the relay legs of the hop-by-hop route as advice. `keepMeshWithdrawals` runs on the CLI node and the desktop's node host: whenever the host stops passing something on (`watchMeshStepWithdrawals`, told from the same places that end routes), it signs a withdrawal and sends it toward the provider; `mesh.withdraw` sends one that is new on, except to its sender. Tests (`member-route-authority.test.ts`, D→B→A→phone over real dispatch): the voucher with both countersignatures served at D and logged with the verified chain; refused for another member's step, a changed chain, a pairing; refused when any member took its step back before the next one learned of it, when a member blocks the receiver on its own device, when the provider took its step back; `unavailable`, not a refusal, while a member's link to its granter is closed, with the lease already served left alone; no voucher for a member the host suspended or paused; a lease at D ended by A taking the phone's step back (A to B to D), by B taking A's, and by a limit set on A; and a withdrawal passed on once, never back to its sender. Left: the consumer's side with the route choice and the fallback, and the verified chain on the Devices page (fourth step).
- Direct calls, third step (proposal §9): the consumer's side, on a CLI node. `createMeshDirectCalls` gives the member router the link a read for a chain-held provider leaves over: the granter's, or one that calls the provider itself and falls back. The rule is `callsProviderDirectly` (shared `route-choice.ts`): direct once the route through the chain has a relay leg and the provider is reached with at most one. The node asks its granter for the voucher, reaches the provider over its member links (`reach`, a link kept while asked for), presents, and presents again every 10 s of use; nothing waits, and any failure sends the read through the chain and leaves the direct route alone for 30 s. The activity log now holds the verified chain in its own column (`verified_chain_json`, replacing the flag of the first step) beside what the caller reports, since a node that calls directly still reports the members behind it. Tests: `direct-calls.test.ts` (6: the lease before the first direct read, renewal at 10 s, lapse when unused, no relay on the chain, a relay leg reported by a member further along, a provider two relay legs away, each fallback and each answer that is not one, a member that does not vouch, a provider not reached or refusing the chain, a provider that went quiet); `member-links.test.ts` over real sockets (D, B, A and a phone: the first read through B, then D serving A with the verified chain `[B]` and the reported `[phone]`, A still cutting the phone to Codex, a mutation still through B, B's withdrawal stopping D at once and the phone refused, direct again after B grants again; and no direct call with the chain on one LAN or the provider out of reach); `route-choice.test.ts`. Where this differs from the proposal: the member that calls directly is the node that holds the chain; the phone behind it follows in the fifth step. A desktop does not dial members, so it sends on from member to member. Streams and control over more than one hop are still refused.
- Direct calls, fourth step: the Devices page shows the chain a provider verified. The devices view names the members of `verified` as it names the reported ones; the shared screen and the phone screen print one line for each call from `meshActivityLine` (caller, verified chain, reported chain, each only when there is one), and the desktop inspector lists the verified chain above the reported one. Stories: `MeshDevicesScreen.stories.tsx` and `mesh-devices-screen.stories.tsx` (`ActivityLog`: own grant with a reported chain, a verified chain with and without a reported one, a caller alone), `UnifiedMeshRemotePage.stories.tsx` (`SelfDesktopActivityOpen`, with a play function). Tests: the two story tests, `UnifiedMeshRemotePage.test.tsx` and `mesh-devices-view.test.ts`.
- Direct calls, fifth step (proposal §9, §17): the phone's side. The choice, the lease and the fallback moved to shared (`direct-route.ts`); the node keeps an adapter over its member links, and the phone has its own over its client (`@superone/relay-client/mesh-direct-calls`): chains from `mesh.offers`, the provider's roster entry checked against its key, the voucher from the desktop it is connected to, its own connection to the provider's relay room (`dialPhoneMeshMember`), and the client's `routeRpc` hook choosing for every call. A read both the provider and the chain refuse now keeps the lease. Tests: `mesh-direct-calls.test.ts` (8: through the desktop until served, then direct; what stays with the desktop; no relay leg, and one a member reports; mesh off, a forged entry, a one-step chain, another capability; fallback and redial after a lost connection; a provider that cannot be dialed, asked and dialed less often; a read the caller gives up; idle close and stop), `client.test.ts` (the hook), mobile `mesh-channel.test.ts` (the mesh id, the key check, the dial: room, version-2 hello, the phone's own relay unless a pairing uses the one named, no dial without a credential), `member-route-authority.test.ts` (a client as a desktop names a phone on its phone link: offers, voucher, presentation, a read), `direct-calls.test.ts` (the kept lease), and `member-links.test.ts` over real sockets: D, B, A on one LAN and a phone that counts a relay leg to A, the first read through A and B, then D serving the phone itself with the verified chain `[B, A]` and nothing reported, D cutting the phone to Codex, a mutation still through A and B, and B's withdrawal ending it at D. Limits: that test drives the phone's choice over the runtime's member client, not the phone app's client on a relay, and nothing ran on a phone. A CLI node takes no phone connection, so the phone reads directly from a desktop provider only; toward a node it dials, fails and backs off. The acceptance case names a node D, so it waits for nodes to serve phones. Only reads go direct: A and B still see what changes state, streams and control. The phone learns no LAN address of a provider, so its direct link always counts one relay leg, and it does not go direct when it reaches its desktop on the LAN unless a member behind reports a relay leg.
- Decided 2026-12-07, after the fifth step: a desktop dials members with its member key; a provider held through a chain is asked to run tools on a lease, with no wake window for each action; the desktop's uploader names a provider's files so they are delivered; a CLI node taking phone connections is a separate task, so the acceptance case "the phone calls node D directly" stays open.
- Desktop links (proposal §9, §11.1): a desktop opens its own links to members. `DesktopMemberLinks` runs `createMeshMemberLinks` with the desktop's member key for the mesh it is in, started with its listener. A member the desktop is paired with is never dialed for a link or to be told (`linked`), and a dial asked for takes nothing from what the pairing carries. The desktop's session host asks a member that is not connected to connect (`invocation.wake` over its own link) and knows a connected consumer from the member's connection to its listener; before, it failed at once. Its router sends a read for a chain-held provider to the provider itself under the node's rule, and its voucher upstream also uses a link it dialed. The direct link no longer copies its client's methods, since a desktop's client is an object of a class. Tests: `member-links.test.ts` (a paired member not dialed to keep or to tell, a failed dial leaving held paths, a link kept only while asked for), `direct-calls.test.ts` (a class client), `desktop-member-links.test.ts` over a real listener (told as itself, wake, the link reused, never dialing a paired member, closing with the setting), `desktop-mesh-targets.test.ts` (wake before queueing, failing at once, no wake for a connected consumer). Limits: no run on two real desktops.
- Dial-back for a chain-held provider (step 14 B, proposal §11.1; decided 2026-12-07: the lease decides, with no wake window per action). A session host lists a member for a capability it holds of it through a whole chain (`meshChainsFrom`, `meshTargetMembers`), and `createMeshTargetWake` (shared by the CLI node and the desktop) presents chain and voucher on its own link to the provider before every action, then wakes it when no consumer is connected. The provider takes `invocation.wake` on a lease of that connection, and before a tool reads the leases the member holds on any connection (`meshMemberLeaseGrants`, `runMemberTool`); the decision is logged with the verified chain. A refusal from the provider or from the member that vouches fails the call `forbidden`, not `unavailable`. A consumer now counts as connected only while it polls (`HostActionChannel.consumerPolling`), since a member's link that only reports offers was taken for one. A grant whose scope cannot be enforced no longer counts as held in `grantsInvocation`. Tests: `member-links.test.ts` over real sockets with three members (studio S, node A, session host M): M lists S by the chain, the first action asks A for a voucher, presents it, wakes S, S dials back and decides with the production check, a second action asks for no new voucher, A taking its step back refuses a queued action and the next call, and with A gone the lease is empty 31 s later; `targeted.test.ts` (`runMemberTool`, an unenforceable scope); `member-route-authority.test.ts` (a wake on a lease is taken for the chain's capability only); `admission.test.ts` and `desktop-mesh-targets.test.ts` (presence by polling); `mesh-peer-grants.test.ts` (a tool on a lease, logged with the chain). A provider that is also paired with the host is shown the chain on a link the host opens, without a wake (`resolveMeshTarget`), and `desktop-member-links.test.ts` covers the desktop as the host: voucher from a stub upstream, then `mesh.chain` and `invocation.wake` on the dialed link. Limits: an action already claimed when the lease ends runs to its end; an action the provider claims more than 30 s after the last voucher is refused, since a voucher is presented per request and not while an action waits; a host that holds a chain before its link to the granting member is up fails `unavailable` until it is; a narrowed chain gives no tool; no run on real devices.
- Files from a provider on a member connection (decided 2026-12-07). The desktop names a delivery for the session host when it records it (`destinationPath` in `zone-delivery.ts`): on a connection it dialed as a member the path is `<producer>/<tag>/<name>` (`providerArtifactPath`, `meshProviderTag`, both in the runtime beside the host's rule), a plain name kept and any other flattened with a mark of its path. The eager push, the reply's path and the transfer worker all read that name from the delivery row. `MemberInvocations` dials the host again for files still owed after a close, five times at most. Tests: `targeted.test.ts` (every name the desktop makes passes `admitPeerArtifact`, and the unnamed path does not), `host-action-sync.test.ts` (a screenshot put under the provider's directory with the reply naming where it landed; a deferred file carried by the worker and woken by that path; a controlled node keeps the desktop's path), `member-invocations.test.ts` (redial only while a file is owed, bounded). Limits: a file the agent names again in a later call is fetched back from the host instead of read from the local copy, and one named again before a deferred transfer landed is not found there; on a pairing bound to a member that is not the session's controller the host still refuses the file; no run on real devices.
- Review of the stack (2026-12-07), fixed in one change on top of it. A presented chain is held to the provider's own limits for every member it runs through, read when it is presented, on every call and before every tool (`leaseGrantsOf`), and its first step counts only as the provider signs it today (`grantsStepNow`), as `mesh.vouch` already required; this replaces the earlier rule that a chain stands when the provider widened its grant. The router reads a caller's member key for every call, so a paired client that proves its member with `mesh.bind` is routed for on a host that routes for members only, and a pairing that routes by itself still does. Gossip is paced: a hint with the same addresses is told to nobody, one member's changes are told on every 10 s, offer changes within 500 ms are told together, one exchange runs with a member at a time, and forwarded withdrawals go the newest for each step, four every 250 ms. A member that closes a link over a changed grant twice in a row is dialed with a backoff. Withdrawals about members no longer in the roster are forgotten. A consumer's polling record goes with its client session. A pairing that closes no longer leaves aside what the member passes over this node's own link to it. Tests: `member-route-authority.test.ts` (a block on the holder, a chain for everything under a block, a narrowed or switched-off first step with an earlier proof, bind then route on both kinds of host, withdrawals paced and none lost, memory pruned), `member-links.test.ts` (twenty re-signed hints make no exchange between the others and the last change arrives, the tool path under a block, backoff after a second close, set-aside paths asked for again), `route-hints.test.ts` (unchanged hints, pacing, gathered notices), `admission.test.ts` (the polling record). Limits: a second change of offers within 500 ms reaches peers up to 500 ms later; what one member withdraws after its first withdrawal leaves a member in between up to 250 ms later for each four steps; a member whose grants are changed twice within 30 s has its link dialed again after a wait.
- Not landed, and not passed: second-reader review of 11b and 11d, phone Hermes timing, and proposal §17 multi-machine acceptance. None of those runs happened. The plan and the proposal stay until they do.

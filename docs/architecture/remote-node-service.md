# SuperOne Persistent Remote Node Service

The headless `superone` node: what it owns, how clients reach and trust it, how
it persists and recovers, how harness runtimes are owned on it, and how it is
installed and published. Section numbers are cited from code; keep them stable.

## 1. Decision Summary

SuperOne models each local or remote node runtime instance as an execution
environment: a persistent `superone` service instance, its fixed per-user data
directory, and the Unix principal it runs as. It is not a physical machine: one
Linux host may run several isolated environments for different Unix users, and
one Unix user owns one node environment per release channel (§8). A remote
environment owns:

- projects and workspace paths
- Sessions and provider runtimes
- terminals and child processes
- filesystem and Git operations
- MCP processes and tools
- provider configuration and credentials
- durable event and message state

The remote boundary sits above `SessionManager`. A desktop must not create a
local `Session` whose `SessionBackend` happens to run remotely, because that
would split Session ownership, permissions, lifecycle, and persistence across
two processes.

SSH is a bootstrap, repair, and optional tunneling mechanism. It is not the
application protocol and does not own the node lifecycle. Product traffic uses
the same authenticated RPC protocol whether the access endpoint is direct WSS,
Tailscale, an SSH local forward, or a relay.

The production deployment target is a Linux `systemd` user service. Closing
SuperOne, dropping the network, or closing an SSH tunnel must not stop the node
or its active Agent turns.

## 2. Goals

- Operate Linux projects from the SuperOne desktop as first-class projects.
- Keep active Agent turns running while every client is disconnected.
- Reconnect and reconstruct authoritative state without relying on an in-memory
  desktop transcript.
- Support more than one client and more than one access route to a node.
- Preserve the existing Session/Harness behavior and provider identities.
- **Reuse harness implementations across local and remote.** Node harnesses
  share the same Electron-free provider core as the desktop path (`@superone/claude`,
  `@superone/codex`, …) rather than a CLI-only side track (print mode, custom
  protocol parsers). Thin host adapters (permission UI, MCP registration, spawn)
  may differ; the agent protocol and turn semantics must not.
- Keep local execution working while the two paths converge.
- Reuse the same RPC contracts for desktop, mobile, and future web clients.
- Make remote access authenticated, revocable, observable, and upgradeable.
- Isolate environments on the same host by Unix principal and stable runtime
  identity, with one fixed node data directory per principal and channel.

## 3. Non-goals

- Treating SSHFS or a mounted network filesystem as remote execution.
- Sending individual shell commands over SSH as the normal Agent runtime.
- Automatically copying provider credentials from the desktop to a node.
- Reusing the mobile remote-control room protocol as the node protocol.
- Supporting arbitrary third-party node implementations.
- High availability or automatic failover between nodes.

## 4. Prior Art

The environment model follows T3Code: one server instance is one stable
environment whose identity is independent of hostname, address and endpoint; a
known environment is client-local metadata; launch method and access method are
separate; SSH only launches the server and forwards a port; pairing credentials
differ from steady-state sessions; and a connection supervisor owns retries.
SuperOne differs in two ways: the node is supervised by `systemd` and outlives
every client and tunnel, and the desktop keeps node credentials and sockets in
Electron Main behind typed IPC instead of letting the renderer connect directly.

## 5. Architecture

```mermaid
flowchart LR
    UI[Renderer UI] --> IPC[Typed preload IPC]
    IPC --> ER[Environment Registry]
    ER --> LG[Local Environment Gateway]
    ER --> RG[Remote Environment Gateway]
    LG --> LM[Local SessionManager]
    RG --> CS[Connection Supervisor]
    CS --> RPC[Authenticated RPC Session]
    RPC --> NODE[superone]
    NODE --> RM[Node SessionRuntime]
    NODE --> TM[Terminal Manager]
    NODE --> FS[Workspace FS and Git]
    NODE --> DB[(Node SQLite and event log)]
    RM --> H[Claude Codex Cursor OpenCode ACP-Grok]
```

### 5.1 Process boundaries

`superone` is a Node.js process with no Electron dependency. It hosts the domain
services that must run where the project lives. Electron-only functions
(windows, dialogs, desktop keychain, native menus, renderer event transport)
remain in `apps/desktop`. The renderer never holds node sockets or credentials.

```text
packages/shared      @superone/shared    wire contracts: environment, auth, RPC, events, harness catalog
packages/runtime     @superone/runtime   node server core, session runtime, lease, collaboration,
                                         fs, git, workspace, harness kernel, db schema, automations, drafts
packages/claude      @superone/claude    Claude Agent SDK turn core
packages/codex       @superone/codex     Codex App Server client
packages/acp         @superone/acp       ACP client (Grok)
packages/opencode    @superone/opencode  OpenCode server + SDK client
packages/cursor      @superone/cursor    Cursor SDK turn core
packages/deepseek    @superone/deepseek  in-process dsh runtime
apps/cli             @superone/cli       node entry, RPC handlers, host adapters, systemd, CLI
apps/desktop                             Electron shell, local gateway, remote client gateway
apps/relay                               mobile remote-control relay
```

Dependency rules:

- `@superone/runtime`, harness packages and `apps/cli` never import Electron.
  Protocol, auth-client, connection-supervisor and RPC-client cores are
  platform-neutral; Electron Main and mobile supply socket and secure-store
  adapters around them.
- Cross-harness infrastructure (session, git, fs) never lives in a harness
  package; harness packages depend on `@superone/shared` and their vendor SDK.
- Hosts (`apps/cli`, desktop main) depend on cores; cores never depend on hosts.
- One package per deployable concern; no single `@superone/core`.

`apps/cli` depends on every harness package; the published `@super-one/cli`
bundles all adapters, and only the vendor native runtimes are external (§15.4,
[runtime-delivery.md](../harness/runtime-delivery.md)).

Harness reuse rule: when a harness exists on desktop, the node runs the same
provider integration through the shared core, with host concerns in thin
adapters. Node Claude turns use `ClaudeLiveSession` from `@superone/claude`
(`apps/cli/src/session/claude-turn-runner.ts`); the desktop still drives the SDK
through its own `apps/desktop/src/main/claude/claude-query.ts` and imports only
helpers from the core. `apps/cli/src/session/claude-print-client.ts` (print-mode
stream-json) is a test reference, not a product path.

### 5.2 Gateway boundary

Desktop features route through an environment-scoped gateway
(`packages/shared/src/environment/`, `apps/desktop/src/main/environment/`):

```ts
interface EnvironmentGateway {
  getDescriptor(): Promise<ExecutionEnvironmentDescriptor>
  listProjects(): Promise<ProjectSnapshot[]>
  getProject(projectId: string): Promise<ProjectSnapshot>
  subscribeEvents(input: SubscribeEventsInput): AsyncIterable<EnvironmentEvent>
  sessions: SessionGateway
  interactions: InteractionGateway
  terminals: TerminalGateway
  workspace: WorkspaceGateway
}
```

The typed sub-gateways cover complete operation families: Session
create/send/interrupt/close, permission/question/plan response, terminal
attach/input/resize/kill, file watch cancellation, and transfer cancellation.
Features must not bypass the gateway with environment-specific raw IPC.

`RemoteEnvironmentGateway` delegates to an authenticated node RPC session.
`LocalEnvironmentGateway` delegates to the desktop domain through
`InProcessRpcClient`, the same dispatcher phones use, so its Session port
serves the full family against `DesktopSessionHost`. A local session lives in
the desktop's own process, where its `Session` is the read model. The renderer
commands both hosts through one session client and reads their events through the
shared reducer; a remote session opens at a node snapshot (§9.2), and its writes
settle on the session's stream like local ones.

Local commands acquire per-window yielding leases at the IPC boundary; metadata
and read-only queries remain lease-free. Optional session/list/composer methods
are declared in shared contracts and advertised by each host's `methods`.
`DesktopSessionHost` (`node-host/desktop-session-host.ts`) supplies the desktop
implementations, including ephemeral side chats without database rows. It is the
one session host for every client of the desktop: its window, its phones and
controller desktops all see every session and are served the same methods.
Controller-only behavior (the controller record written on create, launch
settings, takeback and Host Actions) is keyed by the session's controller
record or the authenticated client, never by payload. Likewise the desktop
serves all its clients from one RPC context (`DesktopDomain.clientContext()`):
the same methods, policy and secret boundary for the window, a phone and a
controller, which differ only by who they are (lease actor, client-scoped
methods). The CLI node reports
unsupported desktop-only operations; UI controls use those capabilities rather
than a remote-key gate.
Local delivery stays on the desktop event hub, while node delivery uses its
snapshot/event follower, preventing duplicate local deltas.

UI stores use scoped references and never route by a bare project or Session ID:

```ts
type EnvironmentRef = { environmentId: string }
type ProjectRef = { environmentId: string; projectId: string }
type SessionRef = { environmentId: string; sessionId: string }
type TerminalRef = { environmentId: string; terminalId: string }
```

## 6. Domain Model

### 6.1 ExecutionEnvironment

An `ExecutionEnvironment` is one node runtime instance with a stable random
`environmentId` persisted in `<node dir>/environment-id`. The local desktop
runtime is also an environment, and has one id: its node identity's
(`<userData>/node-host/environment-id`), which its window, phones and
controllers all use (`local-identity.ts`). A desktop that had a separate local
id (`<userData>/environment-id`) before keeps it as an alias: descriptors report
it in `environmentAliases`, controllers store it with the known environment,
and lookups by environment id (`isEnvironment`, the gateway registry, the RPC
envelope check) accept it, so earlier session links keep resolving.

`ExecutionEnvironmentDescriptor` (`packages/shared/src/environment/descriptor.ts`)
carries `environmentId`, `label`, `platform { os, arch }`, `nodeVersion`,
`protocolVersion`, `capabilities`, and optionally `cliVersion`, `generations`,
`nodePublicKeyFingerprint` and `syncRoot`.

Capabilities are reported, not inferred from version strings.
`EnvironmentCapabilities` (`capabilities.ts`) lists `methods` — every RPC method
the environment serves — plus `harnessIds` and the behaviour flags that no
method names: `coldSessionResume`, `turnReattach`, `hostActionV1`, `loopbackTunnelV1`, `loopbackH2ProxyV1`. The runtime
derives `methods` from its handler table (`SHARED_RPC_METHODS`, filtered by the
ports the host supplies) and the methods a host adds (`extensionMethods`, e.g.
the CLI's drafts, artifacts, automations and archive), so the list cannot drift
from what the dispatcher answers. Clients gate a feature on `servesMethod`
(main: gateway and agent tools; renderer: `useEnvironmentServes`); an unknown
or older descriptor serves nothing.

The node persists an Ed25519 instance key (`secrets/instance.key`) and a binding
hash of hostname, Unix UID and node directory (`secrets/binding-hash`,
`packages/runtime/src/server/identity.ts`). A binding change puts the node in
`identity_conflict`: the server rejects clients with that code and the
supervisor blocks. Clients bind a known environment to both `environmentId` and
the key fingerprint, and block any endpoint that answers with a different
fingerprint. A copied node directory on another host trips the binding check.

Two isolated clones that never share a client cannot be detected, so backup/VM
restore instructions require `superone identity regenerate` before network
access. It creates a new `environmentId`, key pair, binding and pairing state
without rewriting project or Session data.

### 6.2 KnownEnvironment

A connection starts as a client-local pending profile, because a manually
entered WSS or SSH endpoint does not know its identity before the first
authenticated descriptor exchange:

```ts
interface PendingConnectionProfile {
  connectionId: string
  label: string
  endpointProfiles: EndpointProfile[]
}
```

After authentication it is atomically bound to a node identity and becomes a
`KnownEnvironment` (`known-environment.ts`) holding presentation and access
metadata, not authoritative state:

```ts
interface KnownEnvironment {
  connectionId: string
  environmentId: string
  nodePublicKeyFingerprint: string
  label: string
  endpointProfiles: EndpointProfile[]
  preferredEndpointId?: string
}
```

Binding deduplicates entries by verified identity. Every later endpoint change
or failover must return the same environment ID and fingerprint or the
connection is blocked.

Secrets are stored separately in a fail-closed platform credential store keyed
by `connectionId`, never in an ordinary SQLite row or renderer storage. The
desktop's plaintext-SQLite secret fallback is not acceptable for node
credentials; without secure storage the client keeps an explicitly temporary
in-memory session or refuses to save.

### 6.3 EndpointProfile

`EndpointKind`: `direct-wss`, `tailscale`, `ssh-forward`, `relay`, `local`.
Endpoint profiles describe access only; they never create a second environment
or duplicate its projects and Sessions. A `relay` profile carries the node's
relay room (`relay.roomId`, routing only; §11.4).

### 6.4 InstallationProfile

`InstallationProfile`: `systemd-user`, `systemd-system`, `container`, `manual`,
`nohup`, `local-electron`. Only `systemd-user` has an installer
(`apps/cli/src/systemd/install.ts`). SuperOne records how it installed a node for
diagnostics and upgrades; the node stays usable if one client forgets that
profile. A paired desktop records none: it reports itself as `local-electron`
by serving `app.update` (`DESKTOP_APP_UPDATE_METHOD`).

A node older than the desktop is brought to the desktop's version without
asking (`upgradeRemoteNode`): a CLI node paired over SSH is reinstalled and
restarted; a paired desktop is asked to update itself through `app.update`
(`{ targetVersion }`, `node:admin`). That desktop refuses when its user turned
off *Allow Paired Desktops to Update SuperOne*, or when its own update feed
offers a different version, since installing that could leave it newer than
the controller. Otherwise it downloads, prepares harnesses and restarts, and
the controller waits until it reports the target version. Either restart
continues the sessions that were running (§9.3). Other nodes get the manual
instruction.

## 7. Runtime Ownership

The node is authoritative for all state whose meaning depends on the remote
filesystem or process runtime:

| State | Authority |
|---|---|
| Node identity and capabilities | node |
| Remote projects and paths | node |
| Session metadata and transcript | node |
| Active turns and permission requests | node |
| Provider resume IDs and runtime payloads | node |
| Terminal processes and snapshots | node |
| Mini-app backends, assets, state, packages, dev registry | node |
| Git status, branches, worktrees | node |
| MCP server lifecycle | node |
| UI layout, selected environment, endpoint preference | client |
| Cached remote snapshots | client, disposable |

Mini-apps follow this same split via `@superone/runtime/miniapp`: nodes serve the 32 `miniapp.*` RPC methods (`packages/shared/src/environment/miniapp-rpc.ts`), stream live `miniappHosts` and `miniapp` topics (`packages/shared/src/environment/topics.ts`), and emit durable `miniappToolInterceptOpen` / `miniappToolInterceptClear` session events. Controller clients render WebViews under environment-scoped `superone-app://<appId>.<scopeHash>` origins and `persist:miniapp-<appId>-<envHash>` partitions, caching immutable assets by ETag and tunneling dev HMR over the node's loopback proxy when `loopbackTunnelV1` is advertised.

Desktop caches accelerate rendering but are never the recovery source. A
reconnect hydrates from the node snapshot, then resumes its event cursor.

## 8. Node Persistence

The node directory is `<personal root>/node` (`resolveNodeHome` in
`apps/cli/src/config.ts`): `~/.superone/node` for stable,
`~/.superone/alpha/node` for alpha and `~/.superone/dev/node` for dev, where the
personal root comes from `SUPERONE_HOME` or the `SUPERONE_VARIANT` baked into the
bundle (`packages/runtime/src/fs/superone-home.ts`). Stable, alpha and dev nodes
coexist per user with separate directories, ports (7788 / 7790 / 7792), systemd
units (`superone.service` / `superone-alpha.service` / `superone-dev.service`) and
command links (`superone` / `superone-alpha` / `superone-dev`); the channel table
is `NodeChannel` in `packages/shared/src/environment/client-view.ts`. SSH
bootstrap, the systemd unit, diagnostics, harness state and identity commands all
resolve the same directory for a channel.

The desktop picks the channel from its build identity
(`apps/desktop/src/main/environment/remote-data-path.ts`), never from a version
string. Stable and alpha desktops install the matching `@super-one/cli` release
from npm. Nothing is published for dev: a dev desktop (`bun run dev`) packs this
checkout with `pack:npm --variant dev` (a private package that also pins the
alpha harness manifests the dev desktop uses), uploads the tarball and installs
it with the host's npm, on every add and on **Redeploy Dev Build**. Packaged dev
builds have no checkout and cannot deploy. Add, redeploy and SSH repair refuse a
target whose node home, port or executable belongs to the stable or alpha
install (`otherNodeChannelOf`); a record paired before the dev channel existed
has to be removed and added again.

`SUPERONE_NODE_HOME` is an internal override for automated tests and the dev
labs, not a production multi-instance feature. Real multi-instance support would
need its own identity, service-unit, port and upgrade design; a path flag alone
is insufficient.

```text
<node dir>/
  environment-id
  state.sqlite
  config.json            node agent settings
  secrets/               instance.key, provider-secrets.key, binding-hash
  logs/
  runtime.json
  sync/                  session sync zone
  codex-accounts/
```

Harness runtime binaries live in the shared harness root, not here
([runtime-delivery.md](../harness/runtime-delivery.md) §5).

The schema is in `packages/runtime/src/db/schema.ts` and `database.ts`: pairing
tokens, client sessions, refresh reuse log, WebSocket tickets, idempotency
receipts, `environment_events`, terminals, projects, sessions (metadata,
`transcript_json`, pending interaction, provider resume, controller, settings),
host actions, control leases, collaboration grants/messages/cursors, harness
installations, provider credentials/bindings, automations and session providers.
SQLite runs in WAL mode with foreign keys on. Secret material lives in
owner-only files, not ordinary rows.

Durability rules:

- A durable event and the read-model change it causes commit in one SQLite
  transaction before any subscriber sees it (`EventLog.append` runs the read
  model's applier inside the transaction). The target invariant also puts the
  mutating command's idempotency receipt and the session row in that
  transaction, so a crash can never leave state without its event or a mutation
  without its receipt. The code does not meet that part yet: `SessionRuntime`
  writes the session row synchronously before appending its event, and
  `apps/cli/src/auth/idempotency.ts` runs the command under an in-memory
  in-flight lock and stores the receipt afterwards.
- Receipts are keyed `(client_identity, operation, idempotency_key)` and store a
  request-payload hash; reusing a key with a different payload returns
  `idempotency_conflict`.
- `SessionRuntime` projects every turn into the session log
  (`SESSION_DURABLE_EVENT` in `packages/shared/src/environment/session-events.ts`):
  user message, turn start/completion/interruption/error, assistant blocks,
  tool start/input/result, permission/question/plan requests and responses,
  and status changes. Durability is decided by payload (`streamingEventKey`):
  text and thinking deltas, tool input deltas, running command output and tool
  progress go to an in-memory streaming ring (`streaming-ring.ts`, 16 MiB cap)
  and are retired when their message commits (`committedStreamingMessage`);
  everything else is a durable `environment_events` row. Rows written before
  this split, one per delta, stay until compaction removes the ones that sit
  below the session's read-model checkpoint.
- Every session event carries a per-session `session_version`, contiguous
  across both tiers within the node process `epoch`; a version identifies an
  event for resume (§9.2). Rows from before versions read as their sequence.
- The read model (`packages/runtime/src/session/read-model.ts`) reduces each
  session's events with the shared chat reducer and checkpoints its messages
  and state (`session_messages`, `session_read_models`) in the committing
  transaction. After a restart it replays durable events above the
  checkpoint; a session logged before it bootstraps once from the stored
  transcript and log. `session.load`, `session.messages.list` and MCP App
  lookups read it. The session row's `transcript_json` stays the plain-text
  transcript. A disconnect loses no acknowledged semantic transition.
- Old events may be deleted only after a snapshot at or beyond their sequence
  is durable, and a cursor older than retained history receives `cursor_too_old`
  rather than a partial stream. Compaction
  (`packages/runtime/src/session/event-log-compact.ts`) does that for each
  session that has a read-model checkpoint and is not streaming or waiting on a
  permission, question, or plan: it deletes streaming-tier rows and superseded
  catalog or usage snapshots at or below the checkpoint, and it deletes every
  event of a removed session that no longer has a session row. With a retain
  window (`EVENT_LOG_RETAIN_WINDOW_MS`, 24 hours) it also deletes the session's
  other rows at or below the checkpoint that are older than the window, except
  its newest row (its version) and newest `session.turn_interrupted` (its
  reason). A session without a checkpoint keeps its whole log. The retention
  floor (`event_retention_floor` in meta) is the highest deleted sequence and
  only moves forward. `EventLog.listAfter` throws `cursor_too_old`
  (`packages/shared/src/environment/rpc.ts`) when the cursor is below that floor.
  A cursor equal to the floor is still readable, because listing is exclusive.
  An event stream answers with `resnapshot` and resumes at the durable head.
  It does the same, adding `recover` for all its topics, once a catch-up has
  read `CATCH_UP_MAX_ROWS` without reaching the head, so a far-behind cursor
  never holds the node for a whole-log replay. Topics with no logged events
  (`terminalList`, `drafts`) skip the log read entirely.
  The collaboration watcher advances each child cursor to that head instead of
  retrying the gap. Desktop and CLI nodes compact on their own
  (`scheduleEventLogCompact`): 10 s after start, then every 6 hours, when the
  database plus its WAL is at least 32 MiB or the last pass is a retain window
  old. Both use the retain window; that pass does not `VACUUM`. Settings →
  Storage runs the same compact and vacuums when free space is about 1.1× the
  file. Payload bytes can drop before the file shrinks. `session.load` and a
  stream `resnapshot` are how a client older than the floor reloads.

The desktop's in-memory `apps/desktop/src/main/session/event-seq.ts` process
epoch is not a durable cursor and is not used by this protocol.

## 9. Commands, Events, and Reconnect

### 9.1 RPC model

RPC uses schema-validated envelopes (`packages/shared/src/environment/rpc.ts`).
Mutating operations carry a client-generated idempotency key:

```ts
interface RpcCommandEnvelope<T> {
  protocolVersion: number
  requestId: string
  idempotencyKey?: string
  environmentId: string
  method: string
  payload: T
}
```

A retry with the same authenticated client and key returns the prior receipt
instead of repeating the mutation.

The client half of a connection is shared and Metro-safe
(`packages/shared/src/environment/rpc-connection.ts`): request envelopes and
their receipts, deadlines, pushed stream frames and detail packets, and
sharing of identical in-flight reads (`request-coalescer.ts`). Each client
keeps its own socket adapter for dialing, the channel and heartbeats, and
starts a new connection with each socket (the desktop's
`node-rpc-client.ts`).

The descriptor advertises protocol and database-schema generations as
`{ current, min, max }` (`PROTOCOL_GENERATION`, `DATABASE_SCHEMA_GENERATION` in
`protocol.ts`); `negotiateHandshake` blocks the connection before mutable RPC
when the ranges do not overlap. Generation 3 is the current and oldest
accepted generation; a generation 2 peer is refused, and the desktop offers
the node upgrade from the refusal's range.

#### Stop completion receipt

`session.interrupt` validates the caller's lease, signals the currently captured
execution, and waits for cancellation and runner cleanup. Duplicate Stop calls
join that work. New sends are refused with `failed_precondition` until it has
settled. A successful response is `{ ok: true, status: 'stopped' }`; errors must
reach the caller rather than being reported as success. Existing RPC idempotency
keys retain that receipt across transport retries.

The controller shows a pending stop ring from activation through the response,
including across composer remounts. A completion receipt can precede delayed
stream pushes, so it also seals the controller's known running message. A changed
turn tail fences that reconciliation from newer work. Failures keep Stop
available and preserve the running state. Older `{ ok: true }` responses mean
only delivery: the controller relies on terminal events or one delayed host
state read, never a timer alone, to reconcile missing completion.

#### Wire framing

On the encrypted channel, messages up to and including the generation
handshake are sealed JSON, so a peer of another generation can still read the
refusal. After it, each sealed frame carries a wire frame
(`packages/shared/src/environment/wire.ts`): the remote payload header (flag,
u32 size) with the JSON raw (flag 0), or DEFLATE-compressed when it is over
512 bytes. Small RPC receipts also compress when the dictionary saves bytes.
Control replies use a frozen generation-3 schema dictionary (flag
4, `wire-dictionary.ts`); it cannot depend on queued pushes because replies
may overtake them. A `session.transcriptWindow` page does not: it keeps that
encoding but waits behind the queued pushes, whose window patches were diffed
against the held window before the page. Dictionary-free DEFLATE (flag 1) remains readable. Changing
the dictionary bytes requires a new protocol generation.
Pushed messages (`stream` and `detail`) instead always deflate against the
last 32 KiB of the pushes before them (flag 3, the same header), which both
ends keep: the keys and ids every event repeats cost a back-reference, so a
recorded turn costs about half what the phone link did. Pushes travel in one
lane and are encoded in send order, which the shared history relies on. A
frame over 256 KiB is split into fragments (flag 2, u32 message id, u16
index, u16 total); fragments of one message arrive in order but may
interleave with other messages. Plain ticketed sockets carry JSON text, which
the node compresses with WebSocket `permessage-deflate` for any client that
offers it (`ws` clients do by default, so a controller of any version gets
it); sealed channel frames are ciphertext and are never deflated again.
Flag 5 is not a message: it is a loopback tunnel frame, which a plain socket
carries as a binary frame
([browser-loopback-tunnel.md](../features/browser-loopback-tunnel.md#3-tunnel-protocol)).
Compression is injected: Node uses zlib, Expo a pure-JS inflater.

Each connection sends through an outbox (`connection-wire.ts`,
`wire-outbox.ts` in `packages/runtime/src/server`): RPC replies and control
go before stream frames, frames are sealed as they leave so channel sequence
numbers follow socket order, and the socket buffer is kept under 1 MiB.
Loopback tunnel frames take a third lane behind both, sent only while the
socket holds less than 256 KiB and never counted as congestion. While
the link is behind, `openEventStream` holds new events; past 4 MiB held, a
session's streaming events are dropped and the session goes to `resnapshot`.
Durable events are never dropped.

### 9.2 Event log

Every durable environment event has a stable `eventId`, a monotonically
increasing environment `sequence` (decimal string on the wire, SQLite integer
internally), timestamp, aggregate type and ID, event type and version, payload,
and optional causation request ID. There is one sequence per environment.

On connect:

1. Authenticate and verify the expected `environmentId`.
2. Negotiate protocol and capabilities.
3. Open a session with `session.load`: its read-model state and newest
   messages, with the cursor `{ sequence, epoch, version }` they reflect.
   `before` pages older messages; `anchorId` with `direction` (`around`,
   `before`, `after`) navigates by stable message identity. `before` and `after`
   in the response bound the page. Active-turn rows outside it ride `activeTurn`
   so a completed tool absent from persisted history survives restoration.
   Desktop loads include `restore` host facts (canonical environment, worktree
   and sandbox, all active MCP App contexts), and reduced state carries queued
   messages, pending controls, Goal, usage and the realtime timeline. Async
   preparation finishes before the host reads state and its cursor; the
   connection's delivery policy shapes each message once.
4. `topic.subscribe` from that cursor with the topics to receive (scoped
   refs from `@superone/shared/environment/topics`; a `*` session id covers
   every session, and `sessionList` carries the session events that change
   the list). The node pushes frames over the WebSocket: durable events after
   the sequence merged with the ring's events after each session's version,
   then live events as they are appended. `topic.update` changes an open
   stream's topics in place; an added topic gets live events from then on, so
   a client reads its snapshot after the update is acknowledged.
5. A frame names in `resnapshot` the sessions whose missed events are gone
   (retired on commit, evicted from the ring, or lost with a node restart's
   epoch), and the same sessions as scoped topics in `recover`. The client
   reads those sessions again instead of continuing.

Every topic kind recovers its own way: a session by this cursor and
`resnapshot`; the session list, projects and drafts by snapshot plus versioned
change events (`VersionedTopicLog`, `@superone/runtime/stream`); a terminal by
output sequence plus the attach snapshot.

The desktop keeps one subscription per node (`remote-session-feed.ts`), shared
by the chat, routed phones and the collaboration watcher. It carries the union
of their interests, counted per follower: `sessionList` and `projects` while
the session list is watched, and each followed session. A follower joins once
the node applied its topic, reads its snapshot, and gets the session's events
above that version; it resumes by version across reconnects. No session reads
poll.

A desktop node pushes `sessionList` and `projects` as notices, exactly as its
phones read them: every list change whoever made it, and `session_activity`
summaries for the sidebar (running, unread). A notice snapshot (a fresh
subscribe, or changes the node no longer holds) re-reads the lists and
replaces the summaries; a row it leaves out goes idle and keeps its unread
dot (`remote-list-observer.ts`). A CLI node pushes `sessionList` the same way:
`session_list_changed` with the changed row (`upsert`, the `session.list`
row) or `remove` for membership, including a spawn child's parent, and for
order (a started turn moves the row), and `session_activity` for the row's
running state. Its `projects` topic stays on
the durable project log, and composer drafts stay on the draft stream. A
controller window showing a remote session reports the read with
`client.markSeen`, as a phone does.

Each node connection has a delivery policy (`ConnectionDelivery`,
`@superone/runtime/stream/delivery`) from the socket it came in on: a relay
slot is the `relay` tier, any socket the node accepted (a loopback forward
included) is `lan`. Over the relay, `session.load` returns the session
summarized (`summarized: true`, bulky bodies behind `remoteDetail`) and the
stream's events for it are projected the same way (`session-delivery.ts`);
a tool's streamed input is its body and is left out. Off the local link the
stream lets deltas and bookkeeping (usage, progress, stream markers,
checkpoints) wait up to one batch window (33 ms) for the next event that
cannot wait, folds adjacent deltas of a session into one envelope, and sends
no frame that the policy emptied without moving the cursor. The step 0
recordings followed over the relay stay within the phone link's frames and
bytes (`node-host-protocol.integration.test.ts`).
`session.subscribeDetail { sessionId, detailRef, subscriptionId }` answers a
row's revision-0 detail, and `detail` messages carry its later packets on the
same connection until `session.unsubscribeDetail` or the socket ends. The
event log and persisted transcripts stay complete. Transcript windows and
expanded rows belong to the socket too. When the desktop's stream comes back on
another socket, every follower reads its snapshot again (`onRealign`): the node
holds none of the old socket's windows, and a link of another tier would leave
rows half summarized.

Client acknowledgement is a delivery cursor, not a shared `read` flag.

### 9.3 Recovery guarantees

| Failure | Agent turn | PTY | Pending interaction | Recovery result |
|---|---|---|---|---|
| Client/network/SSH tunnel disconnect | continues | continues | remains pending | reconnect snapshot plus cursor resumes the same live runtime |
| Desktop-initiated node upgrade | interrupted, then continued | closes | persisted | the restart script leaves `restart-intent` in the node home; the stopping node records its running turns (their interruption logged as `node_restart`); the new build settles each cut-off reply with a durable `message_complete` and continues the turn with a model-only host wake on its provider session |
| Desktop app update (its own Restart, or `app.update`) | interrupted, then continued | closes | not restored | the quit to install records the running turns; the relaunched app settles their cut-off replies before any session loads and continues each with a model-only host wake |
| Other graceful node restart | interrupted | closes | persisted | Session remains usable; later turns resume from provider metadata (`coldSessionResume`) |
| Node or systemd crash | dies with the node cgroup | dies | persisted | startup reconciliation marks running work interrupted, keeps committed output, permits a later turn from durable resume state |
| Provider subprocess crash | current turn ends in error/interrupted | unaffected | reconciled | provider restarts for a later turn |

The node advertises `coldSessionResume: true` and `turnReattach: false`; no
harness reattaches an in-flight turn across a node restart. Continuing after an
upgrade is a new turn (`packages/runtime/src/session/restart-resume.ts`), sent
once and only after an announced stop, so a crash never resumes a turn by
itself. It is meant to go unnoticed: the cut-off reply is settled as complete
and the continuation is a model-only host wake with no bubble. A session between
turns whose background work (background commands, monitors, subagents) the stop
kills is recorded too, and its wake asks the agent to start again what the task
still needs. The node being stopped records the sessions, so continuing starts with
the first upgrade *from* a build that has it.

A disconnected client never causes permission escalation: a turn needing
approval waits for an authorized client or follows an explicit node-side timeout
that records a denial. Idle provider processes are released by the runtime
reaper while their resume metadata stays durable.

### 9.4 Fenced control leases

Interactive Session and writable terminal control use server-issued leases
(`packages/shared/src/environment/lease.ts`, `packages/runtime/src/lease/control-lease.ts`):

```ts
interface ControlLease {
  leaseId: string
  resource: SessionRef | TerminalRef
  holderClientId: string
  delegate?: string
  generation: string
  expiresAt: string
}
```

- One live control lease per resource; observers never acquire one and never
  block the holder.
- A client that relays devices acquires for each as a `delegate` (a desktop
  for each phone it routes, by device ID). Delegates of one client hold a
  resource one at a time, like separate clients. A live lease refuses every
  other acquire unless it yields to the asker (`LeaseYield`): to other
  delegates of its holder, or to any holder. Wire `yields: true` only ever
  means the first; the server normalizes it, so no client can make its lease
  yield to other clients. Only a desktop's own window holds a lease that
  yields to any holder, so its phones and controller desktops take it over
  (for sessions, subject to the takeover rule below), and the window is
  refused until they leave. Renew, release and commands check the client; the
  lease ID and generation fence its delegates.
- Lease rules follow the authenticated actor, never the transport or the
  payload (`control-context.ts` `controlActorFor`): a desktop's window
  (`window:<id>`) and phones (`phone:<device>`) are delegates of the desktop's
  own holder; a controller desktop holds leases under its own client session
  and may delegate only to the phones it relays.
- The holder renews before expiry. Disconnect does not transfer control
  instantly; the short TTL bounds takeover delay. Explicit release permits
  immediate acquisition. Revoking or suspending a client session revokes
  every lease it holds at once (`revokeHolder`, desktop and CLI nodes).
- Every mutating control command carries `leaseId` and `generation`; the node
  rejects expired, superseded or late commands even if their socket survives an
  endpoint failover.
- Permission, question and plan responses require scope plus the current
  Session lease.
- Desktop session methods (`session.recap`, `session.setGoal`,
  `session.dequeue`, `session.steer`, `session.answerAsyncQuestion`) use the
  same lease. A queued operation rechecks its admitted proof after waiting.
  `session.respondQuestion` carries dismissals and annotations;
  `session.respondPlan` uses `options.messageId` for a persisted Codex plan.
- `session.patchSettings` also carries the desktop harness's `mode`,
  `agentPreset` and `additionalDirectories`. The shared parser preserves
  explicit null resets. Hosts that do not implement these settings refuse
  them before creating a session or updating any defaults.
- `session.send` preserves native queue priority and steer, agent, input-request
  answers, model parameters and Codex permission preset, service tier and thread.
  Malformed or unsupported selections fail before a turn is appended. Queued
  admission may acknowledge before parking finishes; dequeue and steer still
  wait for that park through the shared session queue.
- A phone's `session.fork` uses the desktop's cold transcript fork. It validates
  source control before worktree creation and after async harness cloning,
  rolls back a new worktree on failure, and dedupes a lost-response retry.
- `mcpApps.request` scopes a View operation to the named session and authenticated
  phone. App invocations and conversation changes require the Session grant;
  file saves also require workspace write scope and keep their `ifMatch`.
  Approved messages use native Session admission rather than phone commands.
  Provider readiness and tool discovery revalidate control before invocation.
- Composer forms open through `composer.open` or
  `composer.openInputRequest` with the Session lease. Cancel and outcome
  collection are bound to the authenticated frontend's own view, never a
  device ID supplied in the payload. `composer.outcome` claims a settled
  result once; its idempotency receipt preserves that result for a lost-ACK
  retry.
- The lease epoch is random per node process, so a restart invalidates every
  prior lease; clients reacquire after synchronization.
- A desktop node names who holds each session (`SessionControlHolder`: its
  window, a phone or a controller desktop, with the paired name). Holder
  changes ride the session stream as `session_control_holder` events and the
  session record carries `controlHolder`; each reader sees itself as nobody.
  A headless node does the same for the client holding its lease, always as a
  `controller`. On either host, a mesh member without a pairing label is named
  by its roster entry.
  An acquire it refuses answers `failed_precondition` with
  `details.reason: 'control_held'` and `details.holder`. A controller's
  acquire takes a session from the node's window only on an explicit Take
  over (`reclaim: true`) or for a phone it relays (phones have no Take over,
  and the window yields to the node's own phones too); a phone or another
  controller holding it refuses it. No takeover is silent.
- Whichever side cannot drive a session shows "<holder> is controlling" in
  place of the composer. On the node, a session a controller drives (one the
  node started included) offers Disconnect. On the controller, a session the
  node's window drives offers Take over; one a phone or another controller
  drives is read-only; one the node took back offers Reconnect. Disconnect on
  a session the node started ends the controller's lease and the window holds
  it, so the controller sees Take over. Disconnect on a session the
  controller started takes it back:
  the node expires the lease, refuses `failed_precondition` with
  `details.reason: 'control_released'` to the controller's commands and
  ordinary acquires, and emits `remote_control_changed` on the session (its
  own UI and the controller's event log both see it). The controller watches
  until its user picks Reconnect, which acquires with `reclaim: true`; this can
  repeat. The controller's automatic acquire before a send never reclaims.
- Every collaboration child's launch task renders as "Task from <sender>". A
  child on another machine gets it with the display field
  `collaboration: { kind: 'initial_task', fromSessionTitle, fromSessionId,
  fromEnvironmentId }`: the launching session and the controller's environment,
  so its chip opens the parent on the controller rather than on the node. The
  node (desktop or CLI) keeps a session ID only together with its environment,
  falls back to the controller's pairing label when the title is absent, and
  records the result on the user message, its durable event and
  `session.messages.list` metadata. A child started by an agent on the same
  machine is named after its parent session instead.

## 10. Connection Supervision

Electron Main owns one supervisor per desired environment, built on the
platform-neutral `ConnectionSupervisorCore`
(`packages/shared/src/environment/connection-supervisor-core.ts`):

```text
available -> connecting -> synchronizing -> connected
                    |             |
                    v             v
                 backoff <----- disconnected
                    |
                 blocked            (plus offline)
```

Transient failures retry with capped exponential backoff and jitter. `auth`,
`protocol_incompatible`, `revoked`, `invalid_config`, `identity_conflict` and
`user` enter `blocked` and require user action. Resume and network-online events
trigger an immediate probe.

Every dial picks its route through `NodeRouteResolver`
(`apps/desktop/src/main/environment/node-route-resolver.ts`) over the order of
`orderNodeRoutes` (`packages/shared/src/environment/node-route.ts`): LAN
addresses mDNS reports for the node, the saved preference, then the other
profiles by path (LAN, Tailscale, direct), relay last. An SSH forward is ordered
only when it is the preferred profile, and is then opened before anything else;
an available relay never skips it. A lone stored candidate with no LAN hint (most
CLI nodes) is used without a probe. Only desktop nodes, paired with a LAN hint,
are looked up over mDNS.

Otherwise the dial races, happy-eyeballs style. The mDNS browse (at most 1.5 s)
stops waiting as soon as the target environment id answers, and an address it
reports wins as soon as its `/health` answers. Stored direct routes each take a
2.5 s `/health` identity probe while the relay presence check runs beside them;
the relay is not probed. When the relay is up, a better route still pending (or
a browse still running) gets a 250 ms grace (`LAN_RELAY_GRACE_MS`), then the
relay is taken. A probe abandoned because another route won is not a failure.
A dial loop whose supervisor was disposed or superseded stops at its next
attempt (generation check) and never marks routes failed for the live
connection.

Desktop nodes follow the phone link: LAN on the same network, otherwise
Tailscale, otherwise the relay. `/health` is unauthenticated, so it only
nominates a route; the encrypted channel proves it. When the channel, attach or
descriptor check fails on a route for a reason another route could fix, the
route is passed over for two minutes (`markFailed`) and the same dial moves on,
so a LAN that answers `/health` but not the channel (or a spoofed answer) falls
through to the relay. A lost LAN socket is a normal disconnect, so the next
dial falls through as well.

While connected off the LAN, the 30 s health check asks for a route ahead of
the current one (`betterRoute`) and upgrades make-before-break: a throwaway
connection over it must complete the channel, attach and the descriptor
identity check before the supervisor re-dials onto it. A route that fails this
is passed over and the working connection is left alone. Sessions carry over:
leases belong to the client session, and event readers resume with
`afterSequence`. The
environments list shows the live path (`EnvironmentListItem.activePath`).

Failover to another endpoint (`endpoint-failover.ts`) proceeds only after the
resolved descriptor carries the same `environmentId` and key fingerprint.

## 11. Access Methods

The desktop's local sessions use this same service. `SessionLease` derives its
control view from the domain lease and fences IPC by window identity; the phone
endpoint binds identity to the pairing. Main-process async context retains an
exact grant across waits, rather than re-acquiring when work resumes. Background
host work remains a separate trusted origin. The local Environment gateway
calls the domain through `InProcessRpcClient`, sharing the network client's RPC
resource methods; there is no separate local writer authority.

### 11.1 SSH bootstrap and forward

Desktop uses the system OpenSSH client to inherit `~/.ssh/config`, ssh-agent,
ProxyJump, host key verification and platform security updates
(`apps/desktop/src/main/environment/ssh-tunnel-manager.ts`, `ssh-forward.ts`,
`remote-install.ts`). SSH is used for host probe, preflight, node install or
upload, systemd install and status, one-time pairing-token creation, log
retrieval and `-L localPort:127.0.0.1:nodePort` forwarding.

The node binds loopback (`127.0.0.1`) by default. Closing the forward
disconnects this desktop but never stops the service. Passwords stay in memory
only; key and agent auth are preferred; host key errors are never auto-accepted.

### 11.2 Tailscale

Tailscale is the preferred direct route for personal deployments. Tailscale
identity supplements but never replaces SuperOne application auth. A `tailscale`
endpoint is an HTTP(S) base URL probed at `/health`; the desktop can suggest a
host from `tailscale status --json` (`endpoint-probes.ts`) but never uses its own
Tailscale self IP or its local Tailscale Serve state for a remote node.
Each node is responsible for its own Tailscale endpoint. A desktop node puts its
own Tailscale IPv4 address, when it has one, in its pairing code.

### 11.3 Direct WSS and the encrypted channel

The channel to a node must be encrypted, either by the transport (loopback,
SSH forward, Tailscale, a TLS reverse proxy) or by the node's encrypted channel.
Forwarded headers are not trusted by default.

A desktop's environment backend (`DesktopDomain`, `node-host/desktop-domain.ts`:
identity, the node database with auth, leases, idempotency, the event log and
Host Actions, and the session host) opens with the app and stays open until
quit, and serves its window, phones and controllers from one context (§5.2).
The controller listener (`DesktopNodeHost`) runs over it only while
controllers need it; stopping the listener cancels the Host Actions waiting on
a controller and leaves the domain up. A controller's last connection closing
ends its draft grants, MCP App calls and Codex device-code sign-in.

A desktop node listens on every interface while it serves (§11.5), but accepts
TCP peers only from private networks: loopback, RFC 1918, link-local
(169.254/16, fe80::/10), IPv6 unique-local (fc00::/7) and the Tailscale ranges
(100.64/10, fd7a:115c:a1e0::/48), IPv4-mapped forms included
(`packages/shared/src/private-network-address.ts`). Other peers are dropped on
`connection` (`startNodeServer({ allowRemoteAddress })`), before any HTTP or
channel work. The phone LAN server applies the same filter. The node also advertises
itself over mDNS as `_superone-node._tcp` with TXT `env=<environmentId>` and
`variant`; a paired desktop matches `env` to the pairing (`lan-browser.ts`).

The encrypted channel lets a node serve plain `ws://` on a LAN. It is enabled by
`startNodeServer({ secureChannel })` (`packages/runtime/src/server/node-server.ts`);
without the option nothing changes. With it, only `GET /health` stays plain:
`/v1/pair`, `/v1/token` and `/v1/ws-ticket` answer `403 channel_required`, and a
ticketed `/ws` upgrade is refused. On `/ws` the client completes the channel
handshake ([relay-crypto.md](relay-crypto.md#node-encrypted-channel)), then sends
sealed frames:

- `{ type: 'auth', requestId, path, body, accessToken? }` → `auth_result
  { requestId, status, body }`: the same pairing, refresh and ticket exchanges as
  the HTTP endpoints, with the same status codes and bodies.
- `{ type: 'attach', requestId, ticket, proof, sig }` → `attach_ok`: the WS
  ticket and device proof that a plain socket sends as upgrade headers. Before
  attach, RPC is answered with `unauthorized`; handshake plus attach must finish
  within 30 s.
- After attach, the usual `handshake` / `rpc` / `ping` messages; after the
  generation handshake they travel as wire frames ([Wire framing](#wire-framing)).

Node auth (§12) runs unchanged inside the channel. A node that accepts `auth`
frames on the socket it will attach says so with `inlineAuth: true` in
`channel_ready` and `/health`. The desktop client (`node-rpc-client.ts`,
`authorizeInline` in `node-connection-manager.ts`) then authenticates on the RPC
socket itself: a refresh with `issueTicket: true` returns the access token and
a WS ticket in one exchange, or a still-valid access token mints the ticket,
and the same socket attaches. One channel setup per connect matters most over
the relay (§11.4). A node without the flag gets the older path: the ticket is
fetched on its own short-lived channel, outside the RPC socket's handshake
timer, then the socket attaches. A failed connect aborts any auth exchange
still waiting on its socket, so a retry never joins a dead refresh. A wrong
channel secret blocks as `unauthorized`.

Channel secrets never cross the network. The node keeps one root secret
(`secrets/channel-root.key`, `loadOrCreateChannelRoot`) and derives a secret per
pairing from the pairing token id (`issueChannelCredential`). The pairing code
or QR carries the token and `{ keyId, secretHex }` out of band. The desktop
stores the credential with the device key in the safeStorage-encrypted secrets
blob (`node-credential-store.ts`). Revoking a client session does not revoke its
channel secret, but that secret only opens the channel; node auth still rejects
the revoked client. Regenerating the node identity replaces the root, so every
client must pair again.

### 11.4 Relay

The relay (`apps/relay`, the phone link's broker) carries the node encrypted
channel when two devices are on different networks. It forwards opaque frames
and never holds provider credentials or plaintext workspace data; its routing
and framing are in [relay-crypto.md](relay-crypto.md#node-channel-over-the-relay).

- The node keeps the `desktop` socket of its room open while node access is on
  (`RelayNodeHost`, `packages/runtime/src/server/relay-node-link.ts`). The room
  id is derived from the channel root (`nodeRelayRoomId`) and is not secret.
- Each client connection (an auth exchange or the RPC socket) takes a fresh
  `mobile` slot in that room (`createRelayNodeDialer`). The node hands each slot
  to `NodeServerHandle.acceptChannelSocket`, so the handshake, `auth`, `attach`
  and RPC run exactly as on a direct `/ws` socket.
- A slot closes when the node leaves or rejoins the relay (its channels are
  gone), or when the node closes the connection (`kicked` with its close code).
  The client then reconnects through the supervisor; the node's event log stays
  the recovery authority.
- The relay has no `/health` for the node; identity rests on the channel proof
  and the descriptor's environment id and key fingerprint.
- Every relay RPC costs about 0.55 s before the node does any work, and one
  channel setup over the production relay takes about 4–5 s. That is why a
  connect authenticates on the RPC socket (§11.3) and why a controlling desktop
  caches host-level reads across session switches
  ([desktop architecture](../../apps/desktop/docs/agent-reference/architecture.md#remote-host-reads)).
- Before dialing the relay, the client asks the relay's `/status` whether the
  node holds its room (the phone link's presence check,
  `@superone/relay-client/presence`), so an offline node fails in seconds
  rather than at the channel handshake timeout.
- Explicit failover (`connectWithFailover`) and re-pairing from a fresh code
  (`repairPairing` without a base URL) choose their route the same way, so a
  node reachable only through the relay recovers there.

Pairing works over the relay alone: the node pairing code (`superone-node:2:`,
`node-pairing-code.ts`) carries the node's environment id, LAN hint
(host name and port), optional Tailscale address, relay URL and room, the
single-use token and the channel credential. The desktop pairs over whichever
route resolves first. The code travels only through a phone (§11.5).

Known gap: the relay does not authenticate room members. Anyone who knows a room
id (any device that ever paired, including a revoked one) can take the room's
`desktop` socket or a slot and disrupt connections. It cannot read or forge
channel frames, so this is denial of service only.

### 11.5 Desktop pairing through a phone

A controller desktop (C) runs sessions on a controlled desktop (N). They pair
through a phone already paired with one of them; there is no code to copy and
no switch to turn on. The controlled side always confirms with six digits.

| Shown on | Settings entry | Phone is paired with | Code shown on → typed on |
|---|---|---|---|
| N | Control This Computer → Desktop → Pair New Desktop | C | phone → N |
| C | Control Other Devices → Add Desktop | N | C → phone |

Both QRs open a relay pairing room (`/pair?channel=…`) with a temporary key, like
phone pairing ([relay-crypto.md](relay-crypto.md#pairing)), and name the desktop
that shows them: `superone://pair-controller?channel&key&relay&name` on N,
`superone://pair-node?…` on C. Room frames are sealed under the temporary key;
`packages/relay-client/src/desktop-pair.ts` defines them and the phone side.

- Controller QR (`controller-pairing.ts`): N starts its node host and joins the
  room. The phone picks C, shows a code and sends `controller_request { code,
  controllerName, phoneName }`. When the person types the code on N, N mints a
  node pairing code and answers `controller_grant { nodeCode }`. The phone sends
  `client.pairNode { nodeCode, nodeName }` to C over its own link, and C pairs.
- Node QR (`environment/node-pairing.ts`): the phone picks N and sends
  `node_offer { nodeName, phoneName }`; C answers `node_challenge { code }` and
  shows the code. The phone compares the typed code itself, because it confirms
  on N's behalf: C only says which code it shows. On a match the phone sends
  `client.mintNodeCode { controllerName }` to N over its own link (N starts its host,
  mints, and notifies its user), then `node_grant { nodeCode }` to C; C pairs and
  answers `node_result { ok, error? }`.
- Either side may send `desktop_pair_rejected` to end the room.

A phone paired with a desktop can already run anything there, so it may grant
control of that desktop. C pairs a node it knows (same environment id) again in
place, keeping its connection and projects (`pairNodeFromCode`). Both commands
and both QRs need the experimental remote-nodes setting on that desktop.

N's node host has no switch. It runs while N has a controller (an unrevoked
client session), a controller QR is open, or a minted code can still be
redeemed, and stops otherwise (`reconcileNodeHost`); `remoteNodeAccessEnabled`
persists that state across restarts, and `remoteNodeAccessPort` overrides the
per-variant port without UI. N lists its controllers under Control This
Computer → Desktop; removing one revokes its client session and closes its
sockets. Its switch suspends the session instead (`client_sessions.suspended_at`):
the sockets close and refresh, access tokens and tickets fail as non-terminal
`unauthorized` (`client session suspended`), so C keeps its credential, backs
off, and reconnects once the switch is back on. Removing or suspending a controller
also ends its leases. Allow Control (the phone
link's switch) is the master switch over both: off pauses every paired session
the same way (`AuthService.setAccessPaused`) and turns paired phones away; each
device's own switch applies again once it is on. Members of a personal mesh are
not under it (§19). A phone's switch (`paired_devices.disabled`)
refuses its channel without `kicked`, which would make the phone forget the
pairing. Pairing again with the same device key replaces that device's earlier
session, and C reports its OS at pairing (`client_sessions.device_platform`) so
N can show what kind of computer it is. Development builds expose the two halves without a phone
(`nodeHost:devMintCode`, `environment:devPairNodeCode`) for
`scripts/desktop-node-lab.ts` and the e2e suite.

## 12. Authentication and Authorization

### 12.1 Pairing

1. An administrator creates a single-use pairing token on the node
   (`superone pair-create`), normally through SSH bootstrap.
2. The client generates a device key pair and exchanges the token while
   registering its public key and presentation metadata.
3. The node creates a revocable client session and returns a rotating refresh
   credential bound to the device key.
4. Refresh produces a scoped access token. Refresh requires a device proof over
   `refresh:<clientSessionId>:<unixMs>` within a 120 s window; credentials rotate
   on use, and reuse outside a 60 s grace revokes the session.
5. A WebSocket upgrade on `/ws` consumes a single-use ticket bound to the
   client session, scopes and device-key thumbprint.

Lifetimes are `AUTH_CREDENTIAL_LIFETIMES` in `packages/shared/src/environment/auth.ts`:

| Credential | Lifetime | Stored by node | Terminal transitions |
|---|---|---|---|
| pairing token | 10 minutes, one exchange | keyed hash, scopes, issuer, expiry | consumed, expired, revoked |
| client refresh family | 90 days since last use, rotates | keyed hash, device public key, scopes | rotated, reuse-revoked, admin-revoked, expired |
| access token | 15 minutes | session/revocation metadata only | expired or session-revoked |
| WebSocket ticket | 30 seconds, one `/ws` upgrade | keyed hash, proof thumbprint | consumed, expired, session-revoked |

The desktop keeps the access token and its expiry beside the refresh credential
in the safeStorage-encrypted secrets blob (`node-credential-store.ts`), so a
reconnect or quick restart inside the token's lifetime skips refresh. A node
that rejects it with a 401 other than a terminal revocation (clock skew, unknown
client session, wrong issuer) makes the desktop drop and re-save it, so the next
attempt refreshes.

Pairing tokens and tickets are consumed atomically; consumption and rotation use
compare-and-update so concurrent attempts have one winner. The node stores only
keyed hashes. Access tokens are signed by the node instance key and validated
for issuer, audience (`superone`), expiry, scope, session status and proof key.

Revoking a client session invalidates its refresh family, access tokens and
unused tickets and closes its sockets; scope changes force reconnect.
Proof-of-possession is required on every remote path so a forwarding layer
cannot replay a stolen bearer credential.

Pairing material is redacted from logs, errors, argv, shell history, SSH
diagnostics and support bundles. The SSH flow parses credentials in memory and
never embeds them in a saved command. The endpoint profile needed to rebuild a
tunnel is stored with the known environment; the credential is not.

### 12.2 Scopes

`AUTH_SCOPES`: `environment:read`, `project:read`, `project:manage`,
`session:read`, `session:operate`, `terminal:operate`, `workspace:read`,
`workspace:write`, `access:manage`, `node:admin`.

Administrative pairing grants all scopes. Later pairing flows may issue
read-only or task-limited clients without changing RPC contracts.

### 12.3 Session control

Authenticated client identity propagates to Session operations:

- observation does not imply control
- one client holds the interactive control lease for a Session (§9.4)
- background host work is a distinct trusted origin
- an Agent collaboration credential is never a node client credential

Each node Session records a controller (`controller_client_session_id`, the
pairing-level client session). Permission responses require `session:operate`,
a matching pending interaction and the current lease; they cannot be fabricated
by supplying another Session ID.

GUI-bound tools of a node Session (browser, computer use, device control) run on
the controlling desktop through the Host Action channel: a durable node-side
queue (`host_actions`) that the controller polls, claims and answers
(`session.hostActionsPoll` / `claimHostAction` / `renewHostActionClaim` /
`respondHostAction`,
`apps/desktop/src/main/environment/remote-host-action-consumer.ts`), exposed to
the node agent through a loopback MCP server
(`apps/cli/src/session/host-action-mcp-server.ts`). The channel itself
(`packages/runtime/src/session/host-action-channel.ts`) is shared by every
host that serves `session.*`; a desktop serving other devices uses it for the
mailbox tools of collaboration children whose parent is the controller. How files those tools
produce are shared between desktop and node is
[session-sync-zone.md](session-sync-zone.md).

A claim outlives the socket it was made on. The consumer sends the claim and
the response with one idempotency key per action version and resends them
after a transport loss or a local RPC deadline, so a lost reply replays the
node's receipt instead of running the tool again. A resent claim is confirmed
with a renewal before the tool runs, because the action may have ended while
the connection was down. While the tool runs, the claim is renewed every third
of its TTL, and a renewal the node refuses aborts the run.

A call for the controller is queued for its client session; the node does not
ask a controller to connect. So a desktop runs the consumer on every
connection a session can be controlled over: a pairing, a connection of its
own carried by another member, and a member link straight to the host. Only an
environment another member routes call by call has none. A mesh controller that
is connected but has not polled 15 s after it connected, or stopped polling,
fails the call at once with `unavailable` instead of at its deadline.

### 12.4 Provider credentials

Provider authentication belongs to the execution environment. A node uses its
own Claude, Codex, Cursor, OpenCode and Grok configuration; desktop credentials
are never copied implicitly. Provider API secrets are encrypted at rest with
`secrets/provider-secrets.key` (`apps/cli/src/provider/`).

On a desktop node, pairing is the trust boundary. A paired phone or controller
desktop already runs terminals and agents there, so provider writes (including
base URLs and secret environment variables) are served to it without a further
fence. Key material still stays on the desktop, only so that normal flows do
not copy keys off it: `provider.getCredentialDecrypted` and
`provider.exportBundle` are not served (a controller cannot pull providers
from it), reads mask secrets (credentials, MCP env and headers, session
provider profile secrets), and a masked secret written back keeps the stored
one. A phone and a controller get the same answers. On any host, an empty key
in an imported bundle means "unread" and keeps the stored key.

Codex login runs node-side. A remote client signs an account in with a device
code (`codex.accountLoginStart`), which ends when the client disconnects or is
revoked; only browser OAuth sign-ins, which listen on Codex's fixed callback
port, exclude one another. For an MCP server sign-in (`codex.loginMcpOauth`)
the node answers as soon as Codex has the authorization URL; the client opens
it (http(s) only) in its own browser, catches the loopback redirect and hands
it to `codex.completeMcpOauth`, which checks origin, path and state before
forwarding it to Codex's listener. The node never opens a browser. An
API-key form holds the secret briefly in renderer memory, never
persists or redisplays it, clears it after submission, and sends it through a
dedicated typed IPC path to Electron Main and then the node. Export/import of
provider configuration is a separate feature requiring explicit authorization.

## 13. Session and Harness Runtime

Remote support is an execution location, not another harness. The node catalog
(`NODE_HARNESS_DEFINITIONS` in `packages/shared/src/environment/harness-installation.ts`):

| Catalog ID | Session `HarnessId` | Runtime | Runtime source | Node turn runner |
|---|---|---|---|---|
| `claude` | `claude` | Claude Agent SDK + platform binary | `managed` | `@superone/claude` |
| `codex` | `codex` | Codex App Server platform package | `managed` | App Server over stdio |
| `cursor` | `cursor` | `@cursor/sdk`, in-process | `managed` (ships with the CLI) | `@superone/cursor` |
| `dsh` | `dsh` | `@deepseek-ai/dsh-*`, in-process | `managed` (ships with the CLI) | none |
| `opencode` | `opencode` | native OpenCode server + SDK client | `external` | `@superone/opencode` |
| `acp-grok` | `acp` | ACP client to Grok Build | `external` | `@superone/acp` |

Production turns go through `createProductionTurnRunner`
(`apps/cli/src/session/codex-turn-runner.ts`); a harness without a runner fails
closed. `simulatedHarness` is an in-memory readiness overlay for tests
(`apps/cli/src/runtime.ts`) and is never persisted.

`opencode` is an independent harness, never an ACP agent or an
`acpAgentId: opencode` shortcut. `acp-grok` is the concrete Grok catalog
identity; sessions, `capabilities.harnessIds` and the desktop `HarnessId` still
use the legacy wire id `acp` (`normalizeSessionHarnessId` in `packages/runtime/src/server/rpc-dispatch.ts`,
`HarnessManager.isSessionHarnessRunnable`). A migration to `acp-grok` must not
rewrite an arbitrary custom ACP profile to Grok without evidence that it uses
the Grok definition.

### 13.1 Runtime boundary

The node runtime (`packages/runtime/src/session/`, `apps/cli/src/session/`)
includes:

- `SessionRuntime` with SQLite persistence, control leases, queueing, idle reaper
- harness catalog, turn runners and provider runtime adapters
- permission, plan and question interactions
- collaboration grants and mailbox delivery (`packages/runtime/src/collaboration/`)
- resource RPC (`skills.*`, `mcp.*`, `hooks.*`, `agents.*`, `plugins.*` in
  `packages/runtime/src/server/rpc-resources.ts`); Claude turns merge
  project/user MCP config with the Host Action MCP server
- automations and drafts
- persistence ports and event publication

Electron callbacks become injected ports: renderer delivery becomes an event
publisher, desktop dialogs become durable interactions answered through RPC.

RPC dispatch for the shared method families (`environment`, `settings`,
`harness`, `project`, `fs`/`workspace`, `git`, `terminal`, `session`,
`collaboration`, `provider`) lives in `packages/runtime/src/server/rpc-dispatch.ts`
and runs against optional host ports (`rpc-context.ts`; `session.*` goes through
`SessionHostPort`). A host serves the families whose ports it provides, the
descriptor capabilities advertise exactly those, and any other family answers
`not_found` with `details.unsupported: true`. A port may serve part of its
family (`servedMethods`), and a host may withhold shared methods
(`unservedMethods`). `draft.*`, `mcpApps.*` and `artifact.*` are shared families
behind their own ports. The resource, `automation.*`, `sessionProviders.*` and
`codex.*` families are runtime dispatchers (`rpc-resources.ts`,
`rpc-automations.ts`, `rpc-session-providers.ts`, `rpc-codex.ts`) that each
host plugs in through `RpcContext.extensions` over its own stores; the CLI
also adds its archive and `harness.resources` there.

A desktop node serves its controllers what its window has, over the window's
own stores and probes, so a change made remotely is the change the window
would make and the window refreshes as after its own IPC:

- every session (§5.2), terminal (§14.1), draft, workspace file and watch;
- the whole `git.*` family through the runtime `WorkspaceGitService` on the
  window's login-shell runners; worktree activation and handoff take the same
  per-repository lock as the window's (`packages/runtime/src/git/repo-lock.ts`),
  and Git reads are async with a timeout so they never block the main process;
- `harness.resources` and `provider.listModels` from the window's harness
  catalog (`node-host/desktop-catalog-methods.ts`), `harness.enable` /
  `harness.disable` and `sandbox.probe`;
- `provider.*` without key material (§12.4), the resource families,
  `sessionProviders.*`, `automation.*`, `codex.*`, `mcpApps.*`, and
  `settings.get` projected from its app settings (`settings.patch` is not
  served);
- `artifact.*` rooted at its own session sync zone, `<userData>/sync`, so a
  controller's files sit with the ones produced there
  ([session-sync-zone.md](session-sync-zone.md));
- of `collaboration.*` only `listProfiles`: the mailbox stays with the
  controller that launches a child (below).

Agent collaboration runs within one environment, except that a desktop may
spawn a child or hand off to a session on a node it controls (desktop or CLI),
and link a session that runs on a CLI node, and a session on a CLI node may
launch on another machine through that desktop (below). The mailbox stays
with the initiator's desktop: a spawn child is created with `externalParent` and the
collaboration prompt (`session.create`); a handoff gets neither, only its task.
A link binds the existing session with `collaboration.linkExternalPeer` under
the session's control lease, which records the desktop peer in the session's
`externalLinks`; the node refuses it while the session has collaboration
channels of its own there, and a desktop node does not serve it. A child or
linked session sends `session_collab_send/retrieve` to the controller as Host
Actions in the `superone` group, may not launch sessions itself, cannot be
linked from its own machine, and the desktop reaches it with `session.send`
under the control lease. `session.create { continuesFrom }` creates a session that
continues another and takes over its collaboration channels on that host; for
such a child the controller passes the parent link and prompt, and the node
moves `externalParent` and `externalLinks` from the old session to the new one
([session-continuation.md](../features/session-continuation.md)). A child's retrieve is at least once: its messages are marked
read only after the node accepted the Host Action response, so a lost
response returns them again. The parent's desktop follows the child's runs
from the node event log with a cursor and the open run's state persisted per
child, across its own restarts and reconnects and the node's
(`collaboration-remote-watch.ts`; a node restart that ends a run logs
`session.turn_interrupted` and `session.reconciled`). They drive the same stop-wake and stall notice as a
local child (`apps/desktop/src/main/session/collaboration-lifecycle.ts`). A
stop wake stays recorded on the grant until it is admitted to the host's
durable `collaboration_wakes` inbox, or the child runs again. Enqueue is the
delivery acknowledgement; the parent's retrieve never controls retries.
The inbox retains stable notification IDs across restart and holds wakes while
the recipient is busy or awaiting approval. A message sent with
`session_collab_send { urgent: true }` gets one attempt into the recipient's
running turn: a harness that takes input mid-turn has the wake steered in
(desktop: the composer's queued steer; node: Claude live inject and Codex
steer); any other turn is stopped first (node reason `urgent_mail`) and the wake
runs next. That stop does not pause the inbox. A wake the turn does not take,
or a stop that fails, stays queued as ordinary mail. The urgent mark is in
memory only; after a restart no turn is running. Harness admission failures get
at most three attempts (10-second then 30-second backoff); exhaustion preserves
the payload and error and pauses the recipient without further automatic attempts. Provider failures
after admission do not re-enqueue or resend the notification. Errors and user
interruptions pause that recipient's inbox across restart; new notifications
still enqueue. Confirmed provider output resumes consumption without resetting
exhausted admission budgets.
Desktop and CLI-local admission are confirmed when the backend accepts the input, after runtime
preparation and backend rebuild, rather than when it enters Session's in-memory
send chain. Confirmation is persisted synchronously, including during graceful
shutdown. Preparation has its own durable state: a crash resumes it with the
attempt count intact, while cancellation during graceful shutdown does not
spend an attempt. The `dispatching` state starts inside the input-handoff
callback; a failure to persist its final receipt leaves an `uncertain` row on
restart and pauses automatic consumption instead of replaying potentially
executed work. If a desktop backend becomes busy during preparation, admission
returns to the inbox until a later readiness event, without spending an attempt.
Machine-restart interruptions retain their reason through event mapping and do
not pause the inbox or clear an existing error or human-stop pause. The node
also reads persisted interruption provenance when deciding whether an interrupted
recipient can accept new collaboration mail after startup reconciliation.
Before cutting the child's worktree the node fetches `origin` (`git.fetch`);
an existing checkout is fetched too.

A session on a CLI node launches on the desktop that controls it, or on
another machine through that desktop, only under the mesh rules of §19. The node forwards
`session_collab_request` to that desktop as an `unsafe` Host Action whose
deadline outlives the confirm card (`FORWARDED_COLLAB_HOST_ACTION_DEADLINE_MS`).
A launch that names no machine, or the node, stays on the node, and one
request may not mix the two; the agent asks once for each. The confirm card
opens on the node session through `session.requestAgentsConfirm`, bound to
that Host Action: the node withdraws the card when the action ends, and the
desktop creates no grant for an answer that arrives after it gave up. Grant
creation and the launch re-check stay on the desktop. Its repository facts
come from the node (the project's `repoIdentity` and `git.status` with
`divergence`); the clone URL is that checkout's `origin`, and a launch without
one is refused. The card shows the commits not pushed and the uncommitted
changes there, as for a desktop parent; a node that cannot count them is
refused. On approval the node records the
desktop in the session's `mailboxHost`, and the session's mailbox is split:
its collaborators on the node stay in the node's mailbox, those on other
machines are in the desktop's. Start and detach go to the side that holds the
launch or child they name, and a send to the side that holds `to`; a send
without `to` goes to both. The node records the launchIds the desktop
approved in `mailboxHost`: a recorded launch starts on the desktop, any other
starts on the node without contacting the desktop. A launchId belongs to one
side only: a forwarded request reusing one the node holds, or a launch on the
node reusing a recorded one, is refused, and a start of a launchId on both
sides starts nothing. A session on the node may link a session whose mailbox
is split; that link stays in the node's mailbox. Retrieve reads the node's mail and then the
desktop's, each in its own order, with `from` split between them; when the
desktop cannot be reached it returns the node's mail and says the rest could
not be read. A collaboration child of a session on the node launches nothing
elsewhere. A continuation of the session carries `mailboxHost` with its
channels; when the desktop continues it, the desktop moves its own channels to
the successor too, and the successor's wakes do not wait for a first run there
(as for a linked peer, which the desktop does not watch either). Another controller is told which desktop holds the rest. The desktop records the
node session as the grants' `remoteParent`, an endpoint row in a hidden
per-machine project (`superone-remote-endpoint:<environmentId>`), so a child's
mail and stop wakes reach the parent with `session.send` like a linked peer.
`session_collab_list_agents` on the node adds the desktop itself, with its
own profiles, and the desktop's machines. A launch that names the desktop's
environmentId runs on the desktop. The card shows it like a launch on another
machine; its grant records the planned checkout as `desktopCheckout` instead
of `remote`, so the child is a desktop session and not a mailbox row. At start
the desktop fetches its checkout of the node checkout's `origin`, or clones it
into `~/SuperOne/Projects` when it has none, and cuts the grant's branch from
the pushed base; the node's project path is never used. The child lists as a
root in the desktop's sidebar, since its parent there is only the hidden
endpoint row. A node session links a session on the desktop, or on another
machine through it, the same way: the link names that machine, and its grant
records the node session as `remoteParent` and the peer's harness. A peer on
another machine gets a hidden endpoint row in that machine's project and is
bound with `session.linkExternalPeer`, as for a desktop session's link.
(`apps/cli/src/session/collab-mailbox-forward.ts`,
`apps/desktop/src/main/session/collaboration-node-session.ts`.)

Recovery guarantees are advertised per environment (`coldSessionResume`,
`turnReattach`, §9.3). Parity means equivalent supported behavior, not identical
recovery guarantees for every harness.

### 13.2 Harness installation ownership

Adapters and protocol clients are part of the node. Runtime installation
ownership is narrower:

- SuperOne downloads only the Claude and Codex native runtimes.
- Cursor and dsh runtimes ship inside the CLI package.
- Users install and upgrade the `opencode` and `grok` executables.
- Detecting an external executable never grants permission to install, upgrade
  or delete it.
- ACP being a protocol does not make its agent executable dependency-free; one
  ACP adapter is reused while the concrete command stays user-managed.

Managed runtimes are fetched from R2 with npm fallback, verified against the
pin's SHA-256, unpacked into an immutable version directory and activated
atomically; SuperOne never mutates a globally installed CLI or runs an unpinned
global `npm install`. The mechanism is shared with the desktop:
[runtime-delivery.md](../harness/runtime-delivery.md).

For external harnesses, SuperOne resolves the configured command to an absolute
path, probes it, and persists the resolved configuration; a later probe detects
a path that disappeared or became incompatible.

### 13.3 Managed Harness release coupling

Managed runtimes follow the CLI release. They have no independent product
upgrade channel, and their upstream versions need not equal the CLI version.

- Each CLI release pins its managed runtime versions in source
  (`OFFICIAL_CLAUDE_SDK_VERSION`, `OFFICIAL_CODEX_NPM_VERSION` in
  `packages/runtime/src/harness/managed-official.ts`); `apps/cli/scripts/pack-npm.ts`
  injects the release version used for pin lookup.
- `harness enable claude|codex` installs the pin of the running CLI. It never
  resolves an upstream `latest`.
- Offline installs use a `release-manifest.json` (or `SUPERONE_HARNESS_MANIFEST`)
  pin and land under `<harness root>/releases/<cliVersion>/harnesses/<id>/`
  (`managed-release.ts`).
- External harnesses are never upgraded by the CLI, only re-probed.

Decided but not yet implemented on the node (the desktop does the equivalent
with its update pre-fetch and startup alignment gate, runtime-delivery.md §7):
upgrading the CLI moves every enabled managed harness to the new CLI's pins
without downloading disabled ones, and CLI and managed-runtime activation
succeed or roll back together, so an old CLI is never left paired with a newer,
unverified runtime.

### 13.4 Harness state and advertised capabilities

Installation, administrator intent, authentication and readiness are separate
facts:

```text
disabled -> missing -> installing -> needs_auth -> ready
                            |              |
                            v              v
                          error       incompatible
```

Transitions may skip states; an installed external binary can move from
`disabled` to `ready` after one probe.

`capabilities.harnessIds` lists only enabled and `ready` harnesses
(`readySessionHarnessIds`); the production default is empty. The administrative
catalog (`harness.list` / `harness.show`, `node:admin`) exposes
`HarnessInstallationStatus`: `id`, `runtimeSource`, `enabled`, `state`,
`runtimeVersion`, `command`, `requiresAuth`, redacted `diagnostic`.

Secrets, raw environment values, tokens and passwords never appear in the
descriptor, CLI JSON output, logs or diagnostics.

### 13.5 Harness CLI surface

`superone harness` (`apps/cli/src/session/harness-cli.ts`; `superone harness --help`
is the reference) operates on the channel's node directory and harness root; all
subcommands accept `--json`:

```bash
superone harness list | show <ID>
superone harness enable claude|codex [--artifact <FILE>]
superone harness enable cursor
superone harness enable opencode [--command <ABSOLUTE_PATH> | --server-url <URL>]
superone harness enable acp-grok [--command <ABSOLUTE_PATH>] [--arg <VALUE>]...
superone harness configure opencode|acp-grok ...   # acp-grok also --default-args
superone harness disable <ID> [--drain wait|cancel] [--timeout <DURATION>]
superone harness doctor [<ID>] | probe <ID>
superone harness repair claude|codex --artifact <FILE>
```

- `enable claude|codex` without `--artifact` reuses a runtime already on the
  host, else downloads the CLI pin (§13.3). `--artifact` is the offline path and
  must match the manifest pin's platform, architecture and digest.
- A runtime that installs but lacks provider auth is enabled with state
  `needs_auth` and is not advertised until a readiness probe succeeds.
- `enable acp-grok` defaults to `grok agent stdio`; any `--arg` replaces the
  whole default argument list. OpenCode may take `--command` or `--server-url`
  (accepted only under the node's transport-security policy).
- `configure` is transactional: the proposed configuration is probed before it
  replaces the working one. `claude` and `codex` have no `configure`.
- `disable` defaults to `--drain wait --timeout 60s`; timeout fails rather than
  killing a provider. It never deletes a managed artifact or a user-owned
  executable.
- `--env-file`, `--server-password-stdin`, `--clear-server-password`,
  `--clear-env`, `--startup-timeout` and `--initialize-timeout` are reserved and
  rejected if passed.
- There is intentionally no `harness install`, `upgrade`, `remove`, `login` or
  `add`: `enable` installs, CLI upgrade owns managed updates, provider login
  belongs to each harness integration, and third-party harness installation is
  out of scope. Models, effort, permission presets and API providers belong to
  provider or Session configuration.

### 13.6 Persistence and security requirements

Non-secret harness intent and diagnostics persist in node SQLite
(`harness_installations`). Secret environment values and server passwords belong
in the node secret store with owner-only permissions. Managed artifacts become
executable only after verification and are never selected by an untrusted
filename, unresolved environment variable or mutable upstream tag.

Harness mutations require `node:admin`. Read-only catalog status also requires
`node:admin` until a dedicated read scope exists; ordinary Session clients cannot
enable, reconfigure, repair or disable a harness. Every mutation must record the
authenticated client, previous and new state, artifact identity or executable
fingerprint, and result, without secrets.

After a successful configuration change the node reloads harness availability
for new Sessions. Existing Sessions keep their bound runtime until drain,
disable or release; a change never silently swaps the executable under an
active Session.

## 14. Terminal, Filesystem, and Git

### 14.1 Terminal

PTYs are created on the node. Terminal references are environment-scoped with
authenticated ownership; output events carry a monotonic sequence, and the node
keeps a bounded snapshot so a reconnect does not replay unlimited output.
`terminal.list` lists the host's terminals; `terminal.attach` answers the
screen and the output sequence it covers. A host whose terminal port has
`onEvent` (the desktop) pushes the terminal topics on `topic.subscribe`
streams as `terminal` messages (`topic-streams.ts`): every event of a
followed `terminal`, and row changes (created, exited, title, writer, agent
control) for `terminalList`; a reader applies output above its attach
sequence. Hosts without it (the CLI node today) serve output by
`terminal.read` polling.

Terminal writes, resize and kill require the current lease id and generation.
`terminal.acquireControl` accepts `delegate` and `yields`, with the same takeover
rules as sessions. On a desktop, local IPC and phones use the domain's one
`ControlLeaseService`: the canonical environment identifies the resource,
windows and paired phones are separate delegates of that desktop principal,
and a window's yielding lease permits a phone takeover. A second phone is
refused; the window reclaims explicitly, fencing the previous phone. IPC actors
come from the sender's `webContents.id`; phone actors come from the authenticated
pairing. A phone cannot override its delegate or yielding policy in a payload.
Control hints in attach snapshots and pushes describe the asking connection.
Lease expiry releases the displayed writer and notifies its observers; renewing
preserves the delegate and postpones expiry. A controller desktop holds
terminal leases under its own client session, and the window's yielding lease
permits its takeover too.

A controller desktop shows every terminal of a desktop node as its own tab
(`remote-terminal-controller.ts`): it reads `terminal.list` under the pushed
`terminalList` topic and follows a shown tab's output as phones do, without
polling. Only real input (keys, paste, an IME commit) takes a terminal that
nobody else holds or the node's window holds; what xterm sends on its own
(focus, device-status and mouse reports) is written only under a lease the
controller already holds. A terminal a phone or another computer holds is
read-only. Once the node's window takes a terminal back, the controller writes
again only after an explicit Take over; a lease that merely expired (the
controller slept or went offline) leaves the tab free. Both sides name the
writer on the tab.

The `terminal_*` agent tools of a node Session run on the node, against these
PTYs, and are never Host Actions
([terminal-agent-tools.md](../features/terminal-agent-tools.md)). The agent's
input is bounded by the approved command, not by a writer lease, so a client may
type into the same tab. List rows and `terminal_control_changed` carry
`agentSessionId` and `agentControl` to the controller.

### 14.2 Filesystem

Remote paths are opaque node paths. Desktop code never calls `existsSync`,
`realpath` or file watchers on them. Workspace RPC provides stat, list, read,
atomic write, search and watch, with a 10 MiB per-file cap on read/write.

The node enforces allowed project roots, normalizes real paths, rejects
traversal and symlink escapes, and applies payload and transfer limits.

A linked worktree retains its owning project's ID. Desktop resolves checkout
paths against `git.worktrees` before considering project registration. File
operations carry an optional `WorkspaceProjectRef.cwd`; the node validates it
as that project's checkout and scopes the filesystem for the request, without
adding a project row. `workspace.resolveCwd` validates and returns the checkout
root before use, so an older node cannot silently ignore `cwd` and edit the
main checkout. File inventories, skills, and git diffs use the same
checkout, so opening a suggested task does not add its worktree to the sidebar.

### 14.3 Git and worktrees

Git commands and worktree creation execute on the node. A local and a remote
clone are distinct projects even when repository identity groups them in the UI.
Worktree paths never cross environments. Each host applies the
repository's own [worktree space settings](../features/worktree-space.md) when
it creates one. `git.clone` without a parent directory
clones into the node's `agent.projectsDir` setting (default
`~/SuperOne/Projects`), which is where a remote collaboration launch puts a
repository the node lacks; matching uses the normalized origin URL of
`ProjectSnapshot.repoIdentity`. `ifExists: 'reuse-or-rename'` is the same on
the local host and the node. A directory is reused only when it is itself the
git toplevel and its normalized origin matches, including a numbered sibling
such as `name-2`. Otherwise the clone goes to the first free `name`, `name-2`,
`name-3`. The local host returns `reused` on that result, the same field the
node returns.

A session stores `{ environmentId, selection }` (`local`, `existing`, or
`create`). A remote worktree path stays `remote:<connectionId>:<hostPath>`.
The desktop branch picker lists local branches only. A failed read is
`{ local: [], error }` rather than an empty repository. The node's `git.fetch`
stays for collaboration; the desktop picker does not fetch or create a branch
from a remote-tracking ref. The sidebar loads project lists only for
environments that are connected or need an upgrade, in parallel, and leaves
offline, disconnected, and connecting buckets empty.

### 14.4 Session artifacts

Each Session has a sync zone mirrored between the controlling desktop and the
node (`<node dir>/sync/<sessionId>/`; on a desktop node its own
`<userData>/sync/<sessionId>/`) so Host Action outputs and agent-written
files are readable on both sides; see [session-sync-zone.md](session-sync-zone.md).

### 14.5 Drafts

`draft.*` (`packages/runtime/src/server/rpc-drafts.ts`) serves a host's unsent
composer drafts through `DraftControl` (`@superone/runtime/drafts`), the same
authority the desktop window writes through. A composer takes a draft's lease
with `draft.open` (refused when `expectedUpdatedAt` is stale or another client
holds it), writes with `draft.upsert` under its `leaseId` (or `open: true` for
a draft it just minted) and releases it with `draft.close`; a plain upsert,
such as a controller's outbox, writes while nobody holds the draft. Leases
belong to the client session. Draft notifications omit attachment bytes; relay
autosaves are coalesced at most every 5 s, while LAN delivers each save. A
desktop's versioned `topic` notice declares the compacted draft span with
`afterVersion` and its final cursor. Clients check that span against the version
they applied; lease/delete changes remain immediate. Hosts without a versioned
workspace log deliver these changes as `draft` messages.

On a desktop, `draft.open` first flushes the existing composer and refuses the
handover if saving fails. Opens and writes use idempotency receipts; a repeated
open whose lease was discarded after disconnect reacquires a live grant, while
a repeated save never reapplies stale text. Disconnect releases only that
phone's draft grants and composer views; a controller desktop's draft grants
end when its last connection closes.

A controller carries the draft association when a node assigns a new session
ID. Preparing an unsent session for voice or media retains its draft marker;
a typed send that already staged its user message must not restore that marker.
Consuming an opened draft sends its `leaseId` through the desktop environment
API to `draft.delete`, then forgets the lease after deletion succeeds. Hiding a
row in the renderer alone does not consume the node's durable draft.

`session.create` may carry `draftId` and `draftLeaseId`, so two devices cannot
both start a session from one draft; the host checks the lease before it
creates anything. A phone keeps its drafts on the host it is paired with, so
when it creates a session on another member that host's router
(`member-router.ts`) checks the lease against its own `DraftControl` and sends
the create on without the draft fields, which the next hop could not check: it
holds neither the draft nor the lease.

## 15. Installation, Service Lifecycle, and Upgrade

The Linux installation provides:

- pinned `@super-one/cli` versions installed with npm (§15.2)
- a `systemd` user unit (`packages/runtime/src/server/systemd-unit.ts`)
- linger detection
- explicit Unix-account binding, data and log paths
- preflight checks for runtime and native dependencies
- `start`, `status`, `version`, `install-systemd`, `uninstall-systemd`,
  `systemd-status`

### 15.1 Public packages and binary name

Runtime packages publish to the public npm organization `super-one`
(`PUBLIC_CLI_PACKAGE`, `PUBLIC_CLI_BIN` in `packages/shared/src/environment/publish.ts`
and `apps/cli/scripts/pack-npm.ts`).

| Role | Name |
|---|---|
| Headless node CLI | `@super-one/cli` (public) |
| Monorepo workspace | `@superone/cli` (private) |
| Global binary | `superone` (`superone-alpha` for alpha installs by the desktop) |

Only the CLI is published; workspace packages such as `@superone/shared` are
bundled into it. User-facing docs, install commands and desktop remote install
always use the public names.

```bash
npm install -g @super-one/cli
superone start
superone pair-create
```

Publish policy:

- the package is public (`--access public`)
- the CLI uses semver in lockstep with the desktop version
- the desktop pins an exact CLI version when installing remotely and never
  installs a bare `latest` or channel tag (§15.4)
- the CLI never imports Electron

### 15.2 Install paths (registry, dev package)

SSH is only a bootstrap channel. The host's npm always installs `superone`
(`apps/desktop/src/main/environment/remote-install.ts`) into
`<remote root>/npm` without root and links it into `~/.local/bin/<superone|superone-alpha|superone-dev>`:

| Path | When | Package |
|---|---|---|
| registry | Stable and alpha desktops | `npm install -g --prefix <remote root>/npm @super-one/cli@<exact>` |
| dev package | Dev desktop (`bun run dev`), on add and **Redeploy Dev Build** | This checkout packed with `pack:npm --variant dev`, uploaded to `<remote root>/downloads`, SHA-256 verified, installed the same way and then deleted |

Rules:

1. Discovery looks only at the channel's own install paths
   (`<remote root>/npm/bin/superone`, `~/.local/bin/<bin>`, and
   `<remote root>/current/bin/superone` left by older tarball installs). On
   stable and alpha, an install at the desktop's version is reused; an older or
   unreadable one is upgraded; a newer one asks the user to update the desktop
   (`decideRemoteCliAction` in `packages/shared/src/environment/cli-version.ts`).
   A dev desktop always redeploys, because an equal version says nothing about
   the code.
2. The destination field alone suffices when SSH key auth works. Advanced
   options pin a version, node home or port.
3. Both paths share the post-install bootstrap: start the node on loopback, mint
   a pairing token in memory, open the local forward, pair.
4. Preflight requires Node.js >= 22.13.0 (`MIN_CLI_NODE_VERSION`) and npm. The
   probe compares the full version, including version-manager candidates, so
   Node 20 and Node 22.0–22.12 are rejected before install. The install runs
   `npm install -g --engine-strict`, so npm also refuses a host that misses a
   dependency engine before native compilation. A missing systemd is a warning.
   When npm has no compatible prebuild for `better-sqlite3` or `node-pty`, the
   host needs Python 3, make, and a C++ compiler (Debian/Ubuntu: `python3` and
   `build-essential`).

### 15.3 npm package and launcher

`apps/cli/scripts/pack-npm.ts` bundles the CLI and the workspace packages into
one ESM file. Native addons and the Claude/Cursor Agent SDKs stay npm
dependencies, so the host's npm installs their platform packages. The package
declares `engines.node` of `>=22.13.0`, and its launcher refuses an older Node
before loading the CLI. esbuild targets `node22`; the runtime floor stays
22.13.0.

### 15.4 Release channels, npm dist-tags, and CI publish

SuperOne ships two channels, alpha and stable (`apps/desktop/variants.json`
also has `dev`, which never publishes). npm expresses channels with semver
pre-release identifiers and dist-tags; it has no pointer files like the desktop
updater.

| Channel | Example version | npm dist-tag | Default `npm i -g @super-one/cli` |
|---|---|---|---|
| alpha | `0.49.4-alpha.3` | `alpha` | no |
| stable | `0.49.4` | `latest` | yes |

Publish rules:

1. Never publish a pre-release with dist-tag `latest`; `pack-npm.ts`
   (`assertSafePublishVersion`) refuses it.
2. Pre-releases use an explicit tag (`--tag alpha`).
3. Publish the exact version of the matching desktop release (lockstep) so
   protocol and schema compatibility is obvious.
4. npm does not cascade tags: a stable publish moves `latest` only.
5. The published bundle bakes `SUPERONE_VARIANT` from the version, so an alpha
   CLI uses the alpha node directory, port and unit name (§8).

Desktop remote install pins an exact CLI version from the running app version
(or an explicit override; `resolveRegistryVersion` in `environment-host.ts`):

```text
Desktop app version 0.49.4-alpha.3
  → remote: npm install -g --prefix <remote root>/npm @super-one/cli@0.49.4-alpha.3
```

So each stable or alpha desktop release needs the same version on npm, or the
install fails. Alpha desktops never default to a stable CLI or the
reverse.

Operators:

```bash
npm install -g @super-one/cli                  # stable (latest)
npm install -g @super-one/cli@alpha            # alpha tip
npm install -g @super-one/cli@0.49.4-alpha.3   # pin (preferred for automation)
```

CI publish is `.github/workflows/publish-cli.yml` (`workflow_dispatch` and
`workflow_call`; inputs `version`, `tag`, `dry_run`, `ref`), never on every PR or
merge. It runs `bun install --frozen-lockfile` → resolve version and tag (empty
tag derives from the version) → `bun run test:cli` → `pack:npm` → smoke
(`npm install --omit=dev`, check usage, run `identity`) → optional
`npm pack --dry-run` → `npm publish --access public --tag <tag>` with `NPM_TOKEN`
or npm Trusted Publishing (`id-token: write`, `--provenance`). npm rejects
re-publishing an existing version. The desktop release skill dispatches it at
the same version as the desktop build. Desktop artifact channels (R2) and npm
dist-tags are aligned by convention; neither system moves the other's pointer.

`pack-npm.ts` esbuild-bundles monorepo sources with no `workspace:*`
dependencies. Externals: `better-sqlite3`, `node-pty`,
`@anthropic-ai/claude-agent-sdk` and `@cursor/sdk` with their platform packages,
pinned exactly from `packages/claude` and `packages/cursor`.

Local:

```bash
bun run pack:cli                               # → apps/cli/dist/npm
bun run pack:cli -- --version 0.49.5-alpha.1 --dry-run
bun run publish:cli -- --tag alpha             # requires npm auth
```

### 15.5 Service lifecycle

A `systemd-user` installation counts as persistent only with user lingering.
`install-systemd` checks `loginctl show-user <user> -p Linger`; without linger
it refuses to write the unit and exits with code 2 rather than claim
persistence. Enabling linger or installing a system service is an explicit
administrator action.

A node is bound to one Unix account: workspace access, Git/SSH configuration,
provider CLIs and credentials, and `HOME` belong to that principal. A future
system service must configure allowed roots, ownership, `HOME` and provider
credentials explicitly and never borrow another user's `HOME`.

The unit sets `WorkingDirectory`, `HOME`, `SUPERONE_HOME`, `SUPERONE_NODE_HOME`,
`UMask=0077`, `KillMode=control-group`, `TimeoutStopSec=30`, `Restart=on-failure`
with `RestartSec=3` and a start limit, `MemoryMax=2G` and `TasksMax=4096`, and
runs `superone start --foreground`. A controlled stop therefore takes provider
and PTY children with it rather than orphaning them. Journal output follows the
same redaction policy as application logs.

Upgrades are initiated by an authorized user. Today the desktop's
`upgradeRemoteNode()` (`environment-host.ts`) probes, preflights, disconnects,
reinstalls the pinned version from the registry, restarts the node and
reconnects. The target upgrade model:

- Release trust is rooted in public keys embedded in the installer and node
  launcher. A signed manifest binds version, protocol/schema compatibility,
  artifact digest, OS, architecture and signing-key ID; key rotation requires a
  manifest signed by an already trusted key.
- An external launcher verifies the new version, checks the
  protocol/schema compatibility matrix, takes a verified SQLite backup, applies
  a drain policy (`wait`, `cancel`, `force`, each with a timeout), switches
  atomically, and health-checks the new node. Startup or migration failure
  restores the previous binary and, when needed, the backup, without relying on
  the failed node to report itself. Irreversible migrations block binary
  rollback unless the backup is restored.
- Compatibility is defined by protocol and schema generations, not desktop
  release numbers.

Uninstall is destructive and separate from disconnect. Disconnecting removes or
disables a client connection only. `uninstall-systemd` disables and removes the
unit and never deletes node data.

## 16. Observability

Structured logs and traces include environment ID, connection ID, Session ID,
request ID, event sequence, endpoint kind and connection generation. By default
they never include pairing credentials, bearer tokens, provider keys, prompt
content, terminal output or file contents.

Node diagnostics expose service and protocol version, uptime and restart reason,
database health and migration version, active/idle Session and terminal counts,
endpoint state, bounded recent errors, and provider availability without
secrets.

## 17. Principal Risks and Mitigations

| Risk | Mitigation |
|---|---|
| Split local and remote authorities | Remote boundary above `SessionManager` |
| Desktop path APIs touch remote paths | Environment-scoped workspace gateway |
| Active turns disappear on disconnect | Node-owned runtime plus durable events |
| Duplicate mutations after retry | Client idempotency keys and durable receipts |
| Public remote-code-execution surface | Loopback default, application auth, scopes, revocation |
| Relay semantics contaminate mobile control | Separate environment relay protocol |
| Provider secrets leak to clients | Node-local provider auth and redacted diagnostics |
| Upgrade strands an incompatible node | Generation negotiation, compatibility window, rollback |
| Extraction becomes a broad rewrite | Vertical slices and a preserved local gateway |

## 18. Confirmed Architecture Decisions

1. The first supported node OS is Linux with systemd.
2. The first managed service mode is `systemd-user`.
3. The first access path is SSH loopback forwarding.
4. Tailscale is the first non-SSH endpoint provider.
5. Electron Main owns credentials and node sockets.
6. The node owns authoritative Session and workspace state.
7. The first remote harness was Codex; Claude, Cursor, OpenCode and Grok follow
   through shared cores.
8. Provider credentials remain node-local.
9. The event stream uses one environment-wide sequence.
10. Relay and cross-environment Agent collaboration are separate protocols.
11. One Unix user owns one node environment per channel at `<personal root>/node`.
12. `SUPERONE_NODE_HOME` is an internal test and lab override, not a supported
    production multi-instance feature, and the public CLI does not expose a
    data-directory override.
13. SuperOne downloads runtimes only for Claude and Codex; OpenCode and Grok
    executables remain user-managed.
14. Managed runtimes are pinned by and upgraded with the CLI release; they have
    no independent upgrade channel.
15. The concrete Grok catalog ID is `acp-grok`. OpenCode is a distinct harness,
    not an ACP agent configuration.

## 19. Device mesh

One experimental setting, `experimentalMeshEnabled`, gates the mesh on the
desktop, the CLI node and the phone. It defaults off. The phone treats only
the stored value `'1'` as on. While it is off, the shared runtime neither
lists nor serves `mesh.*`, `access.*`, `client.markSeen`, `client.markUnseen`,
`client.appendLog`, `speech.transcribe` or `invocation.*`, a version-2 hello
is refused, and no tool schema carries `environmentId`. The desktop Devices settings tab and the phone settings
section mount only while the setting is on.

A mesh is personal or managed (`MeshType`), and only personal ones are
created (`MANAGED_MESH_CREATION`). In a personal mesh a device has the
Controller role (signed in the roster by another managing device; the device
itself can only give it up, replacing its roster key), the Worker
role (its own `mesh-settings.json`) or both. What a device announces with its
route hints is whether it is a Worker. The role alone decides: Allow Control
covers paired devices and a managed mesh, never a personal one
(`AuthService.meshSessionHold`), so the desktop keeps its LAN server and node
host for a personal mesh while the switch is off. Settings written before that
are settled once at startup (`settlePersonalMeshWorker`): with Allow Control
off the Worker role is given up, or the mesh left where it is the only role. A
Controller has `*` and `access` on every Worker, and grants cannot be written
(`packages/shared/src/mesh/roster-personal.ts`, `local-limits.ts`). Members
exchange rosters in the handshake. Each `mesh.offers` and its reply also carry
`rosterHash`; where the two differ the rosters are exchanged (`mesh.sync`) and
the offers told again, so a role that changes counts on the connections already
open. Each
personal mesh has a home of its own under `secrets/meshes/<meshId>/` and all
of them are online together, next to at most one managed mesh, which uses the
node home (`packages/runtime/src/mesh/homes.ts`). The hello's `meshId` picks
the mesh, and what a client may do is read from that mesh only; once this
device is no longer in it, no other mesh answers (`meshHomeById`). A paired
client may bind in several meshes over one connection, so a call made in one
names it as `meshId` on the envelope (`RpcCommandEnvelope`), also when it is
sent on for another member. A call that names a mesh the connection is not
bound in, or that this device has left, is refused with `failed_precondition`;
one that names none is in the mesh bound last (`connection-rpc.ts`). Limits the device sets on itself, kept in the node
home, apply in every mesh, next to a mesh's own (`enforcedMeshLimits`). The
rest of this section describes grants and admins, which a managed mesh has.

A member has an Ed25519 roster key distinct from the node instance key that
signs access tokens. The roster document lives in sqlite `mesh_roster` and in
a file. When the sqlite row is newer than the file, the next roster read
rewrites the file from it. Every writer writes the file first, so a process
reads and verifies the roster again only when the file changes. Receiving another member's roster does not install
a first roster when this host has none.

Every device enters a mesh by joining with a code; there is no conversion of
a Remote Control pairing. A device's pairings are independent of its
membership: joining neither revokes them nor moves their sessions.

Joining reuses the pairing room. The new device signs the room transcript.
The admitting admin is stored with only `access` on the new device and
receives no grant on the admin. A code that does not match or is not six
digits records nothing. A device already in a managed mesh that joins another keeps it, roster key
included, until the join commits; the joined roster then replaces it
(`replaceMeshDocument`). Rejoining the same mesh keeps the roster key.

Grants are rows in `capability_grants`, one member fingerprint at a time.
`access` is stored only when it is named. A grant of `*` does not include
`access` and does not pass `access` on. An empty grant admits nothing. A
revoked grant closes that member's socket with `4003`.

A scope narrows a grant along the dimensions its capability registers
(`harness` for `agent`, `deviceKind` for `device`); a `*` grant narrows each
capability along that capability's own dimensions. A scope with any other
key, or a value that is not a string or a list of strings, cannot be
enforced. Writing such a grant is refused, a stored one admits nothing, and
a delegation chain that carries one is not accepted
(`packages/shared/src/environment/capability-scope.ts`).

A row with an origin member is a step this device passes on: a capability
it holds from that member, granted to another. Such a row gives its holder
nothing on this device itself, and it is read apart from the device's own
grants (`listPassedOnGrants`, `effectivePassedOnGrants`). The device's local
limits apply to both. Removing or narrowing a step ends what that member
reaches through this device from that provider, and leaves its connection
open; removing a member drops every step passed on from it. A descriptor
reports what the caller holds after those limits.

Every grant is a step its granter signs with its member key: capability,
scope and receiver. The step is signed when the grant is written and kept
with the row (`delegation_json`). What a member is offered is a chain of
steps from the provider. A member accepts a chain only when it ends at
itself with a step the offering member signed, stays in its mesh among its
current members, never runs through itself earlier, every signature
verifies, and each step only narrows (`acceptOfferChain`). A `*` step
passes on whatever the next step names except `access`, which a chain
carries only by name. So nobody can offer a capability it was not given.
A step passed on from another member is refused when written unless this
device holds that capability from it in a scope that covers the step
(`not_held`), and it is offered only while that still holds
(`packages/runtime/src/mesh/delegations.ts`).

Passing a capability on checks each hop's grant, drops a chain that already
names the member, and refuses a removed member. Two members that grant each
other everything form no loop and offer nothing unless one calls `provide`.
The forwarder holds no keys and no lease. The chosen path is the shortest
one that covers the call. `speech.transcribe` is served when granted.
`speech.generate`, `media.image`, `media.video` and `model.chat` are not.

The version-2 channel is [relay-crypto.md](relay-crypto.md#mesh-channel).
An accepted member gets a mesh client session. The RPC surface is `phone`
only when that entry's kind is `phone`. A desktop or node that offers a
capability keeps its listener up with no controller. A phone does not.

A host sends a member's call for another environment on, hop by hop, with
its own credentials (`packages/runtime/src/mesh/member-router.ts`). It
decides only its own step, on every call
(`packages/runtime/src/mesh/route-authority.ts`):

- The call is admitted by a step the host passes on to the caller with the
  target as its provider, or by `*` the host grants the caller. A named grant
  of the host's own capability says nothing about another member's.
- Either way the host must hold the capability from the target by a verified
  chain; its pairing with the target is not one. So a node grants `agent` to
  a desktop before that desktop's mesh phones reach the node through it. The caller gets what both leave: the step inside the chain's scope.
  The call goes to the member that passed the capability to the host, which
  decides its own step the same way, so the provider checks only its direct
  caller. The shortest held path whose link is up and whose scope covers the
  call is taken.
- A target outside the roster has no chain; only `*` reaches it. A paired
  client that is no mesh member routes only on a host whose pairing is the
  authorization (a desktop's paired phones), and only to what that host is
  paired with: an environment it holds only through the mesh takes a member the
  host passes it on to. `mesh.*` is never sent on.
- A host that sends a member's call on names that member in the envelope's
  `reported` list, after whatever the member itself reported, so the list
  reads first caller first. The provider logs its direct caller, which it
  authenticated, and that list as the caller's word
  (`capability_activity.reported_chain_json`); a paired member's call is
  logged when it reports a chain. Each host on the way logs its own caller,
  the provider and what that caller reported. Nothing is authorized by the
  list, and one that is not a short list of member keys reads as none.
- Under a grant narrowed to some harnesses the host judges a call that names
  a session by that session's harness, which it reads from the next hop;
  cuts `session.list`, `session.listPinned` and `session.searchTitle` to the
  allowed harnesses; sends on what is not about sessions (projects, files,
  git, terminals); and refuses the rest as `unavailable`: feeds, snapshots,
  paged or counted lists, the session-list topic, and a session call that
  names no session. It pages the cut lists itself, from the provider's
  widest page (500 rows).
- Streams and control (topics, `session.load`, transcript windows, details,
  leases and fenced commands) reach one hop only. Over more hops they are
  refused as `unavailable`; plain calls pass. Session writes the provider
  takes without a lease (rename, tags, pin/hide/settle, cleanup:
  `LEASE_FREE_SESSION_WRITES`) are plain calls here too.
- Withdrawing a step, losing the chain behind it, or removing the provider
  closes what the member follows from that provider with `grant_revoked` for
  each subscription, and releases its delegated control there. The member's
  connection and what it reaches from other providers stay. While the link
  to the member that passes a capability on is closed, nothing is withdrawn
  and calls through it answer `unavailable`.
- A desktop following a provider through the router ends the named subscription on
  `grant_revoked` and subscribes again, and keeps retrying while the answer
  is `unavailable`. It loads a session before its topic joins the stream,
  since the host forwards only sessions the connection has loaded.
- The provider's settings need `access`, passed on by name. Without it the
  desktop lists the environment with `manageable: false`, and Settings says
  so instead of reading them.

A CLI node serving a phone entry handles `session.restore`, `session.list`,
`session.send` and `session.attachment` in
`packages/runtime/src/mesh/phone-entry-methods.ts`. The other rows of that
table (`client.pairNode`, composer, voice, MCP Apps, media providers, widget
templates, and the rest marked `unavailable`) have no handler on the node.
While the setting is on, `client.markSeen`, `client.markUnseen` and
`client.appendLog` are served from the shared runtime and stored on the
session host.

While the setting is on and this host is in a mesh, a tool call may name
another member with `environmentId`. The target is the only member that
polls and claims the host action. An agent-chosen output directory is
refused. A provider confirmation is a `permission` interaction
(`mesh_confirmation`) that the controller answers. Like any permission it has
no deadline: the member sends `invocation.raiseInteraction` without an RPC
timeout, and neither the action's deadline on either side nor the claim runs
while the confirmation is pending (a renewal then keeps the claim as it is).
The prompt is withdrawn, approving nothing, when the action ends, the turn is
interrupted or the session closes, or the member's client session that asked
disconnects. A routed `terminal_tabs` `run` / `attach` also carries its
command (`terminal`); the session host then decides it with its terminal gate
instead, as
[terminal-agent-tools.md](../features/terminal-agent-tools.md) §4–5 describes,
and answers `{ approved }` the same way. With no confirmation route the tool
fails closed. `files_read` and `files_write` still require `workspace:read`
and `workspace:write`. `terminal_*` still requires `terminal:operate`. A
loopback tunnel stream from a member needs the `agent` grant, read again for
each stream.

A member that reaches a host over its pairing binds that connection to its
member key with `mesh.bind`: a proof signed with its identity key that names
the host and the client session, fresh for five minutes. The connection keeps
the pairing's authorization; the host routes the member's targeted actions to
that client session. A call such a client sends on for another environment
is admitted as that member's from the call after the proof, on a host that
routes for members only (a CLI node): the router reads the member key for
every call. On a desktop, where a pairing routes by itself, it still does.
Grants stay with the provider, so the session host learns
what a member grants it from that member: the dialing desktop reads the host's
own descriptor row and reports its own with `mesh.offers` after each connect
and after a grant, offer or block change. Tool advertisement and
`targetAccepts` use the latest report (`packages/runtime/src/mesh/peer-links.ts`);
a member that has not reported offers nothing. The Devices page edits what a
connected member grants this desktop with `access.listGrants` /
`access.setGrants` on that member.

A node also opens links of its own to other members
(`packages/runtime/src/mesh/member-links.ts`, `member-client.ts`). A link is a
mesh channel dialed with the node's member key, either to the other
member's listener at an address its route hints name, or to a slot in its
relay room; the room id is that member's key. It is a new connection and
leaves any pairing alone.

- A node dials a member it holds a capability from and keeps that link.
  Calls for that member, and for providers further along a chain, leave over
  it. A member it only offers something to is dialed, told, and the
  connection closed; that member then dials back, because each member calls
  over a link it opened itself. A mesh owner or admin holds `access` on
  every member, so it keeps a link to each.
- A capability a member told this node of is reachable only while the node's
  own link to that member is up. Without one, calls answer `unavailable` and
  nothing is sent.
- Both sides exchange `mesh.offers` on the link. The host tells the dialing
  member with `mesh_offers_changed` when what it offers changes. Changes
  within 500 ms of one that was told are told together when that time is
  up (`notifyMeshOffersChanged`), and one exchange runs with a member at a
  time: what changes while it runs is told by one more after it.
- A link closed with 4003 is dialed again at once, so a withdrawal is
  learned and told onward as one. Any other close sets what the member
  passed aside, withdraws nothing, and is retried with a backoff. A dial
  that is answered does not end a run of closes: a member that takes a
  link and closes it within 30 s, with 4003 or not, is dialed after a wait
  that doubles from 1 s to 60 s, and the count starts over once a link has
  stayed up 30 s.
- What a member passed is also set aside when a pairing it had with this
  node closes. While this node's own link to that member is up it asks
  again over it, and holds again what the member still passes. A member
  whose listener answers that this node was removed is not dialed again
  until this node's roster changes; one that does not know this node yet
  was handed its roster in that handshake and is tried again.
- Routes are tried with the fewest relay legs first, then the one that
  answered fastest last time; the first that answers is kept. Relay legs
  are counted from the transport that was opened. Links stop when the
  setting is off, the node leaves, or the member leaves the roster.
- A member's listener addresses are tried together, each for 3 s, before
  its relay rooms. One that does not answer is left alone for 30 s, doubling
  up to 10 min, unless the member has no other route. A link over a relay
  moves to a listener once one answers: the new connection exchanges and
  takes over first, and the old one is closed 60 s later, so nothing held
  over the link is set aside and calls already on it are answered.
- A link a node dialed carries calls only; topics and details are refused.
  Every call over it has one 60 s deadline.
- An envelope for an environment that is no other member of the node's mesh
  is still answered `environment_mismatch`.
- A desktop opens the same links
  (`apps/desktop/src/main/environment/desktop-member-links.ts`), with one
  difference: a member it is paired with is reached over that pairing and
  is never dialed (`linked`); a link dialed before the pairing is closed,
  and what is held over the pairing stays. So a desktop dials the members
  it has no pairing with: another desktop, or a node it never paired. The
  links start with the desktop's listener and follow the mesh the desktop
  is in. An environment reached over them stays listed as disconnected when
  its link closes, and goes away when the grant is withdrawn, the member
  leaves the mesh, or the setting goes off (`mesh-agent-routes.ts`).
  `mesh-environments.json` in the user data directory keeps the list with
  the mesh it belongs to and the member each was reached through, and no
  credential. A restart lists them as disconnected until a link reaches
  them or the roster or that member shows they were withdrawn.

**Route hints** (`packages/runtime/src/mesh/route-hints.ts`) say where a
member can be reached. They are not part of the roster.

- A member signs its own hints with its member key (`typ: 'routes'`, its
  mesh id, `issuedAt`, at most 8 addresses). An address is `lan` or
  `tailscale`, `ws://<address>:<port>` of its listener, or `relay`, the URL
  of the relay it keeps its mesh room on. A CLI node and a desktop's node
  host publish theirs from the interfaces the listener is bound to, read
  again every 30 s, and publish an empty list when they stop serving.
  Container and VM bridge interfaces are left out. With more than 8, the
  relay is kept first, then Tailscale addresses, then LAN ones.
- Hints travel in `mesh.offers`: each side sends every hint it holds for
  current members and takes the other's. So a member learns the address of
  one it has no link to. A phone is handed none. New hints are sent on to
  every member but the one they came from, through the same change notice
  as offers. A newer hint is always kept, and is told onward only when it
  names other addresses than the one before. One member's changes are told
  onward at most every 10 s; one that comes sooner is told when that time
  is up, with what the member says last.
- A hint is taken only if the member it is about signed it as it stands,
  that member is on this device's roster of the same mesh, and it is newer
  than the one held. A device takes no hint about itself. Hints dated more
  than 10 min ahead are refused.
- A listener address must be an address literal in a private range (`lan`)
  or the Tailscale range (`tailscale`): no name to resolve, no public,
  loopback or link-local address, no path. A relay a hint names is dialed
  only when this device already knows that relay, from a roster entry or as
  the one it serves its own room on.
- A hint only says where to try. The mesh channel proves the member at the
  other end, and relay legs are counted from the transport.
- Hints are held in memory. After a restart a member is reached by the
  relay on its roster entry, or once another member hands its hints over.
- Every member that exchanges offers learns the private addresses of the
  members that publish them.
- A member chooses the addresses it signs. Other members that want a link
  to it open a WebSocket to each, up to 8, in the private or Tailscale
  ranges, and stop at a handshake the member cannot complete. So a member
  can make the others try addresses on their own networks. This is the
  cost of learning addresses from the member itself; only members of the
  mesh can do it.

The Devices view lists what this device holds from other members
(`MeshDevicesSnapshot.held`: capability, scope, the members it comes
through, and whether that link is open), and a member's grant editor offers
exactly that to pass on, at the scope it is held. `access` is passed on only
by its own switch. A step names its whole path, provider first and receiver
last; calls go through those members, which can see them. A step that no
held chain covers any more is marked and stays listed so it can be removed
(`apps/desktop/src/main/node-host/mesh-devices-view.ts`,
`MeshGrantsEditor.tsx`).

**An environment shared through another member.** A desktop that is passed
`agent` on a node, or on a desktop, uses it over a connection of its own,
carried by the member in between. It gets the client a pairing gets
(`NodeRpcClient`, the remote gateway, the connection supervisor), limited to
what was passed on. So streams, recovery, transcript windows, loopback
tunnels and Host Actions behave as on a paired node.

- The consumer opens a tunnel stream `{ "member": <environmentId> }` on its
  link to the member in between and runs its mesh channel to the provider
  through it. The channel is sealed between those two: the member in between
  moves frames, holds no keys and no lease, and serves nothing
  (`packages/runtime/src/mesh/member-tunnel.ts`,
  `apps/desktop/src/main/environment/mesh-tunnel-environment.ts`).
- The provider admits the consumer by a step, not by a pairing. A desktop
  reports the steps it signed for others (`passedOn`) in `mesh.offers` over
  its bound pairing; no other connection may. The provider checks each
  signature and admits a receiver to the step inside what it grants the
  desktop that signed it, after its own limits
  (`packages/runtime/src/mesh/passed-on-grants.ts`). It holds the steps in
  memory while that pairing is connected.
- Taking a step back, narrowing either grant, removing the member or losing
  the pairing closes the consumer's connection with `4003`; it may connect
  again on what is left. The consumer
  has no admin credential: `settings.get` and the provider's other settings
  are refused unless `access` is passed on by name.
- The reply to `mesh.offers` names the providers the member can carry a
  connection to (`carried`) and those it still passes on but cannot reach now
  (`away`). An `away` environment stays in the list as disconnected and is
  reconnected, as a paired node is. This is not kept across an app restart.
- The host of a shared environment runs a tool on the consumer's desktop only
  as far as that desktop grants it. Renaming, tagging and cleaning up its own
  session need no grant. Its collaboration tools are checked per machine, as
  for a paired node.
- Only a provider one hop away is carried, and only for a desktop; one member
  has at most 16 connections carried. The provider must report
  `passedOnGrantsV1`. In every other case (an older version, a phone, more
  hops) the member in between sends each call on through its router, as
  described above. A routed desktop keeps one transcript window per session:
  the router gives each its own holder at the provider and puts the holder
  the desktop named back on the patches.

**Whom a device decides for.** A device deals only with the members it
gives something itself. In a chain S → A → M, S grants and takes back A's
step, and only A grants or takes back M's; M reaches S only through A, and
S serves A.

- What a device sets for one member (a capability blocked for it,
  `memberBlocks`; a member suspended or paused) applies to that member as
  its direct caller and to what the device gives it: its own grants, the
  steps it passes on to it, and the access an owner or admin holds by role.
  A member named in a reported chain is not looked up: a call is not
  refused because of a member further along, at the provider or at any
  member in between.
- What a device sets for itself (a capability switched off,
  `disabledCapabilities`) applies to every call, passed on or not.
- A capability that needs host tooling is offered only when the host's
  probes (`hostProbes`) find it: `browser` and `computer` a display,
  `device` an Xcode that `simctl` can use or an Android SDK with `adb`.
  With the mesh on, a desktop reads them in the background on the first
  exchange and treats a runtime it finds as a change of what it offers; a
  missing Xcode is looked for again after a few minutes
  (`desktop-host-probes.ts`). A CLI node has no
  device tooling and keeps the default probes, which offer no `device`.
- The Devices page offers a block for a member this device gives something
  itself, and for none it gives nothing. A block set earlier stays listed
  so it can be lifted (`MeshInspectorShared.tsx`).

`mesh.offers` also carries the chains: the request has those the dialing
member offers the host, the reply those the host offers it. Each side keeps
the chains that verify as what it holds from the other, in memory with the
report. When what a host offers changes (a grant, a local limit, a
capability it holds from another member, or tooling its probes found) it
sends `mesh_offers_changed` to the paired clients that bound a member, and a
desktop exchanges again with its connected members. A report that leaves a
chain out, or narrows it, ends the live streams of every member the
capability was passed on to. When
a bound client's connection closes, on either side, the chains that member
passed are no longer offered onward until it connects and reports again;
that ends no stream, and they are compared with the next report.

On a desktop session host, a mesh-targeted tool call whose `environmentId`
names another member does not run in process. It becomes a Host Action of the
desktop's session host, which checks the member's report and queues it for the
client session the member bound (`apps/desktop/src/main/mcp/mesh-target-route.ts`).
A refusal is the tool's error reply. A call that names this desktop or one of
its aliases, or that this desktop already runs for another session host, runs
here. `terminal_*` naming a node this desktop dialed goes over that node's
`terminal.tool` instead (`terminal:operate`, Agent granted by the node), as
[terminal-agent-tools.md](../features/terminal-agent-tools.md) describes.

**A target that is not connected.** A session host addresses a targeted
action to the member's client session: the one it bound over its pairing
while that is connected, else the session its member key gets on a mesh
channel (`resolveMeshTarget`, `packages/runtime/src/mesh/peer-links.ts`).
A consumer is connected while the member's connection asks for its actions:
a member also connects to tell the host what it offers, and runs no consumer
on that. When no consumer of that session is connected, the host first asks
the member to connect, and queues the action only after it answered:

- A CLI node sends `invocation.wake { capability }` over its own link to
  the member (it keeps one to every member it holds a capability from). A
  desktop sends it over the link it dialed to the member with its member
  key (`DesktopMemberLinks.wake`), and knows a member's consumer is
  connected from the member's connection to its listener.
- The member checks that it grants the caller that capability, whatever the
  caller connected with, and that the caller is a member. It answers
  `forbidden`, or `unavailable` where nothing runs tools for other members
  or the session host cannot be reached.
- A desktop then dials the session host with its member key
  (`apps/desktop/src/main/environment/member-invocations.ts`): a mesh
  channel over the host's listeners and relay rooms, as a node dials. It
  runs the Host Action consumer on that connection. The connection is no
  pairing: it is listed nowhere, controls no session and takes no session
  lease. It ends when the transport closes, and the host asks again for
  its next action. Asked while a connection is open, the desktop keeps it
  only if the host still answers on it.
- The session host serves such a member the Host Action calls, the
  confirmation call, and files under the member's own directory of the
  session's zone (`<producer>/<tag>/<name>`), with no grant of its own to
  that member. The tag is the start of the member's key
  (`meshProviderTag`).
- A desktop names a file for that directory when the file is recorded for
  delivery over such a connection (`zone-delivery.ts`,
  `providerArtifactPath`): a plain file name is kept, and a file in a
  directory of its own or with a name the host does not take gets a flat
  name made of its path. The tool's reply names the path the file lands at
  on the host. A file the reply could not wait for is carried by the
  transfer worker of that connection, and the session is woken by the same
  path.
- When the connection closes while a file is still owed, the desktop dials
  the host again by itself, after 2 s, 10 s, 30 s, 60 s and 120 s, and
  stops then or once nothing is owed. The host admits such a file by the
  action it queued for that member, without a session lease.
- A call the member does not take fails the tool call at once with the
  member's name: `forbidden` when the member, or one that passes its
  capability on, refuses, and `unavailable` when it cannot be reached.
  Nothing waits for the deadline.

**A target held through other members.** A session host may hold a member's
capability only through a chain: the provider grants it nothing itself.
The host lists such a member for the capabilities of a whole chain
(`meshChainsFrom`; the request below names no tool, so a narrowed chain
covers none), and asks for every
action, connected or not (`packages/runtime/src/mesh/target-wake.ts`):

- The host picks the action's id first and sends `invocation.wake
  { capability, actionId, connect }` to the member that passed the
  capability on, addressed to the provider. `connect` is false when the
  provider's consumer is connected already, or the provider is paired with
  the host.
- Each member of the chain sends it on as it sends any call on
  (`member-router.ts`): only on a step it still passes on, and only on a
  whole one. A member that took its step back answers `forbidden`; one
  that is away sends nothing on. Either way the next action fails at once.
- The provider takes the request from the member that calls it, on what it
  grants that member, exactly as a call that member sends on. The session
  host is the first member the reported chain names. That is the caller's
  word, as the whole reported chain is: the provider uses it to know whom
  to connect to and whose action this is, never to decide whether it runs,
  and takes it only for a member of its mesh that can host a session,
  other than itself. A request without an action id, or through so many
  members that the first is no longer named, is refused.
- The provider connects to the session host when asked to, over a mesh
  channel that proves who the host is, and then keeps the action it was
  asked for (`NamedInvocations`: session host, action id, capability, the
  member that asked). The dials one member asks for to session hosts other
  than itself are limited to six a minute. The host queues the action only
  after the provider answered, so a connected consumer never sees an
  action its member was not asked for.
- An action is claimed within 30 s of the last request for it or not run.
  While it waits unclaimed in the session host's queue, behind the tools
  the provider already runs, the host asks for it again every 10 s, the
  way it asked first, so each member of the chain sends it on only while
  its step stands; a request refused is not repeated, and one that reaches
  nobody is tried again. Once claimed it is asked for no more, and its
  deadline bounds the wait as it does for any action. The first
  claim binds it to what the action is (its session, tool and arguments):
  the same id is not taken for another action. The entry goes when the run
  ends, answered, failed or given up, so nothing runs twice on one request.
  One member's requests for one session host are kept up to 32; more push
  out that member's oldest for that host and nobody else's.
- A host that stops passing a step on tells each provider it holds
  something of, the way a request goes: `invocation.wake { capability,
  cancel }`, naming the member the step was taken from, sent on by the
  members between (`keepMeshWakeCancels`). The provider drops what the
  member that calls it had asked for that member and no run has claimed.
  Sent on for another member, it reaches only what was asked through the
  members it came through itself, so each member takes back what it sent
  on and nothing another member asked for. Nothing waits for it; without
  it the 30 s run out.
- Only the action and its files go over the provider's connection to the
  session host. Nothing else is granted by the request.
- An action already claimed runs to its end.

Calls that go from a member straight to the provider of a chain, without
the members between, are deferred until a backend account system exists.
Every call for a provider held through other members goes from member to
member.

**What a provider runs.** The desktop decides by what it grants the member
the connection reaches, after its own limits
(`apps/desktop/src/main/environment/mesh-peer-grants.ts`), for every action
a session host marks as another member's and for every action on a
connection it dialed as a member. What the session host says is granted
never stands in for it. For a session host it grants nothing, it runs only
an action a member asked it to run for that host (`runMemberTool`): the
tool must belong to the capability that member asked for, and the desktop
must grant that member the capability when the tool starts, so a grant
taken from that member stops the action. The activity log then names that
member as the caller and the session host as reported. A caller the desktop cannot place in its mesh is
refused, the mesh being off included. A tool run for another member is not
held to a harness or a device kind, so a narrowed grant covers only a tool
its narrowing does not limit: an `agent` grant narrowed to some harnesses
covers the `terminal_*` tools, as routed calls pass `terminal.*` under it,
and no other `agent` tool; a grant narrowed to a device kind covers none
(`grantsCoverMemberTool`). Such a grant also takes `invocation.wake`, which
names no tool, but a member sends that request on only over a whole step.
On a connection it dialed as a member the desktop runs only the
tools a session addresses to a member; the controller's own tools (session
rename, collaboration, mailbox) are refused there. Each decision is written
to the activity log with the member.

A node session's collaboration launch through its controller desktop (§13.1)
is checked there and fails closed
(`apps/desktop/src/main/session/collaboration-mesh-check.ts`). The mesh must
be on, the desktop in a mesh and the node a roster member. Each machine is
then decided on its own:

- The desktop itself needs its own `agent` grant to the node. Without one only
  the desktop is left out.
- Another machine must offer `agent` and grant it to the desktop, which does
  the launching, and the node must hold `agent`: from that machine, directly
  or passed on, or from the desktop, which then launches on its behalf.

The desktop asks the machines it is connected to what they offer the node now
(`mesh.chainsFor`) and verifies the signed chains they return. It does not ask
the node: a chain does not expire, so one the node kept would outlive its
grant. A machine that is not connected, or predates the method, gives the node
nothing. A whole `agent` grant from the desktop covers every machine, and then
none is asked.

The grant must also cover the harness each launch runs, or the harness of the
session a link binds: a grant narrowed to some harnesses admits only those, and
the list shows only them. The machines `session_collab_list_agents` returns are
filtered the same way, and start is checked again. The node asks only while its
own mesh setting is on.

`environment.descriptor` lists members with what they offer and what the
caller holds. While the mesh is on, `environment_get_info` carries what each
environment offers and that member list as text columns, so the hardware
table stays one table; otherwise its rows are unchanged.

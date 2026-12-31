# Mobile remote control protocol

The paired phone uses the same generation-3 RPC, topic streams and control leases
as a controller desktop. Its encrypted channel remains the phone link; it needs
no node pairing. The reducer and RN ↔ WebView contract are in
[chat-core.md](chat-core.md), cryptographic vectors in
[relay-crypto.md](relay-crypto.md), and phone discovery and reconnect in
[transport.md](../../apps/mobile/docs/agent-reference/transport.md).

| Boundary | Code |
|---|---|
| RPC, topics, scoped resources, framing | `packages/shared/src/environment/` |
| Shared dispatcher and connection delivery | `packages/runtime/src/server/`, `packages/runtime/src/stream/delivery/` |
| Desktop domain and paired endpoint | `apps/desktop/src/main/node-host/desktop-domain.ts`, `phone-endpoint.ts` |
| Authenticated LAN / relay adapters | `apps/desktop/src/main/lan/lan-server.ts`, `remote/remote-control-service.ts`, `remote/phone-link-host.ts` |
| Phone protocol and control proofs | `packages/relay-client/src/phone-protocol.ts`, `control-leases.ts` |
| Phone session restore and reducer | `packages/relay-client/src/restore.ts`, `apps/mobile/src/runtime.ts` |

## Authenticated compatibility and identity

The phone link handshake authenticates `host { appVersion, protocol,
environmentId }` alongside the host name and LAN addresses. The client requires
SuperOne **0.73.0-alpha.1 or later**, protocol generation 3 and a canonical
identity before sending an application RPC. An older or unreported host raises
`DesktopUpgradeRequiredError`; the native upgrade sheet shows the floor, saves
the pairing and offers Reconnect or My Devices. There are no legacy probes.
Desktop publication precedes the mobile update that enforces this floor.

The desktop domain owns one identity, database, lease service, idempotency store,
event log and session host. Disabling controller access stops its listener only;
the local window and paired phones continue using the domain. An existing local
identity can remain an alias of the canonical node-host identity; the endpoint
normalizes aliases before resource lookup, authorization and lease checks.
Session links and stored metadata therefore keep resolving without rewriting
links or repairing pairings. See [remote-node-service.md](remote-node-service.md).

## Framing and receipts

Each authenticated `rpc` link header carries one native protocol frame. Before
the generation handshake it is JSON, so an incompatible peer can read the
refusal; afterwards both directions use the shared `WireEncoder` / `WireDecoder`
(`packages/shared/src/environment/wire.ts`). The transport seals each fragment
separately. Phone requests travel in `command` envelopes, host protocol frames
in addressed `terminal` envelopes; these are relay transport containers, not
application command types. LAN and relay use identical application framing.

- A five-byte header carries the flag and authenticated original JSON length.
  Raw data is flag 0, raw DEFLATE flag 1. DEFLATE is considered above 512 bytes
  and kept only when smaller. Flag 4 compresses control replies against the
  generation's frozen schema vocabulary; flag 3 compresses pushes against the
  preceding 32 KiB of pushed plaintext. Pushes retain their order and history
  independently of control replies.
- Frames above 256 KiB use flag-2 fragments with a message id, index and total.
  The decoder bounds concurrent reassembly and aggregate bytes. Completed JSON
  is capped at 32 MiB; inflation checks its authenticated length and rejects
  malformed flags, corrupt data and oversized input. Expo uses a pure-JS
  inflater, with no Node transport dependency.
- `WireOutbox` serves the control lane before queued stream frames, including
  between fragments of a large result. A `session.transcriptWindow` page is
  the exception: it waits behind the queued stream frames, whose window
  patches were diffed against the held window before the page. A connection has a 4 MiB stream budget;
  congestion degrades the affected topic to `resnapshot` rather than retaining
  an unbounded stream. A new channel gets fresh compression and stream state.
- `RpcConnection` / `RpcInbox` own pending receipts and timeouts. An opening or
  replaced socket rejects pending RPCs; late frames from it are ignored.
  Identical selected in-flight reads share a request, without memoizing results.
  Mutations carry durable idempotency keys and controlled resource mutations
  also carry the admitted lease id and generation.
- Replies are bound to the link and channel that requested them. Async work
  cannot write a response on a replacement channel. Client-scoped pushes, such
  as composer requests and control loss, go only to the authenticated recipient.
- The secure channel supplies frame ordering and replay rejection. There is no
  application-envelope ACK; `AgentEvent.seq` remains the session-log sequence,
  independent of relay envelope numbers.

The LAN listener accepts only private-network peers (loopback, RFC 1918,
link-local, unique-local IPv6 and Tailscale), as the node listener does. Full
framing and backpressure contracts are in
[remote-node-service.md](remote-node-service.md#wire-framing).

## Topics and per-connection delivery

Main events enter `SessionEventHub`, tagged with their source. Bookkeeping,
automation, notification and collaboration consumers remain source-based.
Frontends subscribe through `TopicHub` to scoped `session`, `sessionList`,
`projects`, `drafts`, `terminal`, `terminalList` and `environment` topics.
`topic.subscribe`, `topic.update` and `topic.unsubscribe` own interest. Reading a
resource never grants mutation control. Lists have snapshot/version recovery;
terminals have an attach snapshot and output sequence; a recovery signal names
its topic. Terminal-list readers receive metadata, not terminal output.

Each connection has one `ConnectionDelivery`: tier, surface, projection,
expanded detail and throttle state. IPC is `local`; LAN, Tailscale, direct and
SSH are `lan`; relay is `relay`, taken from the chosen route rather than its
URL. A local renderer keeps its delta batching. A phone uses
the `phone` surface on either link tier. Open, history, live events and detail
all use this same connection policy.

The delivery profile accumulates todo input before filtering phone-omitted
state, applies relay truncation and progress throttling, then performs phone
presentation shaping (paths, thumbnails, highlighting and heavy tool bodies).
Desktop reads are injected ports; the pipeline itself lives in runtime.
Streaming text waits up to 33 ms; non-text events flush immediately. Remote
batches cap at 64 KiB / 128 events. Sequenced deltas can share a frame but are
not coalesced away, preserving cursor deduplication.

Relay draft autosaves are coalesced per draft over five seconds; LAN readers
receive each save immediately. A coalesced notice declares `afterVersion` and
the final cursor, so the phone validates the whole compacted version span
without inferring missing events. Lease/delete notices are immediate and flush
the preceding span; disposal or removing draft interest cancels pending saves.

The renderer follows the union of open windows' interest and still broadcasts
to windows. Remote-session interest is shared by the desktop, controllers and
routed phones; each frontend retains its own delivery and detail state.
`stream/wire-baseline.test.ts` drives the production native encrypted endpoint
and Expo decoder against immutable pre-cutover recordings for a live turn,
open, history and detail. Bytes and frames must stay within that baseline.

## Sessions on a remote node

The phone reaches another execution environment through its paired desktop.
`createMemberRpcRouter` (`packages/runtime/src/mesh/member-router.ts`)
forwards scoped native methods and streams to that
source; it does not translate application commands. Capabilities are exact
served methods in the target descriptor. Local-only client methods remain on
the paired desktop, while resource methods retain their target environment.

A CLI node serves the phone's composer catalogs itself
(`apps/cli/src/rpc/harness-catalog-handlers.ts`). `harness.options` lists its
enabled, ready harnesses. `harness.systemInfo` builds from the node's catalog
and agent settings with the builder the desktop uses
(`@superone/runtime/harness/remote-system-info`), and refuses a harness the
node cannot start. Claude, Codex and OpenCode carry node models; ACP, Cursor
and DeepSeek fall back to the harness's own default model. The phone reads
`harness.options` per environment and keeps the desktop's list for a node that
predates it. The phone reads a node's `session.list` with `listedOnly`, which
cuts the page after dropping settled and hidden rows, so pages and their
offsets count listed rows as the desktop's do. A pushed row that was just
settled stays held until the next read and leaves the list's count.

A phone reaching a node through the desktop follows the node's workspace topics
on the desktop's shared feed of that node. `topic.catchUp` returns each topic's
resume (a replay above the reader's `topicCursors`, or a snapshot) at the join's
cut, and the desktop holds live notices until that cut. When that feed dies, the
reader parks and rejoins the next feed from the versions it last delivered
(`apps/desktop/src/main/environment/resumable-topic-stream.ts`); the desktop
ends it only when the node is forgotten. Drafts and terminal-list events missed
while parked are not replayed. The phone reads `environment.list` when it
connects. When a node becomes reachable or stops being reachable, the desktop
pushes `environment_list_changed` on its own `environment` topic. The phone then
reads the list again, keeps the projects it already read, reads projects only
for nodes that came up, and follows or stops each node's workspace.

A node also answers the phone's `@` search (`workspace.searchMentions`,
`apps/cli/src/rpc/mention-search-handlers.ts`). It ranks the asking checkout's
files and agents with the shared mention index (`@superone/runtime/fs`) over an
inventory cached for 45 seconds, in the desktop's reply shape, with no apps or
agent profiles. Browsing a folder after `@` falls back to `workspace.listDir`
when the host has no `files.listDir`.

A node serves `session.attachment` from the stored message, or from a queued
turn by its client message id (`apps/cli/src/rpc/session-attachment-handlers.ts`),
so a phone can open or re-send an attachment the transcript shows as a thumbnail.

Host-file reads (`files.read`, `files.videoPoster`) for a node project go to
the paired desktop, not the node (`hostFileRpc`, `apps/mobile/src/project-rpc.ts`).
The phone sends the node project or session root as a `remote:` key. The
desktop resolves it, fetches the node's file and answers inline or over its
LAN or relay transfer, as it does for its own window.

A mesh credential changes only the channel handshake
([relay-crypto.md](relay-crypto.md#mesh-channel)). Scanning a
`superone://mesh` pairing QR runs `startPhoneMeshJoin`. When the room returns
a roster that includes this phone's signed entry, `persistPhoneMeshJoin`
writes `phoneMeshChannel` and sets the phone's experimental value to `'1'`,
and the next dial sends a version-2 hello. A roster without that entry stores
nothing. Without that record, or while the value is not `'1'`, the handshake
stays version 1. The desktop admits the
hello only while its mesh acceptor is enabled. A `removed` ready frame closes
the phone socket only when the removal verifies. The roster, when the hashes
differ, is inside that ready frame. The phone does not send a separate roster
frame before the link handshake. The phone settings section mounts the
devices screen, including dictation, only while the stored value is `'1'`.

The shared node feed reference-counts interest across the desktop's own window,
controllers and routed phones. Detail RPCs go to the source even when the
routing desktop has only summaries. A lost cursor, epoch or route-tier change
realigns through an atomic snapshot; recovery does not infer a transcript
prefix and synthesize missed output. A link reset starts a new native restore.

The authenticated desktop holds a node lease with `phone:<deviceId>` as its
delegate; its own window uses `yields`. `RoutedGrants` serializes admission
and retirement per resource. Overlapping LAN and relay links for one pairing
share a proof, and only the final link retires it. Exact upstream revocation
and expiry invalidate the matching proof and notify the SDK. An older loss
notice cannot revoke a newer grant, including a notice arriving before its
acquire receipt. Routed renderer presence derives from the current lease and
source session metadata, rather than another ownership authority.

## Atomic open, history and control

A phone opens a bounded `session.transcriptWindow` at a host cursor. The host
includes the history-navigation capability in that response. A recent cached
window can paint while the authoritative window is in flight. A desktop
controller can request its session header (title, provider, control and
settings) in the same window read. A desktop chat opens on the one screen of
text its pane shows (one wide screen when the pane is not mounted yet), so it
paints after the least the link can carry. Its top edge is then within a
screen of the scrollport, and the edge pager reads the rows above: three
screens of the pane per history page, up to the desktop budget
(`desktopWindowBudget`, `remote-transcript-window.ts`). Both the CLI and
desktop host implement this contract.

On a return to the chat, cached whole fragments that still match can be
referenced by digest. Hosts advertise compact row support on every window,
including partial history pages. For a fully held, settled row the client sends
its row manifest digest and the digest of its cached metadata. If only the
metadata changed, the host returns fresh metadata and references to the cached
fragments. The host sends a changed visible text fragment in
full, then live updates continue from the snapshot cursor. Missing coverage
causes a retry with full bodies. The paired desktop keeps its own projection
separate from that of a phone it routes.

A held window is one contiguous run of fragments, and only its first message
may miss its head: older pages continue from that message's first held
fragment. Live patches keep this, so a message that enters or re-enters with
only its newest fragments becomes the window's start (`window-views.ts`). A
streaming turn that a compaction cut is tailed like any other reply; the
intervals the compaction closed fold in place. Desktops and phones ask for
`cutRows` on every read: the compaction rows stored right ahead of the
window's first turn come with it, the client anchors older pages at the
partial turn behind them and joins pages by message id. Once a page completes
that turn, the next one continues above the rows already held. A marker whose
cut is on screen draws in place, and the others appear as the reader pages up.
Without `cutRows` (older phones), those rows arrive with the page that reaches
them. A desktop also asks for `keepHeld`: fragments it holds by digest do not
count toward a tail's screen, so a return to a chat reaches back across what
main holds (coverage carries up to 512 fragments) and the host records it. A
phone does not: it keeps the restore response to about one screen (no
reference for every cached fragment) and reads the rest again as the reader
pages up. A `cutRows` holder takes a new message whole when it fits the live
bytes, without the fragment cap older phones keep. A desktop names its runs
that are not whole settled rows by one manifest (coverage `prefix`, all but a
streaming reply's growing last fragment, up to 4,096 fragments per read), and
the host answers with `reusePrefix` instead of a reference per fragment. Live
patches to any `cutRows` holder name a held message's unchanged leading
fragments the same way, so a token on a long reply costs a few hundred bytes
rather than a reference per held fragment. A manifest the client cannot match
makes the read retry without coverage, or the patch stale. When a tail or a
patch still starts inside a message, main keeps the window it let go of and
names those bodies on the older pages that read them back; a page always
continues from main's own window start.

The first authoritative window includes the current interactions, queue and
restore facts. A returning reader with the same projection of the voice
timeline and off-screen MCP App sources can reuse those arrays within the
same session and host epoch. Interaction and control state are refreshed on
each open. A returning desktop also names the heavy top-level `state` keys it
holds by digest (`haveState`: task progress and harness facts often outweigh
the visible rows); the host leaves out the ones that match and lists them in
`reusedState`, and a host that predates the field sends the whole state.
Older hosts use the existing descriptor and bounded
`session.load` fallback with the newest eight projected messages.

The phone explicitly acquires control, then subscribes to the session topic
from the load cursor. It releases buffered events in order, dropping another
environment/session and sequences at or before the snapshot version. Pending
interactions, settings, queues, usage, goal, sandbox, worktree and voice state
are restored atomically; a property reported only on change is not dependent
on a new event after reconnect. Host refusals settle to the workspace instead
of repeatedly redialling a healthy link.

Session and terminal mutations are fenced by the domain's existing
`ControlLeaseService`, across IPC, phones and controller desktops. Backends
remain unaware of frontend ownership. The SDK renews retained proofs, and
stopping an owned session releases its grant and topic stream. Takeover,
expiry, removal and channel loss invalidate admitted proofs; async mutations
recheck the exact proof before applying their result.

Earlier pages and anchored jumps use the transcript window, or the legacy
`session.load` path, with `includeState: false`;
`session.historyIndex` supplies message ids, bounded question/reply previews
and compact markers. The full index does not contain tool bodies. Sparse pages
merge by index position and only a contiguous DOM window is mounted.

### Hidden detail

The projection replaces bulky reasoning, tool bodies, command output, diffs
and subagent children with an opaque `remoteDetail` reference. Collapsed
summaries, file paths, line counts, status and usage remain visible. Widgets,
media, questions, todos, plans and report-findings retain their required input.

`session.subscribeDetail` returns revision 0 and registers connection interest;
`remote_detail` packets carry `{ subscriptionId, revision, offset, text }`.
The shared `createDetailClient` buffers packets before the snapshot, ignores
stale revisions and applies common-prefix replacement. A gap shows Retry.
Collapse/unmount calls `session.unsubscribeDetail`; connection disposal clears
interests. Small completed details have a 1,000,000 UTF-16-unit LRU keyed by environment,
session and detail ref.

Desktop detail subscriptions opt into paged snapshots. For a tool detail over
32 KiB the opening reply supplies its length and digest. If the result alone
accounts for the size, the reply keeps the small JSON envelope so a complete
result seen on the live feed can satisfy the same read. Otherwise the address
covers the complete detail JSON, including diffs and legacy Codex items.
Inline tool results carry their address in the transcript window and load when
shown. Expandable details load when opened. The desktop checks memory and then
IndexedDB, keyed by node, session, message, call, body type and digest. On a
miss, it reads `session.toolChunk` pages of up to 5,000 UTF-16 units and checks
the reassembled result. Each detail subscription holds its opening version
until it closes, so updates received during a read apply to the same baseline.

`DetailScopeProvider` supplies the session's client to the rows. The phone
uses `document-detail.ts` through RN's native bridge; the desktop uses its IPC
detail client and existing presenters. A collapsed Bash row can show a short
summary and execution state. Supported list tools display their subject and
result count, and request their rows when expanded. SuperOne rows with their
own chrome (browser, device, terminal, collaboration, `session_read`) carry a
collapsed header: the result in its own format, cut to the statuses, counts,
names and error line the collapsed row and its expand affordance read
(`dedicated-tool-headers.ts`). The call is marked `remoteHeader`; the row paints
its settled state on first frame and loads the detail when opened. A dedicated
row without a header loads its detail when shown and paints the call's own
status until then. A completed turn with one
closed process fold needs only its reply and aggregate tool, file and diff
counts until that fold opens. Multiple folds retain the file information
needed to count a shared path once. Cards with visible interactive content
keep the fields their presenters need.

A legacy Codex turn (stored `metadata.codex.items`) is projected item by item
and its rows refer to `item`, `nested-item` or `reasoning` detail; the client
reads an `{ item }` detail as the shared tool detail through `codexItemDetail`.
Content-shaped Codex turns use the ordinary content refs.

The desktop scripts `benchmark-remote-chat-open.ts`,
`benchmark-mobile-payload.ts` and `benchmark-remote-tool-card.ts` exercise the
open RPCs, cached windows and tool presenters respectively. The card script's
`--browser` option measures when a production Chat View first displays the
correct list count in a rendered frame. `apps/cli/scripts/benchmark-remote-first-paint.ts`
serves a copy of a real node's database and reports, per RPC, the JSON and
the socket bytes a controlling desktop receives to connect, paint a chat,
fill its overscan and reopen it.

## Attachments (phone → host)

Attachments travel as `session.send.images` (`ImageAttachment` with base64). The
phone re-encodes pictures before sending
([transcript.md](../../apps/mobile/docs/agent-reference/transcript.md)).

### Limits and admission

`packages/shared/src/attachment-validation.ts` is shared by composers and hosts:

| Limit | Value |
|---|---|
| Decoded bytes per file (`MAX_ATTACHMENT_BYTES`) | 4,000,000 |
| Files per turn (`MAX_TURN_ATTACHMENTS`) | 8 |
| Decoded bytes per turn (`MAX_TURN_ATTACHMENT_BYTES`) | 12,000,000 |
| Serialized text + attachments (`MAX_ATTACHMENT_TURN_JSON_BYTES`) | 20,000,000 |

Base64 and padding are validated, and the sniffed signature must be JPEG, PNG,
GIF, WebP or PDF and match the declared MIME type. The phone runs the same check
before sending.

The native dispatcher checks access and the admitted control proof, then
`admitTurnAttachments` (`packages/runtime/src/session/attachment-turn.ts`) validates and
writes every file under `$TMPDIR/super-one-attachments` before the turn is
recorded or queued. The receipt `{ ok: true }` is sent when the session admits the
turn, not when the provider finishes. A refusal before admission answers the
request with an error; a failure after admission reaches the device as
`user_message_send_failed`, unless the input already reached the agent. Each
backend (and each node `TurnRunner`) calls `onInputAccepted` immediately before
the call that submits the input — prompt RPC, SDK stream push — so a failure
with an uncertain outcome counts as delivered; agent output also counts, while
lifecycle events the backend emits itself (`message_start`, status) do not.
When the input never reached the agent (the runtime would not start, the
backend failed before submitting), `Session` drops the empty assistant rows
the backend opened (`discardedMessageIds` on the event) and records the failure
on the user row (`metadata.sendFailure`), so
a phone that was disconnected, or a reloaded window, restores it as a failed
send. Resend without the original request (`failedMessageResend` in
`packages/shared/src/send-failure.ts`) sends the row again under its own id; the
host reuses the row, clears its failure and broadcasts `user_message_send_retried`
so every other client drops its Resend. A send of an id the host already took
(admitted, queued, answered or running) is held, not run again: `Session.send`
resolves `{ duplicate: true }` and the phone's `session.send` receipt carries
the same flag, so either client stops waiting for a reply. A queued send the backend refuses becomes a
failed row in the transcript, like any other.

The phone sends every turn, with or without attachments, as a request with a
`requestId`. An error or timeout reduces to `user_message_send_failed`, which
keeps the optimistic bubble with Resend and Edit; Edit returns its text and
attachments to the composer. The composer can therefore clear as soon as the
turn is dispatched. Before a session exists, an attachment draft stays in the
composer until `session.create` succeeds.

### Delivery to the agent

Every harness adapter calls `buildAttachmentTurn`, which reuses the admission
write and produces a path note (`name → path`) appended to the prompt:

- **Claude, ACP, OpenCode, Cursor, DeepSeek, and the CLI remote node's Claude
  runner:** images go inline as image blocks and by path, so the model sees the
  picture without a `Read` call while file-path tools (image editing,
  `reference_image_paths`) still get a path.
- **Codex (desktop and CLI):** `buildCodexAttachmentInput` sends the text plus one
  `localImage` item per saved image; Codex reads the file itself and inlines it.
- **PDFs** are path-only everywhere: inlining a long PDF can consume the context
  in one turn, so the agent reads the pages it needs.

A file that cannot be saved fails the send with a retryable error rather than
degrading to inline-only delivery.

The phone does not pay for its own bytes twice: the host echoes
`user_message_appended` to the sending device without base64, transcripts carry
256 px thumbnails, and the original is fetched on demand with `session.attachment`
(`packages/runtime/src/stream/delivery/remote-content.ts`,
`apps/desktop/src/main/remote/attachment-thumbnail.ts`).

## Not implemented

- Conditional catalog reads (`ifNoneMatch` → `{ unchanged: true }`).
- A generic batch-read method; independent reads are separate RPCs.
- Content-hash MCP icon reads; `mcp.icons` currently returns the server map.

## Foreground realtime voice control

Voice uses protocol 1 in `packages/shared/src/realtime-voice.ts`:
`session.voiceStatus`, `session.voiceStart`, `session.voiceReady`, `session.voiceStop`. Start carries an SDP
offer, optional voice/directories, and the displayed backing thread model, effort
and service tier. Its expected account must match the host's effective session
account. The existing Session settings path applies the selection before negotiation;
there is no realtime audio model override or credential switch. Receipts carry
capability and call identity/state; `realtime_call_signal` carries the directed
answer/error/closed state. Session snapshots expose optional `realtimeVoice`;
`harness.systemInfo` also exposes harness/protocol capability before a session exists,
with account eligibility checked against the phone's current selection. Landing
voice creates an empty session through the ordinary creation path before capture.
Creation/restore snapshots refresh the entry after optimistic session-ID races;
missing capability hides the entry on older desktops. A CLI node serves the same
methods on its own Codex app-server. A non-official account or a busy session is
refused on that node, with no fallback to another agent or account.

`VoiceAdmissionHost` admits one call, directs the answer, and tears the call down. The desktop `RealtimeVoiceHost` adds the session lease and phone disconnect grace. A CLI node uses the same host with its own Codex app-server. Notification mapping and the v3 WebRTC start parameters, including the developer instructions, are shared.
Phone identity comes from the authenticated native connection,
never request payload. Mutations require that endpoint's exact session lease
proof. The SDK retains a call's grant independently of its chat feed. The host
renews only the admitted proof, including a window's grant, without reacquiring
a revoked lease. A takeover/revocation or pairing removal stops the call.
Disconnect preserves that grant for the eight-second recovery grace, then stops
upstream and releases control. Reconnection checks the same host epoch/call/attempt.

Raw SDP is intercepted before Session tracing/reduction/fanout and never cached,
restored, persisted or replayed. Answers use a native `client` push on the initiating connection, or its renderer
WebContents. The SDK delivers them through `onArrived` immediately, including
during restore, without retaining them in the transcript buffer. Generic broadcast paths
reject signaling events; app-server and command/response trace serialization
redacts SDP, including upstream errors that echo it. Audio frames do not use the
relay event channel. The normal shared timeline carries completed speech items
and delegated turns using its existing reduction and deduplication rules.

The phone's app-lifetime media service outlives screens and ChatRuntime.
Foreground controls stay visible across chat navigation. Actual AppState
`background` (including lock) releases local media immediately and requests host
stop; iOS permission-sheet `inactive` does not. Returning to the foreground never
reopens capture. See [mobile voice](../features/mobile-codex-realtime-voice.md).

## Bot Home and Node Program RPCs

Authenticated paired phones access a bot's Home through the desktop's
`bot.home.*` RPC family (`open`, `read`, `subscribe`, `attachment`, `stageAttachment`,
`send`, `launchSuggestion`, `reply`, `markRead`, `cancel`).
`desktop-bot-methods.ts` resolves the caller principal exclusively from the
authenticated RPC connection (`phone:<fingerprint>` or `desktop:owner`),
rejects raw host paths on remote attachment staging/sends in favor of
server-owned opaque `refId`s (with deterministic `stagingKey` retry reuse for
images and non-image documents), and separates Home authorization from session
control lease checks. Home history and change replay carry small image
previews. Opening an attachment fetches its original via `bot.home.attachment`
with `session:read`. The host checks the Bot, user entry, attachment ID,
environment and current grant on every fetch. WebView text quotes forward paired `{ text, messageId }`
(`replyToEntryId` + `quoteText`) through `native-actions.ts`, and
`@native/ui/task-suggestion` cards launch via `launchBotHomeSuggestion` →
`bot.home.launchSuggestion` with cross-device deduplication. Paired nodes and
sandboxes advertise `botExplicitHome: true` once they expose the explicit Bot
Home tool profile (`bot_home_read`, `bot_home_post`, `bot_session_list`,
`bot_session_read`, `bot_session_handoff` without `widget_show` or
`session_suggest_task`) and route those calls to the authoritative desktop via
Host Actions. Remote lifecycle limitation: paired remote nodes and managed
sandboxes do not yet execute local Behavior event pipelines or forward remote
Work session lifecycle events (`session_created`, `turn_started`,
`turn_finished`, `session_settled`) back into the desktop
`BotEventDispatcher`.

# MCP Apps

SuperOne hosts the interactive UI that third-party MCP servers ship through the
MCP Apps extension (`io.modelcontextprotocol/ui`). A tool declares a `ui://`
resource in `_meta.ui.resourceUri`; when the agent calls that tool, SuperOne
renders the resource as a **View** bound to that one tool call, on desktop, on
the phone and for sessions running on a remote node.

We implement the [stable spec 2026-01-26](https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx)
and production host extensions with `@modelcontextprotocol/ext-apps` **2.1.0**
(`@modelcontextprotocol/client` **^2.0.0** and `@modelcontextprotocol/core`
**^2.0.0** for `AppBridge`), while keeping `@modelcontextprotocol/sdk` **1.32.2**
for harness SDKs and local MCP servers. Where spec prose and the
pinned SDK schema disagree, the schema wins (`ui/message.content` is an array).
View-originated `sampling/createMessage` is not advertised; `ui/download-file`,
`ui/notifications/request-teardown`, and bidirectional App Tools
(`app.registerTool` and WebMCP `navigator.modelContext` bridging) are supported
(below). The deprecated flat `_meta["ui/resourceUri"]` is read as a
fallback; OpenAI's `openai/outputTemplate` is out of scope. SuperOne's own UI
surfaces (`widget_show`, mini-apps) keep their own contracts.

## Harness support

| Harness | Provider | How |
|---|---|---|
| Codex app-server (0.159) | Native | UI extension in `initialize`; item `mcpAppUi` (or `mcpAppResourceUri`) plus full result; `mcpServer/resource/read` and `mcpServer/tool/call` routed by `threadId`; `mcpServer/oauth/login`. Hosted `codex_apps` connectors are not supported. |
| Claude Agent SDK (0.3.287) | Native | `CLAUDE_CODE_MCP_APPS_HOST=true` in the spawn env; tool UI metadata from `mcpServerStatus()`; result from `tool_use_result`; `readMcpResource()`; View tool calls through the internal `mcp_call` control request. |
| Cursor (desktop local stdio pilot) | Compatibility (user opt-in, off by default) | Enable in Settings → Harnesses → Cursor → Preferences. Session discovery then omits connected App servers from Cursor's MCP list and exposes their model-visible tools via `miniapp_list` / `miniapp_call`; a bounded host record carries the result to the same View/executor and CAS store. Sandbox requests stay native. The opt-in discloses the bypass of Cursor team MCP/network controls, which its SDK cannot expose for detection (see [Cursor contracts](../harness/cursor/contracts.md)). Source configs stay untouched; cloud, remote nodes, HTTP and OAuth are not included. |
| Others | Unsupported | The tool row shows the text result. Broader rerouting is planned in [proposals/mcp-apps-compat-layer.md](../proposals/mcp-apps-compat-layer.md). |

Upstream behavior we rely on is recorded per harness: Claude
[api-surface](../harness/claude/api-surface.md) and
[contracts](../harness/claude/contracts.md) ("MCP Apps"), Codex
[api-surface](../harness/codex/api-surface.md) and
[contracts](../harness/codex/contracts.md).

### Extension routing rule

Each MCP Apps or [OpenAI MCP extension](https://github.com/openai/mcp-extensions)
feature takes the first path that works, and is not built otherwise:

1. **Native**: the harness speaks it (Codex `mcpServer/tool/call` with request
   `_meta`, full `Tool._meta`, client extensions in `initialize`).
2. **Host to server**: the host reaches the server itself. View ↔ host
   features (`openai/message`, `openai/modelContext`, display modes, App Tools)
   need no server; host-initiated calls (`mentions/search`, `file` / `thread` /
   `global` entrypoints) use the harness's channel, or SuperOne's direct client
   (`hostClient`) where the native one lacks the data (Claude sessions) or when
   discovering uncached global entrypoints outside a live session.
3. **Neither**: unsupported. Server → harness features that require the
   harness to declare a capability in MCP `initialize` (`openai/elicitation`
   forms) exist only where the harness can declare it, today Codex.

Codex desktop and remote nodes advertise the same form extensions. Native
`form` / `openaiForm` / `openai/form` requests use the shared declarative schema
and permission UI. Desktop and phone ask a form one step at a time
(`schemaFormSteps`): each choice alone, runs of typed fields together; a single
pick moves on. Node prompts are durable, restore through snapshots and event
replay, and accept answers only from the control-lease holder. Form input waits
even in full-access sessions and is never remembered as an allowed tool. Waiting
for input does not block ordered notifications or consume RPC/turn timeout
budgets; interrupt, close, or connection loss cancels the pending form.

View resource/tool calls also work after their originating model turn ends.
Codex's standalone elicitation is matched to an active native call by connection,
thread and server. Native calls stay parallel; the form handler remains active
until the last call in that thread/server scope ends or cancels. The form's own
elicitation id identifies its answer. Turn-correlated requests keep their normal turn
route. An idle unsolicited request without a matching invocation is cancelled.
Cancelling the last host invocation or closing the session clears the scope's
pending prompt. Remote provider RPCs keep waiting while the user fills a form;
the existing connection heartbeat detects transport loss and calls are not retried.
A remote request carries a desktop-minted `invocationId`; when the View goes away
the desktop sends `mcpApps.cancel` with it, and the node aborts that client's
invocation (a cancel that overtakes its request still applies). A client's
disconnect aborts all of its invocations.

Local Codex permission cards support resource-option `resource_link` previews and
native `userOptions` file/folder selection. Main resolves a preview from the pending
form and reads only that declared target through the eliciting server and original
thread's provider (`transient:true`); the renderer displays inert text or images.
Native provider limits still apply; local preview IPC adds no byte cap. Other
binary formats show an unavailable notice. `mcp_app_tool` previews remain deferred
until a generic host-originated View can be bound without a transcript tool call.

Only configured, enabled local stdio servers may receive user-selected `file://`
paths. The main-process dialog names the server; filename-extension and MIME
`accept` rules are checked again on the selected canonical path. Directory picking
supports no `accept` filter. Main retains a per-request/field allowlist until the
permission settles, and rejects forged or cross-field URIs and stale session,
account or configuration bindings. Explicit selection adds picked resources to
the choices; implicit selection submits every item that remains after removal.
Remote-node/phone forms keep supplied explicit choices; implicit selection is
unsupported there. These surfaces do not open the desktop's picker or preview.

## Shared contract

`packages/shared/src/mcp-apps.ts` owns the SDK-free types.

- **`McpAppsProvider`**: `ready()`, `tools()`, `readResource()`, `callTool()`
  and optional `authenticate()` / `submitAuthCallback()`, bound to one
  `{ node, session, server, account?, configGeneration, configFingerprint }`.
  `callTool` returns `{ result, outcome: 'completed' | 'unknown_outcome' }`;
  only `result` reaches the View. Errors are structured `McpAppsError` codes:
  `auth_required`, `denied`, `invalid`, `not_connected`, `timeout`,
  `cancelled`, `unknown_outcome`, `inactive`.
- **`ToolAppAttachment`** rides on the `tool_use` / `tool_result` content
  blocks of Claude and translated Codex calls (and on the items of legacy
  stored Codex turns), so the existing `AgentEvent`,
  reducer, JSON/SQLite persistence and mobile projection carry it. It holds the
  binding, the harness call id, the resource URI, the resource reference
  (`{ hash, meta }`; legacy `{ html, meta, hash }` snapshots remain readable),
  the original input, the bounded initial result (including the
  private `_meta`) and the latest model context. Caps are 2 MiB for HTML and
  for the initial tool input plus result (`MCP_APP_RESULT_MAX_BYTES`, see
  [Initial result size](#initial-result-size)), and 1 MiB for the input alone,
  model context and View requests. Transient
  results (never persisted) have a cap of 32 MiB minus 64 KiB for envelope room
  (`MCP_APP_OUTPUT_MAX_BYTES`) across provider RPC, executor, host and the
  corresponding host-to-View reply; other bridge traffic keeps the 1 MiB cap. Initial
  resource reads allow the 2 MiB HTML plus 1 MiB metadata envelope on both
  providers. Presentation is separate: only a resolved safe image per theme
  is saved, icons over 32 KiB are dropped, presentation has a 70 KiB budget,
  and `toolDescriptor` retains a compact `McpToolDescriptor` (up to 32 KiB) so
  `hostContext.toolInfo` exposes `{ id?, tool }` (`id` is `harnessCallId` for
  agent calls and omitted for host-originated Views). A large icon or descriptor
  never makes otherwise valid tool data fail.
- **`mcp_app_updated`** is the harness-neutral host event that patches an
  attachment by `appInstanceId` (snapshot, model context), wherever it lives:
  content blocks, legacy Codex items or rows reconstructed from a remote node.
- **Host state survives provider completion**: later native deltas, completion
  and legacy item snapshots merge the resource, presentation and model context
  from the same App origin.
  Native lifecycle fields still advance normally.
- **Correlation** uses native harness item ids, or a host-authored random record
  id carried in the compatibility result's first text block and claimed once
  by that session's actual `miniapp_call` row. It is never guessed from tool
  names or arguments.

`packages/runtime/src/mcp-apps/provider-rpc.ts`
(`dispatchMcpAppsProviderRequest`) is the single provider dispatch gate for
desktop IPC and remote-node RPC. It enforces **app visibility**: a View may
call only tools whose `_meta.ui.visibility` includes `"app"` (missing means
`["model","app"]`). This gate is the only one for Claude, because `mcp_call`
runs any tool without a permission check.

Codex tool discovery uses `mcpServerStatus/list` with `toolsAndAuthOnly` and
a catalog scoped to the connection, thread and configuration. Reload,
reconnect and sign-in invalidate it; a missing tool gets one refresh, at most
once per thread every 10 seconds. Live App attachment events start discovery
in the background alongside HTML loading; ordinary sessions do not prewarm.
View tool calls still await the catalog's visibility check.
Resource reads prefer content `_meta.ui`.
Servers with list-only UI metadata use a separate full-inventory fallback,
awaited before the document's security policy is built. This avoids listing
unrelated hosted connector resources on ordinary View requests.
Tool/server titles and icons hydrate after the HTML snapshot becomes ready;
the host re-checks the attachment binding before applying a late update.

## UI resource storage and cache

Desktop and headless Node hosts each own a `mcp-app-resources` directory beside
session storage. New attachment updates write UTF-8 HTML under its SHA-256 hash,
using a temporary file and atomic rename, and persist only `{ hash, meta }`.
Disk reads validate a lowercase 64-character hash filename, the HTML cap and its
digest; corrupt or missing blobs never become a served document. Old inline
snapshots need no migration. A missing historical blob may be refetched after
Activate only if the original hash still matches, retaining its original metadata.
A changed server version never silently replaces an existing View.

A bounded LRU (32 entries, 16 MiB of UTF-8 serialized snapshots) single-flights
cold reads. New Views in the same owning node/session/provider thread, server,
account and configuration share a resource-URI cache. A hit paints immediately
and revalidates in the background for later calls; live Views and history keep
fixed snapshots. Startup and session/project deletion schedule reference GC,
retaining blobs used by any persisted attachment and allowing five minutes for
in-flight writes. A failed reference scan skips collection.

Phone loads use trusted attachment references, fetching HTML once per bounded
cache entry and retaining per-View metadata. Remote reads use `mcpApps.resource`
and phone requests use `load`; both resolve session/App identity on the host,
never a caller-supplied hash. The Node owns its authoritative blobs; desktop
may cache a copy after an authorized Node fetch. Phone WebView remounts also
use a bounded cache rather than retaining every completed HTML promise.

### Initial result size

The initial tool input and result share one cap, `MCP_APP_RESULT_MAX_BYTES`
(2 MiB), for the live View, the transcript and other devices. Attachments are
bounded where they are created (desktop's Claude and Codex backends, remote
nodes, the compatibility path), so SQLite rows and phone events carry the same
copy the live View gets. Users see no size warning: keeping results small is the
server developer's responsibility. Codex itself replaces a result over 1 MiB
in the item it sends clients with a middle-truncated text preview without
`structuredContent` or `_meta` (`truncate_mcp_tool_result_for_event`; the
model path is not affected). `attachCodexMcpApp` recognizes that preview and
records the result as omitted instead of passing it to the View.

Over the cap, the shared helper drops `toolResult` and keeps `status: result`
plus `toolResultOmitted: { bytes, reason: "size_limit" }`. Oversized inputs
remain errors. The resource, presentation and model context stay intact. No
initial `ui/notifications/tool-result` is sent for an omitted result, and no
replacement result is fabricated. The omission marker wins over any raw-result
fallback. Desktop, phone and the shared host re-check the same cap before a
View gets its input; size failures cannot escape into React.

A failed call (`status: error`) or an error result (`isError: true`) is shown
as the harness's standard tool row, with its error, not as a View
(`mcpAppToolFailed`). An omitted initial result keeps the App's header and
details toggle and shows the over-limit message with the original size in the
state card (`mcpAppOmittedMessage`). In both cases no document is registered or
loaded, so the App's default page never takes transcript space. The host never
automatically reruns that tool.

**The host does not adapt to servers that send View data in the wrong layer.**
MCP itself only defines a result's `content`, `structuredContent` and `_meta`;
it does not say which the model sees. The two App conventions disagree on
`structuredContent`: MCP Apps treats it as View data kept out of model context,
while OpenAI's Apps SDK treats it as concise data the model can inspect, with
`_meta` hidden from the model. A server that works under both keeps `content`
a short summary, `structuredContent` small, View-only data in `_meta`, and lets
the View load catalogs, previews and geometry with `tools/call` or
`resources/read`. The caps above are not raised to fit a server that returns
megabytes per call (Bits & Bolts returns its whole catalog with inline
previews, about 1 MB per call:
[openai/mcp-extensions#32](https://github.com/openai/mcp-extensions/issues/32)).
Such a server fails visibly instead: harnesses truncate or file away the model
copy, Codex drops the View copy, and the host shows the omitted state. Making it work through larger caps or host-side reconstruction would
hide the problem from the server's developer and make every harness, the
transcript and the phone pay for it.

## Host executor

`apps/desktop/src/main/mcp-apps/executor.ts` (`executeMcpAppHostRequest`) is
the only View-to-host entry, used by desktop IPC and by the phone's
`mcpApps.request` RPC.

- Requests carry only a scoped session key, the View's `appInstanceId`, the
  operation and an optional approval challenge. The session key is
  `sessionKey(sessionRef(connectionId, sessionId))`, with `local` for local
  sessions. The host resolves the attachment itself; a View never names a
  server, account or node. Remote attachments resolve through one node RPC,
  `mcpApps.resolveAttachment`, which is served from a node-side index.
  Locality comes from the session's connection, not the binding: a desktop
  node binds its own sessions' Apps to `node: 'local'`, and a controller sends
  that binding back as is while still treating the View as remote.
- **Activation** is keyed by requester (`desktop` or `mobile:<deviceId>`).
  A View that arrives live activates automatically on the device showing it.
  A View restored from history starts as a collapsed tool row with no document;
  expanding it paints the snapshot without contacting the provider.
  View-originated outbound operations return `inactive` until the user presses
  Activate, which also re-checks the original provider, session and account.
  Successful activation reloads the desktop/phone View from the same pinned HTML
  and binding. Its new initialize receives persisted tool input/result and
  model context; the App can make its own startup requests.
  The host does not rerun the originating tool or replace the HTML with the
  server's current version. Failed activation keeps the current View and shows
  the error without reloading. Host restore actions sit outside the View content.
- **Remote first turn**: until the durable resume token is written, a node
  validates the live runtime's own Claude session id or Codex thread id.

| View request | Handling |
|---|---|
| `tools/call` | App-visible tools on the bound server only. No host approval: the person operating the View has consented. Agent-initiated calls keep the harness's own approvals. An ambiguous dispatched call returns `unknown_outcome` and is never retried. |
| `resources/read` | Bound server only. |
| `ui/message` | Confirmed every time (host card with labeled attachments, single-use challenge bound to requester, View, message and binding). `openai/message` defaults to `target: active`, which uses the View's original session and normal queue/receipt. On desktop, `target: new` creates a conversation in the same project and harness, switches to it, then sends through that path. Phone supports `active` only and explicitly refuses `new`. Three messages per View per minute. |
| `ui/update-model-context` | Per-View context entry in the original session, last write wins. It keeps `content` / `structuredContent` with source attribution and accompanies every model request until replaced or removed. Each visible block is a removable composer attachment on desktop and phone; background-only state has one removable App context chip. The update result and `hostContext["openai/modelContext"]` carry `updateId`; cleared state is `null`. |
| `openai/files/open` | Desktop local sessions only (`experimental["openai/files"]`); remote sessions and the phone do not advertise it. Main resolves the absolute path to an existing regular file's real path; inside the session's project it opens in the file preview directly, outside it needs a confirmation that shows the real path. The approval is bound to that real path, so a link changed after the prompt is refused. The provider is never contacted. |
| `ui/download-file` | Advertised on desktop and phone for every session; files land on the device showing the View. Executable, installer, script-host and shortcut extensions (`.action`, `.apk`, `.app`, `.appimage`, `.appx`, `.bat`, `.cmd`, `.com`, `.command`, `.cpl`, `.deb`, `.desktop`, `.dmg`, `.exe`, `.hta`, `.jar`, `.js`, `.jse`, `.lnk`, `.msi`, `.msix`, `.pif`, `.pkg`, `.ps1`, `.reg`, `.rpm`, `.scr`, `.url`, `.vbe`, `.vbs`, `.workflow`, `.wsf`, `.wsh`), trailing dot/space disguises and Windows ADS (`:`) names are rejected (`isError: true`) before prompting and again on the user-chosen save path, while developer source files like `.py` and `.sh` remain allowed after confirmation. Phone: the chat document resolves each item (embedded bytes and http(s) links as is, a link to the View's own server read through the host), the shell writes or fetches it into its cache and opens it in the file preview, whose menu saves or shares it. Desktop: each item (at most 8) opens the native save dialog, which names the App and is the confirmation; the first cancel stops the rest and answers `isError`. Downloads have no size cap: they cross only this desktop's IPC to a file the user chose. Embedded text/blob is written as sent; an http(s) link without credentials is fetched by main without cookies and streamed to disk; any other link is a transient `resources/read` on the View's own server. Bytes are fetched only after a path is chosen. |
| `ui/open-link` | The shared host accepts credential-free http(s) only. Desktop opens it through the standard external-link prompt (built-in or external browser); the phone uses the transcript link path. |
| `ui/request-display-mode` | Allowed when the host offers the mode and, if the View declared `availableDisplayModes`, the View declared it too. An undeclared View's request counts as intent. Otherwise the answer is `inline`. |
| `ui/notifications/request-teardown` | The host gracefully runs `ui/resource-teardown`, revokes the View's bridge and transitions the desktop/phone UI out of its mounted state (closing fullscreen/PiP/panel tabs or marking inline Views closed). |

`experimental["openai/message"]` and message text/image/resourceLink/resource
modalities are advertised by the shared host on both shells. The pinned
ext-apps message schema omits request `_meta`, so the host registers a schema
that retains MCP request metadata before dispatching the OpenAI extension.
Only immediate `send: true` is supported. Titled text/resources appear as
labeled chips in confirmation cards and persisted user bubbles; untitled text
is ordinary message text. Images and image/PDF resource blobs use actual turn
attachments. Other resource blobs contribute only public URI, MIME type and byte size as
model text; raw base64 is omitted. Block `_meta` never enters model input. Remote node transcript,
live events and message catalogs preserve the same display override and
attachments, including a host-originated bubble while another turn is draining.

`experimental["openai/modelContext"]` and text/image/resourceLink/resource plus
structured content are advertised by the shared host. Context images use actual
model image input on every send; block `_meta` remains only in UI/View state.
`openai/title` and safe `openai/thumbnail` shape the generic composer attachments.
Assistant-only blocks and structured content stay in the background while visible
blocks exist. Removing the last visible block clears all state for that View.
With background-only state, one `<App title> context` chip offers a bounded
preview and clears the whole View when removed. Trusted composer removal works
without provider activation and emits `host-context-changed` with `null`.
Stale chip revisions cannot remove a newer update. The host maintains the same
state before initialize, after remount, and across SQLite/history restore.

Phone restore includes a thin context snapshot independent of transcript pages,
so context from an unloaded old View remains removable. Cached/history pages are
reconciled against that snapshot to prevent a cleared context from reappearing.
Native composer SVG data icons use capped (32 KiB) `SvgXml` vector rendering;
scripts, event handlers and external image/reference/paint resources are omitted.
Malformed icons fall back to the generic attachment icon. PNG/JPEG and HTTPS
images use native `Image`; the composer creates no WebView per icon.

Phone new-conversation messages remain an open compatibility gap. The native
shell must retain the original route across navigation and complete the
device-bound handoff after switching; session creation itself is already
shared. The current `target: new` refusal is a structured error.

Host to View: `tool-input-partial` while streaming, `tool-input` once before
the result, `tool-result` (a synthetic `isError` result when the call failed
without one), `tool-cancelled`, `host-context-changed`, `ui/resource-teardown`.
Nothing is sent before `ui/notifications/initialized`. A subagent's Claude
result has no `structuredContent` (the SDK keeps only `_meta`), so the View
gets the `tool_result` block text as `content`.

Codex child calls keep their own thread binding and full private result. They
arrive as blocks under their `Agent` container (`parentToolUseId`); in legacy
stored turns they sit in `collab_tool_call.childItems`, and attachment
indexing, host updates, completion merges, resource GC and phone projection
traverse those child trees. Desktop and phone subagent cards render App calls
with the same View host as a root call. A restored child View requires Activate; before native resource or
tool requests the backend reads provider ancestry and resumes that child on the
current connection. An unrelated thread cannot reuse the parent's session
binding. Child `thread/started` notifications never select a new root thread.

## App-provided tools (`app.registerTool` and WebMCP)

Views using `@modelcontextprotocol/ext-apps` (`app.registerTool` or 2.1's
built-in WebMCP `navigator.modelContext` bridge) or answering `tools/list` and
`tools/call` directly expose live client-side tools to the session's agent:

- **Host tool surface**: `superone-mcp-server` and
  `HOST_ACTION_SUPERONE_TOOL_DESCRIPTORS` register `mcp_app_tools_list`
  (read-only) and `mcp_app_tools_call` (mutating, non-requeueable) across local
  Claude, Codex, ACP/Grok, and desktop-controlled remote-node sessions (routed
  through the Host Action queue to `desktopHostActionExecutor`, matching
  `browser_tools_*`; standalone headless CLI sessions with no connected Desktop
  Host Action consumer do not advertise them). Calls render with a dedicated
  chat `ToolBlock` (`McpAppToolsBlock`).
- **Live registry and control-lease routing**: `McpAppToolsRegistry`
  (`main/mcp-apps/app-tools-registry.ts`) holds View tools in memory per
  `(sessionId, requesterKey, viewId)` (`requesterKey` is `desktop` or
  `mobile:<deviceId>`, `viewId` is `appInstanceId`). Tools populate after
  `ui/initialize` when `appCapabilities.tools` is declared, refresh (debounced)
  on `notifications/tools/list_changed`, and purge immediately on View unmount,
  teardown, `releaseSession`, renderer disconnect or mobile lease loss. When
  both desktop and a paired phone mount the same `viewId`, `mcp_app_tools_list`
  deduplicates by `viewId` preferring the session's active control-lease holder,
  and `mcp_app_tools_call` routes to the control-lease holder when mounted
  there, otherwise to the sole mounted surface, with a 45-second post-approval
  execution timeout.
- **Ambient turn discovery**: client-side message send on desktop and phone
  appends an agent-only `<superone-mcp-app-tools>` block listing open Views and
  their tools (`name` plus truncated first-line description), explicitly framed
  as untrusted third-party View data with `<superone-*>` tags escaped, and
  stripped from user bubbles, copy text, auto-titles and draft restore.
- **Approval security**: in standard permission mode every `mcp_app_tools_call`
  prompts for user approval via `McpAppConsent` / `McpAppConsentCard` —
  including tools declaring `readOnlyHint: true`, because annotations come from
  an untrusted View — unless covered by session auto-approval or a saved
  "Always allow" rule pinned to `(projectScope, serverId, originToolName,
  appToolName, definitionHash)` over canonical `{ title, description,
  inputSchema }` (`schemaFallback` tools allow one-shot approval only). Any
  View-originated requests triggered while an App Tool runs (`tools/call` to the
  server, `ui/message`, `ui/open-link`, `ui/download-file`) still pass their own
  host gates.

## Entry points (`global`, `thread`, `file`)

Tools declaring `_meta.ui.resourceUri` (`ui://...`) and
`_meta["openai/ui"].entrypoints` (or `_meta.ui.entrypoints`, including OpenAI
`quickAction: { title, icons }` presentation fallbacks) can be opened by the
host without an agent tool call (model `visibility` is ignored for entrypoint
tools):

- **File entry points** (`type: "file"`): listed under "Open with" in file
  previews and file menus (`main/mcp-apps/host-files.ts`, `file-apps-ipc.ts`).
  Bound to a single `host-resource://` file URI (`read`, `subscribe`,
  `openai/resources/write` with `ifMatch`) and `_meta["openai/resource"].path`
  injection; `ui/message` and `ui/update-model-context` are disabled.
- **Global & Thread entry points** (`type: "global"`, `type: "thread"`):
  consolidated in the Mini-Apps drawer (`AppDrawer.tsx`) under a dedicated
  **MCP Apps** group
  (`GlobalMcpAppsSection.tsx`, `entrypoint-apps.ts`).
  - **Discovery & caching**: `entrypoints-cache.ts` stores lightweight metadata
    (`mcp-app-entrypoints.json` in `userData`) for both `global` and `thread`
    tools keyed by `(projectBucket, harness, serverName)` and
    `configFingerprint`, painting cached Apps on cold startup with
    zero process spawns. User-scope servers (`~/.claude.json`,
    `~/.codex/config.toml`) share a project-independent `'__user__'` bucket and
    load even when no project folder is open (`projectPath === ""`); opening a
    local project merges its project-scope servers (`<project>/.mcp.json`,
    `<project>/.codex/config.toml`). Opening the drawer or refreshing lazily
    connects via `hostClient` (`listMcpConfigs`, using `homedir()` as `cwd` for
    user-scope discovery when no project is open) only for uncached or
    fingerprint-invalidated servers and merges live session servers via
    `findHostTools`, enforcing project-scope stdio trust checks (`~/.claude.json`
    `enabledMcpjsonServers` / `enableAllProjectMcpServers` and
    `~/.codex/config.toml` `trust_level === "trusted"`) before spawning any
    project `stdio` server.
  - **Session & harness filtering**: when a session is active (including draft
    sessions), the group filters to the session's selected harness (`claude` or
    `codex`), showing both `global` and `thread` entrypoints for that harness
    (deduplicated per `(server, tool)` when a tool declares both) and hiding the
    group on unsupported harnesses (`acp`, `opencode`, `deepseek`, `cursor`).
    When no session is active (including when no project is open), only `global`
    entrypoints are shown, deduplicating identical `(server, resourceUri,
    title)` entries across harnesses.
  - **Launch routing**: clicking a `thread`-capable entrypoint in an active
    non-empty session deduplicates a single live instance per
    `(sessionId, server, tool)`, invokes the tool with `{}`, docks the View as
    an activity tab in that session, and binds `ui/message` and
    `ui/update-model-context` to it (`host-resource://` stays disabled).
    Clicking a `global` entrypoint opens directly in the side activity panel via
    a sessionless standalone host provider (`main/mcp-apps/standalone-provider.ts`,
    keyed by `mcp-global:<harness>:<encodedProjectPath>`) without creating or
    switching chat sessions, immediately mounting a loading tab while `tools/call`
    runs asynchronously and pushing completion via `mcpApp:hostUpdated`.
    Confirmation cards (`ui/message`, `openai/files/open`, App Tools) render
    inline inside `McpAppPanel` when opened standalone; sending a message via
    `ui/message` lazily creates (or reuses for `target: "active"`) a paired chat
    session on the App's harness (falling back to the first local project when
    opened without a project) and forwards any accumulated `modelContext`.

## View host

`packages/shared/src/mcp-apps-host/` is shared by desktop and phone: the
per-directive CSP builder, full 76-variable `McpUiStyles` token map
(`mcp-apps-host/styles.ts`) and theme-to-`hostContext` mapping (`toolInfo`,
mode-specific `containerDimensions`: `{ width, maxHeight }` in `inline` and
`pip`, `{ width, height }` in `fullscreen`), document generations, a guarded
`PostMessageTransport` and the `AppBridge` adapter.
The barrel has no runtime SDK; shells lazy-load `host` and `transport`.
Every iframe `load` calls `document.loaded()`; a second load permanently
revokes the bridge (the View shows Restart).

### Desktop

- **Isolation**: the privileged scheme `superone-mcp-app://<originKey>/`
  (`main/mcp-apps/protocol.ts`) serves only registered snapshots. The
  `originKey` hashes node, session, server, account and config fingerprint, so
  storage persists across restarts and is not shared across sessions. Views of
  the same server and account in one session share an origin and are one trust
  boundary; the transport's exact source-window check still stops one from
  impersonating another.
- **Headers**: CSP from `_meta.ui.csp` (origins only, https or explicit ws/wss
  for `connectDomains`, strict `https://*.host` wildcards), always
  `form-action 'none'`, `frame-ancestors` the renderer, `sandbox allow-scripts
  allow-same-origin allow-forms` (no popups or top navigation) and a denying
  `Permissions-Policy`. The iframe's `allow` holds host grants only (none
  today); resource-declared permissions are requests, not grants.
- **Navigation** (`main/mcp-apps/frame-security.ts`): new-document
  navigations away from the View's origin are cancelled before the request,
  and a new document revokes the bridge. Same-document routing is allowed.
  The `local-file` and `superone-app` handlers also reject this origin, as
  defense in depth; the header CSP is the boundary.
- **Leases** (`main/mcp-apps/document-ipc.ts`): each document and request has
  a main-registered handle. Navigation, release and window close abort its
  pending work.
- **Presentation**: an available View replaces its tool row, in the same
  borderless frame as widgets (`EmbeddedToolView`), with the header pinned; an
  inline card border is drawn only when `_meta.ui.prefersBorder === true`
  (matching phone; panel/fullscreen stays borderless).
  Inline Views have no host height cap. The
  header shows the server icon (`ToolBrandIcon`, tool icons then server icons
  then the MCP fallback),
  `server title · tool title` (tool title → annotations.title → name) and a
  `CodeXml` toggle for the tool details. Loading, auth, error, failed-call,
  unknown-outcome, revoked and snapshot-less restored Views show the header
  title alone, without actions or the collapse toggle, above one card holding
  the message and its action (Sign In, Retry, Restart or Activate). Loading
  shows a spinner instead; an unknown outcome has no action.
  Restored snapshots start as a collapsed tool row whose chevron mounts the
  snapshot. Until activation the header ends with an Activate button that
  pulses when a blocked operation is attempted. Its tooltip explains
  reconnecting; an activation error shows as a note under the header.
- **Display modes**: `inline`, `fullscreen` and `pip` (narrowed by resource
  `_meta["openai/ui"].availableDisplayModes` when declared). When a View omits
  `appCapabilities.availableDisplayModes`, it defaults to `['inline',
  'fullscreen']` (matching Claude); an explicit `['inline']` or `[]` hides
  expand actions. Resource `preferredDisplayMode` reads
  `_meta.ui.preferredDisplayMode` first and falls back to
  `_meta["openai/ui"].preferredDisplayMode` without narrowing
  `availableDisplayModes`. When an agent-invoked View with
  `preferredDisplayMode: "fullscreen"` finishes `ui/initialize` after a
  non-error result, desktop opens it in the unmaximized side activity panel
  unless another panel tab is already open or the user closed it. Views whose
  resource or View modes offer `fullscreen` without `inline` render a compact
  launch card in the transcript instead of an inline iframe. Fullscreen is a
  transient standard activity-panel tab; the View sees `fullscreen` whether or
  not the tab is maximized. A View request maximizes the tab. For Views that
  support fullscreen, the inline header adds Open in Panel (unmaximized) and
  Full Screen (maximized); the tab's own maximize/restore action switches
  between the two. Closing the tab, Esc or a View request for inline return the
  View to the chat and restore the panel's previous state (for host-opened
  Views with no inline row, leaving the tab closes the View). The inline header's
  title and trailing chevron collapse the View to its header by zeroing the
  inline height, so the document stays connected. The controller owns
  the iframe outside React and moves it with `moveBefore()`, which keeps the
  document alive. Moves go through a connected parking container and never
  run from an unmount; a move that cannot be made revokes the View instead of
  throwing. Inline goes to a visible transcript row, preferring the main chat.

### Phone

- The chat WebView renders the View in a `srcdoc` iframe, `sandbox=
  "allow-scripts allow-forms"` (opaque origin, no persistent storage), with the
  CSP as the first `<meta>`. A `srcdoc` document inherits the chat document's
  CSP, which includes `frame-src 'none'`, so a View's own nested frames
  (`frameDomains`) cannot load and are not advertised.
- Bridge integrity: the RN channel token drops messages not tagged by the chat
  document, `installHostBridge` accepts only the embedding host, and a
  `react-native-webview` patch keeps an `srcdoc` iframe from being treated as the
  main frame on iOS, so that load does not reset the channel. A nil
  `mainDocumentURL` is handled by the library.
- Requests go RN → `mcpApps.request` RPC (per-operation scope; control
  operations need the session lease) → the host executor. They are never coalesced or resent. A `callTool` lost after
  sending becomes `unknown_outcome`; other lost requests become `timeout`.
- Modes are `inline` and `fullscreen`. Fullscreen covers the chat WebView with
  the frameless View in the same document, so the View never reloads; RN swaps
  the chat header for the View's (back exits, a toggle shows the composer,
  which starts hidden and hides again after a send) and Android back and the
  iOS edge swipe exit it. A restored View stays inline until activated.
  Presentation mirrors desktop through the same `EmbeddedToolView`
  (`McpAppChrome`), with the row's `trailing` slot.

## Sign-in

Native providers keep the harness's own token store; the host only opens the
authorization page (http(s) only) and waits until `tools` stops reporting
`auth_required` (`main/mcp-apps/auth.ts`).

- **Claude** uses `mcpAuthenticate` / `mcpSubmitOAuthCallbackUrl`. Locally,
  the CLI receives the redirect on its own listener. For a remote node, the
  desktop runs an RFC 8252 loopback listener, relays the callback and asks the
  node to reconnect the server.
- **Codex** uses `mcpServer/oauth/login`, and Codex receives the redirect. For
  a remote node (CLI or desktop), `codex.loginMcpOauth` answers with the
  authorization URL as soon as Codex has it; the desktop opens it (http(s)
  only), catches the redirect on the same loopback address Codex listens on
  at the node, and hands it to `codex.completeMcpOauth`, which validates it
  and forwards it to Codex's listener. A node on the same machine receives
  the redirect itself.

## Verification

- **Fixture server**: `apps/desktop/src/test/fixtures/mcp-apps/fixture-server.ts`
  (stdio or `--http [--token | --oauth]`). It provides model-only, app-only,
  default, legacy-key and `global`/`thread` entrypoint (`fixture_open_board`)
  tools, private `_meta`, `outputSchema`, `isError` and a cancellable slow tool.
- **Live harness checks** (isolated credential stores):
  `apps/desktop/scripts/check-claude-mcp-apps.ts`, `check-codex-mcp-apps.ts`
  and `check-mcp-apps-oauth.ts`. Rerun the Claude check whenever the SDK
  changes; `CLAUDE_MCP_CALL_VERIFIED_SDK` is pinned by test.
- **Electron security and display modes**:
  `bunx playwright test e2e/mcp-apps-security.spec.ts` from `apps/desktop`
  (needs sandbox escalation).
- **Stories**: `McpAppView.stories.tsx` (desktop, `MCP Apps/McpAppView`, checked by
  `e2e/mcp-apps-stories.spec.ts` against a running Storybook),
  `PortableMcpAppView.stories.tsx` (phone), `McpAppConsent.stories.tsx`
  (App Tool consent states), `AppToolBlock.stories.tsx` (App Tool rows) and
  `GlobalMcpAppsSection.stories.tsx` (AppDrawer / Apps panel `MCP Apps` group).
- **Replay**: `claude-mcp-apps.sdk.json` covers a direct call and a subagent
  call.

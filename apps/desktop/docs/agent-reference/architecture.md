# Desktop architecture

Repository paths below are relative to the repository root unless noted.

## Architecture

Three-process Electron architecture using **electron-vite**, all under `apps/desktop/`:

- **Main Process** (`apps/desktop/src/main/`) — Electron lifecycle, window management, IPC handlers, file system services. Compiled with Node.js target.
- **Preload** (`apps/desktop/src/preload/`) — Secure context bridge exposing `window.electron` API via `@electron-toolkit/preload`. Type declarations in `index.d.ts`.
- **Renderer** (`apps/desktop/src/renderer/`) — React 19 application. Entry point is `apps/desktop/src/renderer/index.html` → `apps/desktop/src/renderer/src/main.tsx`.

Build config: `apps/desktop/electron.vite.config.ts` with three sections (main, preload, renderer). Main uses `externalizeDeps` with `exclude: ['@superone/shared']` so the workspace package gets bundled inline (Node ESM can't load TS source at runtime); preload bundles all deps except `electron`; renderer uses React + Tailwind plugins.

### Path Alias (inside `apps/desktop`)

- `@/*` maps to `apps/desktop/src/renderer/src/*` (configured in `electron.vite.config.ts`, `tsconfig.web.json`, `vitest.config.ts`, `.storybook/main.ts`).
- Cross-package imports (`@superone/shared/*`, `@superone/ui/*`) and the full tsconfig topology are documented in `docs/development/repository.md` (repository root).

### Navigation

No URL-based router — views are driven by `useAppStore.view` state machine:

`startup` → `setup` → `main` → `settings`

Navigation uses the `navigateTo()` action. The `main` view has one coding layout. Its Activity Dockview can maximize across the main area while the chat switches to a floating panel; the sidebar remains independently collapsible.

### State Management (Zustand)

Core stores:

- **`useAppStore`** — App lifecycle, folder/project management, sidebar state, auto-update status, worktree management
- **`useChatStore`** — Multi-project chat sessions (`projectSessions: Record<path, ProjectState>`), message streaming, permission handling, per-session state (`ProjectState._sessions`)
- **`useSettingsStore`** — Resource CRUD (agents, skills, MCP configs, plugins), lazy-loaded per settings view
- **`useMiniAppStore`** — Mini-app discovery, install/uninstall actions, app list caching

Use `useActiveSession<T>(selector)` hook to read the active project's session state.

### IPC API

Four product namespaces exposed via preload:

- **`window.agent`** — Window presence (`prewarm`, `parkSession`, `activateSession`, `setSessionForeground`, `getLiveSnapshots`), `onAgentEvent`, and realtime voice signaling/timeline. Session commands use the environment client.
- **`window.app`** — Global operations: folder management, git ops (including worktrees), resource discovery, Claude setup/install, auto-update, Codex integration, plugin/skill/MCP/agent management, window state
- **`window.environment`** — Local and node session commands, settings, history, optional session operations, composer forms, projects, workspace, terminals, pairing, and resource lookup. `lib/session-client.ts` maps project keys to connection IDs.
- **`window.miniapp`** — Mini-app lifecycle: `list()`, `open()`, `close()`, `install()`, `uninstall()`, `pack()`, `getInstallMeta()`, tool/fs bridging, dev app detection

All IPC channels are defined as constants in `AgentIpcChannels` (`packages/shared/src/agent-types.ts`), grouped by namespace prefix (`app:`, `agent:`, `codex:`, `plugins:`, `skills:`, `mcp:`, `miniapp:`, `sessions:`, `updater:`, `environment:`).

### Environment API migration (local = one environment)

Session Markdown references use stable `SessionRef` identities and source-pane
ownership through `window.environment.sessionSource`, `sessionLinkMetadata` and
`sessionLinkTarget`. Header lookup never restores/connects/controls a session;
click preparation verifies the owning project before navigation. Environment
archive reads preserve the remote Host Action caller as `localhost`, and routed
phone events carry their execution environment. Shared contracts and lifecycle
details live in [session-links.md](../../../../docs/features/session-links.md).

**Direction:** product features should go through `EnvironmentHost` / `window.environment`. Local desktop is an `ExecutionEnvironment` (`connectionId: 'local'`), not a permanent special case beside remote.

| Area | Status |
|------|--------|
| Session **list** (always `limit`+`offset`) | ✅ Unified — `environment.listSessions` + renderer `lib/session-list-ops.ts` (no unpaginated dump; search pages until short) |
| Session create / send / settings / interactions / metadata / history | Unified — session client → EnvironmentHost → host RPC |
| Workspace / git / terminals on remote | ✅ Environment gateway |
| Agent turns on local | In-process domain RPC → DesktopSessionHost → SessionManager |
| Optional session operations | Served-method capabilities; desktop serves rewind, turn control, MCP/context, side chats, schedules, housekeeping and composer |
| Local workspace and resource operations | Existing environment/resource adapters; native implementations stay in main |

When adding or refactoring session (or project/workspace) product surfaces, extend the Environment gateway first and thin-wrap legacy IPC only if needed for back-compat. Do not add new permanent `if (remote) … else app…` branches in the renderer.

### Automation ownership

Automation forms and project rows use `lib/automation-client.ts` →
`window.environment.callAutomation` → the selected host's `automation.*` RPCs.
The local desktop uses its in-process domain and existing automation store;
a remote node uses its own store and scheduler. The form matches checkouts by
repository origin, shows the selected host's project path, and keeps an existing
automation on its owning host when editing. Legacy `window.app` automation IPC
remains available for older callers.

Each host schedules against its persisted `next_run_at` values. A shared timer
wakes at the next due time, with a 60-second maximum wait. Store changes and
desktop resume trigger a fresh scan. A scheduled occurrence first seen more
than 60 seconds late is marked skipped. Completed, failed, and skipped runs
advance to the next occurrence, and exhausted one-time schedules are disabled.

Project focus offers environment-scoped search, automation creation, and session
creation on each host heading. The resident project search covers all matching
checkouts; history results keep `(project path, session id)` identity across
hosts, and each host's history is paged independently. The project-wide search
input stays above the scrolling environment list and filters results under
each host heading. A host-specific search input sits directly below its heading.

### Bots

Bots (`docs/features/bots.md`) live in desktop main only. `bots/bot-service.ts`
owns definitions, homes and Home Threads; `db/db-bots.ts` and `db/db-bot-rooms.ts`
own the bot, digest and room tables (DDL with the module, called from the
migration). Bot sessions are ordinary `SessionManager` sessions: what makes
them a bot's is `sessions.bot_id` / `bot_role` and the
`resolveBotLaunch` / `takeTurnContext` persistence hooks wired in `index.ts`.
The renderer reaches bots through `window.app.bots` (`BOT_CHANNELS`, desktop UI
only, never node RPC). Keep bot homes and bot sessions out of project lists
with `notBotOwnedSql`.

### Renderer session client

`lib/session-client.ts` owns session routing; `lib/session-list-ops.ts` owns
paginated lists. A plain project path targets `local`; a node project key targets
its connection. Callers retain the session ID captured before an await. Metadata
edits and reads need no runtime/control grant. Runtime mutations acquire a grant
for the requesting window and keep that proof through asynchronous admission.

`session-turn.ts` materializes a draft with its selections before sending, applies
pending worktree choices, grants mentioned apps, and sends one typed request.
Codex run/review/compact use the same request and event reducer; no renderer
runner writes assistant state. Local events use the existing desktop hub once;
node events use a mapped follower. See [chat-core.md](../../../../docs/architecture/chat-core.md#desktop-session-commands).

Optional operations are shared contracts in `session-operations.ts`; hosts
advertise only implemented methods. Read-only introspection does not resume a
cold session. Composer admission checks control, while `composer.await` has no
fixed deadline and survives an expired admission grant. A window releases its
forms on navigation or destruction.

Schedules belong to their session host. The CLI node persists the due time,
message and attachments in SQLite and sends into the owning session using a
durable message ID. It checks overdue schedules on startup and waits for a busy
session to settle. Changes and reconnect snapshots use the session-list topic.
Old desktop-owned node schedules remain
readable and cancellable offline through the environment boundary; new scheduling
requires the node's served method. This compatibility path cannot arm or edit a
schedule and does not mutate a node session. Composer draft mirroring and phone
controller withdrawal remain window/presence adapters; withdrawal cannot require
acquiring the phone's own grant. Resource catalogs, files, workspace operations,
trajectory inspection and realtime voice remain separate from session commands.

Composer mentions use `useMentionContext`: the pane's project owns the environment,
while its session cwd (including a worktree) owns file and Git reads. They never
follow the globally focused project. `environment.getMentionCatalog` reads the
host's `workspace.mentionCatalog` for capabilities, app metadata and `@env`
targets; headless hosts return no desktop apps, the settings-free `widget`
capability, and `controllerCapabilityIds` for tools they forward as Host Actions,
which the desktop enables from its own settings. The desktop overlays its sidebar
names and connection states on the `@env` rows of machines it also lists.
Collaborator profiles and session search likewise query that host. Missing or
unreachable host resources never fall back to the controller's catalogs. The
`@agent <env> <name>` portal is the exception by design: other machines are
launched through this desktop, so `environment.listAgentMentionEnvironments`
answers from the desktop with the list `session_collab_list_agents` gives a
session on that host (`session/agent-mention-environments.ts`). App
mention grants use the owning desktop host's leased `session.authorizeMentionApps`
operation; file chips retain their source root through previews and drag paths.

### Local Git review

Workspace reads live Git status. Turn and Session read the history owned by
`src/main/review/turn-diff-tracker.ts`. Remote sessions and non-Git folders use
the available tool transcript for historical changes. A partial tracking badge
indicates uncertain coverage.

- A normal send starts the baseline alongside backend preparation and waits
  before delivering input. During this wait the user can interrupt the send.
  Internally queued work can start earlier. Tool edits supplement that case.
  Concurrent sessions share a worktree, so tool paths help attribution but
  cannot disambiguate every script or external edit.
- Each canonical worktree shares a serialized private Git index and object
  directory. Both turn boundaries reconcile Git paths and changed entries.
  Watch events are hints. Tracked paths remain eligible under ignore rules,
  and new paths follow Git's standard excludes. Known media and files with NUL
  bytes in their initial sample use metadata, with a UTF-16 BOM exception.
  Text has no size cutoff. Cold indexing still requires reading eligible text.
  The real Git index and ignore rules stay intact.
- Turn records and the session summary store file metadata and Git blob IDs.
  SQLite `review_versions` maps each session and blob to ordered, compressed,
  content-defined chunks in `review_chunks`. Ordinal zero marks a complete
  version. Session deletion releases its references and the final reference
  reclaims each chunk. SQLite can reuse freed pages. Database file size need
  not shrink immediately. Each changed path compares its first and final
  versions, including across restarts. A full revert drops the net entry.
- Settling or releasing a session drops its lease after in-flight work ends.
  Idle leases expire after one minute. The last owner closes the watcher and
  removes the private directory. Hot indexes periodically drop unreachable
  loose objects when all owners are idle. Startup sweeps abandoned directories.
- The renderer reads the selected scope and turn headers first. Visible,
  expanded text requests a revision-specific patch over IPC. Pages contain at
  most 1,500 diff lines with a 196,608-character body target. Very long lines
  continue on the next page at the same source line. Adds and deletes stream
  from chunks. Comparing two stored versions restores just that pair to a
  temporary directory for Git. The renderer keeps up to 24 recent pages.

### Remote host reads

A session switch remounts every hook that reads host-level data, and over the
relay each RPC to the host costs about 0.55 s. Data that follows the host or
the project, not the session, is therefore cached in main and shared, so a
switch between open sessions of a remote project sends the host only
`session.transcriptWindow`, `session.list`, `git.status`, the scheduled-send
reads and `session.collaborationMailbox.list`. The chat window includes the remote session header on supported hosts.
A renderer-only draft uses a metadata-only `session.get`. On a connected host
whose descriptor predates window headers, the metadata and window reads run
in parallel (`hydrateRemoteSession`, `lib/remote-session-ops.ts`).

| Read | Cached in | Kept | Dropped by |
|---|---|---|---|
| `environment.descriptor` | `RemoteEnvironmentGateway`, fetched at connect | 60 s freshness; last validated connection snapshot until dropped | disconnect, forget |
| Provider bindings, credentials, platforms | gateway host catalog | until dropped | `catalogChanged`, A's own provider writes, disconnect, forget |
| `claude.listAccounts` | gateway host catalog | 60 s | the same, plus `notifyClaudeAccountsChanged`; `force` bypasses it |
| Remote `git.worktrees`, `git.mentionCapabilities` | `remote-file-tree.ts` | 30 s | A's git writes, disconnect, reconnect, forget (by connection id) |
| Local worktree list, `@git` capabilities | `git/git-read-cache.ts` | 30 s / until dropped | git writes, the file watcher (`.git/HEAD`, `.git/index`, `.git/worktrees/`) |
| `window.environment.listItems()` | renderer `lib/environment-list.ts` | while someone subscribes | any environment status push, `invalidateEnvironmentList()` before the settings page refreshes after a change |

Synchronous capability and sync-zone reads use the last validated connection
descriptor even after its freshness TTL. The next asynchronous descriptor read
refreshes it; a refresh failure retains that snapshot, while disconnect/forget
clears it and fences any late response from the old fetch.

The TTLs exist because the host does not push every change: B computes
`harnessIds` when the descriptor is read and announces neither capability
changes nor account changes made outside SuperOne (`claude auth` in a
terminal, token expiry). A host-side notice would let these reads stay until
dropped. A remote `not-repo`, empty or `unsupported` git result is never
cached; locally only `unsupported` is skipped.

These caches use `AsyncCoalescer` (`packages/runtime/src/async-coalescer.ts`)
with a long or per-key TTL. `invalidate` detaches a read already in flight: its
callers still get its result, but it is not cached and the next `get` starts a
fresh read, because a read that started before a mutation is not the newest.
Keep that property for any new long-lived cache, and drop per-connection
entries when the connection goes away.

### Harness UI modules

Per-harness renderer behavior lives in `src/renderer/src/harness-ui/`, not in
`=== '<harnessId>'` branches on generic surfaces.

- Data that mobile or main also read stays in `@superone/shared`:
  `HARNESS_CAPABILITIES` (flags such as `supportsAdditionalDirs`,
  `supportsContextUsage`, `softCancel`) and `HARNESS_LAUNCH_OPTIONS` (launch
  permission/sandbox modes, `defaultPermissionMode`). ACP's split of effort
  from real session modes is `acpModeCatalog`.
- `harness-ui/<id>/controls.tsx` feeds `HARNESS_CONTROLS`: the components a
  generic surface renders (`ModelControl`, `PermissionControl`,
  `LaunchModelControl`, `PickerIcon`, optional `launchPermission`). Surfaces
  render the component, so a harness switch remounts it and each control's
  hooks keep a fixed order.
- `harness-ui/<id>/strategy.ts` feeds `HARNESS_STRATEGIES`: pure store behavior
  with no component imports. It covers the model/effort `selection` (Codex keeps
  its own wire fields), seeding, defaults and restore, turn fields (`runModel`,
  `turnSettings` split into portable and this-desktop-only fields,
  `draftSettings`, `createSelections`), harness switch (`resetFields`,
  `onSelect`), shortcuts (`permissionCycle`, `cyclePermission`, `togglePlan`,
  `inPlanMode`), send (`queuePolicy`, `sendStartsStreaming`) and `slash` (host
  commands, Codex `/plan` and `/review`, Cursor prompt bodies, Grok `/recap`),
  shared by the slash popup and typed sends.
- Every registry is a mapped type over `HarnessId`, so a new harness fails
  typecheck until its modules exist. An absent optional slot means unsupported,
  never a Claude fallback.
- Owning features (Codex realtime voice, threads, review and async questions;
  ACP agents; Claude accounts; Cursor model params) keep direct access to their
  fields. `harness-ui/harness-branch-ratchet.test.ts` counts harness-id
  comparisons per file against `ratchet-allowlist.json`, where each entry names
  its owning feature; a new file with branches fails.
  `session-turn-harness-payload.test.ts` pins each harness's turn and create
  payloads.

### Remote Control (Mobile) Architecture

Session and terminal control comes from the one `DesktopDomain` lease service.
`SessionLease` and `TerminalLease` derive their control hints from it; neither
keeps a separate owner authority. Observers on protocol topics acquire no control.

IPC actors come from `event.sender.id` (`window:<id>`); phone actors come from
an authenticated pairing (`phone:<deviceId>`). Both delegate for this desktop's
canonical principal; a controller desktop holds leases under its own client
session. `controlActorFor` (`session/control-context.ts`) is the one place that
maps an authenticated client to its actor; the transport and payload never
choose it. Window grants yield to any other client (a phone, a controller);
phones and controllers refuse competing clients until release, expiry or
explicit reclaim. A controller takes a session from the window only on
explicit Take over or for a phone it relays (`DesktopSessionHost.admitControl`);
refusals name the holder (`control_held`). Every frontend
mutation checks its grant. A request retains its exact proof across asynchronous
admission and startup; takeover cannot silently give it a fresh grant. Trusted
host work uses a separate origin.

The local Environment gateway uses `InProcessRpcClient` to dispatch the same
resource methods as node and phone connections: the window, phones and
controller desktops share one `DesktopSessionHost` and one RPC context
(`DesktopDomain.clientContext()`). Network and in-process clients
share `EnvironmentRpcClient` resource helpers and `RemoteEnvironmentGateway`.
The domain binds live and resumed sessions before controller adoption; terminal
IPC is in `terminal/terminal-ipc.ts`.

Main publishes every event through `SessionEventHub` (`src/main/stream/`). In-process consumers with their own state (bookkeeping, automations, notifications, collaboration, scheduled sends) subscribe by source. Frontends receive by topic: `publishHubEvent` (`stream/desktop-topics.ts`) publishes each event to its one topic (a session, the session list, projects, drafts, a terminal, the terminal list, environment notices) on the `TopicHub` from `@superone/runtime/stream`, and each frontend connection receives the topics it follows. The renderer connection follows the union of what the windows show (`stream/renderer-interest.ts`): every local session and terminal (the sidebar and terminal panel list them), plus the remote sessions a window shows (`setSessionForeground`, per window, released on window close) or the chat follows, and attached remote terminals. Delivery to windows stays a broadcast: a session window also follows its side chats and draft-to-session id changes, so a per-window filter would drop events it needs. Each online phone has its own connection (`node-host/phone-endpoint.ts`); list, draft and recovery cursors for topics live in `stream/topic-recovery.ts`.

The paired phone endpoint (`node-host/phone-endpoint.ts`) uses the same
`createConnectionRpc` and native dispatcher as node sockets. `RemoteControlService`
and `LanServer` authenticate and seal per-link frames; they do not own session
control or application commands. The authenticated pairing yields the actor
`phone:<deviceId>` and its key fingerprint. Local IPC, phones and controller
mutations are fenced by the domain's single `ControlLeaseService`; `SessionLease`
and `TerminalLease` project the current writer for presentation and recheck
admitted proofs after async work. Backends have no frontend ownership branches.

`createMemberRpcRouter` (`packages/runtime/src/mesh/member-router.ts`) forwards scoped RPCs to source environments. Its grant
manager shares a pairing's proof across overlapping links, retires it only after
the last link and forwards exact upstream loss notices. Renderer observation
state derives from native `control_changed` events and a startup lease snapshot.
`RoutedControlPresence` resolves source metadata and projects current routed
phone control into that same renderer state.

The relay can host multiple phones in one desktop room. It injects the sender's
`mobileDeviceId`, and addressed desktop protocol frames reach that device's slot.
Each link uses its own authenticated channel and connection state. Topic disposal
removes read interest; lease release removes mutation authority. These are separate
lifecycles, with no Session owner or subscriber table. The protocol, upgrade floor,
recovery, framing and routed contracts are in
[mobile-remote-control.md](../../../../docs/architecture/mobile-remote-control.md).

### Component Structure

Shared UI lives in packages: `packages/ui` holds the shadcn primitives, icons, and chat building blocks shared by desktop, web and chat-view; `packages/chat-view` holds the transcript presenters shared by desktop and the mobile WebView. Desktop-only components live under `apps/desktop`:

```
packages/ui/src/components/ui/     — shadcn/ui primitives (New York style) and generic
                                     extensions, via `@superone/ui/components/ui/<name>`
packages/ui/src/components/icons/  — icon components (file, GitHub, MCP, mention icons)
packages/ui/src/components/chat/   — chat domain components desktop and chat-view share

apps/desktop/src/renderer/src/components/
├── annotations/  — sticky-note comment layer shared by chat, coding and review
├── chat/         — ChatPanel, SessionPane, side chat, status bar and shared chat utilities
│   ├── transcript/         — ChatContent, ChatMessage, turn rows, notices, user bubbles, transcript virtualization
│   ├── markdown/           — CopyableMarkdown, CodeBlock, Mermaid, tables, media embeds, link safety, rhai grammar
│   ├── realtime/           — realtime call composer and controls, voice waveform, Codex voice timeline and delegation rows
│   ├── tool-blocks/        — ToolBlock and per-tool blocks, rows and result views
│   ├── composer/           — ChatComposerShell, ChatInput, composer slot, drafts, media composers
│   │   ├── mentions/       — mention popup, chips and Tiptap @mention extension
│   │   └── slash/          — slash command popups and Tiptap /command decoration
│   ├── prompts/            — decision cards: permission, questions, plan approval, confirms, input requests
│   ├── plan/               — PlanBlock, plan line review and feedback, Codex plan fullscreen and implement footer
│   ├── subagent/           — SubagentBlock, SubagentFullView, subagent JSONL activity, Codex collab agents
│   ├── workflow/           — WorkflowBlock, WorkflowFullView, DAG canvas, workflow graph parsing and replay; a run's agents and script are read from the session's host (`session.workflowAgents`, `session.workflowScript`)
│   ├── workdir/            — WorkDirIndicator, environment, branch and worktree menus, checkout sources
│   └── chat-shared.ts      — Streamdown plugins, formatting
├── coding/       — CodingLayout, ProjectSelector, StatusBar, TerminalPanel
├── miniapp/      — MiniAppWebview, MiniAppView, MiniAppIcon, MiniAppOverlayPortal
├── onboarding/   — full-window gates before the main view: onboarding, harness alignment,
│                   Startup (no project) and Setup (dependency install)
├── settings/     — SettingsLayout, SettingsNav, shared setting rows and sections
│   ├── pages/              — one page per settings tab (Providers, Harnesses, Usage, Storage, …)
│   ├── harnesses-settings/ — Harnesses tab: Agents, Skills, MCP, Hooks, per-harness auth
│   ├── plugins/            — plugin pages and the Codex plugin directory
│   ├── preferences/        — per-harness preferences and session defaults
│   ├── providers/          — provider credentials and models, official account panels
│   └── environments/, node-access/
├── shell/        — window roots rendered by main.tsx (RootApp, MiniWindowApp, DragPreviewApp,
│                   ComputerUsePermissionFloat), ErrorBoundary, WindowsTitleBar
├── sidebar/      — AppSidebar (session list, folder tree, pending interaction badges), FileTree,
│                   ProjectSidebarRow, AppDrawer (drag-and-drop .s1app install)
└── usage/        — subscription usage: UsageStatusIcon hub, rate-limit gauges, account meters
```

When adding a new shadcn primitive: run `bunx shadcn add <name>` from `packages/ui/` (its `components.json` is the single source of truth). Stories for primitives go alongside (e.g. `packages/ui/src/components/ui/button.stories.tsx`); Storybook's `stories` glob covers both packages/ui and apps/desktop.

### Layering

Components may import from `stores/`, `lib/` and `hooks/`; those folders do not import
`components/`. A zustand store goes in `stores/`, and logic or an IPC wrapper used outside
one component folder goes in `lib/<domain>/` (for example `stores/mosaic.ts`,
`lib/activity/activity-panel-api.ts`). State used only by its own component folder may stay
there. `src/renderer/src/renderer-layering.test.ts` enforces the rule; its allowlist of
remaining exceptions may only shrink.

### Key Dependencies

| Package | Purpose |
|---------|---------|
| `zustand` | State management |
| `@modelcontextprotocol/sdk` | MCP Server for AI agent integration |
| `zod` | Schema validation (MCP tools, data models) |
| `tailwindcss` + `@tailwindcss/vite` | Styling (v4, import-based, OKLch colors) |
| `shadcn/ui` + `radix-ui` | Component primitives (New York style) |
| `lucide-react` | Icons |
| `@tiptap/react` | Rich text editor for chat input |
| `streamdown` | Markdown rendering in chat messages |
| `motion` | Animations (import from `motion/react`) |
| `better-sqlite3` | Session & message persistence (WAL mode) |
| `electron-updater` | Auto-update via GitHub Releases |
| `electron-builder` | App packaging (macOS/Windows/Linux) |
| `@openai/codex` | Codex CLI launcher + per-platform native binary (project drives it directly via app-server protocol; not the TS SDK) |
| `electron-log` | Structured logging (`apps/desktop/src/main/logger.ts`) |
| `diff` | Diff computation for file rewind |

### Persistence (SQLite)

Database modules (open, migrations, backup and table accessors) live in `src/main/db/`.
Tables: `projects`, `sessions`, `chat_messages`. Messages stored as JSON blobs.

- Main persists: each `Session` reports changes via `onSessionStateChange` (wired in `index.ts`) → `saveSessionStateBySid` (`session/session-repo.ts`); dirty message ids clear only after a successful write
- Sessions keep running in main across switches; the renderer keeps each under `projectSessions[project]._sessions` and re-attaches (or resumes from sidebar history) via `window.agent.activateSession` (`_syncAndResumeSession`)

Codex requests carry effort in `codex.reasoningEffort`. `sessionRequestSelection`
uses that field ahead of generic `effort` for both the backend and durable
session settings, so snapshots, settings replay and DB restoration retain the
effort sent by the picker, including configured defaults. Queued Codex turns
update those settings when consumed, before their user message is persisted;
a picker change made after enqueueing still takes precedence. Applying a request
also synchronizes Codex's backend defaults and UI aliases, and broadcasts the
updated selection, so later host sends without model/effort use the same values.

Codex voice transcripts are stored separately in `session_realtime_timelines`.
When rebuilding the backing thread, keep `chat_messages.sort_order` as the
message spine: it includes local compaction markers and the assistant segments
created by a mid-turn steer. Overlay matching provider turns and insert missing
provider history between shared anchors. Starting from the provider timeline
and appending local-only rows moves compaction markers after saved replies;
the transcript then hides those replies as earlier history. A steered user row
may have different local/provider ids, including `providerId: 'remote'` for phone
input; match its text one-to-one only between shared anchors, never globally.
This projection is handled by `codex-realtime-messages.ts` and does not rewrite
the stored transcript.

#### Schema changes (⚠️ read before touching `db/database-migrations.ts`)

**Migrations are additive-only.** A user can install any build at any time, and builds that already shipped contain no recovery code — they will read a newer database fine *as long as nothing they query was taken away*. That property, not the backup layer, is what makes "reinstall the previous version" work.

- **Never** `DROP TABLE` / `DROP COLUMN` / `RENAME COLUMN` / `RENAME TO` in a new migration. `db/database-migrations-policy.test.ts` freezes the grandfathered set and fails on anything new.
- One exception: a **constraint-only rebuild**, for a constraint SQLite cannot alter in place (a column `UNIQUE`). It keeps the table name and every column, so older builds read and write it unchanged. It must skip itself with a warning, not fail the migration, when the stored DDL is not what it expects, and its statements go in `CONSTRAINT_ONLY_REBUILDS`. See `ensureCollaborationGrantUniqueness` in `@superone/runtime/collaboration`.
- Removing a field is a two-step **expand/contract**: (1) this release adds the replacement, writes both, stops reading the old one; (2) at least two releases later, drop the old one, add it to `GRANDFATHERED`, and raise `MIN_COMPATIBLE_SCHEMA_VERSION`.
- Bump `SCHEMA_VERSION` whenever `applyMigrations` changes. It gates the pre-migration snapshot and lets a build recognise a database written by a newer one. The migration body itself stays idempotent and runs every launch, so forgetting the bump costs a snapshot, not a column.
- `MIN_COMPATIBLE_SCHEMA_VERSION` is the tripwire for a genuine compatibility break — raising it is what turns silent breakage on downgrade into a restore prompt. It should almost never move.
- `PRAGMA foreign_keys` is a **silent no-op inside a transaction**. `runDatabaseMigrations` toggles it outside; do not add a toggle inside `applyMigrations`.
- `VACUUM` cannot run inside a transaction. A migration needing one must be split out and run after the commit.

Startup flow lives in `db/db-open.ts` (verify → snapshot → migrate → recover) with the snapshot mechanics in `db/db-backup.ts`. Snapshots land in `userData/backups/superone-schema<N>-<stamp>.db`: automatic startup pruning keeps the newest snapshot of the highest schema version in case migration fails before boot. Once the app has started, Storage lists chat snapshots under Backup, and both row deletion and one-click optimize remove all snapshots (`delete-backups`). Recovery never deletes automatically: a database that is corrupt or from a newer build is renamed aside until removed from Storage.

### Shared Types

`packages/shared/src/agent-types.ts` — IPC-safe types (no SDK imports):

- `ChatMessage`, `ContentBlock` (text | thinking | tool_use | tool_result | image | plan | review | notice, …)
- `AgentEvent` (20+ event union: message_start, content_delta, permission_request, etc.)
- `PermissionRequest`, `AskUserQuestionRequest`, `PlanApprovalRequest`
- `TodoItem`, `ModelOption`, `SlashCommandInfo`, `AgentInfo`
- `UpdateEvent` (checking | available | not-available | download-progress | downloaded | error)
- `PermissionMode`: `default` → `acceptEdits` → `plan` → `bypassPermissions` (cycles)
- Codex types: `CodexThreadItem` (app-server items; legacy stored turns), `CodexTurnInfo`, `CodexRunResult`, `CodexAuthStatus`

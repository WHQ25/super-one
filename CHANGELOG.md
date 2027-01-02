# Changelog

All notable changes to SuperOne are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/).

Released entries are the stable line. `[Unreleased]` accumulates the stable
candidate: it is the source for the next stable release's notes, so cutting
a stable build needs no commit of its own. The `-alpha` entries below it are
the per-release detail of the alpha line SuperOne uses to prove that
candidate — they are folded into the stable entry and removed once it ships.
Every alpha release keeps its own notes on its GitHub Release.

## [Unreleased]

### Added

- Mesh: add personal meshes with Controller and Worker roles so a device can stay online in multiple meshes with separate rosters, settings, and databases while managed meshes continue to work (new managed mesh creation is paused). Allow Control covers paired devices and managed meshes only, keeping personal mesh hosts available when off (#540).
- Mesh: connect a desktop directly to a node shared by another desktop over its own encrypted channel, admitted by signed grants and closed on revocation (older hosts, phones, and longer routes keep using the router).
- Sidebar: label shared nodes with their own name and show who shares them in the hover card (#533).
- Environments: report per-GPU core count and memory, and sample GPU load on demand (#540).
- MCP: offer a masked API key input in the provider config dialog on create (unless using an environment variable) and keep stored keys intact when an update omits the key (#538).
- Bots: support schema v2 behavior pipeline inheritance, per-behavior version selectors, immutable release snapshots, and background catalog reconciliation so custom pipelines keep upstream subscriptions and local forks while isolating running events from draft edits.
- Bots: default the Behaviors panel to subscribed events (with the event filter able to reveal the rest), wire pin/rename/delete and paginated active/child/settled lists in Bot Home, and settle idle Home sessions marked `readyToSettle` when a new Home session starts.

### Fixed

- Remote nodes: align managed Codex runtimes with the CLI pin on node start, refresh model lists when the Codex binary changes, and keep following updates when `codex` is enabled from `PATH` (#522).
- Mesh: keep direct connections intact during sharer redials, resubscribe open chats on route switches, and retry shared device descriptor reads while redialing (#540).
- Mesh: list all machines a node holds an Agent grant on under `@agent` using live offers (#536), let mesh-member phones use desktop-shared devices (#535), keep offline shared environments listed in the sidebar (#533), keep routed session lists subscribed, route lease-free session metadata writes without a phone control lease (#530), scope routed transcript windows per session, retry links after readmission with on-demand refresh, and report missing admin grants in Settings for session-only shared nodes.
- Chat: show the merged workdir chip when Device Mesh is on, keep the handoff divider pinned when sending the first successor message, and expand the bot composer when content sits above the editor.
- Bots: keep automatic evolution reviews silent when they finish with no changes.
- Desktop: allow macOS USDZ preview sandboxing to access its temporary work directory when `TMPDIR` is under `/Users`.

### Performance

- Bots: skip repeated synchronous Git verification and upstream sync calls when behavior refs and templates are unchanged (#526).

## [0.93.0-alpha] - 2027-01-02

### Added

- Mesh: add personal meshes with Controller and Worker roles, allowing a device to participate in multiple online meshes with separate rosters, settings, and databases while keeping managed meshes working (new managed mesh creation is paused). Allow Control now applies only to paired devices and managed meshes, leaving personal mesh LAN and node hosts active when it is off (#540).
- Mesh: connect a desktop viewer to a node shared by another desktop over its own encrypted channel using the paired-node client, admitted by the sharing desktop's signed steps within its grant and closed when revoked (older hosts, phones, and longer routes keep using the router).
- Sidebar: display shared nodes by their own name and show who shares them (`Shared by <Desktop>`) in the hover card (#533).
- Environments: report per-GPU core count and memory, and sample GPU load on demand (#540).
- MCP: always offer a masked API key input in the config confirmation dialog when creating a provider (unless sourced from an environment variable), allow empty keys for local providers, and keep existing stored keys when an update leaves the key empty (#538).
- Bots: add schema v2 behavior pipeline declarations with base inheritance, per-behavior version selectors, immutable off-working-tree release snapshots, and lazy background catalog reconciliation so custom pipelines preserve upstream subscriptions and local forks while isolating running events from draft edits.
- Bots: default the Behaviors panel to events that have behavior nodes, with the event filter able to reveal the remaining events.
- Bots: wire pin, rename, and delete actions on Bot Home session rows through shared dialogs, and replace the fixed 8-row cap with paginated active roots, lazy child work sessions, and combined settled sessions.
- Bots: automatically settle Home sessions marked `readyToSettle` via `bot_home_post` when a new Home session starts after at least one hour of inactivity (skipping General, the new session, fork sources, and sessions with pending interactions, active tasks, or attached workers).

### Fixed

- Remote nodes: align managed Codex runtimes with the CLI pin on node start, refresh node model catalogs when the Codex binary changes, and keep following updates when `codex` is enabled from `PATH` (#522).
- Mesh: preserve a shared device's direct connection instead of replacing it with a forwarded route during sharer redials, resubscribe open chats immediately on route replacement, and retry reading shared device descriptors while the sharer is redialing (#540).
- Mesh: list every machine a node holds an Agent grant on under `@agent` by querying current offers instead of trusting non-expiring signed chains (#536), and allow mesh-member phones to use devices passed on by a desktop while continuing to refuse non-member paired phones (#535).
- Mesh: keep disconnected shared environments listed under Offline (persisted in `mesh-environments.json` without credentials), look up mesh entries only for mesh connections (#533), keep routed node session lists subscribed across reconnects and revocations, route lease-free session metadata writes and forwarded notices without requiring a phone control lease (#530), scope routed desktop transcript windows per session, retry links after readmission with on-demand refresh and route/offer status in Settings, and report missing admin grants when opening a session-only shared node in Settings.
- Chat: show the merged workdir chip when Device Mesh is enabled, keep the handoff divider pinned when sending the first successor message, and expand the bot composer whenever quotes, annotations, comments, context chips, or top dock content appear above the editor.
- Bots: keep automatic evolution reviews silent when they finish with no changes (manual `/learn` reviews still reply).
- Desktop: allow macOS USDZ preview `sandbox-exec` to access its temporary work directory when `TMPDIR` is under `/Users` while keeping `/Users`, `/Volumes`, and `/Network` denied.

### Performance

- Bots: skip repeated synchronous Git verification and upstream sync calls on every routed event when behavior refs and templates are unchanged (#526).

### Tests

- Bots, Mesh & CLI: run bot behavior host tests in-process, eliminate timing-sensitive waits in bot, mesh, and CLI miniapp intercept tests, serve mesh methods in legacy scope checks, and adjust timeouts for git-heavy bot tests (#524).

## [0.92.1] - 2027-01-01

### Added

- Bots: a Behavior can choose several active Home sessions in one decision and dispatch each task on its own, so approval, cancellation and replies stay on that task. Completions are kept, so a Behavior can collect results and send follow-up work.
- Bots: a Bot DM shows a live line for every session that is still working. It prefers the current todo, then a short tool summary, and opens into those sessions with their duration and step.

### Changed

- Bots: the Automatic Self-Evolution switch is gone. Settled-session reviews stay on the evolution behavior. A review uses the host provider, drops a failed session that never produced a message, waits after a failed review, and folds later settled sessions into the review already running.

### Fixed

- Mesh: shared agent environments show in the sidebar. Calls through a forwarding desktop use the verified provider, direct links replace borrowed routes, and Mesh can fill the catalog without remote node upgrades (#517).
- Mesh: opening a session list no longer stalls desktop input. Mailbox ids are computed once, the sidebar pages before it loads session records, and project notices are coalesced (#519).
- Session handoff: mobile rows no longer show a successor badge. The divider keeps even space above and below, and the predecessor title loads with the transcript.
- Bots: pause and archive stay in order with the session events around them.

## [0.92.0] - 2027-01-01

### Added

- Bot Evolution: durable Bot Home (posts, attachments, task cards, nested work sessions, General reuse below 128k, mobile quotes, uploads and task launches), Behaviors, Actions, learning/evolution MCP tools, and updated Profile UI. Custom Behaviors must use `message_received`, `ctx.sessions.send({ event, target, contextIds })` and `ctx.home.post`; Home agents use `bot_home_post`.
- Widgets: `@native/ui/before-after` compares two images.
- File preview: support automatic read-only mode across local and remote reads, enforce read-only guards in code, Markdown, and diff editors, preserve unsaved drafts across permission transitions, and display a `Read Only` badge next to `LspStatusPill`.
- Cross-harness session handoff: add "Hand Off to" in desktop and mobile model pickers to move idle sessions to another harness while keeping collaborators, settling predecessors on the first successor reply, showing handed-off row badges, and rendering read-only predecessor history above a handoff divider with a direct session link; rename the fork quote action to "Mention in New Session". A handed-off session locks the predecessor composer until Unsettle.
- Chat: click a prompt-suggestion ghost to accept it.
- Codex: offer auto-resume for 5-hour usage limit errors, move Fast Mode into the model picker, enable persistent effort for bots, and align the mobile persistent effort slider with desktop.
- Git reviews page from chunked snapshots so large files stay responsive.
- Scoped sessions hydrate permission, sandbox and ACP catalogs.
- Sidebar: show a green corner dot for a project folder with a streaming or background turn (red still takes precedence when waiting on input or unread).
- Bots: mark Sandbox and Sandbox (GUI) choices as coming soon until SuperOne can issue its own tokens.

### Changed

- Git branch and dirty reads no longer wait on the login shell, and line counts wait until a popover opens.

### Fixed

- Devices: skip iOS Simulators when `simctl` is unavailable, so `device_list` and `device_request_control` still reach a connected Android phone or mirrored iPhone.
- Git: share untracked added-line counting across desktop, remote nodes, and mobile so diff stats match, route mobile linked-worktree status through the owning project with `cwd`, and match desktop clean-checkout summaries.
- Git reviews: keep history when a snapshot is reclaimed.
- Bots: build and start a sandbox bot container before announcing it (cleaning up on failure), open a bot panel with Bot Home when its home thread cannot start (returning to the parked session or main bot on delete), bind purged-bot session lookups positionally for `better-sqlite3`, and suppress pin errors for already-deleted remote nodes. Room search still returns hits when the Home log table has not been created.
- Automations: do not retry a failed one-time run.
- Session & collaboration: drop queued mailbox wakes for messages already acknowledged by a retrieve (including deferred remote acks). Session delete recovery follows the harness.
- Paste: a plain URL stays text.
- Mesh: show granted capabilities for mesh-only peers. Full Control includes Agent and does not grant provider administration. Authorized mesh desktops appear as remote environments.
- Chat: do not duplicate a pending message in a remote window. Bot Home turns skip the harness queue. The provider selector prefers the session harness.
- Environments: an unknown environment points at `environment_get_info`.
- Mini-apps: open without a lease when `acquireLease` throws `not_found` for an unsent draft session.
- Desktop: harden the main ESM shim and add a pinned desktop layout bridge.

## [0.91.2] - 2026-12-22

### Changed

- Claude: upgrade `@anthropic-ai/claude-agent-sdk` and the managed pin from `0.3.353` to `0.3.354` (Claude Code `2.1.354`). The runtime corrects structured output reported as success when a content filter stopped the reply, `query()` ending before a woken background subagent could report, and `forkSession` dropping skill instructions and the active `/goal` after compact.

### Fixed

- Mini-apps: attach a session lease when opening an app inside a session and when submitting or cancelling a tool intercept, so the runtime lease check accepts the desktop call.
- Mini-apps: load app icons from the registered `<appId>.<hash>` origin. API v2 rejects a bare app id.
- Mini-apps: regenerate SuperOne types in a packaged app from the bundled shared declarations. Packaged builds do not include `packages/shared/src`.

## [0.91.1] - 2026-12-21

### Added

- Mini-apps: run the Node backend in `@superone/runtime/miniapp` on the machine that owns the project (local desktop, a CLI node, or a paired remote desktop) and render controller views over RPC. `BREAKING CHANGE` (pre-1.0): Mini-App API v2 removes `context.host`, `context.agent`, `context.layout`, `context.composer`, `context.locale`, and `context.webview` from the Node backend, and removes `window.superone.node` from the frontend. Backend modules use `context.rpc.handle()`, `context.events.emit()` / `emitTo()`, and `context.clients`. UI views use `window.superone.backend.call()` / `on()` plus `window.superone.host`, `window.superone.agent`, `window.superone.layout`, and `window.superone.composer`, and set `apiVersion: 2` in `manifest.json`.

### Fixed

- Grok: treat an overloaded-model HTTP 429 as capacity, not a spent quota, so the footer does not stay on Retrying or offer a quota reset.
- Codex: stop passing the retired `model_supports_reasoning_summaries` startup override that kept Codex 0.179.0 from launching with a custom provider.
- Mini-apps: accept a dev-setup target whose path differs from the stored project path only by a symlink (`/var` vs `/private/var`).
- Git: treat a main checkout reached through a symlink alias as the main checkout, instead of a linked worktree with no branch.

## [0.91.0] - 2026-12-21

### Added

- Webhooks & Automations: add webhook triggers with relay routing, file-based handler and verifier deployment, request verification, script/secret/target editors, delivery history inspection, chat tool blocks linking back to trigger sources, Automation and Webhook apps in the sidebar drawer, bound-webhook views, session bindings, standalone CLI node hosting over mesh relay rooms, cross-device mesh dispatch, hourly schedules, manual triggers, and mobile webhook confirmation prompts.
- Widgets: enforce strict zero-network sandbox CSP by default with per-widget allow/revoke controls and template `allowedOrigins`, render streaming previews in a persistent sandboxed iframe with theme sync, `window.superone.state` persistence, and a mobile LRU iframe pool, and introduce `@native/ui/view` for declarative native layouts, KPIs, tables, charts, and interactive controls with persisted state.
- Providers, Antigravity & ACP: unify subscription account discovery and quota caching across settings, the sidebar, and model selection (keeping persisted summaries read-only until confirmed, detaching stale requests on credential changes, and isolating remote discovery failures); support custom providers using the native Gemini API, add manual model refresh and provider model sync, and configure the default Antigravity provider in ACP preferences.
- Codex: add Persistent reasoning effort across desktop, CLI, and mobile, and show sleep status (`SleepingIndicator`) with reconnect replay and suppressed stall warnings while sleeping.
- Sidebar: replace attention count badges with an icon corner dot.

### Changed

- Claude: upgrade `@anthropic-ai/claude-agent-sdk` and the managed pin from `0.3.341` to `0.3.353` (Claude Code `2.1.353`), passing `settingsDelivery: 'initialize'` across sessions, probes, and node runners.
- Codex: upgrade `@openai/codex` and the managed App Server runtime from `0.177.1` to `0.179.0`.
- Composer: show Claude Ultracode, Codex Ultra, and Codex Persistent outer borders as one-turn armed/running reminders on desktop and mobile while keeping the selected setting active after the first turn.

### Fixed

- Antigravity & Claude: reject incompatible credentials on `acp-antigravity`, clear provider bindings when selecting an Antigravity account, isolate custom provider usage and unify selector labels, pass custom provider env in `connectClaude`, map the `fable` model bucket, and map Antigravity `search_web` calls to `WebSearch`.
- Webhooks: share runtime storage, secret handling, relay token management, and dry-run execution across desktop and CLI nodes, keep generated remote secrets out of durable receipts, gate relay sync on `mesh_owner` auth, enforce directory containment and narrowed mesh grants, and deliver desktop session messages through `onAccepted` admission.
- Desktop: refresh file highlighting on theme and content changes, size the review header file path chip to available width with directory-first truncation, and scroll only the todo list when centering the active row.
- Mobile: translate the Add Project page, preserve quote display fields and align composer quote chips, improve comment note focus and code selection highlights, and skip session focus on childless long-press.

### Performance

- Settings: offload Storage inventory, sync-zone, and worktree sizing scans to worker lanes with cancellation, deduplicate harness traversal, and add short-lived TTL caching with single-flight deduplication.

## [0.90.0] - 2026-12-12

### Added

- AI Image Editor & Media: add an inline AI image editor with edit marks, prompt image references, and inline edit diffs in the chat input and bubble (passing edits by persisted file paths with Attach Guide off by default); offer resolution tiers up to 8K for Nano Banana models; surface Antigravity's image subagent as Nano Banana; add `Copy source` and image copy/drag to the SVG menu.
- Chat & Mentions: mention collaborators on another machine with `@agent` (including ACP harnesses), reference sessions from another machine with preserved host context, and list reachable mesh machines in a node session's `@env`.
- Node ACP & Settings: keep node ACP agents resident on the shared driver, edit a node's session defaults in Preferences, open node Agents, Hooks, and Plugins settings tabs, and push live session list row updates to mobile.
- Usage Meters & Statistics: add Cursor, OpenCode Go, and node Antigravity subscription meters across desktop and mobile, and record per-machine usage statistics on CLI nodes for Settings → Usage.
- Sidebar & Mobile: rebalance sidebar lists smoothly with row folds, drag environment headers to reorder environments across desktop and mobile, download or drag remote tree entries out to Finder (and move/mention them safely), show in-flight deleting states on desktop and mobile session rows, show a busy stopping state on mobile's Stop button until the turn ends, show a runtime handoff wait banner in place of the composer while Codex waits on a previous App Server, add the selection menu (`Copy`, `Add to Chat`, `Add Comment`), quote chips, and floating Post-it comment notes to mobile chat and file previews, and share remaining project focus pane space across mobile checkout lists.

### Changed

- Antigravity (ACP): pass `superone` and disk MCP servers through `session/new` (`BREAKING CHANGE`: Antigravity now requires `agy >= 1.5.26`; older CLIs are shown as incompatible).
- Claude: upgrade `@anthropic-ai/claude-agent-sdk` from `0.3.335` to `0.3.341` (Claude Code `2.1.341`). When auto mode's safety check is unavailable, for example behind an API gateway, desktop Claude sessions now ask you to approve the action instead of failing the turn; turn this off with Preferences → Ask When Auto Mode Cannot Check. Upstream `acceptEdits` no longer auto-approves `mv`.
- Codex: upgrade the desktop and managed App Server runtime to `0.177.1`. The Realtime voice is now your default Codex account's ChatGPT voice, shared with ChatGPT; a voice chosen earlier in SuperOne is not carried over.
- Sidebar: remove the project Session History menu item and inline history list in favor of global search.

### Fixed

- ACP & Antigravity: keep Antigravity turn chunks on a single assistant message, fix Antigravity OAuth URL capture and login waiting UI, show images saved by an Antigravity subagent after `SendMessage`, send the Grok permission baseline on create and load, and align node Antigravity launch, resume, tool updates, and permission rules with desktop.
- Chat, Bots & Media: keep draft attachment names unique, prevent leftover image edits from keeping Send enabled, keep full turn usage and model metadata on node messages, render remote SuperOne tool rows from collapsed headers, drop advisor calls ended without running, keep the preview format on live node questions and drop empty Other preview slots, read workflow run files from the session's host, stop opening sessions in projects that failed to open, and render/resend room quotes, comments, and contexts as chips.
- Desktop & CLI: show non-ASCII file names in review and file tree, harden remote tree drag-out/drops and avoid overwriting existing names, serve `files.search` and `git.worktreeInfo` on nodes, isolate node Claude defaults, hide unsupported node settings controls, test node credentials with the node's own key, wait for the previous Codex App Server before resuming and prevent handoff/reconnect stalls, and name device runtimes apart from their platform.
- Mobile & Remote Mesh: skip desktop-only features on unsupported hosts, keep the suggested-task ID on phone tool shells, normalize and scope pushed session list updates, page node session lists by listed rows, keep routed workspace feeds and cached projects intact across node reconnects and reachability pushes, preserve all routed events expanded from a single source envelope, and switch new-session harnesses with the picked device.

### Performance

- Mobile: open a project from cached lists and refresh in place.
- Runtime & Remote: skip scanning every stored transcript on each `session.remove` unless an expired blob exists, and drop redundant remote `artifact.delete` pre-delete round trips.

## [0.89.0] - 2026-12-08

### Added

- Automation: move automation creation and editing into an inline pane and composer with multi-slot daily schedules, per-run worktree targeting (`local`, `existing`, `create`), and node-local execution and approval gating.
- Device Mesh: archive meshes as switchable profiles (`Switch` / `Forget` on desktop and `superone mesh profiles|switch|forget` in CLI); let owners and admins move members across meshes, let admin phones join a mesh desktop into another mesh, promote members to admins, support Wi-Fi-first LAN/mDNS phone pairing and relay-optional local invites with `lan > tailscale ~ ssh > relay` route priority, route by fewest relay legs while preserving CLI node relay rooms, let members dial each other directly with member keys and signed grant chains, run cross-member terminal calls (decided like a local run, including in auto mode, approved on the session host under its permission mode and remembered rules, opened in the member's checkout of the project) and controller-desktop agent launches and session links for node sessions, deliver provider files to the session host, enforce device-level capability limits, split Add Device actions by device kind, and add Join Mesh for legacy SSH nodes.
- Phone: focus the sidebar on a device, project, or session (swipe right to go up a level), switch that project's checkout across paired environments, search sessions and files with touch-first global search that shows session tags and gives each result detail its own line, pick the target device in new-session creation, swipe for host/project actions, and scroll each device's projects independently in a shared-room list.
- Settings: always open on this machine, with a sidebar picker to configure a paired headless CLI node (AI Provider, Claude/Codex default provider, Skills, MCP).
- Collaboration: let agents pin an Antigravity child session to a managed account.
- CLI (Node): serve phone composer catalogs, `@` search, and attachment originals on a routed node.
- Global Search: match session tags in `Cmd+K` search.
- System One: route System One model calls through the AI SDK and allow picking the fast loop's decision model in Providers.
- Desktop (Windows & Tray): unify Windows with macOS's single-row floating card header via in-card caption controls, add system tray controls, allow choosing between minimize-to-tray and close confirmation dialogs, and default Windows terminals to PowerShell with polished tab titles and icons.
- Chat: give Claude Code's PowerShell tool a distinct square-terminal icon.
- Desktop: log 50–400 ms scroll-jank bursts to main.log when a scroll frame stays under the 500 ms stall threshold.

### Changed

- Device Mesh: remove Remote Control pairing conversion and legacy ID compatibility (`BREAKING CHANGE`: mesh join signatures and roster hashes no longer cover `legacy`; update all devices, leave older meshes, and rejoin by code).
- Chat: change the composer placeholder to "Make a wish".

### Fixed

- Files & Media: preview local files, remote file chips, `@native/files-previewer` cards, and inline chat media from any absolute path outside workspace roots (including agent git worktrees) while keeping built-in browser roots restricted; normalize Windows `file://` URI decoding in one shared helper (`fileUriToPath`); show images generated under a Codex subscription profile on first load, and resolve inline media galleries against a node session's project.
- Runtime & Chat: forward Codex Responses `namespace` MCP and subagent tools through remote node chat proxies; rank `@` mention popup sections and apps by match tier and top-row score across desktop and mobile; open a new assistant row when a harness continues a turn.
- Desktop (Windows & Linux): use web context menus in Windows liquid glass mode, tint native context-menu icons to match the theme on Windows and Linux, and fall back to recursive copies when Windows lacks symlink permissions during Chrome extension staging.
- Device Mesh: turn on `experimentalMeshEnabled` automatically when a CLI node joins a mesh, reject unreadable roster keys on mobile, preserve target desktop names and distinct mesh pairings across relay/LAN routes, authorize `harness.options` and `harness.projectResources` as session reads, hide harnesses a mesh peer cannot see, fail closed on unregistered scope keys and origin/provider grant checks, keep a node session's own launches local, refuse invalid cross-member actions or unreadable grant limits, offer Simulators & Devices when the desktop has Xcode or adb, list the desktop's actual offers in `environment_get_info`, name the member in the desktop's connection notice, ask a node session's host before handing it a desktop device, point remote sessions at the device's machine for adb/simctl, list other members by what they report rather than what they are granted, and name mapped inputs by their node path in replies.
- Mobile & CLI: offer a routed node's own harnesses on new sessions, keep settled node sessions out of the active list, separate a node's clone parent from the desktop's, browse/upload/read node project files properly, stop a node project's list from paging again after every refresh, limit a started session's workdir panel to the desktop's worktree actions, put expand chevrons at the end of their rows, and clear retired npm package dirs before remote node install.
- Swarm: keep earlier workspaces and workers when replaying a multi-phase plan that overwrites plan.json, and keep the replay cursor pinned while paused.
- Chat & Sessions: keep a late syntax highlight on a plain code block instead of clearing it on the next edit, exclude `issue-*` / `pr-*` ref tags from the 8-tag cap, name the phone or mesh member controlling a session instead of "Remote session active", upload files dropped into a remote session's composer to the node, show a node session's permission mode to its readers, stop already-sent messages from reappearing at the end of a reopened remote session, and name the machine a link peer runs on.
- ACP: make remote-node sessions match desktop for permission prompts, x.ai pause, failure, and goal subagents, usage, mode, and skills, MCP tool envelopes, and model names that would otherwise repeat; restart only the idle Antigravity agents of an account that signs in or out, so sessions stop using the previous login.
- Bots: reset empty bot hook arrays to shared constants to prevent render loops.

### Performance

- Desktop: tail-read bash output logs on demand and stop watching them in Bot DMs.
- Bots: virtualize the room log and trim bot transcript render work.
- Sidebar: open a new session on a remote checkout without waiting for a node round trip.

## [0.88.2] - 2026-12-05

### Added

- Global Search (`Cmd+K`): jump directly to matched messages across sessions, bot DMs, and rooms with transient row highlighting; index stripped Markdown text, rank hits in tiered order (exact phrase, all terms, partial terms) with SQLite FTS5 BM25 tie-breaking, and highlight all matched terms.

### Fixed

- ACP / Antigravity: skip forwarding Claude disk MCP configs to Antigravity sessions so MCP tools stay lazy while preserving bot servers (#343, #344), and return JSON-RPC `-32601` on unattached bridge `tools/list` calls to preserve cached tool schemas.

### Performance

- Chat: move Shiki code-block tokenization in Markdown rendering to a Web Worker with main-thread fallback, narrow scroll-frame turn-outline lookups to the target row, and track playing media from playback events instead of DOM scans.

## [0.88.1] - 2026-12-04

### Added

- Global Search (`Cmd+K`): add multi-select `-e`/`--env` and `-p`/`--project` filter flags with inline completion, consolidate environment and project selection into a keyboard-driven filter popover (`Selected`, `Environments`, `Projects`), show an empty-query CLI help guide, move the result count to the tab bar, and adapt footer shortcuts per panel mode.
- Sidebar: add a "Settle all idle sessions" action to project context menus (skipping pinned, running, active-child, and active-voice sessions); simplify environment section headers by removing redundant refresh and sort action icons.

### Fixed

- Desktop & Navigation: pass `targetSessionId` through `selectProject`/`focusProject` to avoid cross-project session flashes; decrypt credentials asynchronously with a bounded masked-secret cache, remove provider-scope ping-pong, and coalesce concurrent provider data loads to prevent main-thread stalls on remote-to-local switches; guard composer git location resolution by `environmentId`.

## [0.88.0] - 2026-12-04

### Added

- Global Search (`Cmd+K`): add unified command-palette global search across sessions and bot messages backed by a dedicated SQLite worker thread, and align `AddProjectDialog` and the sidebar search header with the palette.
- Bots & Rooms: isolate bot voice calls in dedicated sessions with an inline IM bubble, live captions, and a read-only transcript tab; support per-segment sticker reactions, actions, forwarding, standalone bot media, and `@native/ui/media-gallery` cards in Bot DMs; add dynamic tool hot-reload (`bot_tools_reload`), encrypted secret tools (`bot_request_secret`) with bot-home-scoped substitution, strict Claude MCP isolation with approval-gated checkout `.mcp.json`, and selection context menu / reply comments in `RoomView`.
- Collaboration: support linking and handing off to sessions on remote machines (`collaboration.linkExternalPeer`), and route `session_collab_start` peer chips to the target `environmentId`.
- Chat & Antigravity: render Antigravity orchestrator Planner <-> Executor transitions as compact expandable handoff blocks (with markdown preview across desktop and mobile while keeping executor activity in the main transcript), unify turn footer notices and redesign `ModelFallbackRow`, show `Submitting…` / `Sending…` pending states on decision cards while awaiting host acknowledgement, prefetch streamed remote reasoning before auto-expanding, add video frame capture and attachment metadata preview, pause video playback on context-menu open, and switch Antigravity quota probing to `agy usage --json` (requiring `agy >= 1.5.22`).
- Browser, Sidebar, Voice & Diagnostics: allow configuring embedded browser User-Agent globally and per profile (stripping the `Electron` token by default), render `issue-N` / `pr-N` sidebar tags as status-styled GitHub links on hover, upgrade Gemini Live voice to `gemini-4-live`, and log main/renderer UI stalls (500 ms threshold) to `main.log`.

### Fixed

- Codex: upgrade the desktop and managed App Server runtime to `0.173.0` and clear the active side-chat instructions after the first input.
- Cursor: upgrade `@cursor/sdk` to `1.5.3` and keep cloud steer as a follow-up so a server-queued run is never lost or sent twice.
- OpenCode & ACP: upgrade `@opencode/client` to `2.4.4`, legacy `@opencode-ai/sdk` to `1.19.6`, and `@agentclientprotocol/sdk` to `2.12.1`; fail stuck Antigravity subagents when parent transcript error signals appear.
- Security & Dependencies: require a per-process random API key on inbound local model proxy requests across desktop and CLI nodes, and upgrade `tar` to `8.1.2` and `zod` to `4.6.7`.
- Sessions & Environment: resume interrupted background tasks after upgrade restarts, publish `background` status for remote node sessions in the sidebar, and pause/settle environment connections across system sleep/resume.
- Desktop, Chat, Browser & Bots: keep `ActivityPanel` `dockApi` live across StrictMode and HMR, open composer file mention chips cleanly under ProseMirror selection, open Windows drive-path file links from chat, load local desktop app mention icons asynchronously on demand, display uncommitted diff stats in `WorkDirIndicator`, defer mod Web Audio setup until client creation, fail loudly when the Chrome extension is disconnected, keep embedded browser opens off Chrome extension tabs, complete Antigravity `Schedule` tool blocks once registered, hydrate scoped bot panel session metadata, preserve block ordering in `BotDmMessageRow`, and align `BotControlBanner` baseline alignment.

### Changed

- Upgrade `@anthropic-ai/claude-agent-sdk` from `0.3.330` to `0.3.335` (Claude Code `2.1.335`). Claude sessions now pass MCP server configuration over stdin instead of the command line, and record the permission mode the CLI actually applies. Upstream auto-compact now triggers near 400K tokens on most 1M-context models.
- Claude mods: adapt to Claude Code 2.1.335. Backdrops keep drawing (the CLI now answers them under `Theme` and refuses the old `Backdrop` ask). Mods can open a subagent's transcript from a button (`$.ui.view`), play sounds on remote-node, Linux and Windows sessions (`$.audio.play`), draw cells beside the composer (`BesidePrompt`) and label slash commands (`CommandRow`). Tool results a mod rewrote are marked "Rewritten".
- Upgrade the Bun toolchain pin (`packageManager` and EAS build image) to `1.4.5` and apply minor/patch dependency updates.

### Performance

- Desktop & Chat: lazy-load `@xterm/xterm` out of the renderer startup chunk, switch local mention search and directory listing to async cached I/O with reusable Fzf indexes and virtualized `MentionPopup` rows, batch git ref IPC lookups, keep the tail transcript row warm, persist measured block heights across unmounts, and cache compact turn analysis.

## [0.87.0] - 2026-12-02

### Added

- Bots: first-class persistent bots with homes, custom tools, dedicated work checkouts, host main-worktree editing, per-machine `MACHINE.md` directives, scheduled routines/heartbeats (starting routine sandboxes on launch), three-step new bot creation dialog, multi-bot groups with home panels, closable group tabs, turn limits, and structured `@all` / member-avatar mentions, work session takeover/handback and request approval, self-learning reviews, managed sandboxes, portable home export/import with selective install, archive-and-restore deletion, per-bot browser/app/device grants, bubble chat UI with multi-select forwarding and per-actor sticker reactions (`message_react`), and remote node / mobile workspace integration.
- Mesh: opt-in device mesh for cross-device capabilities with radial remote UI, admission controls, and per-member capability grants.
- Notifications & Relay: phone push notifications, webhook, text, and call delivery via `notify_user` with relay forwarding and deep-linking into pushed mobile sessions.
- Browser: opt-in multi-profile isolation and agent sharing, HTTP/2 loopback proxy tunneling for remote node dev servers, loopback certificate trust in node partitions, unified omnibox security/localhost indicator, HTTPS suggestions for tunneled dev servers, opening remote node localhost targets in the built-in browser, snapshot element refs, snapshot diffs, and actionability waits.
- Terminal: run `terminal_*` agent tools on remote nodes.
- Collaboration & MCP: `session_collab_detach` tool to release spawned child sessions, urgent mail delivery/abort for running peer turns, single `title` for collaboration launches, and harness permission gating for automation tools.
- Chat & Harness: unified GitHub issue/PR links and mention chips, message-fork handoff to a new session, in-flight queued steer indicators, advisor run subagent cards, `/dsh` session skill slash menu, and numeric tool badges with zoom shortcuts in the image editor.
- Session: Antigravity goal tracking and status indicators.
- Desktop & Mobile: seamless turn continuation across update restarts and node upgrades, paired-desktop version sync via `app.update`, multi-account Antigravity quota meters, peer attention badges on the workspace switcher, archive removed projects by default with asynchronous purging, share direct node pairing beyond the local lab, store activity panel side separately for bot and session modes, offer remote node checkouts' git remotes as checkout sources, and show/log platform reasons when mobile video playback fails.

### Changed

- Collaboration: remove saved agent profiles (`BREAKING CHANGE`).

### Fixed

- Remote nodes & CLI: faster recovery after sleep or network changes, tolerance for slow SSH handshakes and health probes, preserved host action results across reconnects, large-frame socket stability, scheduled node event log compaction, wrong-libc pruning on remote node install, deleted-worktree read-only handling, `systemPromptAppend` on node sessions, and stopping nodes/desktop from serving fallback or cached empty Claude model catalogs.
- Remote sessions: align remote harness defaults with desktop, adopt desktop top-ranked harness on mobile connect, enable built-in mention capabilities on headless nodes, preserve live child settings on wake, and link remote launch tasks to their parent.
- Claude, Codex & Chat: handle interrupts and prompt responses for self-woken turns on remote nodes, forward `skip_transcript` on shared mapper `task_started`, name node slash output after the sent command, show remote background bash headers and signals in remote transcript projection, send streaming oversized tool calls as running headers, preserve restored remote tool bodies and paged window tails across live updates, keep long remote replies and answered `AskUserQuestion` cards whole, anchor running tool timers on `startedAt`, preserve ACP model catalog in side chat and automation prompts, clear prewarmed provider sessions on unsent `cwd` switches, read and install `SKILL.md` with a UTF-8 BOM, send a single selector when toggling Codex skills, forward namespaced MCP and subagent tools through the Codex chat proxy, let bot tables and Mermaid diagrams use the full pane margins, and keep the scroll-to-bottom button above hovered transcript blocks.
- Providers, Relay & Sidebar: hide third-party providers on non-API-key harnesses, support default subscription account selection, spin session rows while remote sends are pending, suppress unseen state for bot-controlled sessions, disable renderer exception autocapture, stage relay files once per phone and conversation, and defer sidebar height rebalancing during toggle double-clicks.

### Performance

- Chat, Bots & Runtime: open remote chats on the visible screen first, skip redundant session state fetches on return, cache conditional remote file reads, share a single bots list between readers, deduplicate held transcript run manifests, reuse mesh stream grant decisions, and compress plain node WebSocket frames with `permessage-deflate`.

## [0.86.0] - 2026-11-27

### Added

- Swarm: Swarm Board activity panel with worker lifecycle, overview filtering, member detail view, and graph hive.
- Harness: Antigravity multi-account support, external CLI minimum version gating (`agy`, `grok`, `opencode`), update checks, and inline terminal upgrade composer.
- Antigravity: `run_workflow` UI tracking and `update_steps` todo UI with failed and skipped states.
- Memory: project-scoped browser, computer, and device interaction memories with entry-tool topic summaries.
- Desktop: browser downloads popover and enlarged toolbar icons.

### Fixed

- ACP / Antigravity: apply default model and effort to new Antigravity sessions, and disable the private quota API and `/usage` command.
- Codex: filter `mcpServerStatus/list` to the target server before enforcing payload size limits. (#221)
- Chat: cache the mention catalog to avoid grey flashes, watch `git HEAD` across local/worktree/remote checkouts, render sent reply comments as comment chips, and isolate `VirtualTranscriptContext` in fullscreen dialogs. (#220)

### Performance

- Settings: remove deleted worktrees from local state without rescanning.

## [0.85.0] - 2026-11-25

### Added

- Activity: Chrome-style tabbar with sticky active tabs, floating tear-off, and float/dock transitions.
- Desktop: live LSP status pill with shortcut hints and restart control in File Preview and Review, with full `@/*` alias resolution.
- Session: prefetch GitHub issue/PR details and mentioned session context at the outbound model boundary, and support mention-based session forking for harnesses without native fork.
- Collab: reuse existing worktrees in `session_collab_request` `attach` mode with unified worktree path display.
- MCP: add `newerThan` and `olderThan` date filters to `session_search`.
- DeepSeek (`dsh`): isolated client UI plugin runtime with scoped UI slots and plugin dock panels.

### Changed

- Review: switch auto diff layout to split view at 80 columns per side.

### Fixed

- Desktop: stabilize docked chat width and overlay bounds during sidebar toggles, align 36px panel headers and shell layout controls with macOS traffic lights, preserve local harness order on remote nodes, and collapse overflowing composer mode chips to icons.
- Review: keep the diff line-number gutter opaque while scrolling.
- Chat: hide redundant prefix headers on single-question cards and render collaboration request summaries as scrollable text.
- ACP: send SuperOne `clientInfo` and forward `additionalDirectories` on Antigravity session resume.
- Usage: refresh stale Claude subscription tiers from `/api/oauth/profile`. (#219)

### Performance

- Chat & Preview: parse large markdown documents off-thread with progressive hydration, linear block splitting, and virtualized rendering.

## [0.84.1] - 2026-11-23

### Added

- Browser: refine Browser settings and enable CDP and WebMCP by default.

### Fixed

- Browser: isolate the Chrome bridge home directory and add Windows support.
- Media: handle Windows drive paths in media server URLs so generated media previews load properly.
- Sidebar: dismiss the focus-bar back menu after a pointer click.

## [0.84.0] - 2026-11-23

### Added

- Review tab in the activity panel with virtualized diffs, LSP diagnostics/hover, and sticky comments.
- Pluggable LSP support and Editor settings, with `Alt`-held hover tooltips.
- Click-and-drag on code editor line numbers to select line ranges.
- Attention count badges on collapsed environments, keeping unseen root sessions visible when projects are collapsed.
- `pi-ai` provider integration for `dsh` and a model change separator in the chat transcript when switching models.

### Fixed

- Untracked directories expand in the sidebar changed-files tree.
- Steered ACP wakeup events retarget cleanly, completed async subagent tools show as done in full view, and `GENERIC` tool errors no longer falsely mark ACP subagents as failed.
- Antigravity background wakeups, bash terminal status updates, and prewarm effort synchronization behave reliably.

### Changed

- Remove the experimental badge from non-`dsh` harnesses in Settings.
- Upgrade `@anthropic-ai/claude-agent-sdk` from `0.3.321` to `0.3.330` (Claude Code `2.1.330`), `@openai/codex` from `0.169.0` to `0.171.0`, and `@opencode/client` to `2.3.2`.

### Performance

- Code editor minimap persists across tab switches and defers heavy initialization past tab transitions.

## [0.83.0] - 2026-11-19

### Added

- Check out or sync branches in the location popover from another environment's checkout, a git remote, or a GitHub pull request, carrying uncommitted work if chosen and relaying incremental git bundles between hosts.
- Generated images, video, and audio in a thread appear in a collapsible media gallery with a sidebar on wide panes, a carousel on narrow panes, and a vertical volume control.
- Repositories with `.superone/worktree.json` narrow new worktrees via sparse-checkout and link shared ignored paths from the main checkout. Settings → Storage lists `~/.worktrees` and removes unused worktrees while keeping branches and commits in the repository.
- Dragging the chat pane past its minimum width pops it into Float Chat.
- Mobile file preview actions show a centered HUD card for save confirmations and dismissible errors.

### Changed

- Queued Enter sends dispatch after 100ms while a second Enter within 400ms steers the active turn.
- Soften in-chat `AskUserQuestion` result styling.
- Deleted-session sync files count toward Storage → Optimize and are removed by the one-click cleanup. Handoff or redelivery errors appear in Session Files only when there are some.
- Sidebar icons that already name their action no longer show a hover tooltip.

### Fixed

- Android QR scanning uses an OpenCV WeChat QRCode detector over CameraX with tap-to-focus, zoom, torch, and gallery fallback, and mobile photo saves stage sanitized ASCII filenames.
- Antigravity wakeups track background tasks and swarm workers without stalling, release session holds when tasks or subagents stop (#214, #215), prevent away auto-recap lease leaks, and keep cached model catalogs on transient startup failures. The selected effort stays across prewarm and the live turn. A wakeup does not replay twice while its stream is already live, and the turn unlocks when that wakeup omits `user_message_chunk`.
- Claude mod themes tint panels, borders, and the bottom terminal consistently across light and dark schemes.
- Codex remote replies split at the steer boundary, and remote turns apply the selected speed tier.
- Remote sessions preserve scheduled sends across reconnects (#206), retain first-send drafts and attachments on failure (#212), retry collaboration spawns without orphaning worktrees (#205), resolve remote changed files via `git.status` RPC, and restore large tool bodies from cache or chunks.
- Transposed table scroll fade aligns with the sticky column, sidebar level menu steps back from parent-session focus to its project, ask-user answers keep tabs across tool aliases, and suggested task launch choices persist across remounts.
- A remote host whose socket is down shows as offline instead of a raw connection error. Multi-host sidebar lists resize before paint, so opening or closing Pinned, Drafts, or Offline does not lag or bounce.

### Performance

- Remote chats paint the visible transcript window before fetching expanded tool details and reuse cached fragments across reopen.

## [0.82.0] - 2026-11-16

### Added

- Control the user's Chrome, and each other connected Chromium browser, through that build's unpacked extension. A mention drives only the browser that has connected. One that has not connected stays on Computer Use when that is on. Settings walks through loading the folder. Stable copies it to `~/.superone/chrome-extension` and stays unpacked until a Chrome Web Store listing exists.
- Cursor local sessions compact with `/compact`, steer a queued message into the running turn, and accept extra workspace folders. Cloud Cursor sessions still compact on their own and do not take extra folders. A Computer Use call shows as Computer.
- Codex suggests the next prompt from the thread.
- Float Chat opens as the collapsed bubble. A click still expands it. An agent that asks for floating chat stays expanded.
- Step back from a focused folder through the level menu. Hover cards list the work still running and the tabs that session opened.
- Doubao and Gemini calls work on remote sessions.
- Claude mods support themes, backdrops, a placed composer, and inline command output. A theme stays inside that session's panes and follows the window appearance.
- Background a running Claude task.
- Settings lists what SuperOne keeps on this computer and can reclaim caches, leftover chat snapshots, unused harness copies, and compact the node event log. (#194)
- Add a project by cloning a repository, or pick an existing local folder with the system picker.
- A dev desktop deploys its checkout to its own remote node (`~/.superone/dev`, port 7792) instead of the alpha node. (#195)
- Markdown videos have a file context menu (copy path, Save As, Add to Chat, reveal in folder), file drag-out, and whole-block reply selection that quotes the video's markdown instead of the player controls.
- Each stretch between compactions keeps its own Detail toggle, indicator, and tool statistics instead of sharing one collapse across the whole turn. (#202)

### Changed

- The Cursor SDK pin is 1.3.1.
- Codex runtime 0.169.0.
- Queued messages have one Steer action. Cursor delivers queued text into the running local turn, on the desktop and on the phone.
- The app drawer no longer repeats a Mini Apps heading under Apps.
- Remote node install goes through the host's npm. The tarball upload path is gone. An existing `<root>/current` install is still found and upgraded. (#195)
- A collapsed project keeps the sessions that are waiting on you. A running turn stays inside until you open the project or it needs a person.
- Scroll-edge fades are a mask. A folder expands after a 100ms hover and opens within 400ms.

### Removed

- Cursor local agents no longer have a `superone_session_info` tool. Session id and project directory stay with the bound SuperOne MCP and the Cursor workspace.

### Fixed

- A lone Android QR code still commits when the next camera frame is slow. Barcode analysis is capped at 1080p. That cap ships in the new Android binary.
- A Cursor compact that starts on its own during another turn no longer removes that turn's reply or a queued `/compact`. A remote Cursor session does not offer `/compact` or extra folders, and `/compact` is not sent to the model as text.
- Cursor's slash menu lists skills from project and user `.cursor/skills` and `.agents/skills`, including skill folders that are symlinks. User-level names are listed before project names.
- Antigravity follows a background task through its tool calls and later waves. Effort levels follow the model, including xhigh where that model has it, and a model with no effort control hides the choice.
- MCP tool calls accept a JSON string for an object or array argument. (#199)
- Reply-comment chips stay on remote user messages.
- The packaged app starts when the electron-vite `__dirname` shim is stripped out of the main chunk.
- The sidebar shows a spinner while a session settles.
- The settings model list and effort follow the default provider.
- Task stop stays hidden when that harness cannot stop a task. A compaction failure stays on one line.
- A remote subagent opens in the full view. (#197)
- A Grok background shell (`block_until_ms: 0`) or subagent stays in the activity row after the parent turn ends.
- Consuming a priority-next steer during a live Claude reply (on desktop and remote nodes) closes the current assistant bubble before the steer user row and streams the continuation into a new bubble.
- A remote session replaces its feed after the node reconnects, so a dropped stream no longer blocks open and send.
- The new-session harness list uses the saved order on the first paint, and stays on the loading row until that order is known.

### Performance

- Streaming deltas update only the changed block and memoized segment chunk so live-turn rendering cost no longer grows with the number of tool calls. (#201)

## [0.81.0] - 2026-11-13

### Added

- Preview, diff, and editing share one code editor. The gutter marks added, modified, and deleted lines. Hover a hunk to inspect it, revert it, or add it to chat. Edits autosave. Settings adds Vim mode and relative line numbers (`:set rnu`). Vim mode keeps a Chinese IME from taking its shortcuts.
- Comment on a selection or a diff hunk. The comment uses the same composer chips as a transcript comment. The pin sits on the first quoted line, and the highlight scrolls with the text.
- Focus a folder to switch to a sibling, step back to its parent, and list only the git changes under it. Search stays inside that folder.

### Changed

- Queued messages have one Steer action, on the desktop and on the phone. Claude delivers the message at the next step and leaves the running tool in place. Codex steers the active turn. Antigravity sends a concurrent prompt and does not cancel the turn. Grok injects the message and leaves the turn running. OpenCode V2 waits for the next safe point. OpenCode V1 keeps the message queued. While a steerable turn is streaming, the first Enter on the desktop holds the send for 400ms. A second Enter in that window steers it now, including Codex.

### Fixed

- A remote child uses the target harness permission mode and the Claude sandbox when the spawn leaves them unset. An explicit choice still wins. (#190)
- Antigravity applies a switch among standard, auto, and bypass by restarting the process and resuming the session. The restart waits while a turn or a background task is still running.
- An Antigravity scheduled wakeup settles when the agent cancels the timer without a system message. A permission request that arrives after the wakeup still streams, and the next prompt does not replay wakeup text that already rendered.
- Alpha and stable keep separate Antigravity MCP entries, so the two desktop apps do not overwrite each other's config. SuperOne tool rows on the desktop and on the phone still use the product cards when that server is named `superone-alpha`.

### Performance

- Syntax highlighting follows the lines on screen, so a large file stays responsive.

## [0.80.0] - 2026-11-12

### Added

- MCP Apps speak ext-apps 2.1. An app can register tools the model calls, and each call waits for consent. The desktop app drawer and Apps panel list global apps and apps for the open thread. A global app opens with no session and no project; the first message starts one. Chat, including the phone, asks before an app tool runs, and downloads from an app stay on the safety list.
- A harness whose external CLI is missing shows a command that installs it.
- Remote nodes rewind Claude, Grok, and Codex with the same modes as the desktop. Antigravity has no rewind, so that control stays hidden.
- Antigravity `manage_subagents` has its own card for listing agents, listing peers, and stopping one or all of them. The card shows the role, a short conversation id, and the state.
- Antigravity schedule, define-subagent, and MCP resource calls have their own cards. Its task and subagent calls use the cards those actions already have.
- Antigravity shows when a compaction starts and when it ends.
- Claude and Codex model lists can be refreshed. Ordinary opens still read the 24-hour cache, and a refresh leaves the current list up until the new one arrives. Collaboration, suggested tasks, settings, and the remaining chat pickers use the same action. A phone paired with the desktop host still reads the saved catalog.
- Word, Excel, and PowerPoint open read-only in the activity panel and in chat. Legacy Word, Excel, and PowerPoint files stay on the binary path. The phone keeps a file chip. Excel cells stay read-only, and columns and rows can still be resized. A workbook opens on the first sheet. PowerPoint uses its own thumbnail rail.

### Changed

- Grok and Antigravity are separate harnesses. An old `acp` session still opens, and a new session is stored as one or the other. Custom experimental ACP commands are not launched. Each agent keeps its own mark and usage gauge. `/recap` runs only for a known Grok agent. The harness chosen for a new session stays put when the project changes.

### Fixed

- Antigravity uses the config already on the machine. SuperOne tools it calls immediately, including through the MCP bridge, still reach the host.
- Long session titles ellipsize in the sidebar, and the hover card opens beside the visible row.
- The usage hub matches a node's default Codex login, so that account's email stays on the one OpenAI card.
- A ready Antigravity install shows in the remote harness picker on its own.
- A reply stays on screen when streaming ends. A short transcript keeps its place while scrolling up through a turn that is still streaming. (#184)
- Claude bash rows on a remote node keep their file diffs. (#183)
- A suggested task offers only harnesses the host can start. On a remote session, harnesses the node does not advertise stay hidden.
- Claude's context ring uses the session's reported window when the catalog misses that model. (#182)
- A draft that was already sent is consumed on every host. Paste-only content restores from the saved document. (#188)
- Antigravity streams a background command and wakes the turn when it, or a scheduled task, finishes.
- Typing before the first send keeps a listed harness model. An empty preference still follows the agent.
- A multi-host device takes its height from the rows on screen. Leftover pane height goes to the lists that still need it, up to the 256px cap.

## [0.79.0] - 2026-11-11

### Added

- Doubao realtime voice or Gemini 3.8 Live. Official Codex sessions keep Codex Realtime. Other sessions that can send a turn use Gemini when that speech key is saved and Gemini is selected, or Doubao when Doubao is selected. The voice shell sends the conversation to the backend agent and returns immediately. Doubao reads each reply as it arrives. Gemini speaks the backend result after the current utterance. Doubao speakers: VV, Xiaohe, Yunzhou, Xiaotian, Tim, Dacey, and Stokie.
- Read aloud, speech synthesis, and transcription. Read-aloud uses the enabled speech model and keeps the clip until the session is settled. ElevenLabs accepts a pasted voice id and plays that voice's preview. A provider with one key shows its name without the key label.
- Images a generation tool saves to disk show in the chat gallery, including images from an image-generator subagent. Activity-panel and in-chat previews share the image menu, including Save As. A local picture can start a system file drag. A remote picture that only has inlined bytes has neither menu nor drag.
- Antigravity manage_task has its own card for listing background tasks, checking status, stopping a task, and sending input.
- Each ACP agent keeps its own default model, effort, and permission mode. A session that has not chosen yet uses that agent's default.
- Antigravity keeps a turn open while a subagent is still running after the prompt ends, and answers elicitation through the question card.
- Offline hosts share one folded group. Project focus and the unfocused multi-host list give leftover pane height to long session lists. The 256px cap stays when every open environment already overflows it.
- Sidebar groups ease open and closed over 120ms. Heavy lists unmount after the close. Drafts keep their height animation.
- After a successful idle Grok turn, the composer shows one prompt suggestion. A slash prompt does not request one. An empty or silence result is not shown, and an earlier follow-up list is left in place.
- A disabled @git or @gh mention row has Check Again. It drops the cached probe and asks again, so signing in to gh turns the row and the composer grammar back on without quitting.

### Changed

- Claude Agent SDK 0.3.321 (Claude Code 2.1.321).
- Antigravity uses the agy CLI installed on the machine. Enable, readiness, and login resolve it on PATH or the known bin directories, and a saved agy_acp_server command moves onto that CLI.
- Settling a parent still settles idle spawn children. The host refuses while any direct child has an open turn. The settle control hides when this window already knows a child is running. Unsettle stays. An agent settles a child only when asked.
- Next 16.4.5 and KaTeX 0.18.5 include the current advisories. The MCP SDK stays on 1.32.2.

### Fixed

- Claude's subagent tool guard fails closed when its hook throws or returns invalid output. A runtime that cannot honor that guard still asks for an update.
- Streaming reasoning no longer fades in. Markdown still fades each new commit.
- Antigravity usage reads the active Cloud Code quota endpoint, and one endpoint's numbers no longer replace the other's.
- An Antigravity turn counts context tokens as that turn's increment.
- Antigravity stays on automatic review when accept-edits reports the current mode.
- Message actions sit above the compact turn rail, so table and diagram toolbars and copy on a user message stay on the markdown edge.
- Pending sends, MCP startup, and harness retries share one footer. A local send does not show the remote sending label.
- An API retry replaces the message footer instead of sitting beside the duration and token counts.
- The message footer stays one text line. The hover time and fork do not shift the transcript.
- A queued message that joins a live reply clears the sending state. Steering that continues the current reply does not show a second pending reply. (#174)
- Mentions resolve files, apps, and catalogs on the session's own host. A remote pane does not grant an app on the machine in front. (#172)
- Session permission buttons stay on one row until the pane is 56rem. Decline rejects once and the turn continues. Cancel returns cancelled and stops.
- Hover cards stay 4px to the right of the row and only slide vertically, so an offline host at the bottom of the window is not clipped.
- A virtual transcript block keeps its height when the activity panel is fullscreen.
- Collaboration wakes drain when a turn settles, and an orphaned ACP interaction is cleared. (#180)
- Settings keeps the provider, credential, and binding lists when a local read returns nothing.
- A markdown shell fence runs in a login interactive shell in the chat session's workspace, so startup files apply. The tab stays open and prints the exit code.

## [0.78.1] - 2026-11-07

### Added

- Each environment's project list uses the session-list height cap. A wheel already at the edge continues into the parent list, so one host's projects do not push the others off screen. (#154)
- Project focus actions name the environment they apply to. Search results stay under that host, and an automation runs on the host that owns the project. (#150)

### Changed

- DeepSeek harness is 0.2.2-rc.1. Presets, native and PTC tool execution, and background subagents follow that runtime. A resumed session keeps its model choice, and a session saved by 0.1.7-rc.1 still opens. Embedded plugins must target the 0.2.2 family. The embedded runtime and the external Windows PTC Node require Node 24.9 or newer; the Electron runtime bundled with the desktop app already does. (#144)

### Fixed

- Pinned and draft headings use the same gap under the app drawer as an environment heading. That gap is absent when the draft section is empty. (#166)
- Images stay with their message when a long transcript is split across windows. Preview and download of an image on a remote node use the same readable file, including a file outside the sync zone. (#162)
- A collaboration task started on a node keeps a link back to the session it came from. (#160)
- Stopping a remote turn waits until that cancellation finishes. Repeating the stop does not cancel a later turn, and an error from the stop stays on screen. (#157)
- Starting a remote session no longer lists a second empty chat next to the draft. (#155)
- An image annotation can extend past the picture. The exported padding uses the preview background. Add to Chat stays compact, and the toolbar stays on one row. (#152)
- A follow-up sent while a remote turn is still running stays in the queue, including after the desktop reconnects and when the turn has just finished. (#148)
- Suggested harnesses follow the host selected before a project is open. A legacy acp advertisement is treated as Grok, so a remote node offers Antigravity only when that harness is installed.
- Switching composers overlays the handoff instead of resizing the transcript. A deliberate jump to the tail still happens when the overlay shrinks, and the scroll controls stay above the active composer. (#168)
- A New Session click in the sidebar opens that environment and project. A local checkout stays on this machine. An open new-session page switches to the clicked checkout; a conversation that has already started gets a new session there.
- Restoring focus no longer scrolls the chat history. The gap above the composer stays clear, and question and permission cards cover that gap so the transcript does not show through the composer.
- Multi-question prompts number their tabs on desktop and on the phone, so a long question title cannot push later questions out of view. The full title stays as the tab tooltip and accessible name, and an answered question still shows a check. (#170)

## [0.78.0] - 2026-11-06

### Added

- Codex 0.167.0 supports native command and file approvals on desktop and remote nodes. Managed checkpoints require a fresh one-time approval even when other commands use automatic review. A provider's approval lifetime is kept: a turn-scoped prompt clears when that turn is interrupted, and a prompt the node owns stays until it is answered.
- Claude Code system notices and storage warnings stay in the chat history on desktop and phone, including warnings received after a reply finishes. Startup failures explain invalid configuration, unavailable required sandboxes, and initialization errors.
- Markdown shell fences (bash, sh, shell, and zsh) run in the login shell in a new terminal tab. The script runs in a child of that shell, so exiting the script leaves the tab open.
- Fullscreen image preview can annotate a picture: pen, rectangle, ellipse, line, arrow, text, step marker, redact or mosaic, and recognize text. Shapes and text rotate from a handle. Dragging an edge reflows text without changing the font, and dragging a corner scales it. Arrow heads stay a fixed size for the stroke. Text editing starts at the caret, Enter inserts a line, and Esc leaves text or mosaic mode before closing the editor. The result can be saved or added to the chat.
- Sidebar focus groups a repository and its collaboration family across hosts. Project focus follows the normalized origin, and session focus follows the parent identity, so switching environments does not hide related work. Finished work stays in one environment-grouped section, and the focused parent can be opened. When only one environment is visible, the rows show directly. Two or more still group, and an offline host still counts. (#136)
- The worktree picker keeps base-branch choices collapsed and can search branches. The current branch starts selected. A new branch name stays when a base is chosen, and the selected worktree stays while browsing bases. The base-branch row uses one divider and does not draw a focus ring.

### Changed

- Codex runtime 0.167.0.
- Claude Agent SDK 0.3.318.

### Fixed

- Codex clears approvals and forms when their provider request ends, including child-thread and remote-node requests, and ignores late replies. Recorded reasoning and image-generation times survive history reload.
- Claude sessions use Agent SDK 0.3.318 and its matching runtime. MCP OAuth credential lookup matches the runtime when no custom headers are configured. Shutdown preserves storage warnings without marking a finished reply unread. Startup errors retain their recovery instructions, and retry starts a fresh process after it exits.
- Linux Claude sessions select the bundled binary for the host's libc, so installing both glibc and musl packages no longer causes startup to fail. Explicit and managed binary paths keep their existing priority.
- A queued Grok message steers the live turn with interject. Grok no longer offers a separate steer-soon action. Antigravity still cancels the live turn on steer now. Reasoning effort copied from the agent's model notification does not pull a queued Grok send off that path or restart the process.
- A running remote child stays reachable under a collapsed parent. The sidebar keeps its title and spawn parent when the activity has no transcript.
- The Antigravity mark fits inside its icon box.
- The sidebar leaves 8px between the app drawer and the environment list.
- A Claude verification_required response is no longer shown as an expired sign-in.
- Remote file edits keep their diffs and line counts. A trailing newline no longer adds a blank line or an empty diff row. (#122)
- A node discovers Grok models from session creation and from xAI notifications, and applies an explicit model selection. (#100)
- Claude sessions on a node can queue a message and steer it. (#101)
- An interrupted harness turn keeps its conversation, so the next send resumes it instead of starting blank. (#116)
- Remote usage lists load every subscription. Account details, refresh, and retry stay on the selected node. (#124)
- A remote first send stays visible while the host prepares the session. (#126)
- Remote bash rows keep the summary before expansion, including while details load or fail. (#130)
- The remote worktree picker loads change statistics. (#129)
- Remote suggested-task detail shows the original prompt. (#134)

## [0.77.0] - 2026-11-06

### Added

- Antigravity is its own ACP harness on desktop and on the phone. Enabling it downloads that runtime, and the account is separate from Grok. The phone shows its icon, uses that agent's permission modes, models, and slash commands, and groups usage by model family. Each session keeps the model of the agent it started with. Steer Now cancels the live turn and sends the queued message; Steer Soon injects it at the next safe point. A finished tool row shows that step's MCP result, including output that was spilled to a file, and widget arguments are kept. A file write stays on the approved card and keeps its diff. The usage footer counts newly uploaded input. An empty reasoning block is not shown. A queued message leaves the queue when the turn starts. Switching between Grok and Antigravity on an empty draft clears the previous agent's context.
- The sidebar usage gauge is a multi-account subscription hub showing billing cycles, reset dates, and quota status across connected providers.
- The Grok usage meter shows the login email.
- Streamed markdown and reasoning fade each new commit in over 120ms. Code fences and finished history stay instant, and reduced motion disables the fade.
- One desktop process per userData profile, so a second Windows shortcut does not claim the same remote session. A named instance and a side-by-side alpha still start.
- A markdown table can be transposed so each record reads down one column. Header marks stay on the cells that had them, and the original first column stays body text. Original Layout restores the table.
- Chat and the phone can preview temporary files on a remote node, including files outside a registered project. Reads are scoped and transferred in chunks. A missing file is reported as missing. Both the desktop and the node need this version.

### Fixed

- Codex tasks on remote nodes keep running past five minutes, including long tool calls and automatic context compaction, without false timeout or compression failures.
- A Codex question on a remote node can be answered or dismissed. The reply is stored after the node accepts it, and it survives a retry or a restart.
- Deferred reasoning collapses when thinking finishes. Opening it by hand after that still stays open.
- A CLI-only install can load session archive handlers.
- Antigravity and ACP AskUserQuestion interactions render as interactive question cards in the chat transcript.
- A running Grok background bash task remains visible in the status bar and holds the session active until finished.
- The appearance popover matches the usage panel's width and aligns to the sidebar's left edge.
- The worktree popover stays above the chip and springs to the destination height, including the carry-local-changes row.
- A remote Codex voice call is placed by the node that owns the session.
- Session rename, tag, and cleanup run on the owning node. A delete still waits on the confirm card, and a reconnect restores that card.
- A phone learns when its session control is revoked, and the next send asks for control again.
- A collapsed widget stays folded when the transcript unloads it.
- A remote draft stays hidden once the node assigns the session id.
- Adding a project grants Grok folder trust without a dialog. Project rules, MCP, hooks, and skills still load.
- Switching to an ACP harness clears an effort level that harness does not offer.
- A suggested task on a remote node opens its linked checkout under the owning project. An unknown worktree path is not registered as its own sidebar project.
- An unnamed remote session keeps the title taken from its first message. A title set explicitly stays.
- A remote suggested task keeps the model, effort, and settled state it was launched with.
- Review branches and commits are read from the repository on the session's host.
- Git status for a remote worktree is read on the node that owns it.
- A sent remote draft stays deleted after refresh.
- A remote node's capabilities and sync roots stay until it disconnects.
- A remote collaboration wake stays out of the chat. It is not shown as a message the user sent, and a retry does not deliver it twice.

## [0.76.0] - 2026-11-03

### Added

- Codex models that advertise another speed besides Fast offer Speed: Standard plus each catalog tier, including Ultrafast. The choice is stored as the session service tier. Ultrafast's trigger is two overlapping bolts; Fast stays one bolt.
- With remote nodes on, the sidebar lists projects for each environment. A second machine groups them by repository. A remote shows its link: LAN, relay, SSH, or Tailscale. Offline sections stay collapsed, and row actions appear on hover. The project card shows the primary folder and home-relative paths that open. A session stores a read receipt: empty means unread, and a message id means seen through that completion. The device name floats above the list. An environment card names the machine, its OS, chip, and memory; a connected host adds free memory and one CPU sample. The chip and installed memory stay after disconnect.
- Finished sessions settle into a project group. The first launch keeps the ten newest non-child sessions in each project and settles the rest. Settling stops that session's harness and, for a parent, its direct children. Collaboration children and scheduled-send shells stay hidden. Opening a settled session leaves it in that group. Pinned and draft sections fold, and the count shows how many rows are hidden. Folded settled rows stay unmounted until the group opens.
- Double-click an environment, project, or session to give it the sidebar pane. Pinned sessions and drafts for that environment or project stay under the focus bar and start folded.
- Project session lists page and virtualize. Root sessions stay paged, children load when their parent expands, and a wheel already at the edge continues into the parent scroller. Settled sessions cannot be pinned; the pin slot offers unsettle, and settling does not clear the stored pin. The project hover count includes settled sessions and children.
- Scroll areas fade their clipped edges. Settled sessions, history, the file tree, the project menu, tab strips, and markdown tables share that treatment.
- Session ages use the interface language, including the age beside a session mention. A session active less than a minute ago has no age.
- A message can name a machine with @env or that machine's name, without moving the current session. The agent omits environmentId on this machine and passes it for any other. Paired phones are not targets.
- An appearance setting auto-expands reasoning while it streams. It is on by default. A manual collapse still wins, and the block closes again when it finishes.
- Opening an MCP URL elicitation answers the request, on this machine and on a remote node. Files the server returns as resource links render under the tool row. A withdrawn question leaves.
- A remote node serves live Codex and Claude model catalogs, and the same transcript delivery as the desktop: highlight, thumbnails, workflow rows, and child tool transcripts. A session starts only on a harness that node has enabled and ready, and a change on the node updates a desktop that is already connected. Claude usage, models, and effort come from that node. An empty draft keeps the harness already picked. Claude is offered only after that node has been enabled once.
- A node upgrade plays on that environment's icon. Success and failure still toast. A node without SSH still warns with the npm command.
- A new session follows the sidebar focus. A focused project opens that project and records its environment. An environment alone keeps the current project when it already runs there, and otherwise switches to that host.
- The phone app is built with Expo SDK 58, so it launches on iOS 27.
- iPhone Duo stands closed, as a tent (hinge on top, from 31°), as a laptop (81–120°, one half flat), or open (61–80° and 121–180°). A fold through 30° stays shut. Dragging scrubs the clip and holds the pose until the drag ends, then turns once, by the smallest angle, to that form. A click moves at 180° per second. Letting go off a stop in a tent or a laptop only bends the body. Sweeping the hinge again turns a simulator SpringBoard left facing the wrong way; a closed reading taken at boot is not that sweep. The 3D body turns and settles before the guest picture updates, and its finish can be chosen when the model offers more than one.
- A landscape iPhone Duo keeps a sidebar: 280pt when the book is open, one leaf when the hinge is only partly open. Portrait stays a drawer. The portrait lock drops as soon as the hinge leaves closed.
- On the phone, finished sessions sit in a folded Settled group. Settling from the row leaves the chat open, and capped lists page as they scroll.
- Phone pinned sessions and drafts fold from their headings and keep their rows mounted. A draft that arrives on a resident sidebar flies in from the right. Opening one stays out of the list until the composer claims it.
- On the phone, a draft that wraps while the keyboard is down stacks Send under Stop, so the text keeps the column. One line stays beside Stop. The keyboard-up row is unchanged.

### Changed

- Codex runtime 0.165.0.
- Claude Agent SDK 0.3.310.
- Electron 44.9.3. Electron 44.9.1 blocks the compromised eMudhra intermediates (CVE-2026-115570); 44.9.3 adds the later Chromium fixes. The bundled Node is 24.22.0.
- The phone runtime is React Native 0.88 and React 19.3. New Architecture is required, and the splash screen comes from the expo-splash-screen plugin.
- Android phone builds include arm64-v8a and armeabi-v7a only.

### Fixed

- Computer Use's picture-in-picture paints the JPEG frames.
- Markdown toolbars sit clear of the scroll rail.
- A started location popover hides rows that no longer apply, and a refresh keeps the branch list already on screen. A pending worktree chip names only the branch. A removed worktree is named in the banner, not again beside the title. Worktree and git-status labels are translated.
- Session hover cards close when the list scrolls and stay open while the transcript scrolls. The row keeps its fill until the card closes. Drafts and pinned rows keep their place when remote nodes are off.
- With remote nodes on, a new session keeps its own checkout, and git init runs on the environment that owns the folder.
- Two screenshots or recordings taken in the same millisecond no longer share a filename.
- Desktop usage, probes, and other short external HTTP follow the macOS system proxy. Streaming chat, relay uploads, and loopback calls stay on Node fetch, and the CLI keeps Bun's proxy environment.
- Draft and pinned sidebar titles use the same size as the other session titles.
- A detached worktree's hover card shows the short commit, the same label as the workdir chip.
- The branch stays visible when the workdir chip is tight, and a session switch does not paint "Local Checkout" before the git read returns.
- A list marker's fill stops at leading inline code.
- Phone inline code sits on the prose line.
- Asked questions on the phone show the question without the harness title beside it.
- layout_act runs only when the user asks to change the layout or to bring a tab, panel, or session forward. It does not run to take a screenshot, inspect a page, or make a background tab paint.
- Grok receives the SuperOne host context through session rules. Other agents, and a resumed Grok session, get it on the first prompt.
- Remote installs require Node 22.13.0 or newer (Fixes #95).
- A collaboration child keeps the account it was launched with when its session row is still a placeholder (Fixes #94).
- An angle-bracket absolute file path stays absolute (Fixes #92).
- The default Claude account stays listed when another login shares its identity (Fixes #89).
- Streaming no longer pulls a paused transcript back to the tail. Resume follows a downward gesture or a tick jump. Short lists opt out of scroll anchoring.
- Opening a parked draft whose id was never saved as a session opens the draft instead of an IPC error.
- An iOS simulator preview restarts when the helper's video socket, the helper process, or the renderer port dies, and stops after three failures that never paint a frame.
- Losing the open draft on the phone reuses that draft instead of listing a second pending copy of the same text.
- A revealed transcript block stays mounted through the scroll correction, so a slow wheel advances instead of shaking.
- A streaming compaction marker stays between the closed prefix and the open tail. A later copy of the same result no longer stacks the chips in front of the reply or folds the cut away.
- When an SSH node does not become healthy, the installer shows the tail of bootstrap.log.
- A remote image whose thumbnail does not fit the window keeps its name and the file this desktop already staged.
- A remote send paints the user bubble before the node session exists. It is marked failed only when create or send is refused.
- A terminal opened from a new-session page on a remote project opens at that project. The draft id is omitted until the node owns the session.
- A remote Codex turn with no stored preset uses auto-review and keeps it on the node. Full access still never asks. A spawned child is nested under its parent.
- Enabling or probing a harness on a node reads that machine's own Claude or Codex login.
- A node shutdown no longer crashes when a harness catalog stamp arrives after its database watch has closed.

### Performance

- Opening a local session no longer rebuilds every sidebar row.

## [0.75.5] - 2026-10-23

### Added

- A plain `@` mention finds session titles across projects, and branches, tags, and worktrees, on desktop and phone. `@session` and `@git` stay available as filters.
- On the phone, a suggested task opens through the same model menu as the composer: model, that model's effort, Fast, provider, permission, and sandbox. A Claude credential that remaps models hides effort.

### Fixed

- Opening a paired desktop no longer aborts the composer.
- A finished todo list on the phone clears after three seconds.
- A compaction marker stays inside the phone reply when the transcript boundary is large.
- The sidebar stays busy until the last Grok monitor finishes. Bash, workflow, and goal tasks still go idle with the turn.

## [0.75.4] - 2026-10-21

### Performance

- Connect on one channel when the node advertises inline auth: refresh or mint the ticket on the RPC socket, and keep a still-valid access token so a restart can skip refresh. A failed connect aborts that exchange. Older nodes keep separate channels.
- Open the first remote session's transcript beside the session row, and release the follow barrier only for that topic.
- Cache host accounts, providers, git mentions, and worktrees across session switches. Drop them when the host or checkout changes, and discard cached reads that started before the drop.
- Race LAN discovery with the relay. A discovered LAN address connects immediately; SSH stays last.

### Fixed

- Approve a permission prompt with Enter, Space, or a digit once the card has risen.
- Keep a preferred SSH route ahead of relay, so a live relay does not skip it.
- Drop an access token a node rejects with 401, instead of presenting it again on the next launch. A revoked family stays stored.
- Keep ticket fetches for older nodes outside the 15-second handshake timer, so a cold relay does not time out before attach.
- Keep the default Claude account on a profile that can still run. A missing domain directory is created again, and a signed-out default whose identity is signed in on another card moves to that card.
- Read Claude and ChatGPT accounts from the desktop being controlled. A fetch started on this machine does not replace the remote store after a host switch.
- Show a remote session's harness icon and ACP model name from the host. Cursor and DeepSeek keep their own icons, a Grok session uses its own icon, and a custom ACP agent stays unnamed until the row carries its own id.
- Hide a dismissed session handoff immediately.
- Open a remote draft with a control lease so the host composer flushes, and release the lease when leaving.
- Drop a Codex loopback llm-proxy URL after the idle sweep instead of reusing it. Later turns take a fresh proxy URL (Fixes #82). Codex keeps that URL for the app-server lifetime.

### Changed

- Remove the "longer messages are summarized until expanded" note from remote transcripts. Paging and on-demand detail are unchanged.

## [0.75.3] - 2026-10-20

### Added

- Fold settled tool process into one row when a transcript window opens. The
  detail header still counts the calls, files and diff, and expanding reads
  them a page at a time.

### Fixed

- Measure a mod pane's content box, so a mod drawn at full width no longer
  overflows by a few columns. Plain buttons in a mod sit on the same row as
  the text beside them.
- Show slash commands a Claude mod registers at session start, including
  project commands such as `/ultra-config`.
- Restart a remote node after an SSH CLI upgrade, so it serves the build just
  installed instead of the process still in memory.
- Load earlier pages of a desktop remote transcript while scrolling, and keep
  the in-chat loading indicator to one loader.
- Leave raw API error bodies out of the retry banner. A short reason still
  shows, and the full text stays on the tooltip.
- Highlight code citations by file extension.
- Show tool rows inside an expanded Grok subagent card on the phone.
- Load a desktop-node file preview through the pane's remote key, so the card
  opens the same file as its header.
- Keep sidebar loading spinners in front of the hover controls.

## [0.75.2] - 2026-10-20

### Added

- Page remote sessions back to their first message. Hosts read only the rows
  a window needs and report the real total, instead of parsing whole
  transcripts to show the newest 200 messages; expanding a summarized row
  reads only that row. **Breaking:** a host no longer sends a session's
  content events to a controlling desktop that shows it without a transcript
  window — update controlling desktops together with their hosts.

### Performance

- Switching sessions on the phone shows the newest messages as soon as they
  are read; stopping and acquiring sessions run alongside the read instead of
  before it.

### Fixed

- The phone no longer shows "channel restarted" when the relay restarts a
  handshake, and a newer session switch cancels the previous one instead of
  being rejected while it is still restoring.
- A relay connection that closes keeps its real error — closed, desktop
  upgrade, or identity conflict — instead of reporting "connection replaced".
- The sidebar shows loading on the folder or session icon instead of adding a
  Loading row that shifted the list.

## [0.75.1] - 2026-10-19

### Added

- Show Claude's one-off usage-limit reset grants, and draw a capped extra usage
  allowance as a bar of the share spent. An uncapped allowance with nothing
  spent no longer shows $0.00.
- Turn the selected remote host off from the sidebar; it stays disconnected
  until turned back on.
- Remove signed-out Claude logins and unreachable Codex profiles from the
  accounts list. Codex credentials and local history are kept.
- Fill the phone's todo strip from ACP plan and todo updates.

### Fixed

- Show another desktop's sessions before their data arrives, keep spawned
  sessions with their parents, and point the file tree at the remote project.
- Restore a session's todo list on the phone when it was opened after missing
  live updates.
- Keep stored node credentials that fail to load instead of dropping them on
  the next save, and log why they failed.
- Steady the phone QR scanner, and submit a lone code automatically after a
  second; numbered targets appear only when several codes are visible.
- Release terminal control as soon as a wait sees the shell prompt again.

## [0.75.0] - 2026-10-19

### Added

- Browse Codex plugins on desktop from curated home shelves, category pages,
  and a detail page for apps, skills, and developer metadata. Remote nodes
  cannot search or install curated plugins yet.
- Preview Codex realtime voices in desktop preferences, grouped by their primary
  language and accent.
- Offer a new-session handoff on desktop and phone when a long session's reported
  prompt cache expires. Preserve the checkout and settings, mention the previous
  session and transfer active collaboration, including remote children.
- Enable Artifact tools for eligible Claude subscription sessions, with action
  labels, titled page links and artifact listings in desktop and phone chat.
- Customize each harness's dark primary color independently of its light palette;
  switch appearance and Liquid Glass from the palette popover.
- Arrange sessions in custom split layouts, including uneven nested splits and
  layouts in other local or remote sessions; let layout tools close tabs beyond
  those opened by the caller.
- Preview and control iPhone Duo folding in 2D and 3D, with hinge-angle controls
  and input routed to the active display.
- Show session timer tool summaries and pending scheduled wakeups in chat.
- Add sticky-note comments to transcript selections. A comment goes out with
  the next turn, shows with the quoted selection, and its highlight clears
  once sent.
- Let agents adjust the native window and read back the layout state each
  action changed, scoped to the requesting window.
- Set each Claude MCP tool to allow, ask, or deny from the MCP settings tool
  list, saved as a Claude Code permission rule.
- Let config tools change notifications, power mode, theme, Codex voice, mod
  folders, default providers, project output style, and the dev app icon.
  Secret fields stay masked, and an interrupted turn applies nothing.

### Changed

- Update bundled and managed Codex to 0.163.0 and expose its Realtime v3 voices.
- Upgrade Claude Agent SDK to 0.3.302 (Claude Code 2.1.302).
- Use compact realtime voice controls and an audio-driven waveform, and keep live
  captions in the transcript on desktop.
- Launch configured suggested tasks on their source host from desktop and phone,
  show their titled session chips, and name built-in agents after their harnesses.
  Suggested-task cards stay visible when detail is collapsed.
- Offer Claude Fast Mode according to the connected SDK's capabilities.
- Put reusable agent profile management behind an opt-in experiment, with reviewed
  settings and defaults that follow the current harness configuration.
- Highlight Codex ultra effort labels with a purple glow.

### Performance

- Prefetch transcript history one screen before its edge while preventing short
  history windows from repeatedly loading in both directions.

### Fixed

- Keep tall approval and form frames and their actions visible while the content
  scrolls, and align Markdown table action buttons with the right edge.
- Limit selector screenshots to the visible viewport and report when the target
  needs scrolling into view.
- Accept sharp browser-capture frames at fractional display scales, including
  1.25, instead of timing out.
- Restore remote notification titles and project targets, and use compact Windows
  toasts that remain actionable in Action Center.
- Preserve newer appearance changes when the initial theme read returns late.
- Keep failed favicons on their fallback even when the image error arrives before
  the renderer finishes its effects.
- Require an explicit tap on a detected QR code instead of selecting the first
  result, including correct camera coordinates on Android.
- Preserve Claude timers when an otherwise idle session would release its runtime.
- Keep voice controls reachable across harnesses and sessions, isolate incoming
  audio from UI work, and apply the selected worktree before starting voice.
- Give mobile questions the composer space and keep their fields and actions
  visible with the keyboard open.
- Reopen a dismissed mobile update when the user checks for updates manually.
- Follow app-locked orientation in device previews and restore simulator video
  after stream restarts.
- Hide internal Codex collaboration wakes in restored timelines, unify turn-error
  details, and center history loaders and new-session Git chips.
- Show elapsed time and keep workflow footer stats.
- Show the title menu on a session that has no messages yet, so it can be
  floated or turned into a mini window before the first send.
- Move the media volume control next to the play button.

## [0.74.0] - 2026-10-15

### Added

- Create reusable agent profiles with instructions, model, effort, permission
  mode and harness-specific settings. Review and edit proposed profiles before
  saving, and use their defaults across desktop and remote collaboration.
- Let agents and mini-apps inspect and arrange their session's desktop layout:
  open files, resize columns and tab groups, move tabs and show child sessions
  side by side. Choose docked, floating or icon chat modes; background changes
  wait for that session without moving the user's focus.
- Float or dock the chat from its title menu, including while it is floating.
- Let agents list, call and open installed mini-apps without an explicit mention,
  subject to the harness permission flow.
- Choose the agent and launch settings for a suggested task, and expand its
  full prompt before starting it. Keep the selected agent and compatible account
  together when switching harnesses and launching the task.

### Changed

- Give each Claude and Codex subscription account its own card with consistent
  account actions and usage refresh placement.
- Keep unstarted suggested-task cards available and remove the dismiss action.
- Keep layout operations out of the transcript and give agents visibility and
  reveal instructions when newly opened tabs stay in the background.
- Upgrade Claude Agent SDK to 0.3.300 (Claude Code 2.1.300).

### Fixed

- Persist collaboration wake delivery with bounded retries so unavailable
  parents are not woken indefinitely after a child stops.
- Deliver session instructions and the collaboration protocol to DeepSeek.
- Show failed Claude usage refreshes beside the cached reading, and keep the
  refresh tooltip from opening automatically with the usage popover.
- Keep Markdown table copy and expand buttons clickable.
- Send full-size image originals in local sessions without requiring a sync zone.
- Keep macOS layout controls in the visible top-left activity group, preserve
  tabs when changing split orientation and prevent unsupported floating groups.

## [0.73.0] - 2026-10-14

### Added

- Run native OpenCode V2 on desktop and remote nodes with native catalogs,
  streaming tool previews, leased approvals, queued steering, pending-input
  controls, MCP OAuth and rewind/fork. Recover interrupted turns without
  resending input and isolate session data and credentials by service.
- Queue Codex async questions in the composer and keep answers as quoted
  bubbles on desktop and phone, including after history restore; hide dismissed
  questions and deduplicate answer echoes.
- Suggest separate tasks for issues outside the current scope, with cards
  that remain until the user starts or dismisses them.
- Add audio and video playback controls to Markdown media, including audio
  cover art, lyrics and a progress bar.
- Start Codex realtime voice from a phone with native audio and call control
  retained while browsing other chats, pauses and app backgrounding. Preserve
  delegated work and return to the backing Codex thread when the call ends;
  keep remote playback decoding across pauses and hide unavailable call entries.
- Expand Markdown tables and Mermaid previews, scale Markdown preview
  text with the pane width, and fade table edges while columns remain hidden.
- Show Claude `/recap` as a transcript recap row on desktop and phone,
  including after history restore.
- Preserve native Codex subagent creation models, reasoning effort and turn roots
  across session persistence and phone projection; UI consumption is deferred.
- Prepare Codex follow-up prompt suggestions for the existing desktop and mobile
  composer UI; suggestion generation awaits upstream App Server support.
- Run tasks on another desktop: pair two desktops through a phone already
  paired with one of them, then reach the other desktop over LAN, Tailscale
  or the relay.
- Control who may drive a desktop with Allow Control and per-device switches.
  Name the current session controller, require explicit desktop takeover and
  show which device started a session. Viewing a session does not take control.
- Use a paired desktop's full session operations, models, Git, provider profiles,
  automations, harness controls, Skills, MCP servers, Plugins, Agents and Hooks.
- Manage remote Codex accounts, usage and limits, complete MCP OAuth in the
  controller's browser, and use remote MCP Apps and their host's sync directory.
- Show Workflow agents as phase-grouped status tiles with nested workflows,
  hover details and per-agent usage.
- Spawn collaboration children on another connected machine, using that
  machine's own models and keys. The child clones or fetches the repository
  and works in a fresh worktree there.
- Wake the parent when a child stops without reporting, and notify when a
  child stalls.
- `environment_get_info` replaces `environment_list`: hardware (OS, CPU,
  GPUs, total and free memory) and subscription usage (Claude, Codex, Grok,
  OpenCode Go, Cursor) for each environment.
- Show message times on hover and day separators in the transcript.
- Get the phone app that matches this desktop from Settings → Remote Control:
  iOS (TestFlight) and Android (APK) QR codes for this desktop's edition.
- Draw bare web links with the site's favicon in the composer and sent
  messages, with an Open Graph preview on hover; the phone composer draws
  them the same way.
- Phone: open app settings from the device list, before any pairing.
- Copy Markdown tables from their toolbar or open them in an expanded preview.
- Inspect, schedule, edit and cancel phone messages, including quota-recovery
  offers; changing the time preserves the original message.
- Show a read-only notice on phones when a session's worktree has been removed.
- Open collaboration peers through session chips with their host and harness icon.

### Changed

- Render Codex replies, reasoning, plans, commands, file changes and agent work
  through the shared desktop and phone turn view, with live command output and
  one session todo list; keep older stored turns readable.
- Use each harness's own launch defaults, model catalog and permission controls
  for sessions, collaboration tasks and automations. Collaborators inherit the
  user's saved account/provider, permission and sandbox defaults; per-account
  usage identifies the matching account to launch.
- Use the official OpenCode 2 client for desktop sessions and mobile-controlled
  sessions, preserving native permissions and waiting for event connection readiness.
- Upgrade Claude Agent SDK to 0.3.296 (Claude Code 2.1.296).
- Paginate session text reads by content block, with a cursor for the next
  complete block.
- Update the managed Codex runtime to 0.162.1 for more reliable thread history
  recovery, response retries and cross-platform sandbox behavior.
- Navigate text within turns through user-message and compaction ticks with
  reply previews; retain transcript boundaries at accepted async answers.
- Phones, controller desktops and the local window share one protocol and
  session/terminal control leases. Taking control prevents the previous
  controller from making further writes.
- Phones require desktop or node host `0.73.0` or newer. Upgrade hosts
  first; phones keep their pairing and show an upgrade prompt for older or
  unreported versions.
- Each paired phone uses its own encrypted channel with per-connection keys
  and replay protection. Devices marked "Re-pair Required" from the earlier
  encryption migration must be removed and paired again from Pair New Phone.
- The Grok credits gauge reads the Grok CLI login directly, with no running
  agent.
- Show image and video model loading, empty catalogs and catalog errors in the
  model selector, with a provider-settings button in its Models heading.
- Only pastes over three lines or 500 characters become chips, on desktop
  and phone.
- Place Windows sidebar and chat-side controls beside the logo in the title bar.
- Keep phone settings compact and independent of the selected host connection.

### Fixed

- Keep session and application settings synchronized across desktop and phone,
  preserving newer selections when queued messages run.
- Ignore transient shell directory changes when reconciling Claude session paths.
- Hide automatic host wake messages while retaining user-authored messages.
- Retire disconnected phone connections so old reconnect attempts cannot
  replace a new connection.
- Follow Claude worktree directory changes when resuming a session.
- Restore the sidebar title animation when a first-message title arrives
  before its row mounts.
- Remove duplicate slash commands with the same name and description.
- Show coordination tool summaries and messages, and full legacy Codex turns
  in session archive reads.
- Anchor link previews to the first hovered text line and reuse media players
  in file previews.
- Emit a portable Computer Use zoom schema for MCP clients.
- Send attachments with scheduled messages and clear the delivered draft.
- Search phone @ mentions in the asking chat's checkout and worktree.
- Apply Codex permission selection before starting its runtime.
- Advertise only Mini App tools whose authorization succeeded.
- Show the current harness icon, worktree branch and commit for sessions
  created from a phone or remote node, refreshing them after changes.
- Stop voice calls when control is taken over or pairing is removed, and
  recover the same call across short link interruptions.
- Keep phone goal state and project names current after session changes.
- Persist Codex goal submissions and consume the submitted composer draft.
- Preserve session-link icons while opening a session.
- Keep a send that never started, or a refused queued send, as a failed row
  that can be retried; hold duplicate sends instead of running them twice.
  Clear the phone composer as soon as Send is tapped; Edit restores a failed
  message's text and attachments.
- Restore session state from one snapshot boundary after reconnect or reload,
  including goals, todo lists, settings, queued sends and tool details.
- Keep newly spawned sessions under their parent in the sidebar.
- Show every file read by a single Codex shell command.
- Phone: paste chips match desktop, file diffs are highlighted with line
  numbers that scroll with the code, and restores retry until they reach
  the current connection.
- Preserve parked drafts and their attachment chips in each session's own
  worktree; restore them to their origin and clear deleted drafts from composers.
- Refresh Claude and Codex account usage independently, preserve cached meters
  through transient failures and retry connection resets caused by proxies or VPNs.
  Remove signed-out account profiles without deleting their session history.
- Keep the phone composer height stable when switching harnesses or showing
  voice controls.
- Align delegated task bubbles' timestamps and copy controls with user bubbles
  and remove extra Markdown spacing.
- Synchronize remote project/session lists, unread marks, running state and
  terminal ownership after reconnects and changes from other clients.
- Acquire remote terminals only on real input and release revoked or expired
  control correctly, including after failed terminal closes.
- Redact remote profile and MCP secrets and preserve existing keys when an edit
  sends an unreadable or masked value.
- Reject unsafe MCP resource names and restore masked secrets only from the
  configuration scope being edited.
- Validate remote OAuth URLs and callbacks and cancel abandoned device-code logins.
- Keep remote MCP App views on their host and acknowledge admitted artifact wakes.
- Keep Windows acrylic sidebars readable and avoid doubled title-bar backgrounds.
- Start a new session in its project directory instead of the focused
  session's worktree; a Codex session whose directory changes resumes the
  same thread.

### Performance

- Virtualize long transcripts and shared turn activity details to keep
  scrolling and pane resizing responsive across harnesses.
- Compress and batch remote streams, share routed session subscriptions and
  load full tool-result bodies on demand on desktop and phone.
- Load phone history in bounded windows, page visible edges automatically,
  show only active Loading indicators and preserve rows while streaming or paging.
- Preserve the reading position on upward scroll and keep transcript spacing,
  reasoning groups and Detail disclosures consistent across compaction cuts,
  remounts and live async answers. Keep desktop history steady as composers
  grow or switch, and resume following only when the reader returns to the tail.
- Subscribe to remote terminal output and list changes instead of polling full
  screens; run remote Git reads asynchronously with timeouts and shared locks.
- Reuse unchanged Workflow transcripts and count each Agent's tokens accurately.

## [0.72.2] - 2026-10-08

### Added

- Preview PDFs and open PDF attachments on phones.
- Show progress when cloning repositories locally.
- Upload phone connection diagnostics to the desktop's mobile.log.

### Fixed

- Refresh phone project and session lists after desktop changes and reconnects.
- Preserve file and line statistics in live mobile Bash results.
- Show the phone chat scrollbar only during manual scrolling.

### Changed

- Share user bubbles across desktop and phone, including context chips,
  attachments and prompt keyword highlights.
- Display OpenCode patches, Code Mode and scoped permissions; refresh
  directory-specific model and agent catalogs.
- Upgrade Claude Agent SDK to 0.3.293, adding Haiku 5.5.
- Replace the Debug mention with system prompt guidance.

### Performance

- Reduce relay traffic by throttling draft saves to five-second intervals
  and skipping frames with no relay recipients.

## [0.72.1] - 2026-10-07

### Fixed

- Preserve Codex's requested model and reasoning effort across session
  creation, restart and resume.
- Let unanswered usage-reset offers be dismissed and expire when the quota
  resets, so they no longer block sending.
- Keep chat history and the empty-chat landing still while switching
  composers; taller composers rise without clipping.
- Align session link chips with file chips.

### Changed

- Align the image composer with the text composer and add a reference
  attachment button; show the reference drop hint in the prompt placeholder.

## [0.72.0] - 2026-10-07

### Added

- Session links open chats across environments, including archived remote-node
  transcripts. Scheduled sends support remote nodes and retain captured turn
  settings.
- Claude Ultracode is selectable on desktop, phone and remote nodes. Composer
  borders and animated prompt keywords show the next turn's Ultracode,
  ultrathink or Codex Ultra mode.
- Image and video generation use chat composers with model-specific controls,
  reference attachments and an Ask Agent action. Reference images retain
  detail within each model's input limits.
- Image file chips show thumbnails and previews; tools receive full-size
  attachment originals after uploads finish.
- Session forms share composer APIs across desktop, phone, mini-apps and
  widgets, with draft retention, cancellation and validated submissions.
- Queued messages synchronize across clients and appear as dimmed chat bubbles
  on phones. Composer drafts synchronize between main and mini windows.

### Fixed

- Codex sends the displayed model and effort on every turn and recreates empty
  drafts when switching from another harness.
- Session switching avoids duplicate transcript rows, clears the previous
  harness's context usage and restores consistent titles. Codex voice
  restoration preserves saved message order; voice status appears in the
  sidebar.
- Claude account identity and usage follow the selected credential. Running
  remote sessions apply model and permission changes, and the UI follows the
  mode Claude actually accepts.
- Widgets keep state when collapsed, render correctly in mobile subagent tool
  rows and no longer wait indefinitely for a hidden desktop frame. Remote tool
  results remain isolated by session.
- Decision prompts retain keyboard focus and show newline shortcuts. Side-chat
  input stays separate from drafts; copied and pasted chips preserve their
  content and order.
- Browser annotation marks disappear when their composer chips are removed or
  sent. Active activity-panel tabs remain fully visible.
- Composer hints scale with chat density, and input modes share consistent
  spacing.

### Changed

- Upgrade Claude Agent SDK to 0.3.292 (Claude Code 2.1.292); resumed subagents
  return to the running state on their own cards.
- Widgets share collapsible MCP App frames, show generation status and return
  concise tool results; saved templates exclude their data prelude.
- Browser snapshots display screenshots. Browser calls now require a non-empty
  description; refresh the tool catalog and supply descriptions in the
  conversation language.
- Remove the agent composer_request tool; agents use their harness question
  tools. Mini-app and widget composer APIs remain available.
- Claude model selection pins concrete catalog entries instead of the CLI
  settings' default alias. Composer messages are marked human-typed, while
  peer tasks remain non-human.
- Desktop DevTools open on startup only with an explicit flag.

## [0.71.0] - 2026-10-05

### Added

- OpenCode uses a native agent selector with its own refresh control.
  Permissions follow OpenCode configuration on desktop and its mobile
  controller.
- Grok Build 1.0.45 asks before loading a folder's project rules, MCP
  servers, hooks and skills, on desktop and the phone. Project MCP
  servers stay off until trusted; blocked Auto-mode calls show as denied.
- MCP Apps render interactive Views in Claude and Codex sessions,
  including Codex subagents, on desktop, phone and remote nodes. Views
  support activity-panel, fullscreen and picture-in-picture display,
  harness OAuth, approved composer messages, context attachments and
  file downloads. Restored Views stay collapsed until opened. Cursor
  supports local App servers after explicit opt-in.
- Elicitation forms render one step at a time on desktop and phone,
  including thumbnails, descriptions, suggested values and resource
  pickers. Codex supports local file and resource pickers.
- @ mentions search supporting MCP servers, inline picked text at send
  and preview what the agent receives.
- Open With offers MCP Apps with file entrypoints; SuperOne's preview
  remains the default.
- Desktop previews STEP and IGES CAD models.
- Claude Code mods draw supported panes, transcript and tool
  decorations, composer hints and interactive controls on desktop and
  phone, and in desktop sessions on remote nodes. Phone controls use
  touch-sized buttons without keyboard shortcut badges. Mod
  notifications appear as toasts, plugin-load failures explain why,
  and the plugins page identifies mods. Desktop preferences can
  disable mod rendering.
- ACP context windows are selected from the model menu, with the current
  window checked and the context ring reflecting the selection.
- Files previewer cards fit their tallest image or video. Composer
  context previews span the composer and show their source; bash edited
  file lists scroll past a maximum height.
- File mention chips open files, support dragging from their icons and
  offer the file chip menu.
- Phone file previews render Markdown, diagrams, math, highlighted code
  and images using the chat renderer.

### Fixed

- OpenCode 2 works through its new server API while OpenCode 1 remains
  supported. Session sharing and MCP sign-in are unavailable with
  OpenCode 2.
- Quota forecasts use the average since the window started, reducing
  swings from short bursts. Claude usage model IDs exclude context
  suffixes.
- Mobile reconnects after backgrounding or LAN route changes and retains
  live events during long LAN connections and relay resets.
- Embedded chat frames cannot send native requests; iOS chat handles
  embedded-frame loading without crashing.
- Mobile collaboration children remain nested, context rings use the
  model's real window, and desktop draft changes reconcile after
  reconnect. Taken-over desktop drafts can be sent.
- Mobile mention lists match desktop selections, long notes do not clip
  mention names, and widget borders remain visible in dark themes.
- Sessions whose worktrees were removed stop their live turns.
- Replies viewed in history panes count as read on phones.
- Grok's main agent can use session tools while a subagent runs.
- Wide display math scrolls within its own box on phones.
- Interrupted-turn labels are translated.
- Adding projects offers save-as-default only for new clone paths and
  uses the shared add-project dialog.
- Device and Computer Use previews appear when switching to active
  targets.
- Link dialogs work in fullscreen file previews, and native context
  menus preserve ampersands.
- 3D previews preserve coloured materials and untextured meshes.
- Claude slash-command output retains its command identity after long
  turns and compaction.
- Mutating requests to remote nodes consistently carry idempotency keys.

### Changed

- Codex runtime upgraded to 0.160.0, improving startup reliability,
  plugin loading and explicit provider model catalogs.
- Claude Agent SDK 0.3.289 (Claude Code 2.1.289) runs installed mods.
  Steering lets running commands finish, and interrupted replies no
  longer appear to keep streaming.
- Subagent and workflow cards remain visible outside compact details;
  finished reasoning collapses in the maximized subagent view.
- Phone question prompts and slash-command output appear above the
  composer in the chat document.
- Usage turns red only when exhaustion is within a tenth of the quota
  period or 30 minutes; exhaustion before reset is a warning. Harness
  chart bars omit totals.
- Retired Kimi plans leave the picker while existing credentials work.

## [0.70.0] - 2026-09-30

### Added

- Claude and Codex subscription meters estimate when each quota window
  runs out at the recent pace, on desktop and mobile; desktop shows a
  bubble when a window is likely to run out before it resets.
- Browser tabs playing sound show a speaker after the title, background
  tabs included; clicking it mutes or unmutes the tab.
- Development mini-apps hot-reload from their Vite dev server while
  `bun run dev` runs, and agents can inspect and operate their panels
  and tool UIs with the regular `browser_*` tools, including a
  fixture-driven tool UI preview (`miniapp_dev_preview`).
- A 3D model keeps its camera view between the files previewer's
  fullscreen, its card and the file panel, and across USDZ variant
  changes and panel resizes.
- Refreshing Codex models from the model selector confirms the result,
  or reports a failure and keeps the current list.

### Fixed

- Claude replies that arrive before the prompt is consumed, or after a
  turn has settled, are kept as their own turns instead of being lost
  (#64).
- Computer Use app grants answered in Cursor and DeepSeek sessions take
  effect instead of timing out after 120 s.
- Interrupting a reply no longer marks an already delivered message as
  failed or offers to resend it.
- Codex skills and slash commands show their argument hints.
- Daily Claude usage statistics no longer count a session's earlier
  turns again after the session idles out or is stopped and then
  continues.
- Mobile: collaboration cards open the collaborator's session; cached
  3D models load in the chat WebView; turn error detail labels no longer
  overlap.
- Browser tabs theme classic page scrollbars, and model selector
  scrollbars overlay the list.
- The agent's background browser PiP keeps the maximized browser
  viewport, and mini-app picture-in-picture keeps its aspect ratio
  regardless of the dock slot.

### Changed

- Codex: upgraded the app-server runtime to `0.159.0`, enabling GPT-6.1
  Sol discovery for eligible accounts. Forking older conversations from
  a selected message remains supported after upstream removed
  `thread/rollback`.
- Claude Agent SDK 0.3.285 (Claude Code 2.1.285): a turn woken by a
  finished background agent no longer fails its tools with "Stream
  closed", forks after a rewind or compaction copy the right history,
  a session no longer stays "needs action" after overlapping permission
  prompts are answered, disabling an MCP server in settings closes its
  connection, and Claude sessions start faster. Background shell
  commands Claude starts now stop at their timeout (30 minutes unless
  the agent sets one, up to 2 hours).

## [0.69.0] - 2026-09-26

### Added

- DeepSeek sessions answer the agent's questions in the question
  prompt and review plans in the plan card: plan mode adds dsh's
  planning guidance, and an approved plan returns the session to
  default mode. Messages typed mid-turn queue in the composer, where
  they can be removed or steered into the running turn without
  cancelling its tool.
- DeepSeek sessions can list and read resources from configured MCP
  servers, and stream a tool's input into its row as it is written.
- DeepSeek turns show files that shell commands created, changed, or
  deleted as Write, Edit, or Delete rows with their diffs, and include
  them in the turn's file and line counts.
- DeepSeek agents can run subagents, shell commands, and workflows in
  the background, as upstream dsh does by default. Background subagents
  and shell commands appear in the status bar's background list with a
  Stop button.
- Settings → Harnesses → DeepSeek → Preferences can let the agent pick
  a model for each subagent it starts, limited to the models you allow.
  Applies to new sessions.
- Archiving a session stops its background work, and the background
  list's Stop button works for every harness that supports it.
- Widgets accept `layout: "fixed"`, which keeps a mockup's 680px layout
  and scales it down on narrow screens; pinch to zoom on the phone.
- Provider model mapping switches between the endpoint list and a typed
  id; the Xiaomi MiMo preset defaults to MiMo V2.6 Pro.
- File chips offer Copy Path and Copy Relative Path.
- Mobile shows the automation icon on idle automation session rows.
- Failed SuperOne tool calls are logged to the main log.
- 3D model preview for glTF/GLB, USD/USDZ, OBJ, FBX, STL, PLY and 3MF
  files on desktop and mobile, with orbit controls; on macOS, USDZ
  variant sets (such as color or pose) can be switched from the preview.
- Settings has a grouped sidebar (App, Agent, Capabilities, Connections)
  and consistent card sections; usage charts use each harness's brand
  color and include Cursor and OpenCode.
- A message the host refused can be resent or edited from its bubble; a
  failed queued message moves into the transcript instead of vanishing.
- Agent taps and swipes on Android devices move like a finger's.
- Device environment controls: light/dark appearance, system text size,
  simulated location and fold posture for iOS Simulators and Android
  emulators, from the device panel or through `device_configure`.

### Performance

- Cold start to a usable composer drops from about 5.1 s to 1.3 s: the
  login-shell PATH is read in the background, the main and renderer
  bundles use V8's code cache, and rarely used modules load on demand.

### Fixed

- DeepSeek on Linux and Windows no longer starts a second SuperOne
  instead of running a shell command.
- Browser automation no longer hangs on screenshots or recordings when
  the window is minimized or covered.
- The models panel lists only models a plan can enable (#66).
- Several sessions can link the same collaboration peer.
- A fork's worktree survives a cold start; harness settings no longer
  show an old version while a stale binary is launched.
- Mobile: reconnecting no longer marks old replies unread; session rows
  reflect live turns and voice calls; scheduled sends list first; chat
  rows and previews match desktop.
- Chat: long mention chips wrap cleanly; file-chip mentions use the
  file's basename.
- Claude model and slash-command probes no longer run a paid model turn,
  and Claude / Codex catalogs refresh after a harness upgrade.
- Background download receipts, artifact syncs and collaboration wakes
  no longer appear in the chat or become a remote session's title.
- Remote nodes wait for permission, question and plan answers instead
  of deciding them after 60 s.
- Codex: image attachments on queued messages survive a queue refresh.
- Chat: tool rows are evenly spaced with line stats level with the
  header; mention rows stack details in a narrow composer and no longer
  overlap on mobile; Read and Skill rows stay collapsed on the phone.
- File previews blend into the panel instead of painting a box.
- Sessions stay in the worktree they ran in, including sessions started
  from the phone.
- Scheduled sends survive an app restart and a retry.
- A Claude session rebuilt with new settings no longer keeps its old
  directory or fails with "already started".
- Clicking a file chip while an agent drives the browser opens the file.
- iOS Simulator device frames use the real device artwork on Xcode 27.
- Mobile: background subagents keep running until they finish; nested
  subagents no longer show as extra top-level cards; full-screen Mermaid
  diagrams stay sharp while zooming; Claude Bash commands that change
  files show their edit stats and count toward the turn's totals.

### Changed

- **BREAKING:** collaboration launches pass the brief at
  `session_collab_start({ launchId, task })`, and send / retrieve address
  peers by session id instead of a credential; node RPC `collaboration.*`
  changes accordingly. Launches approved but not started before upgrading
  must be requested again.
- DeepSeek: upgraded `dsh` to `0.1.7-rc.1`. Stored DeepSeek conversations
  are migrated to the new session format the first time they are opened;
  an older SuperOne cannot read what was written after that.
- DeepSeek: the model picker offers DeepSeek V4.1 Flash (text and images)
  beside V4 Pro. V4 Flash and V4 Flash Vision (Exp) are retired upstream;
  conversations already on them keep working as text-only.
- DeepSeek: a transient model failure (rate limit, server error, timeout)
  is retried instead of ending the turn, and an image-heavy conversation
  offloads its oldest images instead of failing every turn.
- DeepSeek: the Code mode is now PTC, and Minimal is a single persistent
  shell. `run_code` and workflows run in a sandboxed Node process.
- The Bash row shows edit stats with the file-diff icon; its expandable
  section is now named Terminal.
- Subagent headers show a single label: the agent's name, or its type
  when unnamed.
- Cmd/Ctrl+B toggles the activity panel and Cmd/Ctrl+Alt+B the sidebar;
  the sidebar shortcut also works on Windows.

## [0.68.0] - 2026-09-23

### Added

- Git and GitHub mentions on desktop and mobile: `@git` browses branches,
  commits, worktrees and tags; `@gh` finds issues and pull requests through
  the connected host. Mention chips preserve the exact selected reference.
- Bash commands that change files show those files as Edit, Write, or
  Delete rows, and the turn's file and line counts include them.
- Grok ask sessions do not inherit auto mode from `~/.grok`. Slash
  workflows show a host card. Steer now replaces the running turn and
  waits until that turn finishes; steer soon stays an interject and only
  applies to Grok.
- Fast inner loop (experimental): `browser_run`, `computer_run` and
  `device_run` hand a multi-step UI goal to Jev (TypeSafe's System One
  model), which picks the next click, type or scroll from the observed
  controls in about 0.4 s per step. The main model is asked only when
  Jev is unsure, a step looks irreversible, the run stalls, or the
  step needs input Jev cannot produce — it then answers with the
  platform's own actions or presets and the run executes them. Toggle
  in Settings → General → Experimental with a Jev API key; browser
  runs also need CDP. Runs render in chat as one segmented card
  listing each action with its outcome.
- Computer Use drives apps entirely in the background: menu commands,
  ⌘ shortcuts, context menus, scrolling, coordinate clicks and
  right-clicks, keys into Save/Open sheets, and drag and drop all
  work without bringing the app forward; SuperOne moves its own
  window aside when it covers a drop point, and an app that grabs the
  front while driven is sent back. Window outlines include the menu
  bar and each row's disclosure, selection and checked state.
  `computer_act` gains `select` and `open`; waits and expectations
  can name a newly opened window (`newRoot`).
- Codex realtime voice: a call gets its own view and composer beside
  the thread; typed input goes to the backing thread during the call;
  picker selections push into the running thread; the voice agent's
  delegation prompt shows as a labeled user row.
- Read state syncs between desktop and phone, and desktop banners are
  suppressed while a phone is reachable.
- Terminal command approvals route through the harness's own
  permission layer first (Claude's auto-mode classifier, Codex's
  approval policy), so routine commands need no click; rules are
  regular expressions over the whole command (an agent-proposed one,
  or one derived from it), so `PORT=9361 bun run dev` can be allowed
  without pinning the port.
- Built-in Claude Code provider presets follow each vendor's current
  guide (GLM-5.3, MiniMax M3 at 1M, Moonshot K3 1M, Doubao Seed
  Evolving, Qwen 3.8 Flash, `deepseek-flash`, LongCat-2.0, GLM-5.2 on
  ModelScope, MiMo at 1M); Kimi Code gains the Plus / Pro / Max plans;
  KAT-Coder drops the endpoint id and adds pay-as-you-go.
- Settings: session storage is split into single-action rows.
- Chat view translates the compaction indicators.

### Fixed

- A terminal opened from the activity launcher stays in the activity
  panel and does not also appear in the bottom panel.
- Claude keeps subsequent messages queued while a steered continuation
  turn is still running, then releases them when the turn finishes.
- Composer suggestions can extend beyond the input while it is idle;
  clipping applies only during composer transitions.
- Codex realtime voice settings sync; a call survives session
  switches and waits out transient ICE disconnects instead of ending.
- Claude on a third-party Anthropic-compatible provider (Bailian,
  Kimi, custom…) no longer gets every turn rejected with 400 after
  an MCP server joins mid-session; provider env wins over
  settings-file env blocks; endpoint overrides preview the resolved
  URL and stop doubling `/v1`; mapped session models fold onto their
  slot id.
- A Claude stream that dies mid-call (sleep/wake, dropped socket) no
  longer leaves a ghost tool row next to the retried call; model
  fallback notices no longer take the live turn.
- Chat: async questions are told apart from submitted answers; the
  files previewer no longer skips a file per arrow key; turn detail
  counts a subagent as one call, and the phone's subagent card shows
  its name tag, call/token badge and pool colour without expanding.
- Mobile: the usage meter survives session and credential switches;
  the chat header shows the active worktree path.
- Terminal tabs receive commands by lifecycle (keeps running / waits
  for input), not by how long they take.
- Computer Use: auxiliary windows are skipped when resolving app
  roots; floating panels are discovered as roots; letters and symbols
  are sent on their own keycodes; zoom captures at the display's
  pixel scale; the act diff pairs nodes by identity and ignores the
  menu bar.

### Changed

- **BREAKING:** `computer_act` no longer accepts `delivery`. The host
  picks the path per action and reports it in
  `evidence[].description`; `ActResult.grounding` is removed.
  System-wide hotkeys (⌘Space, ⌘Tab, screenshots) are not available.
- Claude Agent SDK 0.3.280: forking at a message no longer rejects the
  message id or repeats the prompt, and a session's cost keeps counting
  across resumes instead of restarting at zero. Daily usage statistics
  diff a resumed session against its saved totals so earlier turns are
  not counted again. 0.3.280 itself only adds opt-in APIs.
- Codex: adopted app-server 0.155.1 (no protocol changes SuperOne uses).

## [0.67.0] - 2026-09-17

### Added

- Remote node: host-action artifacts (captures, downloads,
  generated media) sync to the node as one delivery record. A
  stuck upload retries from Settings.
- Chat attachments are admitted inline with size and type limits.
  A rejected file stays in the draft so it can be resized or
  removed.
- Desktop notifies when an agent needs you or a run finishes:
  the session as title and a short status as body.
- Settings puts ChatGPT accounts on the provider cards, with
  per-account usage.
- Grok can be signed in from Settings (browser URL + optional
  code). Permission cards offer Always when the agent allows it;
  plan mode follows the agent; session `_meta` carries rules,
  prompt override, and plugin dirs.
- Sessions can be found later by issue/PR reference tags.
- Scheduled sends show a clock on desktop and mobile session lists.
- `/goal` is a composer chip. A collab launch bubble names and
  links the parent session.
- Mobile: usage on the composer ring; permission, question and
  plan sheets put away on an outside tap instead of dismissing.
  Fork a session from the header; dismiss prompt suggestions.
- Agents can run interactive commands in SuperOne terminal tabs
  (approve once or always in this project, with an agent-proposed
  rule). Agent tabs appear in the dock and stay on the session
  that opened them. Chat shows the screen the agent saw. Settings
  lists and revokes always-allow rules.
- Built-in browser on macOS can use Touch ID passkeys.
- Maximizing an activity tab folds the sidebar and collapses
  floating chat.
- The files previewer is named in the always-on rendering rules.

### Fixed

- A Claude refusal fallback no longer wipes the rest of the turn.
- Worktree status updates to the attached branch at turn end;
  long branch names wrap and show the diff stat; a clean checkout
  reads `clean`; rows keep a uniform height. The phone keeps the
  worktree pick when switching harness.
- Deleting a session waits for runtime shutdown.
- A compact boundary persists for reloads and the phone.
- Mobile: permission sheets close after a sent decision; missed
  transcript updates retry; anchored menus close when the
  keyboard moves; the usage ring stays on screen; leaving a
  session keeps the new-session title.
- Git failures that are not "not a repo" (Xcode license, missing
  binary) show a warning chip instead of an Init Git button.
- Saved API keys are never written unencrypted on macOS when the
  keychain is denied, and a denied prompt no longer blanks a
  credential.

### Changed

- macOS: SuperOne now runs under bundle id `com.superone.desktop`,
  signed with a Developer ID provisioning profile. This update
  arrives as a bridge build that asks for a one-time reinstall:
  it downloads the new package to Downloads and opens the
  installer; drag SuperOne into Applications and choose Replace.
  The first launch then explains the keychain prompt — choose
  "Always Allow". Sessions, projects, settings and saved keys
  carry over.
- Agent skills and product manuals load only what the current
  task needs.

### Performance

- Mobile reconnects reuse workspace caches; host payloads are
  compressed. Upgrade desktop and phone together.

## [0.66.0] - 2026-09-15

### Added

- Codex: several ChatGPT logins per host, bound per conversation, with a
  default for new threads. Settings manages the accounts; the model picker
  lists email and plan. Switching account on a thread with history needs a
  new session.
- Chat: an inline files previewer (`@native/files-previewer`) shows a
  carousel of project files with notes. Desktop opens a fullscreen viewer;
  the phone uses its existing preview.
- Mobile: videos show a first-frame poster and play after download; prompt
  suggestions are a composer panel; an OTA bundle downloaded at launch is
  applied immediately.

### Fixed

- Harness installs on Linux no longer fail with `EXDEV` when the extract
  and install roots sit on different filesystems.
- MCP memory and capture prompts stay scoped to the current task.
- Mobile: harness catalog stays readable during a refresh; `@` after a
  word opens mentions; one loading surface per transcript edge; the
  workspace drawer returns after session search; Connecting waits for the
  tap; no LAN route dials the relay. Markdown tables on the phone are no
  longer height-capped.

### Performance

- Remote session pages count messages in one query.
- Mobile connect-to-workspace round trips drop from seven to two, and
  workspace session lists survive drawer closes.

## [0.65.0] - 2026-09-12

### Added

- Devices: `device_release` lets the agent let go of a device when it is
  done — a simulator or emulator SuperOne booted is shut down, one the user
  already had running is only unbound, a real phone is only disconnected;
  `shutdown: true` forces the stop. A mirrored iPhone is no longer routed
  to the simulator port.
- Show your work: agents embed the screenshots and recordings that back a
  visual check, leave surfaces as they found them (close opened tabs,
  release devices, quit launched apps), and get a `product/show-your-work`
  manual chapter. Device recordings pad 1 s before and after the action.
- Experience memory (browser / computer / device notes) is stored in Open
  Knowledge Format v0.2 with a generated `index.md`, records the writing
  harness and model, and agents are prompted to read it before the first
  interaction and write it before ending a turn.
- Mobile: the first send paints the user bubble and session title
  immediately, with a progress line until the assistant replies.
- Mobile: generated-image gallery and viewer match the desktop, including
  an Info panel with the prompt, provider / model, size, timing and
  reference images.
- Mobile: markdown links carry the site favicon; the model picker names the
  model a mapped API provider actually serves; a left-edge swipe dismisses
  the file preview on iOS; picture attachments render as thumbnails.

### Fixed

- Remote Control: the relay socket is heartbeated (ping every 30 s, dead
  after 10 s without a pong), so a half-open desktop link no longer reads
  as Online while the phone sits on "Connecting…"; the desktop re-dials
  and the relay reports it offline in the meantime.
- Mobile: photos are re-encoded on the phone before sending (HEIC / TIFF /
  AVIF and oversized JPEGs become JPEG, capped at 2048 px), so the model can
  read a picture taken on an iPhone.
- Mobile: when the desktop is not behind the relay the app shows offline
  instead of looping on reconnect; the next desktop handshake brings the
  connection back.
- Mobile: the workspace drawer no longer loses reordered session rows on
  iOS or races sheets opened while it closes; the device list no longer
  jumps when New Session is pushed; permission sheet titles and buttons
  stay on one line.
- Chat: long file chips are clamped to the column instead of widening the
  page, on desktop and on the phone.
- Media: device captures and recordings moved under the system temp
  directory, and the model wraps spaced paths in angle brackets, so
  screenshots no longer render as literal text.

### Performance

- Mobile: transcript pictures arrive as thumbnails with the original fetched
  on tap; attachment bytes cross the link twice per send instead of eight
  times, and frames are sealed with native AES-GCM.

## [0.64.1] - 2026-09-12

### Added

- Composer drafts sync between desktop and mobile: a draft opened on the
  phone locks the desktop composer under a per-device lease, pending
  autosaves are flushed first, and mobile can start a session from a draft.
- Mobile: dedicated collaboration request / task screens; mermaid diagrams
  open fullscreen on a native preview page.
- Files: New File / New Folder from the tree header and folder context
  menu. Expanding a folder re-lists it, so files written by a terminal or an
  agent into a collapsed folder show up — including on remote projects.
- Mobile: terminal tabs in a header menu, synced with the desktop; file tree
  search / upload / new folder in the header menu; previews and transcripts
  cached per paired desktop; unsent composer drafts parked per session;
  relay files up to 512 KiB sent in-band without a confirmation.
- Remote Control: a device name edited on the desktop survives reconnect.
- MCP brand icons on chat tool rows across desktop and mobile, including
  Grok's `Server__tool` names.
- Automation: unattended Claude runs deny anything that would have prompted,
  with a message, instead of hanging on a permission ask.
- Permissions: honour the SDK's `defaultToNo` (Deny focused, bare Enter
  rejects) and `suppressAlwaysAllowRule` hints.

### Fixed

- Mobile: a paired desktop that restarted on a new LAN port is found again
  without restarting the app.
- Mobile: steering a queued Grok send no longer races the send; a running
  turn stays visible in a collapsed project; the keyboard dismisses when
  switching sessions; model / effort picks stay visit-local; git status
  refreshes at turn end; the Grok recap is requested only on return.
- Mobile: light mode no longer flashes dark on mount or after a transcript
  reset; release Android builds reach the desktop over LAN instead of
  silently falling back to relay; adaptive icon sized to launcher masks.
- Session: mobile-created Grok sessions show the Grok icon, and Grok recaps
  persist so mobile history restores them.
- Remote nodes install the same Claude and Cursor Agent SDK versions the
  desktop bundles; the managed pins are now checked against the workspace
  dependencies.
- Terminal: a tab no longer shows up twice when the PTY's created event
  reaches the renderer before the create call returns.
- Codex: a thread whose rollout file is still empty when its metadata is
  first read is retried instead of failing the start.
- Chat: follow-to-bottom stays pinned through tall live turns, and pauses
  only on a real upward scroll — not a horizontal pan.

### Changed

- Codex: adopted app-server 0.154.0. Unknown inbound JSON-RPC methods now
  return method-not-found instead of an empty success; MCP tool-discovery
  errors stay distinct from connection status; OAuth auth challenges on tool
  results become a Sign-in action (not a user-deny). Unselected models are
  omitted so server `config.model` is not overwritten by the picker default.
- Claude Agent SDK 0.3.269; a resumed session renders the current system
  prompt instead of replaying the one recorded on its first request.
- Chat: presenter-owned tools render through dedicated chrome; the live-turn
  label reads "Sending…".

## [0.63.0] - 2026-09-11

### Added

- Release health: SuperOne reports crashes and update adoption, so a bad
  release shows up in monitoring rather than in user reports.
- Remote Control: the companion mobile app is rebuilt from the ground up.
  Pairing leads with the code, the device list reports real reachability and
  finds a LAN route over mDNS, and projects and sessions live in one
  workspace surface — drawer on a phone, sidebar on a tablet — with
  edge-swipe, host-side search, nested collab children and a cross-project
  pinned section. Starting a session runs on the desktop's own selectors.
  The composer is native: mentions (including `@session`, collaborators on a
  bare `@`, and folder browse), slash commands with their output, `/mcp`
  status, `/workflows` runs, status chips, a file browser, queued mid-turn
  sends, the todo list, persisted theme and language, and an English /
  Chinese shell that ships dark by default. Chat is rendered by the
  desktop's own presenters, so tools, subagents and summaries carry the same
  chrome; sessions open progressively from a bounded host projection; files
  and images preview inline and fullscreen with save, share, rotate and
  zoom. Plan approvals, question answers, permission prompts including
  device control, session actions, Codex images and voice transcripts, and a
  host-themed terminal are all handled. The Android app updates itself from
  SuperOne's own CDN; iOS deep-links to TestFlight.
- Worktree: the handoff popover names its scope ("Will carry") only when it is
  wider than the uncommitted work the header already reports — the detached
  case, where the worktree's own commits travel too.
- MCP: browser, computer and device experience is persisted on the executing
  node so remote agents keep reusable procedures across sessions.
- Grok sessions host the x.ai ops the agent already spoke: interject,
  compact, rewind, fork, MCP elicitation, cron inject, and live workflows.
  `/mcp` reports ACP server status, and session recaps can be requested
  automatically or with `/recap`.
- SuperOne's own tools are preferred across harnesses, including Cursor
  (injected on the first turn) and DeepSeek (kept out of the persona
  section). Cursor surfaces host questions and plan approvals as pending
  interactions.
- Claude: a queued message can be steered as "next" without cancelling the
  in-flight tool. Session goals — Codex, Grok and Claude — share one
  indicator and dialog; Claude's `/goal` condition is on that surface.
- Codex delivers async answers as turns.
- Sidebar: the Pinned section follows the selected host.
- Side chat opens at the activity panel's floor and no longer offers to
  cover the thread it forked from.

### Fixed

- Activity panel: the "+" in a group's tab bar opens the new tab in that
  group instead of wherever the active tab happened to be — on a split
  layout the tab used to appear in the wrong pane.
- Activity panel: only the pane sitting on the panel's rounded corner
  carries that radius, so a split no longer notches each pane's bottom
  edge where it meets a divider.
- Codex: launch settings approved in the dialog take effect on the first
  turn. The model chosen for a session survives restoring that session, and
  survives a catalog refresh. Fast mode survives session switches. Answering
  an async question steers the live turn. Turn token totals no longer shrink
  at completion. Fewer duplicate plan approvals on a live session.
- Cursor: context occupancy is derived from run usage, and the plan-decision
  lifecycle survives async turn preparation, rebuilds and out-of-order
  follow-ups.
- iOS Simulator: the preview recovers when CoreSimulator drops the
  framebuffer. Asking to control a healthy, booted simulator could fail with
  `NO_DEVICE` indefinitely, because every stream restarted against the dead
  display found at attach time.
- iOS Simulator: two callers asking for the helper at once no longer clobber
  each other's build on a cold cache, which failed it for both.
- Ctrl+Tab's session switcher opens above the device and browser previews
  instead of behind them, and an expanded preview no longer covers dialogs.
- Picture-in-picture previews stay where the user left them when switching
  sessions, instead of drifting toward the top-left.
- Collaboration inbox notices live in a status-bar popover of unread mail,
  instead of a transcript notice that could arrive after the agent had
  already retrieved it.
- Chat: the compacting timer tracks the compaction, not the render. Built-in
  media artifacts resolve after Markdown parsing. Text after a `<` inside
  math or prose is no longer swallowed.
- Device control: agent-injected text bypasses the guest input method, so
  Pinyin no longer mangles ASCII on iOS or swallows it on Android.
- Sidebar: a collapsed project stays collapsed when switching to a row it
  still shows. The selected row is darker in dark glass mode.
- Goal: a live snapshot no longer replaces text the user is editing.
- Alpha and dev no longer read or overwrite stable memories, apps,
  credentials or harness installs. Stable paths stay `~/.superone`;
  alpha/dev move under `.superone/alpha` and `.superone/dev`.

### Changed

- The browser address bar is taller, with real clearance above and below
  the URL field.
- The iOS Simulator control note now tells the agent how to reach an Expo dev
  client without opening Simulator.app, rather than banning the window and
  declaring build-and-run fine.
- Electron 44 (bundled Node 24.19.0), plus a sweep of dependency majors
  across the docking, terminal, syntax-highlighting and PDF stacks.

## [0.62.0] - 2026-09-05

### Added

- Claude multi-account: SuperOne now discovers every signed-in Claude
  account, shows each one's usage meters in Settings → Providers, and lets
  a session pick which subscription it runs on. Sign-in and sign-out go
  through `claude auth login` / `logout`, and transcripts stay shared
  across accounts so resuming still works. The provider dropdown only
  splits the official row once a second account exists, so single-account
  setups are unchanged.
- Codex: adopted app-server 0.153 — structured async questions, live
  reviewer updates and remote plugin reconciliation. The pinned Codex
  runtime moves to 0.153.2.
- Devices: starting a device and being allowed to drive it are now two
  separate steps. The new `device_boot` tool powers a device on without a
  prompt, so the ~20s cold boot no longer waits on a human, and the
  control prompt appears with the device already on screen. That prompt
  gains an "Always Allow" answer, recorded per device and honoured by
  every later session; grants can be revoked from the device tab.
- Markdown Preview now preserves the HTML a README depends on through the
  edit round-trip: `<kbd>`, heading and paragraph alignment,
  `<details>`/`<summary>`, task lists, footnotes, `<sub>`/`<sup>`/`<ins>`/
  `<u>`/`<mark>`/`<small>`/`<abbr>`, comments, `<picture>`, named anchors,
  and HTML tables with block content in cells. Authored image width and
  height are honoured, and an image inside a link no longer opens the
  lightbox over the link prompt.
- Usage popover: the Claude and Codex gauges now use the harness brand
  lockup as their title and name the account whose quota is being spent —
  the Claude account, or the ChatGPT account for Codex sessions not
  billing a third-party key.

### Fixed

- Markdown Preview no longer corrupts files it saves: code fences
  accumulated a blank line on every save, a bare `-->` inside a fence
  duplicated surrounding text, emphasis spanning two text nodes was
  reopened mid-span, and a link mark on an image (or an explicit `alt=""`)
  was dropped.
- Usage: per-model weekly windows are read from Anthropic's new scoped
  `limits` rows, so Fable's weekly window appears instead of nothing.
- Usage: every rate-limit gauge is one width, so the popover no longer
  resizes depending on which harness the session runs on.
- Chat: the compact boundary anchors on the live reply, so goal-mode
  threads no longer hide completed turns that were never compacted.
- Chat: Codex threads with voice history interleave typed and realtime
  turns chronologically instead of replacing the transcript with the
  voice view.
- Codex: tool rows left in flight when a turn is interrupted are now
  sealed, in both the writers and on load, so an interrupted turn stops
  rendering a tool as forever running. Existing affected messages heal
  when read.
- Computer Use: AX calls are bounded by an explicit messaging timeout, a
  wall-clock budget on window listing, and concurrent dispatch of
  read-only RPCs, so an app that is quitting or hung can no longer stall
  the helper past the host's 30s timeout. Five frozen apps now take 3.7s
  instead of 31.7s.
- Computer Use: the software cursor no longer flickers during `observe`
  and `wait_for`.
- Browser: loaded pages get a real browser canvas — white, or dark for a
  dark colour-scheme document — instead of bleeding the app's vibrancy.
  Screenshots, annotations and recordings are flattened onto the same
  canvas, so captures no longer carry a transparent hole.
- Sidebar: the session list holds its order and keeps the rows that matter
  on screen. Sessions wanting attention and scheduled sessions are no
  longer buried behind the pagination cutoff, and switching to an idle
  session no longer reorders the list under the cursor.
- Sidebar: harness marks stay legible on a selected row in light mode.
  Each mark gains a hairline outline derived from the row's own fill, the
  Grok mark follows the theme foreground instead of a hardcoded ink that
  disappeared against the dark sidebar, and Codex's background status no
  longer paints a dark square over itself on a selected row.
- Remote nodes are served the current computer-use tool contract — the
  descriptor copy had drifted and lost `computer_snapshot`'s TOON outline
  semantics entirely.
- Desktop: the variant icon is preserved after startup.
- Widget guidelines no longer contradict themselves on emoji, and no
  longer name Claude in text shipped to every harness.

### Changed

- Permission popovers share one width across every harness, so the menu
  no longer resizes when switching harness.
- The selected sidebar row uses a calmer brand fill. It used to ride the
  sRGB gamut ceiling, so its saturation surged or fell depending on the
  brand hue.

## [0.61.0] - 2026-09-03

### Added

- SuperOne now ships as two side-by-side apps built from one codebase:
  SuperOne and SuperOne Alpha. They carry separate bundle ids, install
  directories, data directories, harness runtimes, Computer Use helpers and
  update feeds, so both can be installed at once and neither can overwrite
  the other's sessions or credentials.
- Notifications: an OS notification is raised when a session blocks on a
  human — permission requests, questions and plan approvals — and is
  withdrawn as soon as the interaction is answered anywhere. Its wording
  comes from the same source as the sidebar's "waiting on you" chip, so the
  two cannot drift.
- Onboarding: turning notifications on is an explicit switch on the welcome
  step (macOS only), so the system authorization prompt arrives with context
  instead of during the first blocked task.
- Settings: the stable app's Updates card offers the Alpha build.

### Changed

- The per-user update channel selector is gone, along with the never-published
  beta channel. Switching lanes is now "install the other app".
- Settings: the four per-kind notification toggles moved behind a disclosure,
  collapsed by default, with a count shown when any have been customised.
- Chat: the synthetic "agent was woken by a background task" transcript row is
  removed. The wake still reaches the agent; it just leaves no visible row.
- Chat: Codex Fast mode on the collab confirm card is now a lightning glyph in
  front of the model name instead of a labelled switch that wrapped the row.

### Fixed

- Auto-update: every user who had ever picked an update channel was running
  with downgrades allowed, because electron-updater's channel setter
  force-enables `allowDowngrade`. Removing the runtime channel closes it.
- Collab: a session launched with a third-party provider no longer reverts to
  the default harness model. An `apiProviderId` that is not a valid credential
  id is rejected at launch with a message naming the valid ids.
- Chat: a compact boundary no longer takes the running footer off the live
  reply.
- Chat: a mention query now highlights the leading `@` in the handle.
- Browser: with the CDP setting on, element screenshots are no longer a blurry
  upscale of the picture-in-picture surface. Every screenshot goes through the
  renderer path and keeps full 2x density.
- The harness runtime store, the Computer Use helper identity and the
  closed-lid power lease are scoped per build, so two installed variants
  cannot clobber each other.

### CI

- New `prune-releases` workflow deletes archived R2 versions, refusing any
  version a live pointer manifest still names.
- `promote` and `set-latest` are reworked around variants: each variant owns
  one R2 prefix, and `set-latest` gained a `legacy_root` bridge that pulls
  pre-variant clients onto the stable app.

## [0.60.2-alpha] - 2026-09-02

### Added

- Codex: the realtime voice indicator now shows what the call is actually
  doing. The cloud mark carries an audio glyph and four activity states —
  listening, user speaking, thinking, assistant speaking — with concentric
  cloud-shaped waves that ride the live microphone level. The level comes
  from an analyser tapped off the already-open capture stream, so it adds no
  second microphone request and routes no audio anywhere.
- Chat: an active voice turn's Detail disclosure shows elapsed time while the
  delegated work is still running, so a long Codex task under a spoken turn
  reads as in-progress rather than stalled.

### Fixed

- Sessions: a removed git worktree is now detected by its repo link rather
  than by the directory existing. `git worktree remove` routinely leaves the
  folder behind — one untracked file defeats removal, and a harness still
  running in the old cwd can recreate one (`.claude/.cc-writes` is the
  observed case). The husk passed the old `existsSync` check, so the session
  stayed writable against a cwd with no repo and every tool call failed with
  a confusing "file not found" instead of the session going read-only. Paths
  inside the project checkout are exempt, since a collaboration child may
  legitimately record a `worktreePath` there.
- Desktop: the mini session window shows the focused session alone instead of
  attempting a mosaic. The mini shell is one chat column wide, so tiles could
  not lay out and their per-tile chrome collided with the mini header's
  restore button. The mosaic tree is left untouched in the store, so
  unfolding back to the full window returns to the grid you left.
- Chat: unfinished delegated work stays pinned to the live edge of a voice
  transcript. Speech continues while that work runs, so anchoring the detail
  block to its originating turn pushed newer speech below an older, still-open
  block.
- Chat: the todo popup no longer overlays the realtime voice timeline, and the
  permission prompt is placed below the voice indicator rather than on top of
  it.
- Codex: a realtime voice session is now instructed to delegate only through
  the SuperOne collaboration tools rather than Codex's native child-agent
  tools, so a spoken "have someone else do this" can pick Codex, Claude Code
  or any configured harness and stays user-approved and visible.

### Changed

- Website: the marketing site is rebuilt around the four product pillars, with
  a features hub, marketplace and changelog, long-form docs for collaboration
  and the shared tool surface, and engine pages for Cursor, OpenCode, DeepSeek
  and ACP. It previously described a two-engine app.

## [0.60.1-alpha] - 2026-09-02

### Added

- Codex: realtime voice announces when it is actually connected. The composer
  button used to flip to its stop state as soon as the SDP answer arrived —
  before ICE and DTLS finish — so someone invited to speak was often talking
  into a channel that could not yet carry audio. The cue now fires on
  `connectionstatechange === 'connected'`, the point where media can flow, as
  a synthesized chime (a sawtooth shaped by fixed vocal-tract formants).
  Capture is held closed for the cue's duration so voice-activity detection
  cannot mistake it for speech, and a session negotiating a call now shows a
  connecting screen and a live indicator instead of the harness picker.
- Codex: spoken turns and the Codex work they delegate render as one ordered
  transcript. Entries carry `codexTimeline` metadata — a provenance tag, the
  provider position once Codex publishes one, and a local event order used
  until then — so live items, provider snapshots and reloaded history
  reconcile onto a single sequence instead of racing to append. The chat
  collapses each turn's delegated Codex work into that turn's own Detail
  disclosure; the raw backing thread stays reachable in development through a
  title-bar toggle.

### Fixed

- Claude: ambient housekeeping tasks no longer wedge a turn in background.
  Tasks the CLI starts on its own — a live-update watcher, any
  `skip_transcript` task — never report a terminal status, but were registered
  in `activeBackgroundTasks` like real work, so one of them held the session
  in `background` indefinitely: a running indicator in the sidebar and a
  suppressed chat empty state. Both event mappers now filter on the `ambient`
  flag added in Agent SDK 0.3.247. Genuine background work is unaffected.
- Claude: the subagent retry badge survives SDK heartbeat ticks. Since Agent
  SDK 0.3.257 an Agent tool call emits the same periodic `tool_progress`
  heartbeat other long tools do; both mappers dropped the new `heartbeat`
  field, so the renderer read it as an ordinary progress tick and retracted
  SubagentRetryBadge while the subagent was still backing off. `heartbeat` is
  carried through to AgentEvent, and only a real tick clears a retry.
- Updater: update state is replayed to a late or reloaded renderer. The
  startup check usually resolves before the renderer mounts its
  `onUpdateEvent` listener, and `webContents.send` drops the event when nobody
  is listening, so the sidebar update pill often never appeared until the next
  launch. The main process now keeps the last emitted event and exposes it
  over `UPDATER_GET_STATE`; the renderer subscribes first, then applies the
  snapshot only while still idle. The updater is also re-pointed at the live
  window from `createWindow`, so a window recreated via macOS activate no
  longer drops every later event.

### Changed

- Upgrade Claude Agent SDK to 0.3.257 (from 0.3.246), moving the four pins
  that must stay in lockstep: the desktop and CLI dependencies, the
  `@superone/claude` harness package, `CLAUDE_SDK_VERSION`, and
  `OFFICIAL_CLAUDE_SDK_VERSION`, which managed installs resolve at runtime.

### Performance

- Codex: a command item's aggregated output is capped at 256 KB. Codex
  re-emits a command execution item in full on every output delta, so an
  unbounded `aggregatedOutput` made streaming one command O(total²) and put
  the whole buffer into persisted message metadata — a single `rg` over a
  large tree was enough to stall the main process. The cap keeps the head
  rather than a trailing window, because the renderer transport derives deltas
  with `startsWith`.
- Desktop: the size of a single event-trace row is bounded. The dev trace
  serialized whatever it was handed, and Codex re-emitting a command item on
  every delta meant tracing one large `rg` wrote thousands of multi-megabyte
  rows through a synchronous better-sqlite3 insert — enough to stall the main
  thread and exhaust the V8 heap. Long strings are capped inside the JSON
  replacer, with a row-level backstop for payloads that are large by breadth.

## [0.60.0-alpha] - 2026-09-01

### Added

- Codex: a Fast Mode default. `agentPreference.codex.defaultFastMode` (absent
  means off) is settable from the Codex settings page and from the agent
  itself through the `agent-codex` config domain, new sessions map it onto the
  model's advertised Fast service tier, and `session_collab_request` now
  carries `config.fastMode` so an approved Codex agent inherits it — the
  approval card shows the toggle and disables it on models without the tier.
- Chat: side chat — an ephemeral fork of the live conversation that shares its
  context without writing back to the parent session.
- Chat: a question addressed to you stays visible when a turn collapses.
  `AskUserQuestion` now follows the same pinned rule as `widget_show` instead
  of being folded into the Detail section alongside ordinary tool calls.
- Sidebar: long session titles scroll on hover, reusing the mini-app
  description marquee. The derived-title fallback also rises from 100 to 200
  characters, and the seven places that each hard-coded 100 now share one
  constant.
- Browser: the agent can close browser tabs.
- Codex: realtime prompt injection placeholders.
- Codex: voice sessions are persisted locally.

### Fixed

- Codex: voice and text turns render in one transcript. The separate realtime
  timeline view and its header toggle are gone; background work a voice call
  delegates now streams in as it happens instead of appearing only once the
  call ends, `<realtime_delegation>` wrapper messages no longer show up as
  user input, and realtime history pages in full rather than stopping at the
  last 100 entries. Ending a call and immediately typing no longer splits the
  turn in two with the finishing voice turn wedged between the halves.
- Chat: a queued message no longer stays stuck at the bottom of the chat after
  its reply has streamed in. Codex's own queue branch skipped the
  `queued_message_consumed` signal the renderer needs to un-park an
  optimistically queued bubble.
- Session: message ids are minted from a UUID instead of `Date.now()`. Two
  sends inside one millisecond produced the same id, and because Codex keys
  its durable queue by that id, one of the two was silently dropped.
- Claude: a third-party provider model mapping no longer 404s on models the
  official catalog lists with a 1M context. The alias-side `[1m]` marker is
  dropped before the id reaches the SDK; mapping slot ids explicitly set to
  `[1m]` are untouched.
- Providers: the plan tab bar orders plans by how many keys each holds and
  defaults to the busiest one, so a provider whose keys live on a non-first
  endpoint no longer resets to the wrong plan on every visit.
- Desktop: browser, mini-app and device webviews stay off screen while the
  mini-window fold hides the Activity panel, instead of painting over the
  folded chat window at their pre-fold size.
- Markdown editor: images and raw `<video>` / `<audio>` survive the WYSIWYG
  preview round-trip. They were dropped on the way in and, because the same
  doc is serialized back on autosave, typing in the preview also deleted the
  syntax from the file on disk.
- Chat: the harness picker no longer undoes a manual pick.
- Chat: voice sessions can be deleted and get titles.
- Chat: realtime voice transport prefers TCP.
- Codex: accumulated stderr is kept out of failed turns.
- Session: voice works after a cold backend startup.
- Harness: runtime tarballs are extracted with node-tar.

## [0.59.0-alpha] - 2026-08-28

### Added

- Codex: realtime voice with a live transcript timeline. Official-account
  sessions stream audio over the Codex app-server WebRTC path, while durable
  history stays sourced from the thread timeline, so a voice-only session
  survives a reload with both its timeline and backing thread intact.
- Codex: aligned with Codex 0.150.1 — the replaced auth command flows are
  routed to their new equivalents, and voice timeline entries tied to a thread
  are persisted.
- Codex: managed browser and computer-use policy is now enforced for Codex
  sessions.
- Browser: the phase-oriented compact tool surface is what every harness sees.
  The 30 per-verb primitives stay callable, so old transcripts, saved actions
  and host-actions keep resolving — only the advertised list changed. A
  multi-step `browser_act` now renders as its own `act` row summarising every
  step instead of being reported under its first action's verb.
- Browser: configurable download directory. A new `browserDownloadDir` setting
  (empty = the OS Downloads folder) with a folder picker, plus an optional
  `dir` on `browser_download` so the agent can drop a file straight into the
  project it is working in. Name collisions are numbered atomically
  (`report (1).pdf`).
- Chat: prose and widgets stay visible when a turn collapses. A finished turn
  is partitioned into ordered runs — mid-turn narration and `widget_show`
  results are pinned where they appear, everything else joins the adjacent
  collapsed run, and one Detail toggle restores the turn's real order.
- Activity: the tab strip scrolls with a trackpad in either direction, with a
  scroll-driven edge fade and no dead spots between tabs. Panel-scoped
  keyboard shortcuts keep working after the first use, and Cmd +/-/0 zooms the
  page while it holds focus.

### Fixed

- Chat: tool rows no longer shimmer after a turn ends. A turn that finished
  without a tool_result — including a steer, which aborts the in-flight call
  — left rows spinning ("Taking snapshot…") and persisted them that way. Both
  the renderer store and the main-process runtime now seal in-flight rows
  through the same shared path, so the persisted transcript matches what was
  on screen.
- Chat: the composer no longer swallows draft writes it did not make. Editing
  a queued message left the composer empty, and the same failure hit every
  external writer (the commit button, the app-drawer prompt, widget fill-in,
  mini-app writes). Restoring a queued message also keeps its mention chips
  and newlines.
- Desktop: the markdown editor caret no longer jumps when the editor echoes
  its own draft back.
- Browser: picture-in-picture screenshots are captured at full resolution
  instead of upscaling a stale low-resolution guest surface.
- Browser: screenshots are downscaled only by whole factors, and the width cap
  is compared against CSS pixels rather than physical ones — an ordinary
  retina capture now passes through untouched instead of being resampled by a
  fractional factor that smeared text.
- Browser / Computer Use: picture-in-picture lifecycle is unified — dismissal
  is tracked per target, there is one restore control for hidden previews,
  native capture resolution adapts, and streams retire when their target
  window closes.
- Computer Use: the viewfinder is no longer claimed when the PiP helper
  declined to show the window, which used to strand a stale owner that the
  next claim had to fight.
- Sidebar: dragging external files over the file tree paints one drop
  indication instead of two stacked masks, and the overlay no longer outlives
  the drag when auto-scroll or hover-to-expand unmounts a row mid-gesture.

### Changed

- Codex: the managed runtime pin moves to 0.150.1, matching the bundled
  integration.
- MCP: always-loaded tool prose moved behind `read_manual`. Tool descriptions
  are billed every turn whether or not the tool is called, so only the "read X
  before doing Y" triggers stay inline; the rest is now on-demand, with new
  manuals for automation, devices and browser.
- Browser: the `browserToolSurface` setting is retired. Resolution is
  env-or-default, with `SUPERONE_BROWSER_TOOLS=legacy` left as a debug escape
  hatch.
- Docs: the product framing is restated across README, site metadata and the
  intro scene — integrate every harness on one surface, extend each with
  SuperOne's own tool surface, let sessions collaborate across harness
  boundaries, and build agentic apps.

## [0.58.0-alpha] - 2026-08-27

### Added

- Browser: WebMCP page tools. With the new Browser setting on, the agent can
  list and call tools a page registers via `document.modelContext`, read from
  an isolated world so the page's own scripts cannot hijack them. Page output
  is wrapped as untrusted content before it reaches the model.
- Browser: page tools are gated on trusting the site — a decision kept out of
  the harness permission modes, because "do I trust this website" is a question
  about a third party rather than about how much rope the agent was given.
  Trust pins each tool's description and schema, so a page that re-registers a
  name with a different implementation prompts again. Grants are listed and
  revocable in Settings → Browser.
- Browser: page tool listings and calls have designed chat rows — the page's
  favicon in place of a globe, the tool catalog with clamped descriptions, and
  the sentence describing what the call set out to do.

### Fixed

- Chat: an MCP tool's result is unwrapped once from its reply envelope, which
  also restores snapshot output, download counts and action counts on
  already-persisted sessions.
- Browser: the automation viewfinder stays on the last operated tab between
  tool calls instead of blanking for a frame on each one.
- Collab: the request panel reads Cursor and dsh model catalogs from their own
  harness cache instead of falling back to OpenCode's — which previously left
  it offering no models at all, or the wrong harness's.

## [0.57.5-alpha] - 2026-08-26

### Added

- Settings: tiered power modes — sleep prevention moved out of Remote
  Control so it applies whenever SuperOne is open, with the legacy remote
  toggle migrated and closed-lid operation behind a confirmation.
- Providers: endpoints are addressed by route instead of a stored base URL.
  The site root lives once on the plan (or on a key that overrides it) and
  each endpoint carries only the paths that differ from its protocol default.
- Providers: relay endpoints are identified by the path they publish rather
  than guessed from model ids, so one relay root can serve Sora, Ark and
  New API video wires side by side.
- MCP: config tools can manage a key's site root and per-protocol routes.
- Claude: Stop aborts the current turn only, leaving background agents,
  workflows and Bash to their own per-task stop controls.
- Add project: Local Folder opens the native Finder / File Explorer picker,
  and a pasted repo link continues to the clone destination.

### Fixed

- Claude: a turn failure lands on the message that caused it instead of
  whichever turn is current when the result arrives.
- Claude: a turn stays open while queued sends are still pending, so the
  composer and the Stop button no longer flicker between queued turns.
- Claude: steering a queued message no longer flags the turn it steered as
  aborted.
- Chat: the running-command footer retires once the turn produces output,
  instead of labelling every slash command for its whole run.
- Chat: a file citation renders its line range instead of stranding it on
  the path, and a file chip takes its icon from the path rather than from a
  prose link label.
- Providers: stored endpoint base URLs migrate to routes through a verified,
  byte-identical conversion.
- Providers: a model a relay publishes on two wires is listed under both,
  with vendor-official video wires outranking a relay's own.
- Providers: a custom platform's favicon shows in every provider picker, not
  just the settings page.
- Scheduled send: a delivered row retires when its text lands, so the
  composer no longer holds a stale "Send at …" chip that blocks steering the
  turn that schedule started.
- CLI: a killed terminal no longer writes its exit to an already-closed
  database.

### Changed

- Claude Agent SDK upgraded to 0.3.246; reading a PDF no longer pushes its
  base64 payload through the legacy turn-event stream. Managed installs —
  remote nodes and the registry-installed CLI — pin the same version.
- Providers: the New API video wire is named after New API rather than
  labelled "Relay Video".

### Tests

- Providers: video routing is covered for a relay serving two wires — the
  vendor-official wire wins by default, an explicit binding overrides it,
  and a model id overrides the binding.

## [0.57.4-alpha] - 2026-08-25

### Added

- Desktop: mini windows fold and unfold in place, keeping chat mounted so
  content reflows without a reload flash.
- Chat: queued Claude follow-ups stay editable until the active turn
  settles, and queue entries can be converted into active-turn steering
  for Claude and Codex.

### Fixed

- Claude: exhausted usage windows now surface as turn failures with the
  resume-on-reset offer, instead of looking like a successful turn.
- Chat: switching sessions restores that session's model and effort
  instead of resetting to the catalog default; Codex context window and
  todos also restore on both lazy and cold loads.
- Chat: collab send status no longer implies a recipient, and snapshot
  progress text no longer trails off with ellipses.
- UI: Claude icon silhouette stays continuous at fractional sizes.

## [0.57.3-alpha] - 2026-08-24

### Added

- Desktop: records agent actions consistently across interactive surfaces,
  and unifies agent picture-in-picture previews.
- Projects: adds editing for project names and workspace folders, with those
  folders passed to every harness turn.
- Chat: adds a dedicated tool row for `ListAgents`.

### Fixed

- Session: uses actual turn state rather than the send call to determine
  liveness, preventing premature lifecycle changes.
- Codex: attributes usage to the model resolved by the server.
- Desktop: inserts simulator text reliably without relying on Command-V.
- ACP: preserves complete `computer_use` tool results.
- Computer Use: reads Electron accessibility trees correctly.
- Projects: serializes concurrent folder updates, keeps workspace folders
  authoritative, and applies directory changes consistently across ACP and
  node-backed sessions.
- Chat: keeps a scheduled message armed from a new session.

### Performance

- Computer Use: compacts accessibility trees and encodes the outline in a
  more compact table format before sending it to the agent.

## [0.57.2-alpha] - 2026-08-23

### Added

- Chat: messages can now be scheduled directly from the composer. Scheduled
  text remains editable, survives app restarts, and can be queued for shortly
  after a provider usage limit resets.
- Light theme: brand fills now use hue-aware sRGB chroma limits and
  contrast-derived foreground colors for stronger, more consistent branding.

### Fixed

- Browser tabs attach and navigate normally again instead of being rejected by
  the mini-app WebView security guard.
- Terminals immediately reapply the active theme when their panels remount, so
  text colors no longer remain stuck in the previous light or dark scheme.
- Sessions reap idle remote harness processes while preserving resumable state,
  and remote projects no longer prewarm a local Claude process.
- Built-in chat mentions appear before collaborators in the mention menu.
- Grok no longer creates an empty auto-wake message after a completed response.

## [0.57.1-alpha] - 2026-08-23

### Added

- Mini-apps: a host stays alive after its last panel closes only when the
  manifest declares `background: true`. Everything else is released with
  the panel and comes back if the agent calls a tool later. Quit
  confirmation and the project sidebar group now key on that flag instead
  of `context.setStatus()`, and the group is labelled **Background apps**.
- Mini-apps: `toolSlug` is gone. `appId` is the only tool identity;
  leftover `toolSlug` on already-installed manifests is stripped so the
  strict schema does not reject them.

### Fixed

- Sidebar: a mini-app host row no longer grows by 2px on hover (the
  status text swapped for a slightly taller stop button and shifted every
  row below it).
- Packaged Linux/macOS builds unpack `@img/sharp-libvips-*`. Those
  packages ship `.so`/`.dylib`, not `.node`, so they stayed inside the
  asar and sharp could not load libvips.

### Performance

- Packaged app is smaller again. Renderer-only packages already inlined
  by Vite (mermaid, pdfjs-dist, katex, recharts, `@lobehub/*` and
  friends) are excluded from the asar, and TypeScript sources, tests,
  docs and better-sqlite3 C sources are stripped from `node_modules`.
  afterPack now fails the build if a dynamically loaded must-ship module
  is missing. Measured on macOS arm64: 792 MB → 558 MB (app.asar 410 →
  211 MB).

## [0.57.0-alpha] - 2026-08-23

### Added

- **Android devices** — emulators and physical phones now sit beside iOS simulators in one device picker, reached through adb. The agent observes and operates them with the same five `device_*` tools it uses for a simulator, and the panel streams live video with touch, text, hardware keys (including Android's Back and app-switch) and screenshots. Registration is gated on an SDK probe, so a machine without the Android SDK sees exactly what it saw before. Emulators SuperOne starts run windowless and are shut down with the app; a phone on someone's desk, or an emulator started from Android Studio, is left alone. Screen recording is refused by name rather than offered and failing.
- **Mirrored iPhone as a third device provider** — macOS iPhone Mirroring, reached through the Computer Use helper that is already signed and already granted Accessibility and Screen Recording. Its screen is read by OCR, because accessibility genuinely cannot see into another app's window, and every capability it cannot honour — rotation, stream quality, hardware keyboard — is disabled rather than approximated.
- Device picker: when nothing is available it now says what could be there and what stands in the way, resolved in main from a fresh probe at the moment you act on it rather than when the menu opened.
- **A session can hold several devices at once** — a client build on one phone and a merchant build on another. Each Device tab is its own instance with its own picker, a new tab preselects a device that is running and free (a recently used one otherwise), and closing a tab releases only that tab's device.
- `device_act`, `device_query`, `device_snapshot` and `device_wait_for` take an optional `device`. With one device in hand it can be omitted; with two it is required and the refusal names both — guessing there does not fail loudly, it taps the wrong app while the agent believes it is in the other one.
- `device_launch` is replaced by a discovery/redeem pair: `device_list` browses a tiered catalog and `device_request_control` asks for one named device through the standard permission prompt. Measured against a 117-device machine, the first call costs 99 tokens where the old flat catalog cost ~3950; ids appear only where they are actionable, and devices this project has already driven are offered first.
- Device agent: recognized on-screen text is now grafted into the app's own accessibility tree instead of replacing it, so a screen that names its chrome and leaves a hole in the middle — Safari with a page in it, a game canvas in a native shell — keeps its working Back button and gains a readable body. Those nodes carry `source: 'ocr'`, and `press` is refused on exactly them.
- **The floating preview is one shared slot.** A device, a browser tab and Computer Use's native window could each put a picture-in-picture on screen and each decided alone. There is now one preview showing whatever the agent touched most recently; expanding it — or shrinking it back rather than dismissing it — pins it, so an agent that then touches something else cannot yank it away.
- A bound device appears as a phone lying on the chat when the Activity panel is not up: movable, resizable from any of eight edges and corners, dismissable, and clickable to expand into an operable overlay.
- Chat: `ReportFindings` gets its own tool block. Each finding reads as its rank, a dot separating CONFIRMED from PLAUSIBLE, the claim, and a file chip that opens the file at the line; expanding one adds the full summary and the failure scenario. It used to fall through to the generic row as a wrench and a truncated blob of JSON.
- Codex: adopted app-server 149. A message sent while a turn is running now becomes a durable queued turn — start, edit or delete it from the queue — rather than steering the live one, MCP servers are supported, and the usage gauge reports thread tokens and estimated credits for the current thread.
- DeepSeek: **image input actually works now** — DeepSeek published its first vision route, `DeepSeek V4 Flash Vision (Exp)`, and it is offered in the model picker beside V4 Pro and V4 Flash. The attachment path has been wired since the multimodal work; what was missing was a model that accepts pictures. The two text-only routes still refuse an attachment up front, naming what could not be sent.

### Changed

- **Mini-apps are now a Node host plus rendering WebViews.** `manifest.main` names a Node module that runs in a dedicated utility process; `activate(context)` registers tool handlers and owns all computation, and WebViews only render. Agent tool calls go straight to the host, so a tool no longer depends on a mounted panel — `waitForAppReady`, lazy panel opening and the whole ready gate are gone, along with `superone.fs` / `git` / `db` / `kv` / `peer` and the background worker shell. Apps that need data use Node directly, or `context.workspaceState` / `globalState`. `context.agent.*` (prompt, context card) and `context.host.*` (toast, revealInFolder, openExternal, clipboard) are Node-side, so a background app can reach the user with no panel open; anchored surfaces — tooltip, context menu, popover, drag — need a rect only the WebView has and stay in `superone.ui`. **Existing mini-apps have to be ported.**
- Pinned Codex CLI moves to `0.149.0`.
- DeepSeek: upgraded `dsh` to `0.1.1-rc.2`.
- DeepSeek: conversations run far longer before compacting. SuperOne declared a 128k context window for models DeepSeek publishes as 1M, and that number is what the auto-compaction threshold is derived from — so a healthy conversation was being summarised away at roughly an eighth of the model's actual capacity. The capacity now comes from the harness rather than a hardcoded guess.
- DeepSeek: an image is no longer refused for being large. The old limits rejected an ordinary phone photo outright — 3.5 MB, or any side over 2000px. A picture up to 20 MB and 8192px a side is now accepted and stored downscaled once, and switching a conversation from the vision route to a text-only one leaves the earlier images as placeholders instead of failing every turn after.
- Device ids now carry the provider that reaches them (`ios-sim:`, `android:`) rather than the platform they run. Bare udids and older `ios:` ids are normalised on read, so remembered devices and recents keep working.
- The "+" menu collapses iOS Simulator and Android into one **Device** entry — both opened the same tab, whose picker already spans every platform.
- Apple's Simulator.app is kept hidden while SuperOne owns a device it booted itself, including when `flutter run` / `expo run:ios` / Xcode relaunch it.
- **The app bundle is about 20% smaller.** Third-party sourcemaps are no longer packaged — electron-builder includes `node_modules` implicitly, so every dependency's `.map` shipped too, 222 MB of it, and nothing in a packaged build reads them. Native packages built for the other CPU architecture are dropped as well, which the packaging step already did for the harness runtimes but not for the image and canvas libraries. Measured on macOS arm64: 1.0 GB to 792 MB.

### Fixed

- Packaged builds could not be produced at all: the mini-app refactor renamed the MiniApp Host entry module, but the electron-vite input kept the old name. Dev, tests and typecheck all bypass rollup's entry resolution, so nothing caught it.
- Android over wireless adb: the preview froze for tens of seconds at a time. Not bandwidth — WiFi delivers a stall as a catch-up clump, which blew through the renderer's decode-queue guard, and tripping that guard drops every frame until a keyframe, which this encoder left 26.5 seconds apart. Both ends moved: a larger queue limit and a keyframe interval asked for explicitly. Measured on a Xiaomi 15 Pro.
- Android input was refused and nothing said so on phones that deny the shell user `INJECT_EVENTS` — Xiaomi, Redmi and POCO ship that way until "USB debugging (Security settings)" is on. The control socket accepts every message and acts on none, so the refusal is now read from the server's own log and reported instead of returning ok.
- A screen with no readable accessibility tree — anything playing video, where `uiautomator dump` never sees an idle UI — failed everything around it. `device_act` reads back after its batch has run, so a tap that had already landed came back as a tool error and the agent tapped again. Observation now degrades to pixels wherever the tree is a bonus and refuses only where the tree is the answer, and the refusal says UNSUPPORTED instead of sending the agent off restarting adb.
- The Android preview never produced a first frame: scrcpy states the stream's parameter sets exactly once, so a decoder built from any later keyframe had no dimensions and silently emitted nothing. The parameter sets are held and stamped onto every keyframe, and the codec string is read off the stream's own SPS instead of hardcoded.
- One Android connection now serves every viewer. A panel opening onto a stream the agent had already started used to attach a private decoder that never saw the config packet, and waited forever for a picture.
- Switching a session to another device left the old connection in place, so the panel showed the previous phone and sent touches to it. Taking a device from another session now closes that session's connection too, and tells it what happened instead of leaving it on a stale frame still reading ready.
- Switching devices left the previous device's picture on screen — indefinitely on iOS, whose helper is damage-driven and produces no frames at all on an idle simulator.
- Typing Chinese, emoji or backspace into an Android device evaporated: the server reverse-maps raw text input through the virtual keyboard's KeyCharacterMap. Each string now travels the channel the guest can actually receive it on.
- Real Android phones were labelled with a vendor part number instead of the name on the box, and an unanchored `car` pattern matched the `car` inside `nosdcard` — which is what `ro.build.characteristics` reads on a great many ordinary handsets, every one of which was filed under Android Auto.
- The simulator preview flashed black for about half a second when moving between its Activity tab and the floating preview. Both surfaces now render into one persistent host layer, and the decoded picture is owned outside React, so a switch is a change of coordinates rather than a teardown.
- Browser: CDP-driven automation left keyboard focus inside the guest page, so the user's next keystrokes went into the page instead of the app.
- Grok: a wire tool name arriving on the first streaming chunk was painted as a generic Running chip — including tools that should stay hidden — and child-session deltas landed on the parent transcript.
- Chat: a Grok `wait_for` kept shimmering under an Interrupted footer. Interrupt only flipped the message status, leaving in-flight tool rows streaming.
- Sessions: `session_collab_send` / `session_collab_start` still resumed a peer whose worktree directory was gone, running the agent against the fallback project checkout.
- iOS Simulator: Chinese could be started in the preview but never finished, and the first letter of every pinyin word landed on the device as a latin character. The composition is left alone until it ends, and printable characters come from the browser's own verdict that a keystroke was literal text. Option combinations and dead keys (é) reach the device as a side effect.
- Chat: findings in a `ReportFindings` block used a fixed pixel size, so they ignored the chat zoom scale.
- The Activity panel could shrink to 360 while the device group demanded 400, so dockview laid the group out oversized and clipped the right of the device.
- DeepSeek on Windows: the `minimal` preset composed no shell the platform could run. SuperOne vendors dsh's preset files and the copies had drifted a release behind, missing the PowerShell stack upstream added for Windows.

### Performance

- Device routing asked each surface for its state and took the first one holding a device. On iOS that reading spawns `simctl list devices --json` — a quarter-second of talking to CoreSimulatorService — in front of every panel call, including one input per 8ms of a drag, so dragging a finger across the simulator queued ~125 subprocess spawns a second. Routing is now a map lookup.
- `device_wait_for` re-observes every 200ms and each observation re-ran OCR — a few hundred milliseconds, a dozen times over, against identical pixels. Recognition is keyed on the frame hash.
- Android settling reads the tree exactly once, on the frame that stopped moving, rather than sampling tree and pixels together: `uiautomator dump` costs 2.4-2.5s, so the iOS strategy would have been ~17 dumps and 40 seconds per snapshot.

## [0.56.0-alpha] - 2026-08-21

### Added

- iOS Simulator: a session-scoped Activity panel that previews and drives a booted simulator — multi-touch, trackpad scroll/pinch/rotate, hardware keys, orientation, IME text, screenshots and screen recording, rendered with Apple's own DeviceKit artwork (drawn CSS shell for models Xcode ships no chrome for). The private CoreSimulator/SimulatorKit surface lives in a helper shipped as source and compiled on demand against the user's Xcode, so a toolchain upgrade degrades the capability probe instead of breaking the app. Frames stream over a MessagePort as H.264 through WebCodecs where VideoToolbox is available, PNG otherwise. Untypable text (Chinese, emoji) is written to the device pasteboard and replayed as Command-V; rotation rides the workspace port, so it works even where HID refuses to bind.
- Agent tools for the iOS Simulator across the local and remote MCP surfaces: stable accessibility snapshots, ref-based actions, waits and gesture synthesis, with device state scoped per chat session and cancellation propagated through polling and in-flight gestures.
- Device agent: when an app exposes no usable accessibility tree, on-screen text recovered by OCR is presented as a normal UI tree, so refs, queries, `textContains`, waits and centre-of-bounds tapping work on WebViews, game canvases and screen-reader-only trees. Settling now fingerprints both the tree and the framebuffer, so a label change nothing moved for and a crossfade with no tree change are both detected.
- Codex: ChatGPT account management — browser and device-code sign-in plus logout, on local and remote nodes. Actual app-server account state is reported separately from the preferred auth mode, so settings no longer present a default preference as an active login.
- Grok: `/goal` now has host chrome — a goal dialog, a status indicator, and pause/resume/clear from the chat bar, instead of a passthrough prompt that looked like a no-op.
- Chat: an artifact can now be opened from its tool row. Each Artifact action names itself and the published URL rides a clickable chip beside it — previously every call rendered as a bare "Artifact" and the URL was buried in the monospace result body. The link is live while the call is still streaming, and modifier-click opens it in an in-app browser tab.
- Chat: a running local slash command is now visible in the footer while it produces no output, and the stall heuristic is suspended for its duration, so a long `/code-review` no longer turns the footer and sidebar amber then red.
- Chat: report-producing slash commands (`/code-review`, `/security-review`) keep their output in the transcript as markdown instead of being replaced by "Command executed." with the text stashed in a popup.
- Chat: a subagent launched by a slash command now gets a Task block to render into, so its progress is visible instead of the run appearing frozen for minutes.
- Chat: file chips and tool-row file chips gain a "Preview in browser" action that opens the file in the in-app browser.
- Files: remote project trees gain a manual refresh button — remote roots have no file watcher, so files created mid-turn used to stay invisible until the session went idle. Expansion and selection survive the refresh.

### Changed

- Claude: upgraded the Agent SDK to `0.3.238`. The task-tracking tools that fill the todo list are no longer offered on Claude's current models (Opus 4.8, Sonnet 5 and newer); SuperOne follows that default, so a turn on those models keeps no todo list. Nothing was removed on SuperOne's side — the list renders again wherever the tools are still offered.

### Fixed

- Files: clicking a file chip on a remote project opened a blank editor. The project-relative path was derived by stripping the store key (`remote:<connectionId>:<hostPath>`) as a plain prefix, so a host-absolute path reached the node and was resolved against the project root a second time. All four call sites now share one resolver, and remote file saves are normalized the same way. A failed read now shows the error with a Retry button instead of rendering as an empty file.
- Grok: the host-context block was prepended to the opening turn, which hid `/goal` and every other slash command from Grok's parser. It is now appended after the user text, and deferred entirely when the prompt starts with `/`.
- Windows: caption buttons showed as a white patch with near-invisible symbols in light mode. The overlay was tinted from `--background`, but it sits on the title strip (`--sidebar` in the main window, `--card` in the session window); the renderer now reports the strip's computed colour and the main process tints from it.
- Claude: the warmup key omitted the session id, so switching chats could reuse a warm process bound to another session's MCP servers and permission callbacks.
- Claude: a slash command the receive-side policy refused left the "running" marker standing until the end of the turn, because the new `refused` terminal state was dropped instead of forwarded.
- Claude: an account-on-hold error rendered as a generic unknown failure instead of a billing one.
- Codex: `thread/fork` ran on the metadata pool, which attached the forked thread to that process and left the new session unable to resume on its own app-server until the idle timeout. Forks now run on an ephemeral app-server.
- Chat: insight blocks whose markers were emitted in bold fell through to plain markdown. Block extent is now explicitly bounded, so a block with a dropped footer no longer swallows the next one; the three marker regexes were deduplicated into `@superone/shared/insight-markers` after drifting across four copies.
- Chat: the answered option preview of an `AskUserQuestion` tool call now renders.
- Chat: task notifications drop token counts and the harness transcript path, keeping duration as the only suffix.
- Sidebar: the stall ellipsis kept its old colour because the remount that repaints it fired before the 500ms colour transition settled.
- Device agent: a condition naming none of ref/label/identifier is now rejected — it matched no node, so `notExists` answered "yes, it is gone" about a screen it never inspected.
- UI: an icon-only button now derives its `aria-label` from a plain string tooltip instead of requiring the caller to pass the same string twice.

## [0.55.2-alpha] - 2026-08-20

### Added

- Collaboration: mention a collaborator by name — `@codex`, `@claude`, `@grok` — instead of the generic `@collab`. Availability now means "this harness can launch right now" rather than "this provider has run a session before", so a harness enabled moments ago is offered immediately. Old `@collab` bubbles still render as a chip.
- DeepSeek: native multimodal image input wired end to end — attachment store, wire-format projection, and image forwarding on send. No published DeepSeek model accepts images yet, so the send path refuses before storing anything; enabling a route later is a one-line catalog change.
- DeepSeek: a failed subagent's provider-authored diagnostic now renders in the Task chip under its own "Failure detail" heading, instead of a bare "Failed".

### Changed

- Light mode rebuilt as inverted chrome: three decisive neutral surface levels (sunken sidebar, canvas, raised card) replacing six levels the eye could only resolve as three, and one brand hue in two tones — a vivid fill carrying dark text plus an ink tone for icons and rules. Per-harness chroma now resolves against the sRGB gamut ceiling for each hue instead of one global constant, which was out of gamut for four of six harnesses and clipped silently. Contrast on primary fills goes from 2.7–3.5:1 to 5.8–6.7:1. Liquid glass is no longer gated on dark mode.
- Chat: DeepSeek preset selection moved out of its own composer control and into the model selector, shown as the selector icon and locked once the conversation starts.
- DeepSeek: the trajectory panel now rebuilds on an incremental fold rather than from scratch.
- DeepSeek: upgraded `dsh` to `0.1.0-rc.8`.

### Fixed

- Settings: brand hue and token overrides for DeepSeek, Cursor and OpenCode snapped back a moment after being changed. Those three harnesses had no slot in `agentPreference`, so the sanitizer dropped the key on write and the settings broadcast rebuilt the palette from a hard-coded null.
- Settings: bundled DeepSeek plugins were invisible — only the user plugin registry was exposed. Core and preset plugins are now discovered, with official and third-party catalogs presented separately.
- DeepSeek: a composer image the model cannot accept was silently dropped — the attachment chip stayed in the transcript and nothing said the model never received it. The batch is now refused, naming what could not be sent.
- Claude: a host wake (collaboration mailbox, download settle) arriving on a rebuilt runtime streamed its reply into the previous, already-completed assistant bubble and emitted no streaming status, so the UI stayed idle while the agent worked.
- DeepSeek: the embedded runtime was never torn down on dispose — the teardown call targeted a method nothing in the tree provides.
- Harness: DeepSeek rendered a generic robot icon in the collaboration launch confirm dialog; the brand-key lookup only matched `deepseek`, but the resolver always emits `dsh`.
- Git: the branch popup now refreshes git info when it opens.

## [0.55.1-alpha] - 2026-08-19

### Added

- DeepSeek: each agent preset now carries its own icon, and the preset picker's caret rotates with the menu.

### Fixed

- DeepSeek: packaged builds crashed on launch with `ERR_MODULE_NOT_FOUND` for `@deepseek-ai/dsh-settings`. The dsh packages declare each other as peer dependencies, and twelve of them were never declared in the desktop manifest, so they were neither bundled nor shipped inside the asar.
- DeepSeek: a turn that called several tools published one assistant message per model round trip, each with its own token footer. A turn is now a single message, and its footer accumulates spend across every step (excluding cache reads, matching how Claude reports it).
- DeepSeek: the trajectory panel reported "no trajectory yet" for sessions whose log was on disk. The ledger addressed dsh with the SuperOne session id instead of the harness-side id it keys everything by.

## [0.55.0-alpha] - 2026-08-19

### Added

- DeepSeek: new `dsh` harness running in-process — credentials served from SuperOne's own store, agent-preset roster, and a trajectory ledger.
- DeepSeek: native tool plane per session, with SuperOne's MCP surface bridged in and third-party MCP servers mounted from dsh's own config.
- DeepSeek: manage dsh MCP servers from the settings page, with edits applied to running sessions.
- DeepSeek: `subagent_fork` delegation — foreground subagents run on a host-plane tool surface and render as a Task block.
- DeepSeek: automatic session compaction plus `/compact`, fork and pin cold resume, sandbox-backed permission presets, self-modifying plugin opt-in, and runtime install of third-party dsh plugins.
- Desktop: background Computer Use workspace.
- Chat: sandbox chip for every harness.
- Chat: keep model fallback in the transcript as a notice row.
- Chat: report turn failures as a structured error badge.
- Chat: group and deduplicate task notifications.
- Chat: persist additional directories for Codex and remote sessions.
- Browser: reliable CDP performance profiling.
- Collab: handoff launch mode for sibling sessions.
- Session: make including local changes optional for worktree forks.
- ACP: apply grok-build session effort and surface extension notifications.
- MCP: allow-rule statically host-owned tools upstream of the permission classifier.

### Fixed

- ACP: narrow ACP mode ids before stamping them as session effort.
- Session: apply permission mode only to the targeted session.
- Session: keep the grok brand icon after pinning and across persistence.
- Session: preserve the forked Codex thread id in message metadata.
- Session: preserve approved collaboration permissions on resume.
- Codex: count full turn token usage.
- Chat: map the grok `[reviewer]` prefix onto the subagent badge.
- Sidebar: repaint the session title ellipsis when the stall color clears.
- Sidebar: show the full menu for pinned sessions.
- Browser: size picture-in-picture to the tab viewport.
- Renderer: stop media server port polling once the window is gone.

## [0.54.0-alpha] - 2026-08-18

### Added

- Desktop: enable Liquid Glass on Windows 11 22H2+ (Linux and older Windows stay on solid chrome).
- Sidebar: clone with `--depth=1` by default, with an option for a full history. Older clients that omit the flag still get a full clone.
- Browser: picture-in-picture preview for agent browser so automation stays visible without opening the Activity Panel.

### Fixed

- Desktop: highlight remote `.ipynb` notebooks as JSON instead of plain text.
- Chat: hide harness tool-search activity rows.
- Collab: show the mailbox wake row when Claude or Codex receives a steer.
- Chat: restore lightweight Codex tool group headers.
- Browser: clip the webview to the activity panel reveal so it no longer flashes full-width before the panel opens.
- Codex: treat nonzero command exits as a normal tool outcome, not an error.
- Media: allow Codex-generated images stored outside the project to appear in the chat gallery.

## [0.53.11-alpha] - 2026-08-18

### Added

- Chat: unify tool status rows and error handling across Codex and SuperOne media tools.
- Codex: add Fast and Approve for Me modes.
- Coding: render `.ipynb` notebooks as safe, read-only cell previews instead of raw JSON.
- Sidebar: show and copy session tags from session context menus.
- Providers: enable tool search by default for Anthropic-compatible endpoints while preserving explicit overrides.

### Fixed

- Codex: show context compaction as in progress until the app server reports completion.

## [0.53.10-alpha] - 2026-08-17

### Added

- Settings: create and edit a custom provider from a base URL and API key. Review discovered models, change the name, rebase the URL, refresh the site icon, and save from the test-connection row. Reopening a saved provider keeps the last model list.
- Settings: pick a more specific model glyph from catalog aliases (for example `gemini-3.1-flash-image` shows Nano Banana).

### Fixed

- Settings: crop official Combine marks to their ink box so icon-to-wordmark gaps look even across the provider list.
- Chat: SuperOne tool rows share one label grammar (running / done / interrupted) and the same Denied/Error chrome as Bash.

## [0.53.9-alpha] - 2026-08-16

### Added

- Chat: `@widget` built-in mention to pin widget tools the same way as browser and computer.
- Chat: `@debug` built-in mention that loads the product debug/contribute manuals. A ghost after the chip asks you to describe the bug. If you have no GitHub account, the agent drafts an issue to copy — it will not invent another report channel.

### Fixed

- Claude: keep a working resume session id when a replacement run dies empty, and drop a leftover sidecar proxy URL after switching back to a direct provider.
- Desktop: match the Windows caption overlay to the app background.
- Grok: show usage after reset and prewarm.

## [0.53.8-alpha] - 2026-08-16

### Added

- Session: first `session_rename` now asks for 1–4 kebab-case tags (agents can invent a label when the catalog has no fit).
- Widget: `widget_show` can render native SuperOne galleries (`@native/image-gallery`, `@native/video-gallery`) so agent-produced media gets the same viewer, download, and drag-to-Finder as built-in generation.
- Cursor: rename Auto permission mode to Agent to match Cursor CLI; stored `auto` still migrates.
- Settings: split Cursor harness settings into tabs (same pattern as Claude/Codex) and reuse the AI Provider model list for enable/disable.

### Fixed

- Grok: switching permission from Auto to Always approve now reaches the agent (the mid-session notify no longer filters on a client id SuperOne never stamped).
- Sidebar: deleted drafts no longer reappear after a pagehide / visibility flush.
- Chat: show Cursor billed usage and million-scale counts without inventing a fake 200k window or percent.
- Cursor: keep one tool row per call (no doubled Bash rows) and unwrap Shell / Grep / Glob to stdout and match lines instead of raw JSON.
- Chat: show Cursor Edit +/− on the tool header after the call ends.
- Cursor: nest subagent tool calls under the parent task card.
- Widget: failed or denied `widget_show` calls now show the default error / denied row instead of a bare "Generate widget" label.

## [0.53.7-alpha] - 2026-08-15

### Fixed

- Cursor: stop remaining boot storms on an empty catalog — permission coerce and harness bootstrap now latch so a failed write cannot re-arm React #185.
- Cursor: render MCP / Read / Edit tool rows on the shared chat UI instead of raw JSON, and keep the turn token footer from jumping into the millions (cache reads were summed into input tokens).
- Chat: drop background-task notification summaries that just repeat the task title or a status word; keep a real outcome like `exit 0`.

## [0.53.6-alpha] - 2026-08-15

### Added

- Chat: show a compact notification when a background task wakes outside the current turn, so the reply is no longer invisible if the launching tool block is many turns up.

### Fixed

- Desktop: keep startup moving when a recent project path hangs (disconnected Windows UNC / mapped drive), instead of sitting on an empty loading view.
- Desktop: make database backup and restore crash-safe — pruning no longer deletes the last restorable file before a replacement is written, and a failed restore no longer leaves an empty database.
- Chat: stop the ContextUsage update storm on an empty Cursor catalog, which hit React #185 and blanked Claude/Codex windows.

## [0.53.5-alpha] - 2026-08-15

### Fixed

- Chat: stop the Cursor model-selector update storm when the catalog has parameters but no values (fresh install / missing API key), which hit React #185 and blanked the window; render errors now show a recovery screen instead of an empty window.
- Media: play generated videos again when reopening a history session (media-gen output is now readable over both the media server and local-file, and the status card is rebuilt from saved tool results).
- Media: treat NewAPI model ids that contain `seedance` as Doubao/Ark, so renamed relay models such as HiFlowt `dreamina-seedance-*` submit instead of failing.

## [0.53.4-alpha] - 2026-08-14

### Added

- Sidebar: animate draft rows flying in from the right and out on click; group height only moves when the row count changes.
- Browser: compact 8-phase MCP tool surface (tabs, snapshot, query, act, wait, evaluate, network, action) as an opt-in; packaged builds keep the original 30-tool list.

### Fixed

- Desktop: migrate packaged userData from `super-one` into `SuperOne` on first launch so sessions keep the existing profile.
- Harness: stop the white screen / retry storm when the Claude runtime is missing; disabled-harness sessions stay read-only with a Re-enable link.
- Harness: always list Claude and Codex on onboarding so a wipe/reinstall is not Cursor-only.
- Session: resolve peer project path via the projects join so link-mode collab no longer fails after the schema move.
- Chat: keep an unsent composer as a draft when starting a new session, including attachment-only drafts.
- Sidebar: hold draft-row slots still while one is resumed so rows below the clicked draft do not shuffle.
- Claude: hide terminal-bound slash commands (`/exit`, `/statusline`) from the `/` menu and remote system info.

### Changed

- Claude: bump Agent SDK to 0.3.232 (desktop/CLI/runtime pin).

## [0.53.3-alpha] - 2026-08-14

### Added

- Sidebar: step-by-step add-project flow with per-step titles; Enter opens a folder, Shift+Enter / confirm adds, creates, or clones the typed path.
- Desktop: search GitHub repos by name in add-project (public name search with star counts), not only owner-scoped lists.
- Chat: collapsed process summary shows tool-call count, unique files, and +/- lines.
- Codex: managed runtime 0.147.0 with skills, hooks, and MCP status.

### Fixed

- Environment: keep the host-action consumer across reconnect so resume no longer hangs.
- Harness: Stop always settles the turn when Claude/Codex/OpenCode/Cursor cancel hangs; renderer returns to idle if the interrupt is acked but no terminal event arrives.
- Cursor: unblock the first turn, switch SuperOne MCP to HTTP, and fall back when the local sandbox is unavailable.
- Chat: Cursor context ring uses the selected window; `/` opens the Cursor slash catalog instead of Claude skills.
- Chat: keep queued messages after the completed turn so they no longer jump above the reply they were waiting on.

### Changed

- UI: remap chat type sizes onto rem tokens so badges scale with chat density.
- Claude: bump Agent SDK to 0.3.229 (desktop/CLI).

## [0.53.2-alpha] - 2026-08-13

### Added

- Session: host-owned tags stored in SQLite with `session_tag` / `session_tag_list` tools; archive list and search can now filter by tag. Grok child sessions inherit the parent MCP client and can still write tags.

### Fixed

- Updater: hand the downloaded zip to Squirrel.Mac once the harness pre-fetch finishes, so Restart no longer waits forever for an update that never installs; skip the running-sessions quit dialog when Restart was already clicked.

## [0.53.1-alpha] - 2026-08-13

### Added

- Cursor: native `@cursor/sdk` harness end-to-end — standalone package, model enable list and harness-scoped prefs, full model params UI, permission modes, sandbox toggle, MCP/cloud/recovery surface (SDK 1.0.27).
- Session: persist unsent composers as environment drafts.

### Fixed

- Session: record Grok usage as mid-turn deltas.
- Chat: rename @session portal to @chat and dismiss on Escape; keep @session keyword and only open the chip picker on explicit picks; drop the add-to-chat toast and hide the @session ghost on Escape.

### Changed

- Sidebar: remove the worktree fork badge from session rows.
- Chat: skip local effort settings IPC for remote sessions (node-owned drafts).

## [0.53.0-alpha] - 2026-08-12

### Added

- Settings: Harnesses panel with nested per-harness config, drag-to-order harnesses, and user/project scope switcher for harness resources.
- Harness: managed install kernel in runtime; R2 artifact mirrors with CDN-first download (npm fallback); pre-fetch pins into atomic app updates; drop packaged platform binaries and filter pickers by enabled harnesses.
- Onboarding: scan local CLIs and recommend harnesses on first run; force epoch re-onboard and pin-align on startup when needed.
- Session: link mode for session collaboration.
- MCP: agent automation list/apply/delete tools.

### Fixed

- Remote: recover half-open node connections; rehydrate node sessions on reconnect; clear recoverable blocks on explicit Connect; automate SSH repair for blocked node recovery.
- Harness: preserve runtime version on managed re-enable; route OpenCode and ACP package spawns through buildSafeEnv.
- Codex: bypass system proxy for loopback SuperOne MCP; keep loopback NO_PROXY under envOverride; use Codex 5.6 managed context window.
- Chat: decode non-ASCII paths in file chips and mentions; stop replaying the rate-limit tip on session switch; tighten status bar vertical padding.

### Changed

- Harness: unify CLI/desktop install root and R2 download path so managed runtimes share one layout.

## [0.52.0-alpha] - 2026-08-10

### Added

- Session: host-owned session archive tools (list/search/read/cleanup) with dedicated Tool UI; inject archives via @session mentions or Add to Chat.
- Session: session_list ordering (activity, created, message_count, size) and HITL confirm dialog for delete cleanup.
- MCP: scope session archive tools across projects (project_list; projectId/allProjects on list/search; global session ids for read/cleanup).

### Fixed

- Session: rebind host-action controller on acquireControl after re-pair so SuperOne MCP tools no longer time out with deadline_exceeded.
- ACP: attribute interrupt to the cancelled turn (not the replacement) and queue mid-turn user messages until the live turn settles.
- OpenCode: queue mid-turn user messages instead of rejecting concurrent sends with "already has an active turn".
- ACP: keep session archive tool results untruncated so SessionArchiveToolBlock decodes correctly for large list/search payloads.
- Chat: hide miniapp_list tool blocks from the transcript (agent-only discovery noise).

### Changed

- Chat: use a neutral message icon for @session mentions (match sidebar session list).
- Chat: remove colored border from the rate-limit tip bubble (status color stays on icon, title, and progress bar).

## [0.51.2-alpha] - 2026-08-10

### Added

- Chat: host `/workflows` and `/workflow` CLI popup for Grok (and shared session workflows UI for Claude/ACP); discover `.rhai` scripts, suggest manage ops, and rewrite key=value args to JSON on send.
- Chat: Grok workflow full view and status UI — open full view from resolved run dirs, highlight Rhai sources, map graph nodes to runtime agents by label, compact phase/token chips, and surface running workflows next to bash/agents in the status bar.
- Settings: pin default and secondary harness preferences for ChatSuggestions (also via config tools); Auto ranks by recent parent sessions only so collaboration children do not inflate usage order.

### Fixed

- Chat: open the `/workflow` args picker only after the command is committed (trailing space / Tab / Enter), so bare `/workflow` no longer hides `/workflows`.
- Desktop: share one `useHostProjects` source for sidebar, ChatSuggestions, and ProjectSelector so the project menu keeps data across transient gateway errors instead of blanking.
- Session: centralize HITL confirm lifecycle in `HostConfirmRegistry` so permission prompts dismiss reliably on accept, cancel, and timeout.

### Performance

- Git: use `--ignored=matching` for file-tree status so expanding folders no longer walks entire ignored directory trees.

## [0.51.1-alpha] - 2026-08-09

### Added

- Chat: show generating feedback during manual `/recap` and align recap chrome with Summary-style labeling.

### Fixed

- Environment: wait for process exit, free the listen port, and escalate stop signals so remote node restart after CLI upgrade is reliable.
- Session: preserve remote multi-turn history when switching sessions (prefer longer in-memory timeline; skip idle eviction for remote projects).
- Session: preserve agent emission order on remote hydrate by rebuilding content from the durable event log.
- Session: expose harness session id for remote sessions so Copy Session ID can use the provider id, not only the SuperOne UUID.
- Chat: keep suggestion-menu harness pick when choosing the top-ranked slot; reuse one session id across empty-draft harness switches.
- Chat: stop dual Grok turn summary rows (metadata path vs orphan system marker).

### Changed

- Sidebar: rename “Fork to Local” to “Fork to Same Worktree” for local and remote.
- Usage: drop the tokens/cost chart toggle; always plot tokens and show cost in tooltips/details.

## [0.51.0-alpha] - 2026-08-09

### Added

- Grok: available outside experimental agents; track usage by model; show mid-turn token usage in the chat footer; host-intercepted `/recap` command.
- Agent collaboration: available without the experiment flag.
- Usage: raw API cost estimates from models.dev.
- Chat: rank suggestion harnesses by 7-day session count.
- Sidebar: tint streaming session titles by stall level.

### Fixed

- Session: persist Grok turn tokens and summary so history restore keeps usage and recap state.
- Chat: resolve the context-ring window from models.dev.
- MCP: dismiss collaboration requests when the tool times out.
- Sidebar: keep the rate-limit tip within window bounds.
- ACP: recover Grok sessions when the quota runs out.
- Updater: show spinner feedback while an update download prepares.

### Changed

- Providers: gate the Claude Chat Completions bridge behind an experiment flag.

## [0.50.8-alpha] - 2026-08-08

### Added

- Sidebar: surface temporary rate-limit tips on the usage gauge (6s, no residual highlight) instead of chat banners.
- Collab confirm: show a short 2–3 sentence launch summary by default; full Markdown task expands in a viewport-capped, scrollable preview.
- Harness icons: shared status chrome (pulse / breathe / check / clock) for Grok, OpenCode, and ACP static marks; Claude/Codex keep hand-tuned animations.
- Claude Agent SDK 0.3.226: expose `resumeDropsTurn` / `resumeSessionAt`, pass through `fastModeDisabledReason` and modelUsage fields, and share refusal detection so hosts clear fork targets instead of retrying.

### Fixed

- Chat: keep capability mention chips (collab / computer / browser) inline with bubble text instead of stacking above the body.

## [0.50.7-alpha] - 2026-08-08

### Added

- Chat: place Grok turn summary with the assistant turn chrome (above footer) and keep session recap as a standalone History control with localized Summary/Recap labels.

### Fixed

- Chat: allow Grok Imagine/video media under `~/.grok/sessions` in the media server and gallery so successful generations no longer render as failed tiles.
- Skills / ACP: accept both Claude `arguments:` and Grok `argument-hint:` frontmatter; when Grok omits `input.hint`, re-read the skill path so slash menus show argument hints for either convention.

## [0.50.6-alpha] - 2026-08-08

### Added

- Environment: auto-connect desired remotes on startup, wake on app resume / network-online, and complete local-parity recovery (identity-safe re-pair, HTTP readiness before SSH tunnel reuse, offline supervisor phase, structured connection logs).
- Environment: paginate session lists through the unified environment API with slim metadata (local + remote) so sidebar loads stay fast and complete.
- Chat: always expose Claude Auto Mode in the permission cycle; stop blocking auto by plan, provider, or model (Anthropic enables Auto for Pro/Max/Team; remote nodes lack subscription metadata).
- Sidebar: collab parent rows default to a collapsed child list while still peaking live/unseen sessions; localize pending-reason chips and summarize collab launches by agent name.
- ACP / Grok: surface turn summary and session recap (auto recap on per-session foreground); prefer Grok child `chat_history` for subagent tool rows; collab docs default read-only review to a shared checkout without worktrees.

### Fixed

- Environment: auto-recover remote nodes after restart (supervisor owns dial/backoff; rebuild SSH tunnels with process liveness and ServerAlive keepalive).
- Environment: preserve offline wake edges and dial generation so in-flight dials cannot re-enter connected or schedule backoff incorrectly.
- ACP: tail remote Grok child `chat_history` transcripts via workspace.tailWatch so subagent cards no longer stay empty under `~/.grok/sessions`.

## [0.50.5-alpha] - 2026-08-07

### Added

- Grok chat: render subagent and workflow activity in existing ToolBlock views, with progressive status aligned to completion.
- ACP: surface Grok agent-initiated turns after the user prompt has ended (synthetic assistant message for workflow follow-up output).

### Fixed

- Grok subagent progress: merge rolling tool snapshots without collapsing repeated tools; correlate task/workflow events so workflow-owned children do not complete the parent early.
- Unify ACP tool normalization across desktop and package runtime paths so Grok tools render consistently.
- Close full-screen chat overlays when the pane's displayed session changes (ChatContent stays mounted across switches).
- Remote AskUserQuestion: await ACK before clearing the prompt, hydrate the answering session after ACK, and recover stuck prompts on RPC failure so lease/network errors do not silently drop questions or duplicate transcript rows (#21).

## [0.50.4-alpha] - 2026-08-07

### Added

- Opt-in remote node CLI upgrade over SSH when a paired node runs an older CLI than the desktop pin (non-SSH nodes get the manual npm command); drop misleading Settings copy that implied paste-token pairing.

### Fixed

- Collab worktrees no longer become sidebar projects: attribute via the git main checkout, never register managed worktree paths, harden non-worktree parent attribution, mark attach-style collab cwd as worktree, and allow genuinely new directories as projects while sharing same-repo worktree leaves with the main checkout.
- Environment refresh: accept previous token hashes for 60s and serialize desktop refresh so concurrent ensureAccess / lost responses do not permanently kill the client session (#19).

### Changed

- Product collaboration manual and collab tool copy: cwd-as-project identity vs worktree isolation, shorter tool descriptions with links to worktree recipes.

## [0.50.3-alpha] - 2026-08-07

### Added

- Mermaid diagram themes (per light/dark) with live previews in Appearance and config confirm.
- Add Project: path browse/clone UX polish, GitHub “your repos” list with infinite scroll, and path-entry autocomplete behavior.
- Require an explicit click to download updates (auto-check still runs; download starts from the Update button).

### Fixed

- Scope prompt shortcuts and permission autofocus to the focused mosaic chat pane.
- Unblock config confirm apply for OpenCode/ACP and related harnesses.
- Stop mermaid theme preview reflow when switching themes in the confirm dialog.
- Keep slash command names single-line in the popup (hints truncate instead of wrapping the name).
- Stop Grok workflows completing early when subagents finish; surface result summaries.
- Align mention chips with body text baseline.
- Count only visible process segments for the compact Detail badge and collapse threshold.
- Enable third-party providers and live models in the collab model picker.

### Performance

- Scan installed apps asynchronously for @ mentions so the first Computer Use @ does not block the main process.

## [0.50.2-alpha] - 2026-08-07

### Fixed

- Remote Claude on root nodes: stop the Agent SDK from exiting at spawn under uid 0 (relax permission-skipping options; report the effective mode), show spawn-time turn errors in chat instead of a silent error status, and probe the host Claude model catalog for remote harness resources instead of a hardcoded fallback.
- Compact chat mode: keep process sections with fewer than three segments expanded so short turns are not hidden under Detail.

## [0.50.1-alpha] - 2026-08-06

### Added

- Route remote skills/MCP/plugins/hooks, session providers, Codex admin, denser session messages, and automations through the environment gateway (fail closed when the gateway is missing instead of touching local FS).
- Headless node platform parity: automations, settings, collab grants (lease-gated), harness resources, plugins/hooks, tail-watch, and llm-proxy with inbound harness-key auth so the node owns environment state without Electron.
- Codex node admin surface (auth/usage/plugins) and MCP OAuth authorization URLs for headless callers; harden app-server steer when a thread already exists.
- Shared node environment RPC contracts (automation, settings, session-provider, harness-resources, session-messages) for the server-client cutover.

### Fixed

- Harden remote SSH bootstrap: probe common Node runtimes in non-interactive shells, batch bootstrap work, and wait for tunnel health before pairing (high-latency / rate-limited hosts).

## [0.50.0-alpha] - 2026-08-06

### Added

- **Remote Nodes (experimental)**: run sessions on a headless SuperOne node (SSH or local lab) from desktop — pairing, remote file tree / worktrees / @-mentions, chat routing over node RPC, and workspace UI. Default off behind Settings → experimental toggle (Other Devices + sidebar host switcher).
- Headless `superone` remote-node server: pairing auth, workspace FS/git, session runtime, harness catalog, and Claude/Codex turn runners.
- Host-action channel so remote agents can run desktop-bound tools (browser, computer use, etc.): durable poll/claim/respond RPCs, full SuperOne tool surface over host-action MCP, and default full host-action grants.
- Lossless `session.agent_event` remote stream and Electron-free harness agent-event mappers shared by desktop and CLI.
- Remote provider isolation and node session fork (credentials/models resolve on the node; fork to worktree or same-dir with shared Claude/Codex SDK fork).
- Claude live session on nodes: MessageBridge + long-lived Agent SDK query with priority-next mid-turn inject; SuperOne system prompt + host-tool pre-approval on node turns.
- Skills/MCP manage core and concurrent Claude turns; node `skills.*` / `mcp.*` resource RPCs with admin gates and secret redaction; attachment-store contracts.
- Publishable `@super-one/cli` npm package (`pack:cli`) and `publish-cli` GitHub Actions workflow (OIDC Trusted Publishing) for registry install of the remote node CLI.
- On SSH add: install/upgrade the node CLI to the desktop pin when missing or older; refuse with `desktop_upgrade_required` when the node is newer so multi-client nodes are never silently downgraded.
- Environments UI: list and enable/disable remote harnesses; managed enable can pull Claude Agent SDK / Codex from official npm when no offline artifact is provided.
- Extract dual-use host foundations into `@superone/runtime` and opt-in `@superone/{claude,codex,acp,opencode}` packages.
- Collab: register an unopened child cwd as its own project; guide child launches toward autonomous permission modes (bypass/auto) so unattended children are not stranded on approval prompts.
- Render collab launch `initial_task` as a markdown bubble instead of a collapsed file chip.

### Fixed

- Open remote projects on New session draft (keep ensureSession draft; history stays sidebar-only).
- Remote chat: reconcile transcripts without wiping rich tool blocks; match assistants by shared id after interrupt/error; start event cursor from session head sequence so long turns do not re-map the previous turn.
- Route `session_rename` host actions to the owning node; honor user-locked titles on remote rename (`user_locked`).
- File collab child sessions under the project that owns the child's cwd; serialize git worktree activation per repository to avoid index.lock races.
- Show live Grok workflow progress (preserve workflow JSON correlation; render phase/agent snapshots without requiring transcriptDir).

### Changed

- Collapse per-mini-app MCP tools into two fixed tools (`miniapp_list` / `miniapp_call`); pre-approval is decided in the executor with appId/tool/input.
- Bump `@anthropic-ai/claude-agent-sdk` to 0.3.223 and `@openai/codex` to 0.146.1 (desktop, CLI pack, managed official pins); no SuperOne protocol adaptations required.

## [0.49.4-alpha] - 2026-07-31

### Added

- Open local paths in the editor and refine file previews

### Fixed

- Scope prompt shortcuts to chat focus
- Isolate conflicting bundled Codex capabilities
- Open the General tab by default in Settings
- Isolate the Computer Use helper's screen recording permission
- Auto-approve gated SuperOne tools across harnesses
- Separate Grok footer tokens from the context usage ring
- Align Computer Use settings page buttons with the outline style

### Changed

- Title-case non-sentence English UI labels in Settings

## [0.49.3-alpha] - 2026-07-31

### Added

- Render session collab send/retrieve message bodies as Markdown in the tool UI, and instruct agents to use Markdown for mailbox handoffs

### Fixed

- Stop streaming queued Claude output after the user interrupts a turn
- Preserve the selected Claude model across prewarm and session resume
- Align mention chips with chat body text metrics
- Exempt collab tool results (`session_collab_*`) from the 4000-char ACP tool output cap
- Stop collab agents from idling instead of properly ending their turn
- Never treat http(s) URLs (including localhost) as project file chips in chat markdown

## [0.49.2-alpha] - 2026-07-30

### Fixed

- Aim Computer Use scroll at explicit capture-space coordinates instead of always the window center
- Avoid repeating the app name in Computer Use tool rows when it matches the window title
- Prefer accessibility delivery for labeled Computer Use controls and mark navigation presses successful when the UI outline rewrites
- Show the target app icon on streaming Computer Use tool rows
- Serialize Codex cold-resume app-server connections
- Send the first Claude message from unpersisted drafts without losing the turn
- Keep the composer model label after the first send from an unpersisted draft

## [0.49.1-alpha] - 2026-07-30

### Fixed

- Isolate and reap Computer Use helper processes so stale helpers do not linger across sessions
- Detect Computer Use permission grants via TCC dual-channel checks
- Keep the Computer Use software cursor painted for the whole control turn, suspending it only around screenshots
- Keep the last answer visible after interrupt in compact chat mode
- Pin tool DiffView font size to 12px

## [0.49.0-alpha] - 2026-07-30

### Added

- Add native Computer Use for macOS with window capture, accessibility actions, multi-window modal handling, transient UI support, and guided permission setup
- Add Computer Use app mentions, tool results, app-icon grants, and configurable always-allow permissions to chat
- Add compact chat mode and optional automatic expansion for file diffs
- Add progressive x.ai ACP notifications and built-in collaboration, Computer Use, and browser mentions

### Fixed

- Package the architecture-matched Computer Use helper inside macOS builds and hide unsupported Computer Use paths on Windows and Linux
- Keep Grok binary image reads on the local filesystem
- Resolve macOS app icons reliably on case-sensitive APFS volumes
- Stabilize Computer Use wait conditions, cursor visibility, localized control highlighting, and transient accessibility actions
- Preserve Codex sessions across app-server disconnects
- Keep mini-window session state and provider branding synchronized
- Restore directory mentions and ignored-path search
- Share Bash expansion behavior across ACP and Codex tools
- Tag ACP question replies with their outcome

### Changed

- Redesign Computer Use permissions and the always-allow app workflow
- Compact the Computer Use app catalog and rename snapshot tooling
- Soft-cancel active turns from the stop control and collapse completed collaboration children

### Performance

- Batch renderer agent events and emit incremental Codex patches

### CI

- Serialize native module lifecycle scripts during desktop builds to prevent electron-rebuild races

## [0.48.3-alpha] - 2026-07-28

### Added

- Compact collab send/retrieve tool bodies with expand-in-place, and show host mailbox wakes as a short inbox status row instead of a full user bubble

### Fixed

- Persist the Grok provider session id after draft prewarm / first message so cold resume no longer always starts a new ACP session
- Prevent Codex streams from freezing when MCP startup races the turn
- Align collab child provider and Codex model labels with the host session defaults
- Queue mid-turn host task notifications (mailbox / download settle) and flush idle wakes through Session.send so they no longer race the session state machine

### Changed

- Collaboration retrieve is non-blocking: agents pull mailbox messages when ready instead of waiting on a blocking collab wait
- Upgrade Electron to 43.2.0

### Performance

- Isolate the chat composer from transcript stream ticks so TipTap / status chrome do not re-render every content delta
- Fold consecutive unsequenced content and Codex item deltas inside the agent-event batch window
- Structural-share message maps and scope streaming tool-input cleanup to the owning session
- Derive the latest open Codex todo list on session state so TodoPopup no longer scans full messages on the stream hot path
- Share the SuperOne MCP server over HTTP across sessions in one process
- Centralize idle session runtime release after the retention window
- Trim reverse-window retention when returning to the bottom of chat, and drop detached scroll-indicator element refs on outline changes

## [0.48.2-alpha] - 2026-07-28

### Added

- Consolidate MCP manuals under a single `read_manual` tool, replacing `miniapp_dev_read_guide`, `media_read_guide`, `widget_read_guide`, and `config_read_guide`; static manuals are now split from dynamic widget-template state (`widget_list_templates`) and config reads (`config_read`) to keep the always-loaded tool surface compact

### Fixed

- Run packaged SuperOne MCP Bridge / LLM Proxy sidecars as named Electron Helper.app clones instead of main-executable stubs — Electron only resolves ICU / MainApplicationBundlePath through helper-suffixed basenames, so the main-stub clones SIGTRAP'd under ELECTRON_RUN_AS_NODE and broke Grok/Codex MCP handshakes; falls back to the stock Helper, then the main executable, when a named clone is unavailable
- Require non-empty `name` and `role` on `session_collab_request` launch entries instead of silently deriving fallbacks, so each child session identity is explicitly owned by the requesting agent
- Keep media tool prompts and provider labels on one line instead of wrapping and crowding compact rows; titles still wrap when space is tight

## [0.48.1-alpha] - 2026-07-28

### Fixed

- Place named node-runtime stubs under Resources/node-runtime-stubs for codesign order (Helper.app clones with custom basenames SIGTRAP under ELECTRON_RUN_AS_NODE; MacOS siblings break codesign). Note: 0.48.1 still left LC_RPATH at MacOS depth — fixed in Unreleased
- Preview large image outputs for gallery and agent Read via downscaled JPEG sidecars (4K originals no longer break thumbs or Read limits); open full-res through the media server

## [0.48.0-alpha] - 2026-07-28

### Added

- User-approved agent collaboration: launch isolated peer sessions behind confirmation and an experimental setting, with credential-scoped persistent mailboxes
- Clamp Bash command and output with click-to-expand for long shell blocks
- Name MCP Bridge and LLM Proxy sidecar processes distinctly in Activity Monitor (macOS main-stub clones)
- Map Google image generation size tiers (1K/2K/4K) through imageConfig

### Fixed

- Inherit agent defaults (model, effort) when launching collaboration sessions
- Restore the built-in SuperOne MCP handshake for packaged ACP/Grok sessions (stop using Helper.app clones that SIGTRAP under ELECTRON_RUN_AS_NODE)
- Preserve optional defaults when editing custom provider endpoints
- Route mosaic composer send to the tile session instead of the project-active session
- Wrap long paths in checkout failure dialogs
- Stop agent browser automation from stealing host composer focus
- Key Bash tool-error UI on tool_use_error tag so non-zero exits don't show as tool failures
- Stop LLM proxy sidecars from surviving after a crashed parent

### Performance

- Incrementally persist chat_messages instead of rewriting the full transcript each turn

## [0.47.5-alpha] - 2026-07-27

### Fixed

- Stop new sessions from inheriting the previous activity dock layout
- Flush main card edges when entering fullscreen
- Keep host overlays aligned when the activity panel swaps sides

### Performance

- Drop continuous idle motion on compact session icons
- Keep content-visibility working under liquid glass
- Use CSS zoom instead of transform scale in chat
- Stop re-rendering session rows when only lastEventAt changes
- Batch content_delta agent events to reduce chat re-renders

## [0.47.4-alpha] - 2026-07-26

### Added

- Replace canvas mode with activity group maximize

### Fixed

- Inherit untracked and ignored git status onto file-tree descendants
- Sanitize the ref argument of the mini-app git log bridge op
- Stop read-only git commands from taking `.git/index.lock`
- Show Grep and WebSearch tool summaries for Grok
- Stop leaking idle OpenCode background processes

### Performance

- Drive git status off turn completion instead of a 5s poll

## [0.47.3-alpha] - 2026-07-26

### Added

- Store custom platform endpoints per API key

### Fixed

- Seed ACP/Grok models from cache when creating a new session so the model selector paints immediately
- Show Grok image_gen results in the media gallery
- Restore Grok provider session id on cold prewarm
- Stop bridging Claude through chat completions

### Changed

- Remove chip styling from resource mentions

## [0.47.2-alpha] - 2026-07-25

### Added

- Integrate OpenCode agent selection into the model selector (agent · model · effort)
- Use the official Grok brand icon for Grok Build in chat suggestions
- Sticky-note plan comments with multi-color pen highlights and a theme-aware palette
- Structured semantic browser actions with flow control
- Host UI entry into Grok plan mode
- ACP set_model, session/load resume, user MCP attach, and SuperOne MCP → ACP mapping
- Grok permission modes and worktree-aware cwd
- Line-comment plan review via exit_plan_mode
- Manual refresh for Claude models

### Fixed

- Prevent stale model labels after switching harness (ACP prewarm / OpenCode init races)
- Show Grok effort immediately by caching modes with null modeConfigId
- Move Grok effort into the model selector and sort options low → high
- Keep Grok reasoning effort across set_model and prewarm
- Always forward permission mode after prewarm
- Dispose session runtimes on app shutdown
- Preserve MCP item type narrowing after the hidden filter
- Correct Claude transformer event-trace import
- Fix ACP runtime method this inference
- Disable glass-mode backdrop filters that caused visual glitches
- Plan sticky notes: click-to-edit, viewport pinning, multi-line selection, continuous pen strokes
- Safely disable node_repl for third-party Codex providers
- Reduce builtin MCP prompts and align ACP client version parity
- Enable ACP harness capabilities for MCP, plan, and todos

### Changed

- Bump Claude Agent SDK to 0.3.220

### Performance

- Stop redundant idle polling

## [0.47.1-alpha] - 2026-07-25

### Fixed

- Prevent OpenCode sessions from entering a React update loop before commands and agents finish loading
- Support channel rollback to legacy Windows releases with GitHub-normalized installer names

## [0.47.0-alpha] - 2026-07-25

### Added

- Add OpenCode as an experimental session harness with native model, agent, permission, command, and session lifecycle support
- Add OpenCode MCP integration with OAuth authentication
- Add OpenCode session rewind, fork, compaction, sharing, shell commands, initialization, and title synchronization
- Automatically continue Codex turns until the active goal completes

### Changed

- Upgrade Claude Agent SDK to 0.3.219; you can now use Opus 5 in SuperOne

### Fixed

- Reload stale Codex history when switching sessions
- Preserve manual scroll position during streamed responses
- Preserve the default Codex permission preset
- Require an explicit base branch when starting a Codex branch review
- Disable the unavailable terminal capability for Grok Build ACP sessions

## [0.46.6-alpha] - 2026-07-24

### Added

- Add a persistent default Codex permission preset, including read-only mode
- Add macOS terminal shortcuts for navigation, deletion, and search
- Move theme selection into Appearance settings with persistent System, Light, and Dark modes

### Fixed

- Apply a shared idle runtime retention policy across Claude and Codex sessions

### Performance

- Reduce redundant rendering and state updates when switching mosaic sessions

## [0.46.5-alpha] - 2026-07-24

### Added

- Support model reasoning capabilities for providers
- Unify model/effort/provider selection into a single shared selector across Claude/Codex/ACP, with an inline provider list and manual Codex model refresh

### Fixed

- Preserve tile sessions on harness switch in mosaic
- Round browser activity panel corners
- Prevent browser toolbar jitter on resize
- Normalize custom Google API base URLs
- Merge reasoning across hidden Codex MCP calls

## [0.46.4-alpha] - 2026-07-23

### Fixed

- Normalized partial plan capabilities so accounts with incomplete plan data resolve correctly.
- Preserved prefix actions when rendering the activity watermark.
- Disabled watermarks on Ark-generated images.
- Hid internal Codex turn items from the conversation view.
- Scoped Codex model catalogs to their owning providers.
- Compacted the custom provider label in the chat input.
- Clamped overly long slash command descriptions.

### Performance

- Cached discovered Claude resources to avoid repeated lookups.

## [0.46.3-alpha] - 2026-07-23

### Added
- Upgrade Codex to 0.145.0 with cache-write usage tracking and sessionEnd hooks

### Fixed
- Move provider test connection button to the footer row
- Stop chat jitter when collapsing the sidebar

## [0.46.2-alpha] - 2026-07-22

### Added
- Config management MCP tools (config_read_guide/config_apply) with permission-gated apply flow, capability picker and structured settings UI

### Fixed
- Restore video generation confirm dialog and turn-end gallery on Codex sessions
- Prevent premature idle release when active runtime count is low

## [0.46.1-alpha] - 2026-07-22

### Added
- Surface subagent rate-limit retry status from SDK 0.3.216
- Config management tools and settings UI components (MCP)

### Fixed
- Default file tabs to File view instead of Editor
- Improve browser screenshot/snapshot UX

### Changed
- Improve video generation tool block with expandable UI and live status

## [0.46.0-alpha] - 2026-07-21

### Added

- Video generation support (Sora, Veo, Seedance, New API) with a confirmation dialog, gallery card rendering in chat, and an MCP media guide tool
- Save and reuse rendered widgets as templates, surfaced in the widget guide
- Discover and classify models from relay and OpenAI-compatible endpoints via the local models.dev catalog
- Show catalog details for custom and discovered models in provider settings
- Show the selected preview inline in AskUserQuestion results
- Terminal open/close transition animation
- Generated-image downloads default to the project folder, with a download option in the context menu

### Fixed

- Prevent spawn environment corruption
- Exempt foreground-visible sessions from idle release
- Isolate the widget iframe from the host origin
- Queue widget ready-gate waiters per title
- Clarify MiniMax description covers coding plan or API
- Remove redundant provider name badge, show platform name in chat hint
- Type the codex model override map as ModelOption

### Changed

- Merge MiniMax CN/Global into a single platform with two plans
- Fetch video generation status on demand instead of polling

## [0.45.3-alpha] - 2026-07-17

### Added

- Volcengine Ark image generation model adapter, with size constraints surfaced in the media provider listing
- Chat gallery now shows reference images and collects Codex-generated images

### Fixed

- Image viewer controls no longer overlap the native title bar on Windows
- Claude API errors now log full detail for debugging

## [0.45.2-alpha] - 2026-07-17

### Added

- Codex consecutive reasoning items now merge into a single Thought block instead of rendering each separately
- ACP reliably unwraps Grok's use_tool message envelope and maps SearchTools to native chat tool blocks
- ACP sessions carry the SuperOne MCP tools, a host system prompt, and the provider session id visible in the admin console
- MCP stdio surface now exposes browser tools (read_url, write_url, search_url) for use by any MCP client

### Fixed

- Project-relative markdown links (e.g. ./src/foo.ts) in chat messages now render as clickable file chips

### Performance

- Sidebar folder sessions and project workers use shallow comparison to skip no-op state updates and avoid unnecessary re-renders

## [0.45.1-alpha] - 2026-07-17

### Added

- Grok ACP tools now map into SuperOne chat UIs (Read/Edit/Bash/Grep/etc.), including AskUserQuestion multi-choice prompts, TaskOutput/KillTask/plan/image/monitor tools, plus FS, terminals, and unsaved buffers on the ACP client surface
- Kimi membership tiers restructured into Andante / Moderato / Allegretto coding plans, with separate Moonshot China/global API platforms and legacy credential migration

### Changed

- When ACP is enabled, chat suggestions keep two tabs: Claude Code plus a dropdown that holds Codex and ACP agents (no third tab)
- Upgraded `claude-agent-sdk` to 0.3.211; assistant message timestamps prefer SDK origin time when available

## [0.45.0-alpha] - 2026-07-16

### Added

- ACP (Agent Client Protocol) support as an experimental third harness alongside Claude Code and Codex, gated behind General → Experimental. Includes agent discovery and picking, per-agent model catalogs with caching, agent-declared session config modes, and slash commands loaded on demand when the `/` popup opens
- Browser `download` / `list_downloads` tools with session-scoped capture, background timeout, and task notifications; downloads render as file chips with a friendly list view in chat
- Codex can now drive chat-completions-only providers through a built-in LLM proxy that transforms between the Responses and chat protocols

### Fixed

- ACP sessions were restored as Claude sessions from history; harness and agent id are now persisted and rehydrated correctly
- The first message to an ACP session could be blocked after prewarm, and switching agents could mislabel one vendor's models as another's
- The Claude slash command popup was empty after switching away from an ACP session

### Changed

- Codex startup no longer pays for ChatGPT-only MCP and plugin side paths, cutting first-turn latency for custom providers

## [0.44.3-alpha] - 2026-07-15

### Changed

- Upgraded `claude-agent-sdk` to 0.3.210, bringing abort/hook-callback correctness fixes (gated tools no longer run after an abort), a fix for `extraArgs` values that look like CLI flags, and several process/stream stability fixes
- Refactored the provider connection-test button and status into reusable components, unifying behavior across the add-key, credential, and custom-platform forms

## [0.44.2-alpha] - 2026-07-15

### Added
- Custom OpenAI provider now exposes a Chat Response (Responses API) toggle, enabling Codex to reach third-party OpenAI-compatible gateways

### Changed
- Custom provider connection test now probes the first endpoint's models list uniformly instead of building per-family URLs

## [0.44.1-alpha] - 2026-07-11

### Added

- Custom provider endpoints now support multiple protocols with a shared base URL per addressable service
- Make custom provider capabilities, keys, and model mapping editable
- Browser automation tools expanded with hover, tree snapshot, resize, on-demand network recording, and TOON output

### Fixed

- File tree context menu now shows the correct rename label

## [0.44.0-alpha] - 2026-07-10

### Added

- AI image generation for agent and human use, with a breathing loading placeholder while images generate
- Inline attachment chips with file-path handoff to agents
- Finished-subagent transcript reads now backed directly by the SDK
- Import Codex configuration from other AI agents
- Codex MCP OAuth re-authentication flow
- Codex per-credit rate-limit reset with targeted redemption
- Surface Codex MCP server reauthentication-required failures
- Unified capability-based provider registry, with custom endpoint families and builtin model updates
- Manage custom models in the model list
- Derive media capability from enabled models

### Fixed

- Checkout error box is now horizontally scrollable

### Changed

- Codex upgraded to 0.144.0; conversation forking migrated to lastTurnId tracking
- Claude Agent SDK upgraded to 0.3.206
- Migrated to the TypeScript 7 native compiler

## [0.43.13-alpha] - 2026-07-06

### Added

- Auto-warmup now waits until you've been typing for 10 seconds and expires 10 minutes after your last input

### Fixed

- Browser OAuth login popups now open as real windows, preserving the opener so the login flow completes
- Chat auto-scroll now follows only when you send input, instead of on every streaming update
- Corrected the browser CDP setting description to match its actual behavior

## [0.43.12-alpha] - 2026-07-05

### Added

- Cmd/Ctrl+click opens browser links in a new tab
- Quick annotation actions in the browser right-click context menu

### Fixed

- Session rows can now be dragged from pinned rows in the sidebar
- Browser tabs stay confined to their owner session, fixing background-tab screenshots
- Annotate and copy now work on pages that enforce Trusted Types (e.g. YouTube)

## [0.43.11-alpha] - 2026-07-05

### Added

- Right-click context menu in the browser webview, with drag-to-chat for images
- Browser page zoom controls
- Framework-aware stable selectors for automation clicks, with ambiguous-match reporting when a selector matches multiple elements

### Changed

- Secret values (passwords, tokens) are now masked in browser type-tool summaries
- Moved "open in external browser" into the browser more menu

### Fixed

- Slash commands are now scoped to the first input line
- 1M context window is now detected from the model `[1m]` tag
- Browser webview persists across view switches and tab favicons render from cache

## [0.43.10-alpha] - 2026-07-05

### Added

- Browser network inspection split into dedicated `browser_network_wait` and `browser_network_body` tools
- Experimental CDP browser tools are now always registered so the agent can discover them, with a clear error when the sub-setting is off

### Changed

- Upgraded Claude Agent SDK to 0.3.201
- Upgraded Codex to 0.142.5

### Performance

- Cut redundant per-delta recomputation in the chat render hot path for smoother streaming

### Tests

- Aligned `content_delta` test shape and added a `self` polyfill

## [0.43.9-alpha] - 2026-07-04

### Added

- Experimental CDP-based browser automation tier, toggleable in tool settings

### Fixed

- CDP key and text input now routes to the focused webview guest
- Browser screenshot lightbox close button is now clickable on macOS

### Performance

- FireText harness animation switched to a sprite-based renderer
- Edit-diff computation is now idle-throttled to reduce stream-time jank

## [0.43.8-alpha] - 2026-07-03

### Added

- Browser page-load progress bar replaces the spinning reload icon
- Proceed past certificate-error sites with an explicit warning
- Bookmark the current page with Cmd/Ctrl+D and edit its URL in the bookmark editor
- Chat snaps to its minimum width the first time an activity panel opens

### Fixed

- Cmd/Ctrl+W now reliably closes the active activity tab
- Cmd/Ctrl+T opens a browser tab from the empty activity launcher
- The active terminal is focused every time the terminal panel opens
- Bookmark editor now shows as a modal dialog
- Maximized browser header favicon aligns with its tab
- Tightened the Windows header-to-card gap and removed the header divider

## [0.43.7-alpha] - 2026-07-03

### Added

- Browser bookmarks with folders, plus history autocomplete in the address bar
- browser_snapshot can now target a specific section and grep the console

### Fixed

- Activity panel absorbs window resizing without flashing the chat
- Revealed compact ticks now render above the compaction marker
- Activity panel collapse animates on both sides

## [0.43.6-alpha] - 2026-07-02

### Added

- Favicons now appear before markdown links in chat
- Activity panel toggle is now positioned on the panel's own side

### Fixed

- Chat auto-scroll now detects intent by scroll direction, avoiding unwanted jumps back to the bottom
- Browser screenshot and annotate icons stay visible when the address bar is empty
- Removed black boxes behind dim/italic styled terminal text

### Changed

- The agent is now told it runs in the SuperOne GUI rather than a terminal

## [0.43.5-alpha] - 2026-07-02

### Added

- Activity panel launcher with embedded terminals, plus a toggle to open it in single mode
- Mobile file upload progress now surfaces as toasts on the desktop
- Usage gauge now shows the remaining 5-hour percentage next to its icon

### Fixed

- Window drag region is restored after resizing the activity panel

### Changed

- Upgraded the Claude Agent SDK to 0.3.198

## [0.43.4-alpha] - 2026-07-02

### Added

- Browser keyboard shortcuts for toggling annotate mode and opening a new tab
- Browser now supports popup-based login (e.g. Google Sign-In) by handling it as a same-tab redirect

### Fixed

- Address bar placeholder now clarifies that you can type a search term or a URL
- Long URLs no longer overlap the external-link icon on hover
- Mosaic panes no longer all flash when switching focus between panes

## [0.43.3-alpha] - 2026-07-01

### Fixed

- Mosaic browser/mini-app host now stays visible across single↔mosaic transitions
- Fixed the single→mosaic drop-zone measurement to use the full container

## [0.43.2-alpha] - 2026-07-01

### Added

- Browser automation through MCP tools — navigate, click, type, screenshot, and manage tabs, with per-session browser isolation and a custom in-chat UI for browser tool calls

### Fixed

- Header session menu now shows for established in-memory sessions

## [0.43.1-alpha] - 2026-07-01

### Fixed

- Browser webview host layer now yields during dockview tab drag-to-split, so the split divider stays draggable
- Restored the card's left margin when the sidebar is collapsed and the activity panel sits on the left

### Changed

- Upgraded Claude Agent SDK to 0.3.197 (tool-result delivery dedup fix in extended sessions; hook payload prompt_id; Claude Code v2.1.197 parity)

## [0.43.0-alpha] - 2026-06-30

### Added

- In-app browser in the activity panel
- Annotate elements on a browser page — add comments, style tweaks, and a screenshot — and attach them to the chat input as removable chips that send as text plus image attachments

### Fixed

- Scope per-session draft writes to the owning pane session, preventing draft text from leaking across panes in split/mosaic layouts

## [0.42.1-alpha] - 2026-06-30

### Added

- Mini-apps can now defer their first tool call until they're fully ready, avoiding a race where the canvas wasn't yet mounted
- The turn scroll-indicator becomes scrollable when its ticks overflow the available height

### Fixed

- A failed task tool call no longer creates a phantom todo entry
- Resumed sub-agent streams now route back under their original Agent block instead of leaking into the main conversation
- Mosaic tiles keep their minimum width when the sidebar is resized
- Each mosaic tile's activity-panel state stays isolated when maximizing and restoring
- Dropping a session into the chat area is correctly ignored after maximizing from a mosaic
- Mini-app tools remain usable in a mosaic pane without forcing a collapse to single view
- Drag previews paint with a transparent background on the first frame, removing a brief opaque flash

### Changed

- Localized previously hardcoded mosaic drop-preview and tile tooltip strings

## [0.42.0-alpha] - 2026-06-29

### Added

- Session mosaic: drag a session into the window to open a multi-pane grid, with a binary split-tree layout, directional drag-and-drop placement, resizable dividers, and per-tile chrome (title, actions menu, theme toggle). Toggle between single and grid modes from the session header; non-active panes stay live in the background, and the grid collapses back to single when a terminal or activity view opens
- Each mosaic pane is colored with its own session's harness hue
- Drag a session out of the window to open it in a standalone mini window
- Session actions menu in the coding header title

### Fixed

- Sub-agent text and thinking no longer leak into the main conversation; nested and background sub-agent tool calls now render correctly, including async/nested running agents in the status-bar panel
- A Bash command exiting non-zero is now shown as a command result instead of a tool error
- Insight blocks wrapped in a blockquote or indentation now render correctly
- Closing a mosaic pane down to the last session no longer leaves a stale restorable layout

## [0.41.15-alpha] - 2026-06-28

### Added

- Mobile can now upload files to the desktop, choosing LAN or relay transport automatically with R2 cleanup after delivery
- The scroll indicator shows a persistent compact tick with a hover preview

### Fixed

- Custom-provider agents inherit the full environment so their bash sessions keep PATH and can find git and other tools
- Subagents can no longer rename the session
- The todo panel no longer yanks back to the active task

## [0.41.14-alpha] - 2026-06-27

### Added

- Replaced the conversation scrollbar with a turn-based scroll indicator for quicker navigation
- Reasoning blocks now display and persist their thinking duration, with consecutive blocks merged into one (Codex now matches Claude)
- The session-rename tool call is hidden from the conversation

### Fixed

- The current folder stays in sync so the status bar and suggestions render correctly
- Deepened the canvas floating chat window opacity in dark glass mode

### Changed

- Updated the Claude Agent SDK to 0.3.195 and the Codex CLI to 0.142.3

## [0.41.13-alpha] - 2026-06-26

### Added

- The status-bar sub-agent panel now lists all running sub-agents, including nested ones
- Provider presets are grouped by Coding Plan / API tier with brand icons and direct API-key links
- GLM and MiniMax subscription usage now appears in the status bar

### Fixed

- Nested sub-agents now render recursively instead of leaking into the main agent's view
- The selected option is now visually distinguished in the preview question panel
- Worktree root now stays correct when switching sessions across projects
- Session resume keeps the resolved working directory when the worktree path is gone
- The background-task stop button is pinned to the left of the expand chevron

### Tests

- Realigned test suites with lazy analytics, card gutter, and sidebar context menu

## [0.41.12-alpha] - 2026-06-24

### Fixed

- Custom providers no longer display an incorrect built-in brand icon

### Changed

- Updated the Claude Agent SDK to 0.3.186 and the Codex CLI to 0.142.0

## [0.41.11-alpha] - 2026-06-19

### Added

- Context menus now render with native vibrancy in Liquid Glass mode
- Claude rate-limit popover gained a manual refresh button and a last-updated timestamp

### Fixed

- Slash menu now matches commands by name only and ranks exact-match skills above weaker fuzzy matches, ordering groups by best score

## [0.41.10-alpha] - 2026-06-19

### Fixed

- Codex pending approval prompts now restore correctly after reconnecting
- Subagent message blocks span the full reading width (removed stray left indent)
- Background task panels use an opaque background in Liquid Glass mode for legibility
- Workflow agent labels now derive from the first non-empty line of the prompt
- Subagents no longer pick up `session_rename` guidance meant for the main agent

## [0.41.9-alpha] - 2026-06-19

### Added

- GLM presets updated to GLM-5.2 with 1M context.
- Codex: rate-limit reset credits surfaced with a manual reset option.

### Changed

- Bumped Claude Agent SDK to 0.3.181.
- Light theme card lightened (0.975) and Claude default hue set to 40.

### Fixed

- Codex footer token totals are preserved after a turn completes.
- Same-named skills are now deleted by source path instead of a reconstructed path, so the correct skill is removed.
- Directory hint now takes layout height when messages are present, fixing layout shift.

## [0.41.8-alpha] - 2026-06-12

### Added

- Codex: account token usage surfaced from app-server 0.139.
- Model fallback indicator in chat so you can see when a request falls back to another model.
- HTML preview format for AskUserQuestion prompts.
- Stop button for background tasks in the status-bar panels.

### Changed

- Permission mode and additional directories now switch in place, without rebuilding the agent backend.
- Bumped Claude Agent SDK to 0.3.175.

### Fixed

- Background tasks are now tracked so the idle reaper no longer silently kills them.
- Native window appearance is pinned to the in-app theme, fixing the washed-out vibrancy haze on Liquid Glass when the system and app themes differ.

## [0.41.7-alpha] - 2026-06-12

### Fixed

- Dark-mode tool card opacity corrected; zoom panel glass layers split for cleaner separation and tables get a wider zoom view.
- Liquid Glass: terminal now blends with the panel surface, and dark-mode destructive color is toned down.
- Horizontal scrollbar no longer covers the last line of a diff.

## [0.41.6-alpha] - 2026-06-11

### Added

- Liquid Glass theme mode with translucent dark surfaces.
- Auto-mode permission suggestions with restyled permission prompt.
- Codex: plan completion is now enforced via a system prompt append.

### Changed

- New success/warning/error semantic tokens; chat status and connection indicator colors converged onto them.
- Compact icon buttons converged onto a shared IconButton primitive for consistent hover behavior.

### Fixed

- Reworked the effort-max flame easter egg for light mode: particles mirror the dark-mode structure with a light-adapted color ramp, and the text flickers with noise-driven firelight.
- Dark-mode allow/deny button saturation now matches light mode.
- Diff gutter merged with the tool card surface.
- Code blocks adapt to the theme and share the unified muted surface.
- Inline permission panels lifted to the card surface with improved contrast.

## [0.41.5-alpha] - 2026-06-10

### Added

- New floating-card coding layout with refined spacing and a clearer resize-handle affordance.
- File minimap now only appears when the file overflows a single page.

### Changed

- Refreshed design tokens: neutralized the accent color, added a highlighted token, and refined sidebar switcher/row colors.
- Updated Claude Agent SDK to 0.3.170 (adds claude-fable-5 model support).

### Fixed

- Chat stays a floating card when the sidebar is collapsed.
- File preview editor background now matches the card surface.
- Insight block renders correctly when its header is glued to the leading prose.
- Windows: project selector shows the project basename instead of the full path.
- Windows: LayoutToggle appears in the activity panel header when the sidebar is visible.

## [0.41.4-alpha] - 2026-06-08

### Added

- Share desktop files to mobile via the `mobile_share_file` MCP tool, rendered as a chat block with live upload progress.
- Live usage display for the Claude provider.
- Improved markdown table readability with a frosted fullscreen view.
- `statOnly` mode for `read_desktop_file` to fetch metadata without reading contents.

### Fixed

- `read_desktop_file` no longer rejects paths outside the configured roots.

## [0.41.3-alpha] - 2026-06-06

### Added

- Custom Windows title bar with native overlay window controls.

### Fixed

- New sessions created via worktree switch now inherit the current harness instead of resetting.
- Codex tool groups now auto-collapse.
- Insight headers with a single trailing dash are now recognized.
- Guarded the `global_resource_cache` migration against a missing `codex_models_json` column.

### Changed

- Bump Claude Agent SDK to 0.3.165.

### Performance

- Composited harness session icon animations and reused canonical harness icons with a more compact sidebar render level.

## [0.41.2-alpha] - 2026-06-05

### Added

- Codex sidebar now shows ChatGPT subscription rate limits.
- Worktree: assign a detached worktree to an existing branch.

### Fixed

- Code highlighting and Mermaid diagrams now render the moment a fence closes during streaming, instead of waiting for the full reply.
- Failed bash and background tasks now surface an error state.
- Unresolvable markdown links render as plain anchors instead of `[blocked]`.
- Field-less synthetic API errors no longer leak into the slash-command popup.
- Resolved React correctness bugs, including unconditional hook calls in ToolBlock and the usage heatmap.

### Changed

- Bump Claude Agent SDK to 0.3.162.
- Bump Codex (`@openai/codex`) to 0.137.0.

### Performance

- Enabled React Compiler and lazy-loaded heavy panels, vendor chunks, PostHog, date-picker, workflow view, and image zoom — smaller startup bundle.
- Narrowed sidebar chat-store subscriptions to avoid re-renders on draft text.
- Removed React Compiler bail-outs across components.

## [0.41.1-alpha] - 2026-06-02

### Added

- Codex now surfaces MCP server startup status in the duration footer, and refreshes available tools when mini-apps change.
- Mini-app fs API exposes `trashFile` for author scripts.

### Fixed

- Chat: compact badges now sit inline after the title, wrapping to a new line only when the row is narrow.
- Chat: assistant text streams reliably under heavy render load.
- Codex: mini-app tools load on @-mention even when the panel is closed, and the @-mention reminder now enumerates mini-app MCP tool names.
- Codex: the SuperOne MCP stdio bridge is hardened against transient IPC failures.
- Mini-app: multi-root fs paths are disambiguated via explicit `@scope` prefixes.

### Changed

- Upgrade Codex to 0.136.0 and claude-agent-sdk to 0.3.159.

## [0.41.0-alpha] - 2026-06-01

### Added

- Terminal color schemes — choose from Ghostty-based light/dark ANSI palettes (Monokai Remastered, Catppuccin, Tokyo Night, Dracula+, Nord, Gruvbox, and more) with a live preview. Defaults: Monokai Remastered (dark), Catppuccin Latte (light).
- New Appearance settings page grouping Interface and Terminal controls, separated out from General (Language stays in General).
- Font selection — pick the UI font and terminal font (with monospace filtering) plus terminal font size, using the system's installed fonts.

### Fixed

- Mini-app upgrades now take effect without an app restart — protocol responses are served with `no-store`, so reopening a panel always loads the latest version instead of a cached copy.
- Mini-app author type definitions (`superone.d.ts`) are now generated from a single source of truth, fixing drift that left out `ui.startDrag` and the standalone tool renderer phase.

## [0.40.3-alpha] - 2026-06-01

### Added

- Mini-app database and key-value storage are now dual-scoped and decoupled from install location — data is resolved by path specificity, so a mini-app's persisted state survives reinstalls and relocations.

### Fixed

- Prevent a native crash when dragging a file chip.

## [0.40.2-alpha] - 2026-05-31

### Added

- Update Channel setting — groundwork for per-channel auto-updates. A channel preference now appears in Settings (alpha only for now; beta/stable open up once those tracks are published). Switching to a more-stable channel allows a one-time downgrade onto that track.
- Mini-app `ui.startDrag` API — mini-apps can start a native file drag-out, so generated files can be dragged into Finder or other apps.

### Fixed

- Chat compaction indicator metadata now wraps into pills on narrow chat widths instead of overflowing.

### CI

- Release pipeline reworked into two decoupled steps: `promote` is now archive-only, and a separate manual `set-latest` publishes a version to a channel — with cascade to less-stable channels, permanent per-channel download links, and one-command rollback.

## [0.40.1-alpha] - 2026-05-31

### Added

- Mobile remote control now receives workflow metadata and the running agent list, with workflow agents attached to their history messages.
- File chips can be dragged by their icon while the filename text stays selectable.

### Fixed

- Non-markdown files now show a "File" tab label instead of "Editor".
- Synthetic API-error messages are no longer misinterpreted as slash command output.
- Mini-app iframes emit an explicit `frame-src` in their CSP, preventing them from falling back to `default-src 'none'`.

## [0.40.0-alpha] - 2026-05-30

### Added
- WYSIWYG Markdown editor mode with live Mermaid diagram and math (KaTeX) rendering, including code/Mermaid block headers and a file tab
- Markdown editor slash command to insert tables via a grid picker, with a row/column context menu
- Markdown editor links now route through the link-safety confirmation modal before opening
- Workflow DAG view reconstructs and replays recorded runs, renders workflow output, groups the agent list by phase, and shows each subagent's StructuredOutput as a tool block

### Fixed
- Keyboard focus stays on the Workflow DAG canvas
- Workflow node transcript card is now centered
- Thinking/text runs stay merged across interleaved subagent blocks
- Removed the duplicated output section in workflow subagent transcripts

### Changed
- Upgraded Claude Agent SDK to 0.3.158

## [0.39.0-alpha] - 2026-05-29

### Added
- Workflow tool calls now render as a live, progressive block with a zoomable topology DAG. Sub-workflows and fan-out branches expand inline, and compact progress plus the final result stream in directly from the SDK.

### Fixed
- The session switcher title now stays in sync when an agent renames its session.

### Changed
- Refreshed stale default model IDs in the provider presets.

## [0.38.7-alpha] - 2026-05-29

### Fixed
- Codex app-server failed to launch on Windows with `write EPIPE`. The bundled `codex.exe` path was derived by slicing on a hardcoded `/`, which broke on Windows' backslash separators and produced an invalid binary path. Path resolution now uses platform-aware `node:path`, and genuine spawn failures surface the real error instead of a misleading EPIPE.

### Changed
- Bumped the Claude Agent SDK to 0.3.156 (parity with Claude Code v2.1.156).

## [0.38.6-alpha] - 2026-05-29

### Added
- Sonnet 4.6 is now eligible for Auto Mode on Max accounts.

### Changed
- Default Claude effort now resolves to `high` instead of `xhigh`, matching Opus 4.8's new baseline. Sessions where you explicitly picked an effort are preserved; sessions you never touched migrate from `xhigh` down to `high` on next load.
- The ULTRATHINK Easter egg on the effort toggle moved from `high` to `xhigh` — the rainbow badge only appears when you actively bump above the default now.

### Fixed
- Long-running stdio MCP servers no longer get restarted on every reconcile pass (pulled in from upstream Claude Agent SDK 0.3.154).

## [0.38.5-alpha] - 2026-05-27

### Fixed

- Message list virtualization reverted. The IntersectionObserver-based virtualization shipped in an earlier alpha caused intermittent scroll-jumps and message-not-rendering on long transcripts; the simpler INITIAL_RENDER_COUNT + incremental-show approach is restored.
- Session working directory now syncs on `SESSIONS_RESUME` IPC. Resuming a session whose worktree had been switched on disk would land the new agent runtime at the wrong `cwd`; the resume path now calls `session.switchCwd()` whenever the recorded `worktreeCwd` differs from the runtime's current cwd.
- Prewarm now uses `worktreePath` as the prewarm cwd (matching the send path). Previously the warmup hint omitted `worktreePath`, so a Claude subprocess prewarmed at the project root could not be reused when the actual send happened from a worktree subdirectory — every send paid the full cold-start cost. The prewarm hint now mirrors the send-message hint, and `WarmupManager`'s key includes the worktreePath so cache hits actually fire.

### Added

- `@superone/shared` exposes a `harness-capabilities` table (`supportsMcp` / `supportsTodos` / `supportsSubagents` / ...) so renderer feature gates can branch on harness capability declaratively instead of `if (provider === 'codex')` scattered across files.

### Changed

- Chat store split: the 5125-line `apps/desktop/src/renderer/src/stores/chat.ts` is now a one-line re-export of `chat-store/`. Internals are reorganized into `helpers/`, `slices/` (claude / codex / core / event / session / tool), `event-reducer/` (one file per event-type group), `harness/` (per-harness side effects), `codex/` (runCodexCommand body), plus `types.ts` / `defaults.ts` / `selectors.ts`. No user-visible behavior change — all 58 event-reducer case branches are preserved, all hotfixes from main are ported through.
- `ModelSelector` split into per-harness components and provider resolution centralized into a single routing helper. Permission-prompt config, slash-command matching, assistant-copy text, and `ChatStatusBar` harness branches each live in dedicated subpackages.
- `packages/shared/src/harness/` grouping: `HarnessId`, `harness-brand`, `harness-capabilities` all under `harness/` instead of scattered at the package root.

### Tests

- New sibling unit tests for the four largest previously-untested chat-store files: `helpers/send-message.test.ts` (12 tests covering worktree activation, IPC failure rollback, queued-send priority, miniapp authorize), `helpers/session-lifecycle.test.ts` (10 tests covering resetSession idempotency, worktree-switch reset, setPreferredProvider, clearMessages bash-output isolation, disconnectRemoteSession), `slices/event-slice.test.ts` (14 tests covering `remote_session_*`, `provider_changed`, lazy_session creation, syncLiveSnapshots merge + error path), and `helpers/interaction.test.ts` (8 tests covering respondToPermission / answerQuestion / dismissQuestion / respondToPlanApproval).
- Plus per-reducer sibling tests across `event-reducer/` (content / lifecycle / message-complete / permission / slash / tool / usage / codex), `slices/tool-slice`, `selectors`, and helper modules (`agent-defaults` / `chat-helpers` / `lifecycle` / `persistence` / `store-helpers`) for the refactor split.
- chat-store typecheck is clean (0 errors); full chat-store suite is 524/524 passing.

## [0.38.4-alpha] - 2026-05-27

### Fixed

- Claude subprocesses accumulating one-per-old-session-click. Two compounding bugs: (1) `WarmupManager` was instantiated per `ClaudeBackend`, so each session held its own warmup slot with no cross-session GC — `idleTimer` only watched the active runtime, never the warmup slot, and the only release path was `backend.close()` which switching sessions doesn't trigger. (2) `chat.ts` fired `triggerPrewarm` from seven non-typing call sites (Case A/B `switchSession`, `ensureSession`, `resetSession`, `setPreferredProvider`, etc.), so every history-session click spawned a new warm process that nothing would ever consume. `WarmupManager` is now a module-level singleton (one prewarm slot per harness, disposed at `before-quit`), `chat.ts` keeps only the three legitimate triggers (`setDraftText` non-empty + model/effort change while drafting), and `ClaudeBackend.prewarm` compares the requested key against `_activeRuntimeKey` to skip prewarms that would just duplicate the running session's config while still forwarding key-change prewarms for rebuild-ahead.

### Changed

- Prewarm now keep-alives during long typing. `setDraftText` schedules a 30s-throttled ping while the draft is non-empty, and `WarmupManager.prewarm` resets the slot's idle timer on same-key hits. `STALE_TTL_MS` tightened from 5min to 3min — combined with the keep-alive, a slot only dies if the user stops typing for 3 minutes, instead of dying mid-thought.
- `CodexBackend.warmHandlePromise` now carries a 5-minute idle timer as belt-and-suspenders against the same class of leak. The fix above eliminates the upstream trigger (off-typing prewarm calls), but Codex's `warmHandlePromise` was structurally vulnerable to the same pattern, so the timer hardens it against future regressions.

### Tests

- `claude-backend.test.ts` adds two scenario tests for the `_activeRuntimeKey` short-circuit: "skips prewarm when active runtime already matches the requested key" and "still forwards prewarm when key changes after start (rebuild-ahead)". The two together pin down that we cut waste without breaking model/effort change paths.
- Inverted four `chat-store.test.ts` assertions that previously expected `prewarm` to fire on `ensureSession` / `setPreferredProvider → codex` / `resetSession` / Case B `switchSession`; the new assertions encode "prewarm only on typing" as a regression boundary.

## [0.38.3-alpha] - 2026-05-26

### Fixed

- Orphaned Claude subprocesses on the warmup-hit and cold-start paths — completes the 0.38.2-alpha fix, which only covered the warmup-discarded slot. After a warm slot was consumed (or when a cold start ran without any warmup), the spawn's `AbortController` was either orphaned at `consume()` time or never aborted at all; `releaseRuntime`'s `query.close()` (stdin EOF) was the only kill signal, and a binary that ignored stdin EOF lingered forever. Spawn-time `AbortController` ownership is now plumbed through `WarmupManager.consume → createSessionQuery → ClaudeBackend`, and `releaseRuntime` aborts it after the `iterationDone` 5s race so a stuck binary always receives SIGTERM. `ensureRuntime` now also injects a fresh `AbortController` on respawn instead of reusing the just-aborted one (which would have SIGTERM'd every revived subprocess at birth).

### Tests

- Four new regression tests in `claude-backend.test.ts` assert SIGTERM-on-release independently for: close, idle release, warmup-hit consume, and ensureRuntime fresh-AC contract. The tests are designed to remain green only if all four fix sites are in place — removing any one turns at least one test red.

## [0.38.2-alpha] - 2026-05-25

### Fixed

- Warmed-but-discarded Claude subprocesses (SDK 0.3.150) no longer leak. The SDK's `WarmQuery.close()` only ends stdin, but the binary doesn't honor stdin EOF during the warm/init phase, so every discarded warm slot (`stale` / `key_changed` / `dispose`) was orphaning a child process — observed in packaged 0.38.1-alpha as 6 concurrent SDK children for one session, alive for hours. `WarmupManager` now owns the spawn's `AbortController` and calls `abort()` in every discard path, which turns into a SIGTERM via `spawn({ signal })`. The consume path (warm slot → real `Query`) is unchanged.

### Tests

- New `warmup-manager.test.ts` locks down the SIGTERM-on-discard contract — five cases cover both the `startup()` injection and the dispose / key_changed / resolved-but-superseded cleanup races. Mutation-tested: removing either `abort()` turns three of five red.

## [0.38.1-alpha] - 2026-05-24

### Fixed

- Startup crash `createLucideIcon is not a function` introduced in 0.38.0-alpha. Pinned vite to ~7.3 (Rollup 4 backend) to bypass a rolldown 1.0.0-rc.17 chunk ordering bug that hoisted lucide icon declarations before the factory function definition.
- Mini-app preload module resolution under strict ESM: `miniapp-api-runtime.js` now exports as a proper ES module (kept CJS fallback for `?raw` inlining).

### CI

- Added `bun run check-deps-lock` to all three build workflows; rejects `vite >= 8` and `rolldown` from `bun.lock` to prevent re-introducing the rolldown regression.

### Tests

- Vitest now explicitly uses `esbuild.jsx: 'automatic'` (vite 7 default is classic, which broke `.test.tsx` with `React is not defined`).

## [0.38.0-alpha] - 2026-05-24

### Added

- Codex: Marketplace add/remove/upgrade buttons for Codex extensions
- Codex: `/goal` slash command opens the thread goal dialog
- Codex: read-only Hooks panel in Settings
- Codex: `:read-only` permission preset
- Codex: backpressure retry, version logging, and notification opt-out
- Codex: slash commands refresh automatically when skills change

### Fixed

- Session: tightened the Claude idle release window and added lifecycle logs
- Session: forked sessions now truncate SQLite messages at the fork point
- Worktree: file IO is routed through the effective project root
- Agent: SDK assistant typed errors are now surfaced via `message_error`

### Changed

- Codex: upgraded `@openai/codex` to 0.133.0

### Performance

- Codex: spawn the native binary directly, skipping the Node bridge
- Renderer: cut chat-panel CPU/memory with rAF-batched streamdown, a virtualized list, and lazy mermaid/katex

## [0.37.3-alpha] - 2026-05-23

### Fixed

- Desktop: rebuilt the app icon with a rounded baseplate and corrected grid alignment

## [0.37.2-alpha] - 2026-05-22

### Added

- Session: fork a session from any earlier message, branching the conversation at that point

### Fixed

- Codex: the MCP stdio bridge now shuts down when its parent Codex process exits, fixing an orphaned process that leaked ~125MB per Codex session restart

### Changed

- Desktop: redesigned app icon with a baseplate and stacked logo
- UI: removed the focus ring on context and dropdown menus

## [0.37.1-alpha] - 2026-05-22

### Added

- Session: fork a session into a local checkout, with both worktree and local fork options surfaced in the context menu

### Changed

- Sidebar: session history is now a dedicated in-sidebar panel
- Desktop: updated app icon

## [0.37.0-alpha] - 2026-05-22

### Added

- Worktree: hand off uncommitted changes to a local checkout, and fork a session into a dedicated worktree
- Sidebar: fuzzy file search with tree-structured results
- Skills: built-in and plugin skills now carry a type badge; skill cards hide their toggle when collapsed and show a disabled badge
- Plugins: marketplace listings now show GitHub stars and cache their logos
- Chat: mention and slash-command popup entries are grouped into sections

### Fixed

- Chat: the history panel no longer hijacks the active session
- Chat: agents no longer flood chat with duplicate media embeds
- Chat: streaming subagent deltas keep their parent tool-use ID when merged
- Chat: subagent full-screen view is constrained to the chat content width
- Plugins: switching harness now shows a loading state and clears stale data

### Changed

- Desktop: updated app icon

### Tests

- Desktop: inline `@lobehub` / `@emoji-mart` dependencies for vitest

## [0.36.1-alpha] - 2026-05-21

### Added

- Chat: subagents now have a dedicated full-screen view, and their text and thinking stream live as content deltas
- Codex: generated images gain a "copy prompt" action in their right-click menu

### Fixed

- Sessions: rewind and settings changes now recover an idle-released backend runtime instead of failing
- Remote: Codex collab tool calls are grouped into blocks so they render correctly on mobile
- Agent: subagents are now blocked from renaming the main session
- Mini-App: dragging an external file into a mini-app panel works again

## [0.36.0-alpha] - 2026-05-20

### Added

- Codex: subagents (workers and forks) now render as a unified subagent card; the card surfaces an amber failure block when a collab call errors out (e.g. `notFound` on a resumed worker), and ForkedThreadView aggregates each agent's full history across collabs
- Codex: dedicated per-thread dispatcher with notification backfill so fork events that arrive before the fork inbox is registered still route correctly; subagents and forks are now blocked from rewriting the main session title
- Harness: brand-specific Claude/Codex session icons that animate per status (running, background, unseen, automation) across the sidebar, session switcher, and pinned list; worktree status moves to a hover-only chip next to Pin
- Chat: markdown images now match the Codex gallery affordances — click to open a zoom/pan lightbox, right-click for copy / add to chat / reveal in folder, native file drag-out
- Sessions: idle backend runtimes are released after 60s of inactivity (no in-flight turn, no queued message); Claude tears down its SDK subprocess, Codex returns its app-server connection to the project pool, and lazy re-spawn happens transparently on the next send

### Fixed

- Chat: session title now hydrates from the DB when restoring history (sidebar was correct, the in-chat header was falling back to the first user message)
- Chat: @-mention search no longer dies mid-IME composition, no longer gets drained by Electron's `Cache_Data` directory (now honors per-root `.gitignore` via fdir + ignore + fzf, ~10× faster on this repo), and one-off typos no longer strand the picker for longer queries
- Terminal: macOS apps launched from Finder now default `LANG` / `LC_CTYPE` from `app.getLocale()` so CJK pty output renders correctly instead of being mangled by the C locale

## [0.35.7-alpha] - 2026-05-19

### Added

- Chat: file attachments now render as chips in Claude messages, with a right-click context menu and native drag-out support
- Skills: Codex skills under `~/.codex/skills` (including `.system`) are now discovered

### Fixed

- Chat: @-mention popup now closes once a query yields no matches
- Chat: clicking to place the cursor no longer mis-triggers text selection
- Codex: file-link chips now also apply to fallback markdown paths
- Plugins: the "unknown" CLI version sentinel is now hidden on the settings page
- Plugins: skill-only marketplaces now surface via their `marketplace.json` manifest

### Changed

- Chat: inline media in messages is now size-constrained
- Chat: app drawer is now localized
- Input: `/` hint now mentions skills
- Activity: drop indicator now has a dark-mode background

## [0.35.6-alpha] - 2026-05-19

### Added

- Codex: images generated during a turn are now collected into a single gallery shown at the end of the turn
- Codex: right-click a generated image to copy it, reveal it in its folder, or add it to chat; images can also be dragged out to copy or into the chat input

### Changed

- Terminal & Activity: tabs can now be reordered by dragging (Chrome-style tab chips)

## [0.35.5-alpha] - 2026-05-19

### Added

- Terminal: `⌘T` opens a new terminal (only fires when the terminal panel is focused)
- Settings: macOS "Crisp Text" toggle in General → Appearance to opt out of grayscale font smoothing

### Fixed

- macOS: text now renders with grayscale font smoothing for sharper, thinner glyphs (on by default; can be disabled in Appearance)
- Mini-apps: `⌘W` now closes the focused panel mini-app tab instead of the whole window
- Chat: todo description divider is now vertically centered on the status circle

### Changed

- Mini-apps: dev reload / devtools icons moved into the tab chip and fullscreen header

## [0.35.4-alpha] - 2026-05-19

### Added

- Mini-apps: new API Showcase example app demonstrating the bridge APIs
- Terminal: tab title now auto-updates from the shell's OSC title sequence

### Fixed

- Mini-apps: camera and media capture fixes
- Terminal: WebGL renderer falls back gracefully on GPU context loss; selection highlight resolved to an opaque sRGB color

### Changed

- Terminal: clearer hide-panel icon; the chat toggle pulses when the panel is collapsed

## [0.35.3-alpha] - 2026-05-18

### Fixed

- Activity bar: unified drag-split overlay across mini-app and file panels
- Sidebar: resize indicator stays visible while dragging
- Terminal: readable light-mode theme, now using the Canvas renderer
- Plugins: settings page max-width aligned with the other resource pages

### Changed

- Chat: the @ mention placeholder now notes mini-app mentions (Claude & Codex)

## [0.35.2-alpha] - 2026-05-18

### Added

- Terminal: clickable links, WebGL renderer, Unicode 11 support, and ⌘F in-terminal search
- ⌘W closes the active tab, falling back to closing the window when no tab is focused

### Fixed

- Pending interactions are now tagged with session/project so they survive a window reopen

### Tests

- Terminal instance teardown extracted into a pure function with a crash regression test
- ⌘W focus routing extracted into a pure function with regression tests

## [0.35.1-alpha] - 2026-05-18

### Fixed

- Codex: todo list now reaches mobile via the dedicated todo result channel
- Codex: chat todos no longer render the composite task id prefix
- Terminal: per-session open state, with per-project shared terminal instances

## [0.35.0-alpha] - 2026-05-17

### Added

- Integrated terminal: local PTY-backed terminal (node-pty + xterm) with a dedicated coding drawer, plus Phase 2 remote terminal over relay/LAN — inbound command execution with session ownership and snapshot chunking
- Remote: chat session rename titles are now forwarded to mobile as tool summaries
- Remote: richer Task fields forwarded to the mobile todo channel

### Fixed

- Codex: real turn interrupt, with correct per-bubble item attribution
- Chat: `resetSession` is now idempotent on pristine sessions
- Chat: todo "blocked-by" now renders from the inverse blocks edge
- Remote: streaming markdown tables stay intact across delta boundaries
- Sidebar: session pin icon width stays collapsed until row hover

### Changed

- Coding: session title max-width widened to 300px

## [0.34.1-alpha] - 2026-05-17

### Added

- **Provider dialog is now scoped to the entry harness** and remembers which section you last opened per harness, so reopening the dialog lands you where you left off for that harness.
- **Todo UI adapts to the new Task system fields**, keeping the in-chat task list aligned with the updated agent task model.
- **Upgraded to Claude Agent SDK 0.3.143.**

### Fixed

- **Custom Codex provider connectivity test hardened** so a misconfigured provider fails clearly instead of intermittently.
- **Queued-turn streaming status fixed.** A user-echo queued turn now emits `status_change:streaming`, so the UI no longer appears idle while the queued message is being processed.
- **File search no longer starves directories.** `collectFiles` now traverses round-robin, so large or deep folders can't crowd out results from other directories.

### Tests

- **AppSidebar test stabilized** by stubbing `window.app.getAppSettings` in the mock.

## [0.34.0-alpha] - 2026-05-16

### Added

- **Mini-app background worker API.** Mini-apps can declare a headless background worker that keeps running — downloads, long-lived tasks — independent of any visible window. Ships a dedicated worker-host shell process, IPC wiring with lifecycle enforcement and an app-quit gate, a per-project worker group in the sidebar with live status text, KV + peer type declarations in the generated `superone.d.ts`, and a dual-path (dev/webview) channel bridge. The `hello` example mini-app now includes a background download demo plus an external-URL download variant.
- **Per-project mini-app drawer order is now persisted** and restored on reopen.

### Fixed

- **Custom Codex provider now actually takes effect.** A selected custom Codex provider previously failed to propagate to the running session; it is now applied.
- **Queued-message handling.** Editing or deleting a queued message now honors the dequeue result; consuming a queued message no longer produces a duplicate transcript entry.
- **Streaming status no longer gets stuck.** A turn that completes now reliably settles the streaming state instead of leaving the UI spinning.
- **Stop button now interrupts immediately** on click instead of waiting for the next event.
- **Per-session title syncs on `session_title_changed`**, so a renamed session shows the correct title without a reload.

## [0.33.0-alpha] - 2026-05-15

### Added

- **Standalone mini-app tools render as iframes inside the chat tool block.** A mini-app can declare `standalone: true` tools that execute and render entirely inside an iframe placed in the chat message — no panel, no separate UI. The single `renderer.result.template` HTML both registers the handler via `window.superone.tools.handle(...)` and paints the result UI. Calls survive panel close, viewport-scroll unmount (cached replay on re-entry), and out-of-order `miniapp-ready` vs callEntry delivery. Dispatch flows through a new `miniapp.standalone` IPC path with event-trace coverage. Demo: `apps/desktop/examples/miniapp/standalone-demo` ships four tools (`increment`, `read_counter`, `reset`, `show_counter`) so the schema/runtime contract is exercisable out of the box.
- **Standalone tools can declare `renderer.intercept` for two-phase HITL flows.** Phase 1 renders the intercept iframe inside the chat block for user-refined inputs; once submitted (or cancelled with `onCancel: reject | resolve-empty`), phase 2 takes over as the standalone result iframe. The same `callId` carries through both phases. The `confirm_increment` demo tool walks the pattern end-to-end.
- **Mini-app mention chips in chat input.** `@`-mention any installed mini-app from the chat input; the chip survives copy/paste via invisible zero-width markers, and the message renderer round-trips it back to a chip on receipt.

### Fixed

- **`session_rename` is now always loaded so the model actually sees it.** The MCP server used the deprecated `server.tool()` helper, which the SDK deferred behind `ToolSearch`, so the model never saw the rename tool unless it explicitly searched for it. Switched to `server.registerTool()` with `_meta['anthropic/alwaysLoad']: true`; the agent system prompt was trimmed in tandem since the tool's own description now carries the trigger rules.
- **Standalone tool blocks render reliably on first paint after window reopen.** `ToolBlock` and `ChatMessage` read `useMiniAppStore.getState().apps` instead of subscribing, so when `AppSidebar`'s async `fetchApps` landed after the chat first rendered, both memoized components missed the apps list and fell back to the generic tool block. Switched to a Zustand selector subscription so the standalone branch picks up the apps load mid-mount; pinned with a regression test that flips the store between renders.
- **Panel-mode mini-apps no longer leak over a fullscreened canvas mini-app.** The activity panel collapsed to width 0 but its inner div kept `width: panelWidth`, so panel-mode apps still reported a valid `getBoundingClientRect` and `MiniAppHostLayer` rendered them on top of the fullscreened canvas app. Visibility now gates on matching `(layoutMode, presentation)`.

### Tests

- **Regression test for `StandaloneToolBlock` dispatch lifecycle.** Pins the contract that the iframe call resolves regardless of whether `miniapp-ready` or `callEntry` arrives first, and that the cached-result replay path runs when the block re-enters the viewport. Adds an `IntersectionObserver` mock to `vitest.setup.ts` so future viewport-observation tests can run under jsdom.

## [0.32.1-alpha] - 2026-05-13

### Added

- **Main-process crash diagnostics.** Process-level handlers now route uncaught exceptions and unhandled rejections through `electron-log` with the error's name/code/message/stack plus runtime metadata (appVersion, platform, arch, Electron version). Previously a main-process crash left no trace beyond the OS exit code; `unhandledRejection` coerces non-Error rejections via `String(reason)` so arbitrary thrown values still surface a readable line.

### Changed

- **Session-title rename animation switched to a per-character flip + shimmer.** The agent-driven rename animation now uses a CSS-native `rotateX` flip with an accent-color shimmer per character instead of motion's staggered fade. It fires only when the agent renames the *currently displayed* session; switching to a different session jumps straight to the new title without animating, so navigation no longer looks like a rename.

## [0.32.0-alpha] - 2026-05-13

### Added

- **AI can rename sessions to reflect the topic.** A new `session_rename` MCP tool lets the active model retitle the current chat as the topic clarifies. Sessions you've manually renamed are protected by an `is_user_renamed` SQLite flag (the tool returns `user_locked` so the model stops calling them). Title updates animate in across all six title surfaces (coding header, chat panel header, mini window, sidebar pinned, sidebar list, history dialog) via a per-char stagger tuned to a fixed 1s total.
- **Codex now respects SuperOne's system prompt.** Codex's app-server protocol has no system-prompt append interface, so SuperOne tool-usage rules (`widget_show`, `miniapp_dev_read_guide`, `session_rename`) are injected via `developer_instructions` on every thread/turn — Codex behavior now matches Claude.

### Fixed

- **Codex no longer prompts for permission on SuperOne built-in tools.** `extractSuperoneMiniAppToolName` required a `__` namespace separator that built-in tools (`miniapp_dev_*`, `session_rename`) don't have, so the pre-approve check missed and a permission prompt popped on every internal call. Built-in SuperOne tools are now pre-approved uniformly across Claude and Codex.
- **Mention chips no longer break slash hint / prompt suggestions in chat input.** ProseMirror's `doc.textContent` silently skipped `MentionNode` atoms, so a paragraph containing a mention chip plus a leading slash looked empty to the suggestion engine and the slash hint disappeared. The suggestion and slash-hint paths now use structural API (`paragraph.firstChild.text` / `childCount`) instead.

### Changed

- **PermissionPrompt drops the standalone Always Allow button.** When a permission request has no suggestions, the separate blue "Always Allow" button is gone; always-allow behavior is uniformly carried by the suggestion row.
- **Built-in SuperOne MCP tools renamed to `<category>_<subcategory>_<verb>`.** `read_miniapp_guide` → `miniapp_dev_read_guide`, `setup_mini_app_dev` → `miniapp_dev_setup`, `register_dev_miniapp` → `miniapp_dev_register`, `pack_mini_app` → `miniapp_dev_pack`, `update_superone_types` → `miniapp_dev_update_types`. The standalone `widget` MCP server is merged into `superone` with `show_widget` → `widget_show` and `read_guidelines` → `widget_read_guide`, so both Claude and Codex now share one server and pre-approval is uniform.

## [0.31.2-alpha] - 2026-05-12

### Fixed

- **Worktree sessions can load local assets again.** `local-file` protocol and the media-server only trusted recent-folder roots, so assets referenced from a session running inside a worktree (under `~/.worktrees/...`) were rejected with 403. A new session-repo helper returns distinct `worktree_path` values currently used by sessions and includes them in the allowed roots for both transports.
- **Chat status bar no longer renders both worktree and main-repo branch pills.** `ChatStatusBar` required `session._worktreeBaseBranch` *in addition to* the app-store worktree state, so when the two desynced both pills rendered side-by-side. The app-store is now the single source of truth via `computeIsInWorktree()`, with regression tests covering the desynced-session case.

### Changed

- **Activity panel uses a dedicated MessageSquare tab for session history** instead of folding it into the existing tabs, making it easier to spot.

## [0.31.1-alpha] - 2026-05-12

### Added

- **Dev App Library: a global registry for in-development mini-apps.** A new dev-registry at `~/.superone/dev-registry.json` tracks every dev mini-app on the machine, so a single panel can manage them and install them into any scope (user or current project). `.s1-dev.json` collapses to `{ enabled }` only — the `appId` now comes from the parent directory name and `sourceDir` / `distDir` are reverse-looked-up via the registry (strict schema, alpha-phase). A new `register_dev_miniapp` MCP tool registers existing sources without going through the scaffold flow, paired with 7 new `window.miniapp.devRegistry.*` IPC channels. The Apps settings page gains a "Dev Apps" toggle (renamed from "Library" to avoid clashing with MCP Library's marketplace semantics) opening a `DevAppLibraryView` modeled on the MCP `LibraryView`: multi-select rows, per-row scope chip, bulk install to user / current project, and an "unlinked" badge for registry entries whose source dir is gone. Mini-app developer guides (`overview.md`, `manifest.md`) document the new flow and flag the alpha-phase `appId` timestamp suffix as a cross-machine collab caveat.

## [0.31.0-alpha] - 2026-05-12

### Added

- **Claude plugin settings page is now scope-aware with a structured resource explorer.** You can add a marketplace from GitHub/URL/local path, see its scope (user/project/local from each `.claude/settings.json`'s `extraKnownMarketplaces`, with `claude-plugins-official` surfacing as "Built-in"), and remove it at the correct scope — the right settings file is edited and the CLI's marketplace remove runs only when no other scope still references it. Falls back to the GitHub owner's avatar as the marketplace logo. Plugin detail now parses `.mcp.json` and `hooks/hooks.json` so MCP servers and hook events become first-class entries in the left sidebar; a category list (commands/agents/skills/hooks/mcp) replaces the raw file tree, folder-shaped resources drill into a collapsible FileTree with a `← <icon> <name>` header, single-file resources preview in place, and selecting a hook event shows its JSON plus a "Referenced scripts" list with each `${CLAUDE_PLUGIN_ROOT}/...` path clickable and syntax-highlighted. Expanded plugin cards drawer-animate via motion. A root `postinstall` proxy now runs the desktop workspace's electron-rebuild, since bun does not run lifecycle scripts for child workspaces by default.
- **Worktree session indicator shows git dirty state.** Worktree sessions had no visible dirty signal once a session became "old" — the branch popover only renders when the user can still switch worktrees. The indicator now shows an amber/grey dot when there are uncommitted changes and turns into a click popover mirroring the git indicator's branch + uncommitted file/+ins/-del row.

### Fixed

- **Codex `in_progress` shimmer no longer sticks after streaming finishes.** Codex app-server occasionally omits `item/completed` for `mcp_tool_call` / `command_execution` items, so the item map kept their status as `in_progress` through `turn/completed` and the ToolBlock's shimmer highlight never cleared. The `turn/completed` handler now scans the item map and finalizes residual `in_progress` items to `completed`, emitting `onItemDelta('completed', …)` so the renderer clears the shimmer immediately.

### Changed

- **Slash command output is unified as an input-area popup; command failures surface in chat.** The fullscreen overlay path is dropped — all slash command output now renders in the input-area popup (max-h-96) with a command-aware view router for the context pie chart, release notes, markdown, and raw text. Codex utility command failures (`/auth-set`, `/reset`, `/auth-status`) push an in-chat assistant error message instead of populating the popup, matching the existing `message_error` visual treatment.
- **`@anthropic-ai/claude-agent-sdk` bumped to 0.2.139** (parity with Claude Code 2.1.137–139, no breaking changes). The `AccountApiProvider` union extends to include `'gateway'` matching the SDK's newly added `apiProvider` value.

### CI

- **`deploy-relay` workflow injects `relay.super-one.dev` as a route at deploy time.** The workflow prepends a routes block to `wrangler.toml` so the official deployment binds to `relay.super-one.dev`, while the mirrored public `wrangler.toml` stays self-host friendly (deploys to `workers.dev` out of the box).

## [0.30.6-alpha] - 2026-05-11

### Added

- **`/mcp` slash command shows per-session MCP status.** Settings only shows what's connectable per config; the new popup mirrors what the active session actually loaded (icons, status, tool count), falling back to probe-from-config when no session is attached. A read-only `mcp:meta-cache` IPC lets the popup render server icons without re-probing, and `saveMcpConfig` now nudges the active session to re-enable + reconnect the server on save so re-installs from the Library view take effect immediately instead of staying disabled.

### Fixed

- **Project-scope MCP servers from `.mcp.json` are authorized on save.** Writing the entry to `.mcp.json` alone left the Claude SDK treating it as unauthorized via the `enabledMcpjsonServers` allow-list in `~/.claude.json`, so the server showed "disabled" status right after a fresh install + new session. `saveMcpConfig` now also adds the name to `enabledMcpjsonServers` (and removes it from `disabledMcpjsonServers`) for project scope.
- **MCPB uninstall preserves the unpacked bundle so re-install from Library works.** Uninstall previously `rm -rf`'d the install dir and cleared secrets, leaving the library entry pointing at a missing path; re-installing via the Library view (which only writes mcp config, not bundle files) then produced a broken server that crashed with "connection closed". Uninstall is now a deconfigure — only the mcp config entry is removed; the unpacked bundle and encrypted secrets stay on disk. `installMcpbBundle` still GCs old versions on upgrade, so this doesn't grow unbounded.
- **Mini-app tool registration follows per-session holders instead of a project-wide instance.** Closing an app while another session still referenced its dock panel left the instance in the project-wide `openApps` map; the `useChatStore.subscribe` rekey block then re-opened it on any subsequent active-session switch, silently re-attaching tools the user had already closed. `OpenAppEntry` now carries `holderSessions: Set<sid>` and the iframe stays alive iff at least one session still holds it; `openAppInPanel` / `openFullscreenApp` add the active sid, `closeApp` removes it (destroying the instance only when the set empties), and the rekey segment in `useChatStore.subscribe` is removed so session switches no longer trigger any open/close IPC. Uninstall closes every holder session, not just the active one.

## [0.30.5-alpha] - 2026-05-11

### Added

- **Sandbox is now opt-in per platform with macOS defaulting on.** Seatbelt is built into macOS so the sandbox is enabled by default; Linux/WSL2 stay off until you opt in (a lazy probe checks `bwrap` + `socat` and surfaces install hints in Preferences if missing); Windows and WSL1 hide the On/Auto options entirely. Three independent guards (Session ctor, `buildClaudeOptions`, `setSandbox` runtime path) coerce unsupported platforms before reaching the SDK, and `failIfUnavailable` is now false so the runtime gracefully degrades instead of crashing the turn when the probe is over-optimistic. A new `SANDBOX_PROBE` IPC and `sandboxCapability` in the boot payload back the UI; the chat sandbox selector silently reverts to Off on probe failure with a "Enable in Settings first" link.
- **Mini-app manifests can declare `permissions.storage` to enable Web Storage APIs.** Mini-app iframes are `allow-scripts`-only by default (opaque origin), which silently breaks `localStorage`, `sessionStorage`, `indexedDB`, and the Cache API for any app or third-party library that depends on them. Apps that need storage opt in with `permissions.storage` (object with a required `reason`); granting it adds `allow-same-origin` to the sandbox. Each app stays isolated because mini-apps already load from per-(app, project) `superone-app://` origins. Install consent and the per-app settings page render a Storage row with a "Persistent" badge, and the `permissions` mini-app guide documents the contract.
- **Ctrl+Tab session switcher spans every open project.** The popup lists live sessions across all open projects, not just the active one. Cross-project commits route through `useAppStore.switchToProject` so the sidebar's `currentFolder` / `currentProjectId` stay in sync, and a global `_previousFocusedSession` (project, session) tuple drives bounce-back. Current and previous rows are pinned even when idle/unhydrated; outgoing sessions stub+async-hydrate on switch so they still render.
- **Auxiliary processes carry semantic names in Activity Monitor / `ps`.** Spawned CLIs (Claude SDK, Codex app-server, `dns-sd`, `caffeinate` / `systemd-inhibit`, install scripts) get distinct `argv0` values and renderer windows (main, mini, mini-app dev webview) set `process.title`, so you can tell helpers apart instead of staring at a wall of "SuperOne Helper".

### Fixed

- **Concurrent sessions in the same project no longer crash on tool call.** The cached MCP server per `projectDir` threw "Already connected to a transport" when a second session attached, since `Protocol.connect()` is one-shot. Each session now owns its own `McpServer` instance and mini-app tools register per `(sessionId, appId)`; `MINIAPP_OPEN` / `MINIAPP_CLOSE` carry the active `sessionId` and the main process ref-counts iframe lifetime per `(projectDir, appId)` so the iframe stays shared while tool routing is session-scoped. Interrupt only rejects pending tool calls for the interrupted session — no more cross-session bleed.
- **Mini-app tool calls no longer broadcast across projects.** The same mini-app opened in two projects used to receive every tool call in both iframes (executing side effects twice) and result-race on a shared `pendingCalls` map. MCP server instances and tool registrations are now keyed by `projectPath`, and `(projectDir, callerCwd)` threads through every `MiniAppToolCallRequest` / `InterceptOpenRequest` so the renderer routes to the correct iframe and the tool sees its caller's worktree cwd. Re-keying fs / git permissions by `(projectDir, appId)` also stops project B's `OPEN` from silently overwriting project A's allowed-directories.
- **Mini-app state survives main ↔ settings ↔ setup view transitions.** Switching away from the main view used to destroy the iframe DOM (losing in-app React state, scroll, timers) and the dockview tab registration, so coming back showed "No panels open". `MiniAppHostLayer` is now hoisted to the same fragment slot in every view branch so React keeps a single instance; the unmount path in `ActivityPanel` snapshots the dockview to `activity-view-state.perSession` and restores it on remount.
- **Mini-app dock visibility is per-session while the iframe stays per-project.** A single `(appId, projectId)` instance key replaces the old `appId`-only map, so cross-project switches stop reloading the iframe to a new origin; ref-counting across saved dock layouts (excluding the current session's stale snapshot) decides when `MINIAPP_CLOSE` actually fires. Dockview's `onDidRemovePanel` no longer routes back into `closeApp`, so session-switch `fromJSON` rebuilds can't tear down live mini-apps. Stale layout refs auto-heal via ghost-panel cleanup, and uninstall force-purges every instance regardless of references.
- **Usage page no longer shows 0 sessions / 0 messages.** The active save path `saveSessionStateBySid` never wrote to the `activity_daily` table — only the legacy `saveSessionState` (which has no production callers) did. Counting now happens in the active path; `BACKFILL_VERSION` bumps to v3 so existing installs replay the backfill once and recover today's missing rows.
- **Activity tab strip stays window-draggable when the sidebar is visible.** The drag region was scoped to `.activity-leftmost`, which is removed when the sidebar moves the panel away from the window edge — the tab strip then stopped acting as a window-drag handle even though it still sits at the top of the window. `-webkit-app-region: drag/no-drag` is now promoted to the unscoped `.dockview-theme-superone` selector and the `pointer-events: none` on `.dv-void-container` is dropped (drag regions need hit-testing to work).
- **Activity panel resize handle works again with a mini-app open.** The 4 px hit gutter was sitting at z-30 underneath `MiniAppHostLayer` and effectively unclickable whenever a fullscreen mini-app was showing. Lifted to z-40, and an explicit `isResizing` state keeps the hover guide visible during drag since the resize overlay's z-9999 capture was eating `:hover` the moment the drag started.
- **ChatPanel works over a fullscreen mini-app in canvas mode.** The panel's z-50 was being clamped by its parent `motion.div`'s z-10 stacking context, so the entire chat disappeared under the mini-app's z-30 host layer. Hoisted to root, switched drag/resize position to `useMotionValue` so the always-mounted message list isn't re-rendered every frame (visibly laggy drag with long sessions), and a transparent full-viewport capture overlay during drag/resize keeps the cursor from slipping into the iframe and stealing `mousemove` from the window listener.
- **Preload script no longer breaks the renderer when both entries share an import.** Both `index.ts` and `miniapp-preload.ts` imported from `../main/process-titles`, so Rollup hoisted a shared chunk under `out/preload/chunks/`. The sandboxed preload's restricted `require()` can't resolve relative chunk paths, the script failed to load, and `window.electron` came back undefined. Process titles are now inlined as literals in each preload entry to keep the sandboxed bundle self-contained.
- **Mini-app preapproved tool list is now honored when called from Codex.** Codex's app-server pushes `mcpServer/elicitation/request` for every MCP tool call, so SuperOne's preapprove list (only consulted inside Claude SDK's `canUseTool` callback) was silently ignored for mini-app invocations and every tool surfaced an "Allow the superone MCP server to run tool …?" elicitation banner with a generic style that didn't match Claude. `mapApprovalRequest` now detects `serverName === 'superone'` plain elicitations, extracts the namespaced tool name from the message, and rewrites the PermissionRequest with a full `mcp__superone__*` toolName (dropping `requestKind: 'mcp_elicitation'`), so `PermissionPrompt` renders the same `appName · toolText` label as the Claude path. `handleServerRequest` short-circuits when the rewritten toolName is preapproved, responding `action:'accept'` directly without surfacing any prompt.
- **Mini-app tools stay attached across session swaps in the same project.** Provider switches (Claude ↔ Codex), `resetSession`, and history loads change `_activeSessionId` but the mini-app's tool registration was still pinned to the old sid, so the new session lost access to every dynamic tool until you closed and reopened the app. `useMiniAppStore` now subscribes to `_activeSessionId` and re-registers each open app's tools onto the new sid in an open-new-then-close-old order that keeps fs/media permissions intact via ref-counting; opening an app before any session exists pre-seeds a draft sid via `ensureSession`. Codex turn view also groups consecutive groupable mini-app `mcp_tool_call` items into a collapsible `CodexAppToolGroup` mirroring the Claude side, and codex-side "Always allow" is forbidden for mini-app prompts — preapproval is owned by SuperOne's packager, so `persist:['always']` is stripped before forwarding the elicitation.

### Changed

- **ActivityPanel header folds into the dockview tab strip.** The dedicated 44 px header row is gone — `LayoutToggle` now renders through dockview's `prefixHeaderActionsComponent` slot when the panel is leftmost. Drag region moves to a CSS rule (`.dv-tabs-and-actions-container` drag, `.dv-tab` no-drag) so tab chip hover and the close button stay reliable, and the empty void container drags the window again in single-group mode.
- **MCP transport for Codex switched from HTTP loopback to a per-spawn stdio bridge.** The on-disk `~/.codex/config.toml` writer and the ~233 LOC HTTP server are replaced by inline `mcp_servers` config injected into `thread/start`; the bridge child connects back to the main process over a unix socket / named pipe (chmod 0600, token-authed). The superone MCP server module also splits into single-responsibility files (`builtins`, `tool-surface`, `json-schema-zod`, `stdio-bridge`, `stdio-ipc`, `stdio-state`, `stdio-env`, `types`). The previously unused `callerCwd` field is removed — worktree isolation lives at `projectDir`.

## [0.30.4-alpha] - 2026-05-11

### Added

- **Mini-app manifests can declare `preferWidth` for initial panel width.** Setting `preferWidth` (360–2000px) makes the activity panel open at that width when there's room beside the sidebar (clamped to fit, skipped if remaining width falls below `MIN_AP`). User resizes are preserved — `preferWidth` only sets the initial width and does not snap back, and re-opening an already-open app keeps the current width. `LAYOUT` constants moved out of `App.tsx` into `lib/layout-constants.ts` so the mini-app store can read `MIN_MAIN`/`MIN_AP` without a circular import.
- **Dev mini-apps can now be uninstalled from the settings detail page.** The uninstall section in `AppDetailPage` is no longer gated on production apps. Uninstalling a dev app only removes its install slot — for user-scope apps `~/.superone/apps/<appId>/`, for project-scope apps `<projectDir>/.superone/apps/<appId>/` (the renderer now plumbs the actual `installDir` through preload + IPC, falling back to user-scope when omitted, so project-scope apps no longer fail with "App not installed"). Only the dev pointer and `data/` directory are removed; your source tree outside the slot is untouched, and a dev-specific description spells out the scope. `uninstallApp` also closes a currently-mounted iframe (`MINIAPP_CLOSE` + remove from `openApps`) before deleting the install dir to avoid a ghost iframe pointing at an empty directory.

### Fixed

- **Mini-app iframe state survives panel↔canvas switches.** Iframes were previously torn down on every migration, blowing away JS state, subscriptions, and registered fs permissions — apps reading project files after a switch hit "no project context" because `allowedDirectories` had been cleared. All open mini-app iframes now live in a persistent host layer at the `App.tsx` root, positioned via fixed-layer absolute coordinates that follow a `MiniAppSlot` placeholder in either panel or canvas. `MINIAPP_OPEN`/`CLOSE` is decoupled from UI placement, with a `_migratingApps` set suppressing Dockview's `onDidRemovePanel` close path during migration. DOM node identity is preserved across panel→canvas→panel cycles.
- **`.s1app` / `.mcpb` install no longer silently loses trailing entries.** Streaming `unzipper.Extract` was dropping the last files on archives with 100+ entries (`close` fires before final writers flush) — a `.s1app` with `manifest.json` near the end would `ENOENT` on install. Switched to random-access `Open.file()` + per-entry `extract()` via a shared `extractZip` helper, plus zip-slip defense via `path.relative` (unzipper's upstream `indexOf` check is vulnerable to prefix confusion).

### Changed

- **Mini-app developer guide topic renamed `standard` → `manifest`.** After mini-apps unified into a single type with a `fullscreen` capability flag, the `standard` topic name lost its semantic distinction. The MCP `read_miniapp_guide` tool now exposes the topic as `manifest`, matching its content (manifest schema reference + panel layout guidance).

## [0.30.3-alpha] - 2026-05-10

### Added

- **ActivityPanel layout now persists per chat session.** Dockview layout + `showPanel` are snapshotted into a per-session map, parked on session switch-out, and restored on switch-in. Same-project new sessions (worktree switch, `/clear`, provider swap) seed from the current dockview; history-session clicks and cross-project switches start empty so they don't inherit unrelated state. Side and width stay app-global.
- **Mini-app web storage is isolated per project via origin partitioning.** The iframe host now encodes the active project's UUID (`superone-app://<appId>.<projectUuid>/`), so Chromium auto-partitions `localStorage`, `IndexedDB`, cookies, and Cache Storage per (app, project). No storage shim or proxy — purely browser-native origin isolation. A new `GET_PROJECT_ID` IPC exposes `projects.id` to the renderer, and `useAppStore.currentProjectId` is set atomically with `currentFolder` to avoid a `NO_PROJECT` origin race during project switches.

### Fixed

- **ActivityPanel visibility now survives project switches.** The `currentFolder` subscriber in `app.ts` was synchronously resetting `showPanel=false` on every project switch *before* the bridge effect parked the snapshot, so switch-back showed an empty panel even though the dockview layout was correct. Removing the reset lets `activity-view-state` own `showPanel` per session end-to-end; park/restore/flushPending also deep-clone layout via `structuredClone` so per-session entries stay isolated from dockview's live state.

### Changed

- **Mini-app type system unified into a `fullscreen?: boolean` capability flag.** The `MiniAppType` enum (`sidebar` / `panel` / `in-chat` / `fullscreen`) is removed in favor of a single `fullscreen?: boolean` capability. All apps default to panel; fullscreen-capable apps move bidirectionally between panel and canvas via `moveAppToCanvas` / `moveAppToPanel` while keeping a single iframe instance. In-chat apps now render through `tools[].renderer.result`. Dockview tab headers also get chip-style tabs (icon→close on hover, animated Maximize button on active fullscreen-capable tabs), and the canvas gains a header with app icon, return-to-panel, and close buttons.

## [0.30.2-alpha] - 2026-05-10

### Added

- **HTML file preview with sandboxed iframe.** `.html` / `.htm` files now show a Preview tab alongside the File tab, mirroring the existing markdown flow. Preview renders through the `local-file://` protocol so relative CSS / JS / image references resolve naturally, and the iframe runs in null origin with `allow-scripts` only — JS executes but cannot access same-origin storage and stays bounded by the existing project-folder path authorization. `LOCAL_FILE_MIME` is also extended with html / css / js / json / wasm / font entries for correct browser parsing.
- **Streaming Edit/Write/FileChange tool headers animate +M/-N counts with rolling digits.** A new anchor-truncated LCS (`computeStreamingEditDelta`) keeps partial line-add/remove counts monotonic and converging to the final diff during streaming, with trailing-newline normalization fixing jsdiff's half-line miscount. The result is cached per (oldStr, committedNew) so per-frame cost stays negligible at typical Edit sizes. `CanvasEditDiff` also switches to a sliding window around greedy progress and routes the cursor to the next pending row when not actively typewriting.

## [0.30.1-alpha] - 2026-05-09

### Added

- **Mobile can pick the per-session API provider remotely.** New `list_providers` and `set_session_api_provider_id` remote-control commands mirror the desktop `/provider` slash popup — mobile can list configured `ApiProvider`s and switch a session's pinned provider over relay or LAN. Both commands reuse the existing desktop logic and broadcast `agent_setting_change` so all peers stay in sync.
- **Default Claude and Codex rows now show official brand marks.** The `default-claude` / `default-codex` preset keys map to Claude / ChatGPT brand entries in the `/provider` popup, providers page, and chat hero hint. The Codex hero icon is rewritten around the official Codex cloud silhouette with layered radial gradients and staggered flow animations, and the "Default" tag is renamed to "Official" (en/zh) to match.

### Fixed

- **TaskCreate/TaskUpdate no longer render redundant cards next to the todo panel.** After the SDK started emitting `TaskCreate` / `TaskUpdate` instead of `TodoWrite`, both flows fed the same todo store but only `TodoWrite` was hidden in `ToolBlock`. The hide list now covers all three, and the trailing `"completed: "` colon is dropped when `TaskUpdate` has no subject.
- **Ctrl+Tab session switcher no longer reshuffles rows mid-flight.** The popup snapshots the session order on open and uses that frozen list for both rendering and commit, so a session whose `lastEventAt` advances while the popup is up can't slide under the highlighted row or cause Ctrl release to land on a different session than the one selected.

### Changed

- **Bundled Codex CLI upgraded to 0.130.0; dependency switched to direct `@openai/codex`.** The desktop drives the Codex Rust binary through its own app-server protocol implementation and never imports the `@openai/codex-sdk` TypeScript surface, so the indirect SDK dependency is replaced with the direct `@openai/codex` package.
- **`claude-agent-sdk` upgraded to 0.2.136.** 0.2.136 deprecates `TodoWrite` in favor of `TaskCreate` / `TaskGet` / `TaskUpdate` / `TaskList`. Display metadata (icon + verb + summary) is added for all four `Task*` tools, and the redundant `task_id` snake_case fallback in `TaskGet` is dropped — chat and remote-control already canonicalize on camelCase `taskId`.

## [0.30.0-alpha] - 2026-05-09

### Added

- **Per-session API provider override via `/provider` slash.** Each session can now pin a third-party `ApiProvider` independent of the global default — type `/provider` in the chat input to pick one. The choice is persisted in the session DB so it survives mini-windows, main-window close+reopen, and process restart. The pinned id snaps in on first send so a later default-provider switch can't silently re-route an in-flight session, and `agent_setting_change` broadcasts keep peer windows in sync. `ModelSelector` and the chat-input hint resolve through a shared `selectEffectiveApiProvider` helper so renderer and main agree without round-tripping.

### Fixed

- **Cmd+W close and dock activate work again with mini windows open.** A File submenu with `{ role: 'close' }` restores macOS Cmd+W on the focused window (main or mini), and `app.on('activate')` now checks `mainWindow` directly so clicking the dock icon recreates the main window even while mini session windows remain open.

## [0.29.3-alpha] - 2026-05-08

### Added

- **Ctrl+Tab session switcher in coding mode.** Hold Ctrl+Tab to cycle through active sessions (streaming, background, unseen, or pending) with a popup showing sidebar-style status icons and pending-reason chips. Release Ctrl to commit, Esc or window blur cancels. The popup waits 200ms before rendering so a quick tap-and-release commits silently without flashing the modal. The just-left session is slotted right after the current one, matching the macOS Cmd+Tab two-app ping-pong feel — one tap lands you back where you came from.

### Fixed

- **"Local changes" now include untracked files.** The dirty-status indicator and the worktree *carry local changes* option both treated untracked files as not-local, so newly created files surprised users by appearing absent. `GIT_INFO` now uses `status --porcelain -uall` and adds untracked line counts via `ls-files --others --exclude-standard` (skipping non-files and binaries via NUL-byte sniff); the worktree carry path uses `git stash create -u` so newly created files follow into the new worktree.
- **Additional-dirs hint no longer shifts the chat input around, and reappears after editing directories.** The hint is now an absolute popover above ChatInput instead of a sibling, so its mount/unmount doesn't push the input on project or agent switch. A per-session `additionalDirsDirty` flag also re-surfaces the hint in existing sessions after add/remove dir, then auto-clears on the next send.

## [0.29.2-alpha] - 2026-05-08

### Added

- **Explicit "Init Git" button replaces silent auto-init.** Adding a folder no longer secretly runs `git init` on it. Non-git projects now show a fixed "local" indicator plus a new "Init Git" button in the chat status bar; clicking it initializes the repo via a new `GIT_INIT` IPC and the status bar refreshes into its normal git UI.

### Fixed

- **Windows sidebar toggle no longer disappears into the sidebar header.** The dockview refactor had silently undone the macOS-only guard from a prior fix, so on Windows the toggle icon sat alone in the 44px header row that exists purely to clear macOS traffic lights. The sidebar-header toggle is now `isMac`-guarded again, and the main-area header always shows it on Windows regardless of sidebar state. macOS rendering is byte-for-byte unchanged.
- **Codex no longer flashes a console window on Windows.** The bundled-package spawn branch for `@openai/codex` was missing `windowsHide`, briefly opening a black console window when launching Codex. Both spawn paths now set `windowsHide: true` so Windows tags the children with `CREATE_NO_WINDOW` and skips the visible console.

## [0.29.1-alpha] - 2026-05-07

### Added

- **Mobile leaves chat cleanly when the desktop quits.** Quitting SuperOne now broadcasts a new `desktop_shutdown` frame over both relay and LAN before tearing down sockets. Mobile clients disconnect, pop back to the device list, and show a "Desktop has quit." snackbar — replacing the silent exponential-backoff reconnect loop that previously fired on every desktop quit. The relay durable object also resets its event buffer and ACK sequence state on this signal, so the next desktop boot starts a fresh session instead of trying to replay stale events.
- **Sidebar session spinner ages with the session.** The running-session spinner in the sidebar now mirrors the chat footer's stall indicator, fading from neutral → amber after 60s of no activity → red after 120s. Each session's `lastEventAt` is recorded on the backend `Session` and surfaced through `SessionSnapshot`, so a stalled session is visually obvious without opening its chat.

### Fixed

- **Coding panel no longer crashes when previewing binary or large files.** Previewing a `.tgz` (or any binary outside the image/pdf/video/audio allowlist) used to ship a multi-MB UTF-8-decoded string through IPC and OOM the renderer. The preview handler now sniffs for NUL bytes in the first 8 KB and short-circuits files larger than 5 MB; a placeholder card replaces the diff view in those cases. (Renamed `app:git-read-file` → `app:read-project-file` along the way — the handler never touched git, just read the working tree.)
- **Chat content no longer clips horizontally when the chat panel shrinks.** Long non-breaking elements (code blocks, URLs) were cut off because Radix `ScrollArea` wraps children in `display: table; min-width: 100%`, which sizes to children's max-content and refuses to shrink. The wrapper is now forced to block layout so it tracks the viewport width.
- **Resolving a prompt in the mini-window now updates the main window too.** The IPC handlers for permission, question, dismiss-question and plan-approval responses used to mutate only the calling renderer's store, leaving the other window's pending state stale. They now broadcast `interaction_resolved` to every `BrowserWindow` via `safeSend`, matching the mobile path.

## [0.29.0-alpha] - 2026-05-07

### Added

- **Mini-window: pop a session out into its own floating window.** Right-click a session in the sidebar → *Open in Mini Window* spawns a lightweight, optionally always-on-top BrowserWindow that runs the same chat content in real-time sync with the main window. Title pin/unpin lives in the window header. Built on a new multi-window broadcast layer (`safeSend` fans out to every BrowserWindow; harness-agnostic session resume; a generic `SessionSettingsPatch` channel that replaces per-setting IPC) — so future detached-chat or secondary-renderer features inherit the same plumbing.
- **Selection context menu in the coding markdown editor and preview**, matching the rest of the file-preview surfaces.
- **File tree distinguishes staged vs unstaged.** Git status splits into separate index (X) and worktree (Y) columns: staged files render in a saturated VS Code-style palette (amber/emerald/rose/cyan/orange), unstaged-only files dim to opacity-60, and partially-staged files (`MM`, `AM`) italicize so the divergence is visible at a glance. Untracked stays fully saturated. Per-depth indent halved from 16px to 8px so deep trees stay readable in the narrow sidebar.
- **Per-app SQLite database API for mini-apps.** Bridges the host's `better-sqlite3` to mini-apps via the existing fs/git IPC pattern so DB files live at `<install-slot>/data` under host ownership — backup/uninstall stay directory operations and AI agents can read mini-app state directly. Surface is intentionally minimal (`query` / `exec` / `batch` / `pragma`) with SQL-keyword + PRAGMA whitelisting and `trusted_schema=OFF`. The mini-app db guide gained concrete decision criteria (local vs remote), gotcha-aware type mapping (boolean/Date are not native), constraint-error recipes, indexing + `EXPLAIN QUERY PLAN`, persistence semantics across upgrades, and recipes for cursor pagination, FTS5, parent/child cascade, and state reset.

### Fixed

- **Phantom empty assistant message after a backend-initiated new turn.** `iterateMessages` was leaking `resultSeen` / `turnUserEchoSeen` across turns, so when the backend opened a fresh turn the queued-turn branch fired again and emitted a stray `message_start`. Turn-boundary state now resets, so no more empty bubble with a running-indicator footer above the real reply.
- **`message_start` reducers no longer clobber an existing message.** A duplicate `message_start` (e.g. a Codex backend reusing an externally supplied `assistantMessageId`) used to merge a stub `content=[]` over the accumulated message. It's now a pure create-if-missing upsert in both the main-runtime upsert path and the renderer reducer.
- **Brand-hue changes weren't reaching mini windows.** The main process now broadcasts `APP_SETTINGS_CHANGED` after every save (mirroring the dark-mode sync pattern); each window mirrors brand slices into its store so `useHarnessTheme` reacts live across all windows.

### Changed

- **Permission-mode cycle reordered to `default → plan → auto → acceptEdits`** so the most common steps come first.
- **Coding layout toggle icons** swapped to `PanelLeftOpen` / `PanelRightOpen` so the affordance reads as "push the chat toward this side" rather than a static panel silhouette.
- **Sidebar session menu**: *Open in Mini Window* moved below *Hide* as its own divider-separated group and uses the `PictureInPicture2` icon — the action spawns a floating window, not a navigation.

### CI

- **`build-{mac,win,linux}.yml` artifact retention shortened from 30 days to 1 day.** Stale `dist-*` artifacts from validation builds or unfinished promotes were accumulating fast enough to exhaust the GitHub Actions storage quota. `promote.yml` already deletes the three artifacts it consumes; the 1-day retention is a safety net for orphaned builds that never reached promote.

## [0.28.3-alpha] - 2026-05-07

### Fixed
- Black screen on startup (`require_react is not a function`) introduced by the
  monorepo conversion. Rollup's default chunk splitting assigned React's CJS
  wrapper to a chunk that had a mutual static import with the main app bundle,
  causing the wrapper to be called before it was assigned. Added `manualChunks`
  to the renderer Vite config to pin React, ReactDOM, and scheduler to a
  dedicated `react-vendor` chunk with no app-code dependencies, making the
  cycle structurally impossible regardless of how source modules are organized.

## [0.28.2-alpha] - 2026-05-06

### Fixed

- **Renderer no longer black-screens after the v0.28.1-alpha update.** The activity-panel store was reached via both a static import (from `App.tsx` and others) and a dynamic `import('./activity-panel')`, so Rollup carved it into its own chunk despite the `INEFFECTIVE_DYNAMIC_IMPORT` warning. The resulting cycle (main bundle ↔ activity-panel chunk) ran the chunk's top-level `create()(persist(...))` before zustand's `create` was assigned in the main bundle, leaving the binding undefined and crashing the renderer at startup. Both stores (`activity-panel`, `source-control`) are now statically imported, the chunk split point is gone, and the cycle is broken.
- **App menu and userData path restored.** After the monorepo conversion, `app.getName()` was inheriting `@superone/desktop` from the workspace-scoped package name, so the menu showed `About @superone/desktop` and userData drifted to `~/Library/Application Support/@superone/desktop/`. The runtime name is pinned to `SuperOne` and userData is locked to `~/Library/Application Support/super-one/`, so existing data is found in place.
- **Main process no longer dies on EPIPE during shutdown.** stdout/stderr writes that race the parent close are now swallowed.

### CI

- **promote.yml**: bypass `aws-actions/configure-aws-credentials` for the R2 sync step. The action's default credential validation hits AWS STS (`sts.auto.amazonaws.com`), which doesn't exist on Cloudflare R2; injecting `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` / `AWS_DEFAULT_REGION` directly avoids the NXDOMAIN failure.

## [0.28.1-alpha] - 2026-05-06

### Changed

- **Auto-update switched to Cloudflare R2** (`https://dl.super-one.dev`). Replaces the previous private GitHub Releases path; clients no longer carry an embedded `UPDATER_TOKEN`. Per-version binaries live under `v${VERSION}/`; channel pointer files (`alpha-mac.yml` / `beta-mac.yml` / `latest-mac.yml`) at bucket root. Existing alpha clients keep receiving updates via the legacy GitHub Releases path until they auto-upgrade once to this build, after which they follow R2 — no manual reinstall required.
- **Update channel preference scaffold**: app settings now persist `updateChannel` (`alpha` | `beta` | `stable` | `null` to follow build) and apply it to `autoUpdater.channel` at startup and on save. UI not yet exposed; set via devtools (`window.app.appSettings.save({ updateChannel: 'beta' })`) or by editing `app-settings.json`. Downgrade protection comes free from electron-updater's default `allowDowngrade=false` — switching to a more stable channel won't install an older version, you stay put until that channel catches up.

### Fixed

- **Sidebar: missing project folder can now be removed**. When a project folder's path no longer exists on disk, the right-click menu no longer disables itself — it now exposes just the Remove Project entry, giving you an exit path instead of a stuck row.

### CI

- **Monorepo conversion**: repo restructured to bun workspaces (`apps/desktop` + `apps/web` + `apps/relay` + `packages/{ui,shared,tsconfig}`). Cross-package imports use workspace package names. `apps/relay` is mirrored to a public `super-one-relay-public` repo via `git subtree` for self-hosters.
- **promote.yml dual-publishes**: GitHub Release (flat) for legacy clients + R2 (`v${VERSION}/` subdirectory) for current clients. Auto-derives `--prerelease` from the semver tag.
- **Workflows**: dropped `UPDATER_TOKEN` env from build steps; broadened upload-artifact yml glob to include channel-prefixed files (was hard-coded to `latest-*.yml`); set `FORCE_JAVASCRIPT_ACTIONS_TO_NODE24` on all workflows to silence Node 20 deprecation warnings.

## [0.28.0-alpha] - 2026-05-06

### Added

- **Canvas chat panel redesign**: collapsed state is now a 48px robot icon with three states (idle / running-breathing / task-done-check) and width-expansion when a permission or question is pending. The floating panel gains 4 edge-midpoint snap points alongside the 4 corners — midpoints expose three resize handles and re-center smoothly after release. Drag, resize, anchor switch and window-resize now share one motion-driven coordinate system.
- **Remote status at a glance**: the sidebar's Smartphone tooltip and the Remote settings page both show host name plus separate Relay (cloud) / LAN (wifi) reachability indicators, sourced from a single shared `useRemoteStatus` hook.

### Fixed

- **Mobile plan-approval outcome was dropped on the desktop**: when a mobile peer approved or rejected a plan, the desktop only cleared the prompt without recording the result. The `interaction_resolved` event now carries `approved` + `feedback` and the renderer stamps `planApprovalOutcome` on the remote session, matching the local-approval path.
- **Mobile missed the start of thinking blocks**: when a new thinking content block begins, an empty `content_delta` is now emitted upfront so the mobile renderer creates the block immediately instead of waiting for the first non-empty chunk.
- **mDNS goodbye lost on quit / OS signal**: `performQuit` now bounds remote-control shutdown at 1.5s and runs it in parallel with agent dispose; SIGTERM/SIGINT/SIGHUP each trigger the same shutdown so the LAN advertiser sends its TTL=0 goodbye records before the process exits.

### Changed

- **LAN advertiser stack**: replaced `bonjour-service` with `multicast-dns` (Linux/Windows) and `/usr/bin/dns-sd` (macOS — defers to the system mDNSResponder, avoiding a duplicate Bonjour stack on loopback). Advertiser `publish` / `unpublish` are now async and idempotent.

## [0.27.4-alpha] - 2026-05-05

### Added

- **End-to-end encryption for relay file transfers**: files uploaded through the relay R2 bucket are now wrapped in a chunked AES-GCM envelope (4MB chunks, AAD bound to `channelKey:r2Key:chunkIndex`). R2 never sees plaintext — desktop seals on upload, mobile decrypts on download. LAN transport is unchanged.
- **Drag files from the sidebar into other apps and mini-apps**: file-tree drag now uses Electron's native `webContents.startDrag()`, so dragged items flow through the OS as real `Files`. You can drop them into Finder, VS Code, sandboxed mini-app iframes, etc. Internal drops (within the tree, into the @-mention chat input, into the activity dock) still work as before.
- **Right-click selected code in file preview to quote into chat**: selection in the File/Changes tabs adds a file chip (icon + basename + line range) to the chat input. The popover renders via the same diff view as FilePreview, preserving syntax highlighting and red/green diff backgrounds; mixed selections produce a unified-diff body.

### Fixed

- **Codex tool labels squeezed when summary overflows**: header label spans in `CodexCommandBlock`, `CollabSendInputBlock`, and `CodexPlanBlock` now use `shrink-0 whitespace-nowrap`, so CJK labels like "执行中…" stay intact instead of being squeezed character-by-character when a long bash command fills the sibling span.

## [0.27.3-alpha] - 2026-05-05

### Added

- **Tool-group viewing**: collapsed-by-default tool-call groups now cap at 120px with scroll and auto-scroll to the newest tool call as it streams. The group auto-collapses once the segment is sealed (next segment isn't a collapsible tool — text reply, reasoning, non-collapsible tool, or message round done).
- **Unified Add Server panel**: replaced the separate "Add server" form and ".mcpb install" dialog with a single tabbed panel (default: Bundle). `.mcpb` preview now renders inline in the drop zone — no extra dialog. Scope toggle and Cancel/Install share one row across tabs. Install success shows a toast instead of an in-page banner.
- **Bundle icons**: `.mcpb` server icons (e.g. Blender) now render in the MCP list and detail page using the bundle's manifest icon.

### Fixed

- **`.mcpb` `uv` bundles failed to spawn**: `uv run <script>` ran in the harness's working directory and couldn't find the bundle's `pyproject.toml`, surfacing as `Failed to spawn: blender-mcp` (ENOENT). The installer now prepends `--directory <installDir>` to `uv` args so the bundled script entry point resolves regardless of harness cwd.
- **`/compact` slash command**: when triggered via slash command, the user's `/compact` message could be left in history alongside the compact summary; the boundary handler now drops the pending compact user message during both `slash_command_output` and `compact_boundary` events.

### Changed

- **Bundle uninstall vs library deletion**: uninstalling a `.mcpb` server no longer deletes its library entry. Users can re-install later without re-adding the entry; library deletion is now an explicit, separate action.

## [0.27.2-alpha] - 2026-05-05

### Added

- **MCP server bundles (`.mcpb`)**: drag-and-drop or pick a `.mcpb` file in MCP settings to install a bundled MCP server. Bundles are previewed before install, listed alongside manually configured servers with a version badge, and have a dedicated uninstall path that cleans up the extracted bundle directory.

### Fixed

- **Copy buttons in chat**: code-block, insight-block, and user / assistant message copy buttons now actually write to the clipboard. The mini-app media-permissions handler added in 0.27.0 was rejecting every non-media permission including `clipboard-sanitized-write`, so copies silently failed — the ✓ icon flashed but the clipboard stayed empty. The handler now only enforces strict checks against mini-app origins; the main renderer keeps Electron defaults. Copy paths with visible feedback also now `await` the write so any future regression won't fake a success.

## [0.27.1-alpha] - 2026-05-05

### Fixed

- **Usage stats**: Claude token counts no longer balloon as a session grows. The SDK reports cumulative usage per turn; the old code summed each turn's cumulative value, inflating totals quadratically. Now writes only the per-step delta.
- **Usage stats**: Sessions / messages counts no longer collapse when sessions are deleted. Counts are now recorded as events into a new `activity_daily` table at the moment a session/message is first saved, independent of whether the chat history is later removed.

### Changed

- **Usage stats backfill bumped to v2**: on next launch, `usage_daily` is cleared and recomputed from chat history (Claude as per-session per-model cumulative max, Codex as sum-of-step), and the new `activity_daily` table is filled from existing sessions and messages. Numbers in Settings → Usage will adjust on first open after this update.

## [0.27.0-alpha] - 2026-05-05

### Added

- **Mini-app microphone & camera permissions** — mini-apps can declare `permissions.media: [microphone | camera]` in the manifest and use standard `navigator.mediaDevices.getUserMedia`. Grants are gated by the manifest, dynamically applied to iframe sandbox/allow attrs, and surfaced in the install dialog, settings detail page, and a host-rendered recording indicator that clears deterministically when tracks end.
- **Per-day token usage stats** — new Settings → Usage tab shows token usage with Today / 7d / 30d / 90d / All presets and harness filter. Charts switch by preset (horizontal bars, grouped/stacked bars, stacked area, GitHub-style heatmap). Includes summary cards (Total Tokens / Sessions / Messages) and a by-model breakdown. First launch backfills from existing chat history.
- **Claude hooks settings UI** — new settings page for editing `settings.json#hooks` across user / project / local scopes. Supports all 5 SDK hook types (command, prompt, agent, http, mcp_tool) with type-specific fields and a shared advanced section. Writes take effect on the next session start. Codex tab is hidden since Codex has no hook system.
- **Shared Textarea primitive** — new component matching the Input visual language; consolidates ad-hoc `<textarea>` elements across dialogs.

### Fixed

- **Language switch toast now appears in the new locale** — the toast captured `t` via `useTranslation`, which bound it to the pre-switch language, so the success toast appeared in the previous language.
- **Removed double focus ring on project selector dropdown** — the global `:focus-visible` 3px ring overlapped with the accent highlight; only the bg-accent remains.

### Changed

- **Quieter input focus ring** — Input and Textarea focus-visible rings drop from 3px (with border tint) to a subtle 1px ring, matching older hand-rolled inputs. Less visual noise in form-dense dialogs.
- **Bumped `@anthropic-ai/claude-agent-sdk` to 0.2.126.**

### Tests

- Storybook coverage expanded: stories for all chat tool-call UIs, regrouped by harness ownership (Claude vs Codex vs shared), plus CopyableMarkdown stories for chat markdown rendering.

## [0.26.0-alpha] - 2026-05-04

### Added

- **Multi-color subagent indicators** — each Task subagent picks a color from a per-session 8-color pool (purple/blue/cyan/teal/green/amber/orange/rose) so concurrent subagents stay visually distinct. `SubagentBlock` dyes its bot icon, type tag, activity strip, and scroll-area border accordingly; the pool recycles once exhausted.
- **Codex generated images visible on mobile** — desktop converts Codex `image_generation` thread items into `codex_image_generation` content blocks and serves the underlying file to mobile via either an HMAC-signed LAN URL (60s TTL) or a relay R2 upload, depending on transport. New `read_desktop_file` remote command enforces auth + size limits.
- **Codex permission preset descriptions** — `CodexPermissionSelector` and `AutomationDialog` now show what each preset actually does (sandboxed run vs full machine access) via the existing `defaultDesc` / `fullAccessDesc` i18n keys.

### Fixed

- **Subagent color no longer reverts to purple after task completes** — completed subagents had their color released back to the pool, making the selector fall back to the default purple. Colors now persist for the lifetime of the session and apply to history-loaded tasks too.
- **Mobile no longer drops LAN-delivered remote events** — LAN frames now carry the same monotonically increasing `seq` field as relay frames, so mobile's seq filter no longer silently discards everything coming through LAN transport.
- **Mobile-driven Codex sessions correctly identified** — `remote_session_start` now propagates `harnessId`, so the renderer tags codex sessions instead of falling back to the default Claude harness.

### Tests

- Added LAN frame seq monotonicity / reset-on-stop tests, presence-coordinator `harnessId` propagation tests, chat-store `sessionProvider` derivation tests, and a Playwright e2e launch smoke test.

## [0.25.1-alpha] - 2026-05-03

### Fixed

- LAN device discovery no longer spawns the `dns-sd` CLI; uses an in-process bonjour client instead, improving reliability of mDNS advertisement and discovery on macOS.

### Changed

- Removed focus-visible ring on chat input fields and textareas for a cleaner appearance.

## [0.25.0-alpha] - 2026-05-03

### Added

- **Codex generated images render with fullscreen preview and download** — Codex `imageGeneration` thread items now render as a thumbnail; clicking opens a Dialog with pan/zoom, a download button, and prompt + dimension info. Two new IPC channels (`read-file-as-data-uri`, `save-file-as`) load and export the saved file. Path-security checks were also expanded to allow reading from `~/.cache/codex-runtimes/` so Codex bundle artifacts load correctly.
- **Codex computer-use approvals via MCP Elicitation** — Codex's macOS computer-use feature uses `mcpServer/elicitation/request` to ask "Allow Codex to use Google Chrome?"-style permissions. The previous code did not recognize this method, and the fallback empty response was interpreted by Codex as an implicit decline — every computer-use tool call failed silently. Requests are now wired through `PermissionPrompt` with risk icon, subtitle, Allow / Always allow / Decline / Cancel, and a minimal JSON Schema form renderer for string / number / boolean / enum fields. Responses serialize as `{ action, content, _meta }` with `_meta.persist: 'always'` for always-allow.
- **Keyboard shortcuts for image preview** — `=` / `+` zoom in, `-` / `_` zoom out, `0` reset, arrow keys pan. New `usePreventFocusSteal` hook stops pointer-induced focus retention on toolbar buttons so the focus ring no longer lingers after keyboard interaction.
- **One-click sync for legacy providers** — when a stored provider config has drifted from its preset (missing fields, stale model ids, etc.), `ProviderDialog` and the `ProvidersPage` row both surface a sync icon. Opening `PresetSyncDialog` shows per-field added/changed lists with checkboxes — added entries default ON, changed entries default OFF (you opt in to override your own values). `base_url` and changed fields are only touched when explicitly checked. DeepSeek preset bumped to V4 Pro / V4 Pro 1M / V4 Flash with subagent slot.

### Changed

- **Oversized image attachments downscale to 2000px max side** — images whose long side exceeds Claude's 2000px limit are now resized before being base64-encoded. PDFs keep the existing FileReader path; decode/encode failures fall back to the original file so attachments never disappear.
- **Window minWidth adapts to visible panels** — sidebar and activity panel each have their own min width; the previous hardcoded 1080 was the all-three-open sum, leaving the window stuck at that floor even when panels were collapsed. The renderer now computes the floor from current panel visibility, pushes it to main via IPC, and grows the window (clamped to display work area) when the new floor exceeds the current size.
- **Unified focus-visible ring on non-shadcn elements** — a single `:focus-visible` rule in `@layer base` produces a 3px ring at 50% `--ring` opacity. Tailwind utility specificity keeps shadcn's per-component focus styles winning, so the rule only paints over the gap (native button, `tabIndex` divs, Tiptap) without disturbing variant or aria-invalid overrides. The Tiptap editor is opted out via `.tiptap:focus-visible` so the chat input no longer gets a 3px brand ring as soon as you start typing.
- **Throwaway SDK probes no longer leave stub session files** — `CONNECT_CLAUDE`, `fetchModels`, and `PROVIDERS_TEST` spawn one-shot SDK queries solely for metadata or connectivity tests; they now pass `persistSession: false` so they no longer leave un-resumable jsonl stubs in `~/.claude/projects/`.

### Fixed

- **Provider connection-test env isolation and timeout** — the test SDK call now uses a 17-key system-env allowlist (PATH / HOME / TMPDIR / Windows essentials) instead of `{...process.env, ...env}`, so shell-leaked `ANTHROPIC_*` / `OPENAI_*` / `CLAUDE_*` no longer bleed into the test. The SDK query loop is wrapped in a `Promise.race` with a 15s timeout (raised from the initial 8s after some legitimately slow first-token responses), and the subprocess is always closed in `finally` so api_retry storms (e.g. provider 401/429) no longer hang the UI for 40+ seconds.

## [0.24.2-alpha] - 2026-05-02

### Changed

- **`/clear` now resets the session locally instead of forwarding to Claude** — typing `/clear` (or selecting it from the slash popup) starts a fresh session in the same panel, matching the "New Session" button. Previously the command was sent to the Claude SDK with no local effect. Strict match only — `/clear something` still goes to the SDK as before. Implemented as an extensible interception table, so future SDK commands (e.g. `/compact`) can be redirected to local actions with a one-line registration.
- **Mini-app dev workspace can now live anywhere** — `setup_mini_app_dev` takes a user-picked `directory` and a `scope` of `project` or `user` (replacing the old standalone mode); SuperOne's install slot under `~/.superone/apps/<id>/` keeps its source location via a new `.s1-dev.json` pointer. `.s1app` upgrades preserve `.s1-dev.json` and the app's `data/` folder so user storage survives dev rebuilds, and only the freshly-scaffolded app opens after setup (no more re-opening every existing dev app).

### Fixed

- **mDNS advertiser no longer outlives desktop quit** — `dns-sd` subprocess is now killed via two layers so mobile reliably sees the desktop go offline: `performQuit()` calls `remoteControlService.stop()` for the Cmd+Q path, and `lan-advertiser` registers process-level `exit`/`SIGINT`/`SIGTERM` hooks for the `bun run dev` Ctrl+C path and crashes where `before-quit` never fires. Previously an orphaned `dns-sd` child would keep broadcasting and pin the device as `onlineLan` on mobile.

## [0.24.1-alpha] - 2026-05-01

### Added

- **Mobile `/add-dir` parity** — full `additionalDirectories` management is now exposed to mobile via new RemoteCommands (`list_directory_for_add_dir`, `validate_add_dir`, `add/remove_project_additional_dir`, `set_session_additional_dirs`); `create_session` also carries `additionalDirectories` from the start. An `additional_dirs_changed` agent event broadcasts every change so renderer + all mobile peers stay in sync. The add-dir popup overview is reorganized into USER (conditional) / PROJECT / SESSION groups with folder chip ↔ path layout, and `BackendCommand` gains `claude.set_additional_dirs` so `Session` handles dir replacement + idle-rebuild uniformly.
- **Chat input focus auto-restored after prompts** — when a permission request, plan approval, or AskUserQuestion appears mid-typing, the prompt steals or absorbs key events and previously left ChatInput unfocused after dismissal. A new per-session `chatInputRestoreFocusNonce` (distinct from the existing focus nonce that jumps cursor to end) restores the editor's saved ProseMirror selection so the cursor returns exactly where typing was interrupted. Multi-prompt sequences only restore once at the end.

### Changed

- **`get_system_info` split into connection-only + `get_project_resources`** — skills, agents, and project slash-commands moved out of `get_system_info` into the new `get_project_resources`, which also returns `additionalDirsScoped` + `cwd` + `homedir` so mobile can render dir hints and shortened paths before `init_ready` arrives. `get_system_info` is now strictly connection metadata, giving mobile a clean separation between cheap connect-time fetch and per-project resource fetch.

### Fixed

- **Skills `argumentHint` reaches mobile** — `listSkills` (used by remote `system_info` / `project_resources`) only parsed `name` + `description` from frontmatter, so every skill row on mobile rendered with an empty argument hint even though the desktop sidebar showed it. `parseFrontmatter` now reads `arguments`/`argument-hint` and propagates `argumentHint` into `SkillInfo`, matching `scanSkillDir`.
- **`@` mention popup auto-hides on zero results** — popup previously stayed open until you typed a space, even if no matches existed for the query. It now closes the moment a search returns zero results and reappears on backspace as soon as the query matches again.

## [0.24.0-alpha] - 2026-05-01

### Added

- **`/add-dir` slash command with inline path completion** — typing `/add-dir [project|session] [path]` in chat input now opens an in-input popup that walks you through scope picker → path picker, supporting relative, absolute, and `~` paths. Candidates are validated server-side (rejects not-found, not-directory, same-as-project, and same-repo worktrees) with a sonner toast on rejection, replacing the modal-only `DirManagerPanel` trigger.
- **Additional directories follow Claude CLI scope conventions** — `additionalDirectories` is now read from all three Claude scopes (`~/.claude/settings.json`, `.claude/settings.json`, `.claude/settings.local.json`) at both top-level and `permissions.*` paths, then merged for the SDK option. Writes converge to `permissions.additionalDirectories` in `.claude/settings.local.json` to match Claude CLI's default `add-dir` target. New session screen also shows a hint row above the chat input listing every scoped dir as a basename chip with tooltip.
- **Codex chat slash menu shows user prompts + project skills** — `/` menu in Codex sessions now merges hardcoded utility commands with `~/.codex/prompts/*.md` (top-level only, per official docs) and per-project skills returned by `codexListSkills(cwd)`. Cached in a new `_codexSkills` map, refreshed on `switchProject` and `setPreferredProvider('codex')`.
- **Mobile slash menu also receives Codex user prompts** — desktop's `get_system_info` Codex branch now appends cached `CodexResources.prompts` to the slash-command list it sends mobile, so the iOS/Android slash menu lists the same `~/.codex/prompts/*.md` entries the desktop sees. No mobile-side change needed (existing payload field already accepted).

### Changed

- **Per-harness resource architecture with lazy init** — global resource cache is split into per-harness `ClaudeResources` / `CodexResources` types, backed by a new SQLite table `harness_resource_cache` (replacing the flat `global_resource_cache`, with migration). A new `initializeHarness(harness)` action runs once per app session via a `harnessHandlers` dispatch table and is triggered on `continueToMain` (Claude) or `setPreferredProvider` (Codex). New `CONNECT_CODEX` IPC mirrors `CONNECT_CLAUDE`. Renderer reads now go through selector helpers (`selectClaudeModels` / `selectCodexModels` / ...) instead of direct field access. Fixes a Codex per-session model-sync regression along the way.

### Fixed

- **Denied / errored tool blocks hover with status color, not gray** — hover state was unconditionally applying `bg-muted/70`, washing out the red/amber tint on denied or errored tool rows. Hover class is now bound to status (`red-500/20` for denied, `amber-500/20` for errored), matching the badge swatches already shown in the same row.
- **Insight blocks render even with heading-wrapped header or inline footer** — the `★ Title ───` parser is now tolerant of an optional markdown heading prefix (`## ★ Title ───`) and of footers fused with the final content line (`Last line ─────`). Both forms are common in real model output and were previously falling through as plain text. Fix applied identically to the main-process splitter and the renderer markdown splitter.

## [0.23.2-alpha] - 2026-04-30

### Added

- **Per-skill toggle to hide skills from Claude** — each skill row gains a switch that lets you disable specific skills from running Claude sessions without uninstalling them. State persists in `agentPreference.claude.disabledSkills` and is applied via Claude Agent SDK 0.2.122's `skills` option. Plugin-provided skills can also be toggled (deletion remains gated by plugin uninstall).
- **AskUserQuestion descriptions render inline** — option descriptions now appear in a fixed insight-style band below the "Other" input the moment you select an option, replacing the unreliable native `title` tooltip. Light-mode accents follow the per-harness brand hue; dark mode keeps the original blue via `dark:` variants.
- **Plan approval offers Auto Mode when supported** — the post-approval permission target swaps from "Switch to Accept Edits" to "Switch to Auto" when the active account + model are eligible for Auto Mode, with the approve button restyled (amber + Zap icon) to match.

### Changed

- **Unified Codex + Claude session-control IPC** — interrupt, reset, permission-response, answer-question, and dismiss-question now route through a single `agent:*` channel keyed by `sessionId`, dropping the parallel `codex:*` plane. `Session.interrupt()` returns boolean and runs an injected `onBeforeInterrupt` hook, so widget-gate + mini-app pending-call cleanup happens once inside the Session abstraction instead of being duplicated at the IPC layer for Claude only.
- **Mobile remote protocol splits `create_session` from `send_message`** — mobile clients now generate the session id and call `create_session` first (which owns worktree path/branch, gitBranch checkout, and session registration), then `send_message` carries only content to that existing session. Removes the previous `switch_worktree` RPC since worktree selection is now part of `create_session`. Adds `clearPendingWorktree` to drop incomplete pending state when the worktree popover is dismissed without naming a branch.
- **Codex SDK 0.124.0 → 0.125.0** — `codex-plugins-service` adapted to handle remote marketplace plugins that have no local `sourcePath` (only installed plugins read manifest/files from disk). Vitest `localStorage` stub hardened so 0.125's import-time `setItem` probe doesn't crash on bare `globalThis` stubs.
- **Dockview theme driven by design tokens** — dockview CSS variables now read SuperOne theme tokens directly, so harness brand hue and per-token LCH overrides flow into panel chrome.
- **Detached worktree chip drops `@` prefix** — desktop trigger label and mobile chip now render as `Worktree {hash}` instead of `Worktree @{hash}`. The leading commit icon already conveys the detached semantics.

## [0.23.1-alpha] - 2026-04-28

### Fixed

- **`border-{token}` utilities now apply token colors** — the global `* { border-color }` fallback was unlayered, so Tailwind utilities like `border-insight-border`, `border-sidebar-border`, `border-primary` were silently overridden into the default border gray (most visibly: chat insight blocks rendered with a gray left bar instead of purple). Wrapping the fallback in `@layer base` lets each utility's own color win. The New Session button is pinned to `--border` in dark mode to preserve its previous look.
- **Mini-apps follow live theme changes** — the iframe bridge previously only re-sent theme vars on dark/light toggle, so brand hue tweaks, per-token LCH overrides, and harness switches were not reflected in running mini-apps. The bridge now observes inline-style mutations on `<html>` and pushes a fresh theme snapshot whenever host CSS variables change.

## [0.23.0-alpha] - 2026-04-28

### Added

- **Three-mode worktree flow with semantic indicator** — `WorkDirIndicator` popover redesigned into Local / Existing worktrees / Create new from sections, with a segmented New branch / Attach / Detach control inside the pending panel. New branch mode requires a name with inline duplicate-branch detection (offers a "Switch to Attach" affordance); Attach hides itself when the base is already checked out elsewhere. Worktree directories now name as `~/.worktrees/<repo>/<base36-epoch>-<short-hash>` for chronological ordering. Indicator label is semantic with inline icons via `<Trans>`, so language reordering keeps icons in the right slot. New IPC: `GIT_SWITCH_WORKTREE` (one-click switch to existing), `GIT_CHECKED_OUT_BRANCHES` (attach availability check). "Carry local changes" is hidden when the main repo is clean.
- **Per-harness brand hue picker in light mode** — palette popover in the sidebar lets you shift the whole app's color temperature by hue. Each harness (Claude / Codex) persists its own hue in `app-settings.json`; dark mode is unaffected.
- **Per-token LCH override with advanced editor** — extend brand theming from a single hue to layered LCH+alpha overrides per design token. Basic mode keeps the hue slider; Advanced mode swaps in a 2D L×C area, hue strip, alpha strip, and L/C/H/A inputs. Default brand hue unified to 240° for both Claude and Codex harnesses. CSS tokens migrated to `var()` fallback chains so changes ripple via single `--brand-hue` or per-channel vars without JS-side `setProperty` fan-out.

### Fixed

- **Light-mode contrast for chat, sidebar, and diff surfaces** — Tailwind `text-X-400` shades are tuned for dark backgrounds and turn illegible on the warm cream palette. Migrated to the dark-aware pair `text-X-600 dark:text-X-400` across chat blocks, sidebar status icons, git status colors, drop-zone borders, diff markers, and the file dirty indicator. Also replaced hardcoded `text-white` / `border-white/N` / `bg-white/N` in chat message chips with semantic foreground tokens so they invert correctly on theme switch.
- **Worktree indicator locks to read-only on hydrated or active sessions** — the indicator now refuses to mutate the working directory once a session has loaded messages or the SDK session is up, preventing mid-stream cwd drift. The "is old session" heuristic also switched to messages count + SDK session, fixing edge cases where the lock fired or relaxed at the wrong moment.

### Changed

- **Worktree operations centralized into a dedicated module** — `src/main/git/worktree-ops.ts` is now the single home for worktree create/attach/detach/switch logic, replacing scattered call sites in `agent-service.ts` and `index.ts`. The remote protocol (`agent-types.ts`) gains the corresponding worktree commands so mobile clients can drive the same flows.
- **Pinned session row simplified to two-line text layout** — sidebar's pinned sessions drop the avatar/preview clutter for a cleaner two-line text presentation.

### Performance

- **Codex app-server connection cached for prewarm reuse** — the Codex prewarm path now reuses an existing app-server connection instead of dialing a fresh one each time, cutting cold-start latency on first message.

## [0.22.4-alpha] - 2026-04-27

### Added

- **Right-click selection to quote into prompt** — select any text in chat (markdown, user messages, tool blocks) and right-click to copy or "add to chat". Quoted selections accumulate as a chip in the input bar and are wrapped in `<quote>...</quote>` XML on send. Codex shares the same path via a unified `buildUserMessage`. Mini-app context chips also moved below the user bubble and adapt to dark mode.
- **Pasted-text chip rendering survives reloads** — `ContentBlock.text` gains an `isPaste` flag, so historical messages always render long pastes as `LongTextChip` regardless of length heuristics.
- **Recent folder list keeps a stable order** — sidebar's recent projects no longer reshuffle on every activity update; new entries prepend, existing ones hold position until the user toggles sort mode.
- **Project rows expand sessions incrementally** — initial render shows 5 sessions per project with a "Show more" / "Show less" toggle for the rest (up to 10), plus a shortcut to full history.
- **Mobile-connect toast** — desktop shows a top-center toast only on a mobile device's first connect, not on transport switches (LAN ↔ relay).
- **Diagnostic traces for mobile routing** — `remote.broadcast` and `session.lifecycle` are now recorded in `event-trace.db`, making it possible to query a single timeline of emit → route/drop → reached-transport alongside ownership/subscription churn.

### Fixed

- **Mobile reasoning no longer renders after the answer** — short thinking deltas were getting flushed after text on `message_complete`, displaying reasoning below the visible response on mobile. The broadcaster now flushes the opposing buffer when content type switches, preserving emit-time order.
- **Mobile gets session metadata on cold-subscribe** — `subscribe_session` against a freshly-constructed session was missing the synchronous `init_ready` event (skills, agents, permission mode, etc.) because it fired before subscribers were attached. Cached replay events are now forwarded to the new subscriber.

## [0.22.3-alpha] - 2026-04-26

### Fixed

- **Mobile viewers no longer get kicked when desktop hits Stop or +** — INTERRUPT and the "+" new-session button used to clear `subscribers`, ejecting any phone watching the session. Both now respect that mobile subscription is an independent viewer mode that should outlive a single streaming run; the mobile-subscribed session is parked instead of disposed when the user starts a new session.
- **Multiple mobiles no longer cross-talk** — agent events for session A used to fan out to every connected mobile regardless of which session each had subscribed. Events now route by per-subscriber/owner deviceId so phone B watching session Y never receives session X's stream.
- **Cross-mobile response leak** — when N mobiles shared a desktop, a `list_directory` (or any request) response broadcast to every mobile, exposing one device's command results to another. Desktop now tags responses with `mobileDeviceId` and the relay routes by it.
- **`subscribe_session` no longer hijacks desktop's active session** — when a mobile subscribed to a cold session in a project where desktop had a different active session, the resume path overwrote `activeByProject` and swapped desktop's view out from under the user. The subscription path now resumes passively without touching the active pointer.
- **`session_disconnected` no longer flashes when the user just switches sessions on mobile** — the previous heuristic ("device is elsewhere") fired during normal navigation and showed mobile a misleading "disconnected" state. Replaced with explicit reason-tagged lifecycle events (`self_leave` / `self_switch` / `desktop_kick` / `transport_disconnect` / `session_closed`) so each scenario gets the correct mobile UX.
- **Mobile re-subscribe to a cold session works** — `subscribe_session` was failing with `session_not_found` for sessions saved to DB but not in memory. The handler now resumes them on demand.
- **Desktop is read-only while mobile is subscribed, not just owning** — locking previously triggered only when a remote `owner` existed; mid-streaming of a mobile-viewing session, the desktop's input stayed enabled and would clobber the remote turn. Lock now also fires when `subscribers.size > 0`.
- **Empty subscribers during dispose no longer drops shutdown events** — `Session.dispose()` cleared subscribers before `backend.close()`, so any event the backend emitted during shutdown couldn't reach mobile viewers. Reordered: backend closes first, then subscribers/owner reset.

### Added

- **Persistent mobile claim** — once a mobile takes ownership of a session (by sending a message), the claim survives until that mobile explicitly leaves, unsubscribes, disconnects, or the desktop kicks it. Claim no longer auto-releases at the end of each turn; Codex and Claude paths share this contract.
- **Second-mobile attempts rejected at subscribe time** — previously a second phone could enter the session view and only fail when it tried to send. The subscribe handshake is now request/response so the second phone gets `session_locked` synchronously and never enters the session UI.
- **`subscribe_session` auto-releases the device from any other session** — switching a mobile to a different session no longer leaves its old subscription / ownership lingering.
- **`leave_session` protocol** — explicit mobile→desktop frame for "I'm leaving this specific session" without disconnecting the device, used when mobile navigates out of a session view.

### Changed

- **Session ownership API tightened** — `Session.claim()` is type-narrowed to remote ownership only; `LOCAL_OWNER` is the initial state and `release()` is the only path back. The previous "claim local" bypass that skipped conflict checks is gone.
- **Mobile lifecycle dispatch centralized in `PresenceCoordinator`** — owner_changed / subscriber_added/removed / closed events are mapped to the right mobile-facing frame (`session_kicked` / `session_closed` / `session_locked_by_other_device`) by reason, replacing scattered heuristics in the IPC handler walls.

### Tests

- **Regression coverage**: INTERRUPT does not unsubscribe subscribers; `subscribe_session` resume uses `{ passive: true }` so desktop's active session pointer isn't disturbed; `Session.dispose()` lifecycle events tagged with `reason: 'session_closed'`; multi-session ownership isolation; second-mobile rejection at subscribe time.

## [0.22.2-alpha] - 2026-04-25

### Fixed

- **Desktop sending no longer hangs after a mobile leaves a Claude session it created** — a mobile-initiated Claude turn left the desktop locked in a "controlled remotely" state after the turn finished (the Codex path had finally-cleanup; the Claude path did not). When the mobile later unsubscribed, desktop messages were rejected. Both paths now share a single ownership-lifecycle helper, and the lock releases the moment the remote turn ends.

### Changed

- **Session ownership is a first-class property of each Session** — `owner` (local / remote+deviceId), `subscribers` set, and lifecycle events live inside the Session itself; ownership locking is enforced inside `Session.send()` rather than by scattered IPC-handler guards. Transport (`RemoteControlService`) is reduced to a pure relay+LAN frame layer with no session-control state.
- **Multiple mobile devices can share one desktop** — paired with the upgraded relay, a single desktop channel now hosts an arbitrary number of mobile peers, each tagged with its own deviceId. Sessions are independently owned and viewed; one device disconnecting only affects the sessions it owned or subscribed to.
- **`unsubscribe_session` accepts an optional `sessionId`** — mobile targets a specific session instead of clearing every subscription this device holds; cleaner semantics for multi-session viewing.

## [0.22.1-alpha] - 2026-04-25

### Added

- **Sidebar tooltip lists online mobile devices with their transport** — hovering the remote indicator shows each connected device and whether it's joined via LAN or relay.
- **Permission mode, thinking effort, model, and active provider sync to mobile** — desktop now pushes the full session control surface so the mobile chat picker reflects the desktop state.
- **`get_system_info` returns user agent defaults** — mobile clients receive Claude/Codex default model and effort from desktop preferences on first connect.

### Fixed

- **Effort change mid-session now takes effect on next send** — switching thinking effort via `setSelectedSettings` previously updated the field but did not flag the backend for rebuild, so the next message reused the stale effort. The session now marks itself for rebuild and the new effort is applied on the very next send.
- **Remote-controlled turns broadcast session start and clean up ownership** — when a mobile client started a remote turn, the desktop UI did not receive a `remote_session_start` event and the remote-owned flag stayed set after the turn ended. Both are now emitted/cleared correctly, and the remote lock also covers the active remote-owned session even without an active subscription.
- **Device stays online while any transport is connected** — closing one of LAN/relay no longer flips a device offline when the other connection is still live; transport tracking is now per-connection rather than overwriting on each new join.
- **Session lock releases when mobile unsubscribes without disconnecting** — switching projects on the mobile side previously left the desktop session locked even though the subscription was gone.
- **Table and `★ Insight` blocks survive mid-stream flush** — chat content reducer no longer drops these block types when streaming events flush partial text.

### Changed

- **Model picker drops provider icon prefix** — both the model selector trigger and the picker list show the model name only, matching the cleaner mobile layout.

### Tests

- **i18next initialized in vitest setup** — tests pulling in modules that touch shared i18n resources no longer warn about uninitialized i18next.
- **Coverage for `provider-utils`, `get_system_info` defaults, and model lists** — locks down the desktop→mobile metadata surface.

## [0.22.0-alpha] - 2026-04-24

### Added

- **Host locale exposed to mini-apps via `superone.locale` API** — mini-apps can now call `superone.locale.get()` and subscribe to changes via `superone.locale.onChange()` to follow the user's UI language (en/zh). Initial value is baked into the bridge at load time (iframe: inlined at script generation; webview: read from `_locale` query param in preload) so there's no race window between app start and the first locale read. Listeners only fire on actual diffs.
- **Expanded zh/en coverage across chat UI** — tooltips, permission/plan/ask-user prompts, sidebar context menus, tool block and subagent status text, rewind and worktree popovers, Codex slash commands, and model/permission selectors are now fully translated.

### Fixed

- **Advanced env editor preserves reserved provider keys** — `parseEnvPairs` / `serializeEnvPairs` previously dropped `RESERVED_ENV_KEYS` (auth token, model buckets, base_url) both on read and write, so any preset with an `ANTHROPIC_AUTH_TOKEN` sentinel (Z.ai, DeepSeek, DMXAPI, …) lost the sentinel after you edited and saved advanced env vars, which broke auth because `buildProviderEnv` then couldn't copy `api_key` into `ANTHROPIC_AUTH_TOKEN`. The editor now splits state into visible + hidden pairs so reserved keys stay in the data layer but out of the UI, and serialize guards against user-typed collisions.
- **Automation/schedule dialog no longer shows raw i18n keys** — automation/schedule translation keys live under `resources.*` but the dialog was calling them with a `settings.*` prefix, so strings like `"settings.automation.createTitle"` rendered verbatim. Fixed by correcting the namespace.

### Changed

- **Structured `model_env` with bucket slots and display names** — provider model configuration moves from flat `ANTHROPIC_DEFAULT_*_MODEL` env strings to typed `ProviderModelEnv` keyed by stable buckets (`default` / `opus` / `sonnet` / `haiku` / `subagent`), each slot carrying `{id, name, description}`. ProviderDialog gains a dedicated Model Env editor for the 5 bucket slots. ModelSelector now shows the provider icon plus the bucket-derived display name, with dedup by `slot.id`, and hides the effort selector for non-official providers unless `CLAUDE_CODE_EFFORT_LEVEL` is set (then rendered as a read-only label). An idempotent DB migration hoists legacy flat env into the new structure on first launch.
- **Preset model versions bumped** — `kimi-k2` → `kimi-k2.6`, `MiniMax-M2.5` → `MiniMax-M2.7` (CN / Global / SiliconFlow), `mimo-v2-flash` → `mimo-v2-pro`.
- **`@openai/codex-sdk` updated to 0.124.0**.

## [0.21.11-alpha] - 2026-04-24

### Added

- **Language switching (zh/en) in Settings → Preferences** — full internationalization across settings and chat UI.
- **Streaming tool input previews for Edit/Write/FileChange/NotebookEdit** — tool arguments render progressively as they stream, so long Edit/Write calls show their target file and partial content immediately instead of waiting for the full JSON.
- **Error tool results auto-collapse** — tool blocks whose result is an error collapse by default, keeping chat scrollback clean while staying one click away.

### Fixed

- **Chat layout no longer overflows on narrow widths** — a missing `min-w-0` on the layout flex chain let long tool output push the chat column wider than its container. The chain now contains its content.

### Changed

- **Claude Agent SDK updated to 0.2.118** — brings parity with Claude Code CLI through v2.1.118 (rolls up v2.1.115–v2.1.118 upstream updates).
- **Settings preferences reuse chat list components** — internal refactor, no behavior change.

### Performance

- **Per-project syntax highlighter cache** — code highlighting in diffs reuses a cached shiki instance per project instead of rebuilding per tool block; caches are disposed when the project closes.
- **Incremental line-level highlighting for the streaming Edit diff** — CanvasEditDiff only re-highlights lines that actually changed, rather than the whole file, on each streaming delta.
- **Common languages preloaded at app boot** — TypeScript / JavaScript / Python / Markdown / JSON highlighters load during startup so the first Edit tool doesn't wait on highlighter init.
- **Streaming JSON parser rewrite** — `partial-json` string extractor replaces O(n²) character-by-character concat with an array accumulator plus a fast no-escape slice path.

## [0.21.10-alpha] - 2026-04-23

### Added

- **Direct LAN transport for mobile clients** — mobile devices on the same WiFi now connect directly to the desktop via a local WebSocket server with mDNS zero-config discovery, bypassing the Cloudflare relay for lower latency. The relay stays available as automatic fallback when off-WiFi. End-to-end encryption reuses the existing per-pair AES-GCM key, so existing pairings keep working without re-pairing.
- **Per-agent default preferences in Settings → Preferences** — Claude gains Default Model + Default Thinking Effort selectors alongside the existing Permission Mode and Sandbox defaults. Changes apply to every session that has not explicitly picked its own model, and the settings live in `app-settings.json` under `agentPreference.claude` so they survive across Claude CLI upgrades.
- **Live streaming diff for the Edit tool** — Edit tool calls now render a canvas-based diff that animates line-by-line as `old_string` → `new_string` arrives, with cursor tracking and a cross-fade from pre-edit to full diff when `new_string` begins streaming. This replaces the previous plain diff rendering during streaming.
- **Renderer resyncs with live main-process sessions after reload or crash** — reloading the renderer (or recovering from a renderer crash) mid-stream used to drop the in-flight session. The renderer now buffers incoming events while it pulls a live snapshot from the main process, replays the snapshot into the store, then flushes the buffer in order. Events carry a process-wide `(epoch, seq)` tuple so replays and reorderings are deduplicated at the reducer level.
- **Paste chips are editable and unfoldable** — each paste chip in the chat input now exposes an unfold action (expands the chip back into inline paragraphs) and its preview dialog became a lightweight textarea editor that writes edits back to the chip in-place.

### Fixed

- **Edit tool's `+N -N` line count now matches the real diff** — the counter used to sum `old_string` / `new_string` line counts naively, so a one-line change reported `+5 -5`. It now uses the same `diffLines` LCS that `FileChange` uses and returns `null` when the two sides are identical.
- **Codex turn/steer no longer hangs for 15 seconds** — a single-reader dispatcher on the app-server connection would silently drop the steer JSON-RPC response if a turn was parked in `nextNotification`, so `request()` waited for its 15s timeout. Responses and notifications now route through per-id waiters and a shared queue respectively.
- **Switching Codex auth providers rebuilds the connection with the new env** — `CodexBackend.rebuild()` previously left the cached app-server running with stale auth, so the next turn kept using the old API key / base URL. The connection is now torn down whenever auth rotates or the session needs a rebuild.
- **Codex permission Cancel is no longer collapsed into Decline** — the `decision='cancel'` flag was dropped between the IPC handler and the backend. The decision now threads through `SessionContract.respondToPermission` unchanged.
- **Codex interaction IPC handlers return their result** — `respondToPermission` / `answerQuestion` / `dismissQuestion` now propagate their ack back to the renderer instead of resolving as `undefined`, so stale-click protection works against Codex the same way it does against Claude.
- **Collapsed skill cards fill their row height** — skill cards now use a flex column layout so collapsed cards stretch to match the tallest card in the row.

### Performance

- **Codex reuses the app-server subprocess across turns of the same session** — `run` / `review` / `compact` used to spawn, initialize, and tear down a fresh `codex` subprocess on every message, adding roughly 1–2 seconds of overhead per turn. Each session now caches its `AppServerConnectionHandle` and only respawns on `reset()`, auth change, model/effort/thread reconfiguration, or child-process exit. `CodexBackend.prewarm()` also spawns the subprocess ahead of the first turn, mirroring the existing Claude warmup.

## [0.21.9-alpha] - 2026-04-22

### Fixed

- **Permission mode stays in sync after the "Switch to acceptEdits" suggestion is applied** — when the CLI applied the mode switch directly (bypassing our setPermissionMode IPC), the session's cached mode went stale, so switching back to `default` was treated as a no-op and the next edit would auto-approve. The backend now forwards session-scoped setMode suggestions from `canUseTool` so `Session.permissionMode` updates and the renderer receives a `permission_mode_change` event.
- **Context usage no longer bleeds between sessions that share a model** — the token count and category breakdown are now stored per-session and cleared on session switch instead of only on model change. `getContextUsage` is addressed by `sessionId` end-to-end, closing the reverse race where an in-flight fetch for session A could return session B's usage after a switch.
- **Mention chips insert with correct spacing** — a chip inserted directly after non-whitespace text was serialized without surrounding spaces (e.g. `abc@hello.py`), which the user-bubble parser's mention guard then rejected. The mention atom is now self-contained with leading/trailing spaces in both the serializer and rendered text.
- **Insight blocks wrapped in code fences render as insights** — models sometimes emit the star/divider insight block inside a ``` fence, which previously rendered as a raw code block. The splitter now detects and strips paired wrapping fences while leaving unmatched fences untouched so genuine code blocks are preserved.
- **Sidebar session menu "Open Folder" reveals the project in Finder** — the menu item was wired to an IPC that opens the project inside SuperOne (a no-op when already open). It now calls `showInFolder` with an empty relative path, which resolves to the project root and opens it in the system file manager.

### Performance

- **Project switch no longer shows a blank file tree on first open** — `fetchTree` is now triggered fire-and-forget from every `currentFolder` entry point (open folder, switch project, open tmp folder), so the `listDir` IPC overlaps the rest of the project switch instead of starting only when the FileTree component mounts. A root-dedupe field in the file-tree store makes the component's own fetch a no-op.

## [0.21.8-alpha] - 2026-04-21

### Added

- **Live-streaming diff for Edit/Write/FileChange tool calls** — tool blocks now auto-expand and pin their diff view to the bottom while tool input streams in, with syntax-highlighted tokens updating in place as partial JSON arrives. Manual scroll is suppressed during streaming and restored on completion.
- **Background status for tasks still running after the turn result arrives** — when the SDK emits its final result but background tasks are still active, the session stays in a new `background` status instead of flipping to `idle`. The sidebar shows a distinct pulse icon, and "New Session" / session-switch actions correctly park the session rather than killing the subprocess.

### Fixed

- **Adding a folder no longer fails when `git init` fails** — the auto `git init` on project add is now tolerant. Projects without a usable git executable (or with a folder that can't be initialized) still open successfully; the failure reason is written to the main process log.
- **Switching back to a session whose worktree was deleted externally now shows the read-only banner** — `switchSession` used to trust its cached worktree path and silently re-activated a removed worktree. It now probes the path before reuse and flips the session to read-only inline, matching DB-restored session behavior.

## [0.21.7-alpha] - 2026-04-21

### Fixed

- **Permission prompts stuck after switching sessions** — The shared `WarmupManager` let a warm SDK subprocess outlive the backend that created it. When one session disposed and another session's warm slot key matched, the second session consumed the first session's subprocess — whose `canUseTool` closure was still bound to the disposed backend. Permission requests emitted into an empty listener set and the prompt never reached the UI. Each `ClaudeBackend` now owns its own `WarmupManager` and disposes it on close, so warm slots die with the backend that owns them.
- **Permission prompt stays visible when the backend can't resolve it** — `respondToPermission` now returns an ack boolean through the backend → `Session` → IPC → store chain, so if the main process has no pending request for the given id (stale click, session already moved on), the renderer keeps the prompt instead of silently clearing it.
- **Mermaid diagrams render all nodes** — the SVG `foreignObject` coordinate bug that was dropping nodes from rendered Mermaid charts is resolved.

## [0.21.6-alpha] - 2026-04-20

### Added

- **Refresh shortcuts no longer reload the app** in packaged builds — Cmd/Ctrl+R, Cmd/Ctrl+Shift+R, and F5 are intercepted so streaming chat and in-memory state aren't lost. Dev mode is unchanged so HMR reload still works.

### Fixed

- **Sandbox toggle now propagates to the running session** — previously, turning Sandbox Off in the UI left the SDK subprocess on its startup sandbox config, so tool calls kept requesting sandbox permissions.
- **Plan approval now syncs permission mode to main** — approving a plan previously only flipped the UI to `acceptEdits`, while the backend session stayed on the old mode and Edit/Write kept prompting.
- **Resumed sessions honor user default permission and sandbox mode** instead of falling back to `default` + hardcoded sandbox. Main is now the authoritative source; the renderer reflects what main actually applied.
- **Switching in/out of `bypassPermissions` mode rebuilds the backend** — the SDK's `allowDangerouslySkipPermissions` flag is fixed at init, so the session now defers a rebuild to the next `send()`, mirroring the `switchCwd` pattern.

## [0.21.5-alpha] - 2026-04-19

### Added

- **Codex plugins management** — install, list, delete, and browse marketplace plugins per project.
- **Per-project Codex MCP config** — save, delete, and toggle MCP servers scoped to user or project.

### Changed

- **Claude Agent SDK upgraded to 0.2.114** (from 0.2.111), now using per-platform native binaries.

### Fixed

- **Codex child thread events** now route to the correct session instead of being dropped.
- **Packaged app failed to warm up with `spawn ENOTDIR`** — Electron's asar→unpacked path rewrite doesn't cover ESM `child_process.spawn` in this scenario, so the bundled Claude native binary was being spawned from inside `app.asar` and refused by the OS. Fixed by resolving the binary and forcing its `app.asar.unpacked` path at every SDK call site (chat query, prewarm, model list, auth bootstrap, provider test).

## [0.21.2-alpha] - 2026-04-19

### Changed

- **ESC hold-to-interrupt shortened to 600ms** (from 1000ms) for a snappier stop gesture in the chat composer.

### Fixed

- **Queued messages flush correctly after interrupt/cancel** in `ClaudeBackend`, so text typed while the agent was running no longer gets dropped.
- **Mini-app tools reach the SDK on resume** — `markAllNeedsRebuild` now forces a rebuild so dynamically-registered MCP tools are re-applied.
- **Removed-worktree sessions render READ-ONLY** instead of erroring, making it obvious the underlying worktree no longer exists on disk.
- **New sessions inherit user preferences** (model, permission mode, etc.) at creation time rather than only after the first turn.
- **Embedded JS/CSS inside HTML files** now gets proper syntax highlighting in the diff view.

## [0.21.1-alpha] - 2026-04-18

### Fixed

- **Session worktree persistence** — worktree path/base branch now round-trip through save/resume, and resume gracefully recovers when the worktree directory is missing on disk.
- **Prewarm respects permission handler** — the prewarmed Claude subprocess now binds the real `canUseTool`, so edits on the first tool call after warmup are no longer auto-denied.
- **Project-level resource discovery restored for Claude sessions** — per-project agents / skills / MCP configs load again.
- **Slash command palette refreshes on provider switch** — no more stale Claude entries after switching to Codex (and vice-versa).
- **File link targets normalized** before opening, so paths with `./` prefixes, URL-encoded characters, or fragment suffixes resolve correctly.
- **Codex completion metadata** (token counts, finish reason) normalized so post-turn UI doesn't render partial data.
- **Codex bash blocks** now collapse by default with a shimmer "running" state, matching the Claude bash UX.
- **@mention chips render for mid-text mentions** in the user bubble (previously only leading mentions became chips).
- "Accept edits" suggestion in the plan-approval UI is correctly aligned.

## [0.21.0-alpha] - 2026-04-18

### Refactored

- **Session management overhaul** — replaced the monolithic `agent-service.ts` (1600+ LOC) with a hexagonal architecture: `Session` (lifecycle aggregate root), `SessionBackend` (`ClaudeBackend` / `CodexBackend`), `SessionManager` (per-project tracking + event fan-out), `BackendCommand` (generic discriminated-union command bus). Removes ~450 LOC of legacy Codex runtime infrastructure. Stable `sessions.id` is now the primary key; `provider_session_id` is persisted when the harness resolves it.
- **Codex paths unified through SessionManager** — all Codex IPC handlers (`run`, `steer` with hot assistantId swap, `review`, `compact`, plan approval, collaboration mode, side-channel), plus automation service and remote control, now route through the same Session pipeline as Claude.
- **Pure-SQL migration module** — extracted `database-migrations.ts` with no Electron dependency so migrations can run from bare Node for CI / snapshot testing.

### Fixed

- `CODEX_RUN` receiving a Claude session id when the user switched provider to Codex after an empty Claude session — renderer now creates a fresh Codex session id.
- `switchCwd` now actually migrates the active session to the new cwd (previously a silent no-op).
- Live sessions rebuild when provider config changes (previously `markAllNeedsRebuild` fan-out was a no-op).
- Warmup subprocess isolation by resume / fork / session id so parallel projects don't share warm CLI state.
- Streaming reasoning block auto-expands when text arrives after an empty anchor (Brain animation no longer swallowed).
- Chat-md tolerates insight blocks emitted without wrapping backticks.

### Added

- `scripts/test-migration.ts` — copies the production DB, runs migrations against the copy, and asserts schema invariants (provider_session_id backfilled, claude_session_id dropped, session_providers seeded, no orphaned messages). Runs via `bun run test:migration`.

### Styling

- Tightened tool-group vertical margin in chat.

## [0.20.3-alpha] - 2026-04-17

### Added

- Auto Mode in the permission-mode cycle — gated by plan (Max/Team/Enterprise/API), first-party provider, and model support (`supportsAutoMode`); auto-downgrades to `default` when switching to an ineligible model. Don't Ask / Bypass are grouped below a divider and now require an explicit click.
- Pre-warm Claude CLI subprocess on typing / draft changes so the ~3.4s SDK init runs off the critical path. First-response latency on session rebuild drops from ~5.3s to ~1.9s (65% reduction).
- Default effort now uses the model's top tier — Opus 4.7 (and any future model exposing `xhigh`) defaults to `xhigh` instead of `medium`.

### Fixed

- "Thinking..." indicator no longer disappeared with the latest SDK default of `adaptive` + `omitted`. We now request `adaptive` + `summarized` and emit an empty thinking anchor so the Brain animation is always visible, matching the Codex reasoning UX.
- Stale streaming-token footer after interrupting a reply and sending again — the new assistant message briefly showed the previous turn's token count. Session-level `streamingTokens` now resets on `message_start`, freezes into the interrupted message on `message_interrupted`, and clears on `message_error`.

## [0.20.2-alpha] - 2026-04-17

### Fixed

- App crash on startup in packaged v0.20.1-alpha builds with `SyntaxError: Identifier 'require' has already been declared`. Root cause: `resolve-cli.ts` declared a local `require` via `createRequire`, which collided with rolldown's auto-injected CJS shim in the bundled main process output. Renamed to `moduleRequire` to avoid the conflict.
- `CONNECT_CLAUDE` handler no longer wipes `PATH` / `HOME` from the CLI subprocess environment in packaged mode (latent bug, auto-fixed by the SDK upgrade below changing `options.env` semantics from replace to overlay).

### Added

- Claude Opus 4.7 support via `@anthropic-ai/claude-agent-sdk` upgrade (`0.2.101` → `0.2.111`).
- New `xhigh` effort level (surfaced as "Extra High" in model and automation selectors).

## [0.20.1-alpha] - 2026-04-17

> Note: v0.20.0-alpha was tagged but its CI build failed due to a missing `ws` dependency. v0.20.1-alpha is the first shipped binary in the 0.20 line and includes everything originally planned for 0.20.0 plus the dependency fix.

### Added

- Mini-app human-in-the-loop tool calls — declare `renderer.intercept` to gate a tool behind a user-confirmation iframe
- Mini-app custom result rendering via `renderer.result` (manifest `popovers` renamed to `templates`, now shared across popovers / intercepts / result views)
- Mini-app permission prompt shows app icon and name instead of the raw MCP tool string
- Subagent icon pulses while its task is running
- Remote relay status indicator in the sidebar
- Opt-in PostHog usage analytics in settings
- Error state in chat for failed tool results
- Active provider hint in chat suggestions

### Fixed

- Paste chip ring clipped when the chip is selected
- Missing `ws` dependency caused v0.20.0-alpha CI to fail on all platforms; relay WebSocket import now resolves under frozen lockfile

### Refactored

- Centralized IPC string-literal channels and shared device config
- Replaced project row dropdown with a context menu

## [0.19.1-alpha] - 2026-04-15

### Added

- Context injection API for mini-apps
- Enabled toggle for automation edit dialog
- `get_session_state` command for mobile session sync

### Fixed

- Foreground bash showing in background bash panel
- Plan exit accept-edits toggle misaligned with suggestion style
- Event leak to mobile when no session filter is set

## [0.19.0-alpha] - 2026-04-15

### Added

- Scheduled task automation for agents (cron-based triggers)

### Fixed

- Delete-session dialog overflow with long session ids
- Activity panel width not clamped synchronously when shown
- New sessions ignoring user preference permissionMode

## [0.18.7-alpha] - 2026-04-14

### Added

- Template-based popover API for mini-app overlay rendering

### Fixed

- Chat horizontal overflow when activity panel is open
- Duplicated interrupted indicator in chat message footer
- Gap between user bubble and first agent reply block
- Mini-app packaging now non-destructive with cleaner dev appId

## [0.18.6-alpha] - 2026-04-13

### Added

- Terminal reason display (max turns, aborted, blocked) in chat message footer
- 8 new mini-app git bridge APIs: blame, diffSummary, getCommit, tags, remotes, branchDetail, stashList, logFile
- Built-in MCP tools exposed over HTTP for Codex integration

### Fixed

- Permission mode leaking across sessions on switch

### Changed

- Bump claude-agent-sdk to 0.2.101 and MCP SDK to 1.29.0
- Enforce requirement confirmation workflow before mini-app development

## [0.18.5-alpha] - 2026-04-13

### Added

- Cmd+/- content zoom shortcuts for chat and file preview

### Fixed

- Syntax highlighting losing context across chunk boundaries in file preview
- Content clipping on resize by replacing CSS zoom with transform scale
- Code block highlighting in markdown files with YAML front matter

## [0.18.4-alpha] - 2026-04-12

### Added

- Markdown editing with syntax highlighting and auto-save in file preview

### Fixed

- Isolate permissionMode across sessions and scroll after plan approval
- Hold queued messages until step boundary for cancellability

### Performance

- Chunked syntax highlighting and minimap rendering for large files

## [0.18.3-alpha] - 2026-04-11

### Added

- ⌘, keyboard shortcut to toggle settings
- API version and `update_superone_types` MCP tool for mini-apps
- Enhanced standard app tool call display and grouping

### Fixed

- Use SDK replay UUIDs for file checkpoints and simplify rewind flow
- Persist `preapproved.json` for React template dev apps

### Other

- Add BSL 1.1 license

## [0.18.2-alpha] - 2026-04-10

### Added

- Overlay UI APIs for mini-apps (toast, tooltip, context menu)
- System bridge APIs and refactored message handling for mini-apps
- Filesystem protocol, tool lifecycle rebuild, slug-based appId, DnD polish
- Show claude.ai MCP servers in settings with toggle support
- Recipes guide, examples, and binary fs support for mini-app docs

### Fixed

- Always show app drawer even when no apps installed
- Persist rate limit dismiss across session switches
- Horizontal overflow on panel resize
- Support absolute paths for media file preview
- Guard `/review` and `/plan` popup to codex provider only
- Sync guides and React template types with actual API
- Exclude `preapproved.json` and `install.json` from packed `.s1app`

### Refactored

- Extract shared API runtime for bridge and preload

## [0.18.1-alpha] - 2026-04-09

### Added

- Tool preapproval, `.superone` protection, and apps settings
- Simplified scaffold tool, split guides by type, enhanced tool display

### Fixed

- Merge mac build jobs to fix auto-update architecture mismatch

### Performance

- Optimize file preview rendering and reduce panel expand jank

## [0.18.0-alpha] - 2026-04-08

### Added

- Overhauled canvas layout, install target, and UI polish
- Enhanced scaffold with mode/template support and UI improvements
- Permission model with access control, reasons, and install dialog
- Theme, `fs.watch`, and git bridge APIs for mini-apps

### Fixed

- Prevent idle browsed sessions from leaking into session list
- Reset detailed usage when model changes
- Notify frontend immediately when queued message is consumed
- Prevent draft text leaking across sessions
- Serialize hardBreak nodes as newlines in user messages
- Align useChatScroll tests with ResizeObserver-based settle timer

## [0.17.0-alpha] - 2026-04-06

### Added

- Mini-app platform with packaging, installation, and built-in MCP server
- Cmd+W shortcut to close active tab when panel is focused
- Persist activity panel layout and default to left side

### Fixed

- Show argument hints for skills in slash command UI
- Panel resize, chat overflow, and minimap responsiveness
- Trigger clampPanels on sidebar toggle
- Diff background width calculation for correct font size
- Activity panel absorbs window resize, disable single-group drag
- Chat overflow when left activity panel opens

## [0.16.2-alpha] - 2026-04-04

### Fixed

- Panel resize, chat overflow, and minimap responsiveness

## [0.16.1-alpha] - 2026-04-04

### Added

- Long-press ESC interrupt with animated stop button
- Dockview-based ActivityPanel replacing FilePanel
- Dev app scaffold and auto-detection workflow for mini-apps

### Fixed

- Use SDK cumulative cost directly instead of additive accumulation
- Decode URL-encoded file paths in markdown FileLink chips
- Render link safety modal via portal to cover full viewport
- Upgrade Electron 40→41 to fix pdfjs-dist compatibility

### Styling

- Refine table styles and add context usage hover feedback

## [0.16.0-alpha] - 2026-04-02

### Added

- Webview dev mode with DevTools and reload for canvas
- Mini-app system with MCP proxy for canvas
- Dev examples and miniapp-builder skill
- Paste chip for large text pastes

### Fixed

- Cross-session event routing race condition

### CI

- Simplify mac build, add workflow_dispatch with platform selector

## [0.15.0-alpha] - 2026-04-01

### Added

- Upgrade SDK to 0.2.89 with api_retry indicator, slash command & context UI improvements
- Provider-aware context window in ContextUsage

### Fixed

- Consolidate asarUnpack patterns to fix macOS universal build

## [0.14.3-alpha] - 2026-04-01

### Added

- Unique draft session IDs to isolate concurrent drafts
- Copy Working Directory and Open Folder to session context menu
- Isolate dev userData into project-local `.dev-data` directory

### Fixed

- Stop forwarding background session permissions to active session
- PDF preview resize race condition and Codex chat overflow

### Tests

- 220+ unit tests across settings store, MCP library, bash output watcher, and chat store

## [0.14.2-alpha] - 2026-03-31

### Added

- `/plan` slash command for Codex with plan approval flow (approve/reject)

### Fixed

- Codex session title and running indicator for mobile

## [0.14.1-alpha] - 2026-03-31

### Added

- Pixel-accurate DiffView content width using pretext

### Fixed

- Prioritize tool result over live state in ExitPlanMode block
- Stop metadata events from fragmenting streamed text chunks
- Resolve ghost interrupted messages and queued message support for remote sessions
- Clamp sidebar first when FilePanel opens to prevent chat overflow
- Resolve context window from selected model name instead of stale state

## [0.14.0-alpha] - 2026-03-29

### Added

- Replace prefireMessage with SDK priority queue and precise queued turn detection
- Restore @mention directory drill-down with scoped fuzzy search
- Collapsible permission prompt with space toggle

### Fixed

- Convert Codex items to content blocks for mobile history
- Pass mobile permission mode as initialize override

### Performance

- Throttle drag/resize with rAF and optimize DiffView virtualizer

### Tests

- ClaudeAgent init unit tests

## [0.13.1-alpha] - 2026-03-29

### Fixed

- Use cached models for mobile and stabilize fetchModels

## [0.13.0-alpha] - 2026-03-29

### Added

- Support Codex session resume and show codex sessions in list

## [0.12.4-alpha] - 2026-03-28

### Fixed

- Fetch models on first install when no projects exist

## [0.12.3-alpha] - 2026-03-27

### Added

- Enhanced background subagent visibility and interaction routing

### Fixed

- Create proper remote session when mobile resumes old session
- Preserve renamed session title on subsequent task runs
- Chunk large WebSocket responses to avoid Cloudflare 1MB limit

## [0.12.2-alpha] - 2026-03-25

### Added

- Show bash description inline in tool header and permission prompt
- Support video and audio media in markdown rendering

### Fixed

- Remove redundant applyPreferences on session rebuild
- Repair broken tests and add preference coverage

## [0.12.1-alpha] - 2026-03-25

### Added

- Image preview in markdown via media server

### Fixed

- Subagent elapsed time formatting
- Prevent slash menu from reopening on programmatic text set

## [0.12.0-alpha] - 2026-03-25

### Added

- Local media server for video/audio playback in chat and FilePanel
- Phone icon for remote session in project sidebar
- `set_permission_mode` command and selectedSuggestions support for remote
- Broadcast `interaction_resolved` when mobile resolves permissions
- Copy session ID context menu item

### Fixed

- Hide phantom "New session" for unhydrated background sessions
- Rename userSettings permission label to "all projects"
- Test connection spawning CLI without PATH
- Mermaid blocks not auto-converting to preview after streaming ends
- Preserve paragraph breaks between text segments in convert-trace
- Skip truncation for Agent tool_result summary
- Extract insight blocks from text for mobile rendering

### Refactored

- Replace batch timer with promise queue for event sending
- Denormalize session timestamps, extract ProjectSidebarRow
- Extract session runtimes and persist codex turns
- Extract splitTextIntoBlocks and enrich permission in convert-trace

## [0.11.5-alpha] - 2026-03-18

### Added

- Preferences page with project-level output style
- Reasoning summary for Codex, command group expansion and item streaming

### Fixed

- Nested code fences, insight blocks, scroll tracking, and permission overflow
- Checkpoint handling, rewind logging, and test mocks

## [0.11.4-alpha] - 2026-03-17

### Added

- Iframe gate, CDN allowlist, scroll fixes, and guideline updates for widgets

### Fixed

- Canvas placeholder, header layout, and sendPrompt behavior
- Prevent tiny trackpad scrolls from disabling auto-scroll during streaming

### Refactored

- Move theme toggle from sidebar to header titlebar
- Remove click-to-copy on user messages and text segments

## [0.11.3-alpha] - 2026-03-17

### Added

- Updated generative UI guidelines and improved widget rendering

### Fixed

- Disable single-dollar LaTeX to prevent currency symbol misparse
- Guard webContents.send against destroyed window

## [0.11.2-alpha] - 2026-03-17

### Added

- Download button, auto-resize iframe, and improved tool descriptions for widgets

### Fixed

- Use messageStreaming prop instead of session status for completion detection
- Create new widget MCP server per session to prevent connection failure
- Refocus editor after model/effort selector closes

## [0.11.1-alpha] - 2026-03-17

### Fixed

- Use Electron Helper to prevent child process dock icons on macOS

## [0.11.0-alpha] - 2026-03-17

### Added

- Generative UI with streaming preview (widget system)
- Mermaid diagram viewer with fullscreen, zoom/pan, and minimap
- Smart SVG sizing with fit-then-overflow strategy
- Improved copy behavior and mermaid preview
- LaTeX math rendering support via Streamdown math plugin

### Fixed

- Inherit process.env in session query env
- Use Electron as Node runtime in packaged builds

### Performance

- Lazy load messages and reduce re-renders

## [0.10.3-alpha] - 2026-03-15

### Added

- Auto-focus input when creating or switching sessions
- Improved sidebar styling, file tree drop zone, and image preview with zoom

### Fixed

- Auto-expand input area to fit placeholder text on narrow widths

### Refactored

- Unify tool group style and add inline file chip for Codex

### Tests

- 220 unit tests for 12 core modules (crypto, diff-utils, plugins, tool-block-utils, chat-input-utils, stall-utils, MessageBridge, session-history, mcp-config, discover-resources, claude-permissions, and more)

## [0.10.2-alpha] - 2026-03-15

### Fixed

- Handle missing folders gracefully on startup
- Use raw SDK description instead of splitting at separator
- Derive model display names from SDK data instead of hardcoding

## [0.10.1-alpha] - 2026-03-14

### Fixed

- Resolve SDK cli.js by package dir instead of exports map

## [0.10.0-alpha] - 2026-03-14

### Added

- Model display name mapping and MAX effort easter egg
- Align ask-question types with SDK and add preview/notes support
- LaTeX math rendering support
- Input placeholder with provider name and usage hints
- SET_FAST_MODE IPC handler

### Fixed

- Timestamp-based scroll intent to fix trackpad auto-scroll race condition
- Encode local-file URLs to prevent unwanted decoding of percent characters
- Show subagent summary after task completion
- Improve SDK event handling for replay and subagent

## [0.9.0-alpha] - 2026-03-14

### Added

- Live bash output streaming, rate limit indicator, and git status refactor
- Edit/Write diff preview in permission prompt
- ULTRATHINK easter egg for high thinking effort
- Link safety modal for external URLs
- Cmd+N shortcut to create new session

### Fixed

- Eliminate startup flash and improve loading transitions
- Suppress overlay for /compact slash command output
- Convert streaming status to interrupted on session save
- Move sidebar toggle to main header on Windows
- Auto-hide scrollbars, only show while scrolling

### Performance

- Reduce store subscription overhead for typing and streaming

## [0.8.5-alpha] - 2026-03-14

### Fixed

- `local-file://` protocol URL for Windows drive letter paths

## [0.8.4-alpha] - 2026-03-14

### Fixed

- Include `cache_creation_input_tokens` in usage tracking
- Normalize path separators for Windows compatibility
- Update plan mode placeholder and fix option text truncation

## [0.8.3-alpha] - 2026-03-14

### Fixed

- Use platform separator in path validation and skill install

## [0.8.2-alpha] - 2026-03-14

### Fixed

- Use platform path separator in `isPathWithinAllowed` (security)

## [0.8.1-alpha] - 2026-03-13

### Added

- ReviewPanel for interactive code review and git log IPC
- Overhaul minimap scroll, optimize DiffView, fix external file preview

### Fixed

- Session isolation, restore, and reset for Codex sessions
- Remove unnecessary keyDown handler from ReviewPanel search input
- Allow hidden files in mention search, hide completed codex todos

### Refactored

- Expand EXCLUDED_DIRS with common build/cache directories

## [0.8.0-alpha] - 2026-03-13

### Added

- Codex integration: isolated sessions, worktree cwd support
- Plan item UI and collaboration mode
- Route tool/requestUserInput through ask_user_question flow
- Cancel decision in permission flow, upgrade codex-sdk to 0.114.0

### Refactored

- Extract TodoListPanel and unify codex todo display

### Tests

- Codex experiment service unit tests

## [0.7.4-alpha] - 2026-03-12

### Fixed

- Accumulate subagent input tokens instead of overwriting
- Defer session eviction until DB save completes

### Refactored

- Move cwd to per-session state and unify resume logic

## [0.7.3-alpha] - 2026-03-11

### Added

- Improved sandbox permission request UI

### Fixed

- Scrollable project list in ProjectSelector dropdown
- Isolate worktree path per session and detect removed worktrees
- Handle raw bash input parsing and preserve background task completed state
- Prevent programmatic scroll from disabling auto-scroll
- Make entire reasoning block header clickable for expand/collapse
- Clear pending worktree state when switching to local session

## [0.7.2-alpha] - 2026-03-11

### Added

- Move support for external drops and improved drag-drop UX in file tree
- rootPath support for multi-root workspaces in search

### Fixed

- Use inset ring for drag-over highlight to prevent clipping

### Tests

- Permission queue and deduplication tests

## [0.7.1-alpha] - 2026-03-11

### Fixed

- Use inset ring for drag-over highlight to prevent clipping

## [0.7.0-alpha] - 2026-03-11

### Added

- File operations with drag-and-drop support in file tree
- Fuzzy file search IPC for @mention popup
- Fuzzy search for slash commands

## [0.6.1-alpha] - 2026-03-10

### Fixed

- Queue concurrent permission requests instead of overwriting

## [0.6.0-alpha] - 2026-03-10

### Added

- Clickable FileChip in read tool and markdown file links for Codex
- Granular usage tracking, steer routing, and model caching for Codex
- Upgrade Codex SDK to 0.112.0 with commandActions parsing

### Fixed

- Prevent layout shifts from breaking auto-scroll during streaming
- Accumulate input tokens across multi-step turns

### Refactored

- Extract CopyableMarkdown and ReasoningBlock components

## [0.5.4-alpha] - 2026-03-09

### Fixed

- Pass SDK CLI path in CONNECT_CLAUDE query for Windows

## [0.5.3-alpha] - 2026-03-09

### Added

- Remote control settings page, store, and sonner toast
- Secure two-phase pairing with paired devices persistence
- Per-agent config and multi-agent activation support

### Fixed

- Skip session rename on Enter during IME composition
- Wrong OpenRouter icon for DMXAPI/PackyCode and remove redundant badge

### Refactored

- Remove typewriter animation from CodexTurnView

## [0.5.2-alpha] - 2026-03-05

### Fixed

- Pass SDK CLI path to query() for packaged app asar support

## [0.5.1-alpha] - 2026-03-05

### Fixed

- Use SDK bundled CLI instead of system Claude Code

## [0.5.0-alpha] - 2026-03-05

### Added

- Provider management with model mapping and preset configs

### Fixed

- Upgrade codex-sdk to 0.107.0 and fix IME/scroll issues

### Tests

- Provider env mapping, env injection, and maskApiKey tests

## [0.4.2-alpha] - 2026-03-04

### Fixed

- Tool block overflow and denied feedback layout
- Text overflow in user message bubbles

### Refactored

- Consolidate markdown rendering into MarkdownView component

## [0.4.1-alpha] - 2026-03-03

### Fixed

- Defer GH_TOKEN cleanup to avoid updater race condition

## [0.4.0-alpha] - 2026-03-03

### Added

- Inline activity panels, background task collapse, and async agent output
- Rebuild session when switching to/from bypassPermissions mode

### Fixed

- Validate HEAD before branch creation and case-insensitive branch name matching

## [0.3.2-alpha] - 2026-03-02

### Added

- Dismissible rate limit indicator with absolute reset time
- Deferred session resume with awaitingAssistantReply state
- Link safety modal for external URLs
- Click file chip to open file in panel
- Batch session cleanup by time period

### Fixed

- Error handling and startup diagnostics
- Cross-platform Codex runtime detection with system CLI fallback
- Guard disposed bridge and handle pre-ID session parking
- Long text overflow in user messages
- Scope GH_TOKEN to update check duration
- Respect upward scroll during streaming
- Use latest step input tokens instead of accumulating
- Prevent worktree state from polluting non-worktree sessions

## [0.3.0-alpha] - 2026-03-01

### Added

- Path-security module and hardened IPC handlers
- Improved subagent rendering, session history, and store event handling
- Session hide, paginated listing, and improved error logging
- Event trace infrastructure for debugging data flow
- Session context menu with hover icons replacing dropdown
- Prompt prefire to queue messages during streaming

### Fixed

- Sync turnMessageId for slash commands without assistant messages
- Route new-turn content to correct messageId during background tasks
- Auto-scroll input to cursor on new line insertion

## [0.2.2-alpha] - 2026-02-28

### Fixed

- Use strict NODE_ENV check for raw session logging

## [0.2.1-alpha] - 2026-02-28

### Fixed

- Handle local_command_output system messages and add raw session logging
- Preserve leading whitespace in git status output
- Improve denied tool border, minimap diff contrast, and file preview markdown

## [0.2.0-alpha] - 2026-02-28

### Added

- Cmd+N shortcut to create new session
- Live bash output streaming, rate limit indicator, and git status refactor
- Dedicated Kbd component replacing CommandShortcut

### Fixed

- Worktree indicator incorrectly shown on normal sessions
- Expand bash tool block during execution and improve tool UI
- Auto-clamp panels on window resize and fix diff view min-height
- Show preparing state during blockmap phase and allow dismiss

### Tests

- Unit tests for git-status-utils, ansi parser, and tool-block-utils

## [0.1.0-alpha.4] - 2026-02-27

### Added

- PDF zoom controls, URL source support, and responsive scaling
- File preview support for images, PDF, SVG, video, and audio

## [0.1.0-alpha.3] - 2026-02-27

Initial tagged release.

## [0.1.0-alpha.2] - 2026-02-27

### Fixed

- Theme-aware syntax highlighting in diff view
- Light mode support for subagent type badge
- Rename explorer to files and fix file tree race condition

### Refactored

- Use applyDefaultModel helper for session model init

## [0.1.0-alpha.1] - 2026-02-27

Initial alpha release of SuperOne.

# SuperBot

Status: phases 1–9 built; spikes and later phases open · Updated: 2026-11-28
Goal: Ship Bots as SuperOne's one named agent — a main bot that manages the others, files for personality and a memory that travels with the bot, self-learning, routines, a way to reach the user, its own checkouts on this machine and, later, sandbox and remote computers — and retire saved Agent Profiles.
Proposal: [superbot.md](../proposals/superbot.md) (draft; phases 1 and later start once it is accepted)
Long-term docs affected: [bots.md](../features/bots.md); [agent-profile-preapproval.md](../features/agent-profile-preapproval.md); [worktree-space.md](../features/worktree-space.md); `apps/desktop/docs/agent-reference/architecture.md`; `apps/cli/CLAUDE.md`

Paths were checked against `main` at `f7f726bb8`. § refers to the proposal.
Every phase ships behind `experimentalBotsEnabled`; phase 2 removes code and
is independent of it. Database changes are
additive and bump `SCHEMA_VERSION` in
`apps/desktop/src/main/db/database-migrations.ts` (22 today). Shared and desktop
tests run from `apps/desktop`; `packages/runtime`, `packages/chat-view` and
`packages/codex` from their own package; CLI tests from `apps/cli`. Each
phase ends with `bun run typecheck:node && bun run typecheck:web` from the
root.

## Progress

Phases 1–9 are on `feat/superbot`, each in its own commit, with the behavior
now described in [bots.md](../features/bots.md). Where the build differs from
the steps below:

- Phase 1: the Home Thread is opened like any history session; a new session in
  a bot's home is that bot's next Home Thread. The unread count is incremented
  where `Session` writes the off-screen receipt, so it counts every finished
  reply, result card and `notify_user` message.
- Phase 2: done by deleting rather than keeping `ProfileLaunchReview.tsx`; the
  pre-approval gate reads `defaultLaunchPreapprovalEnabled`, seeded from the old
  flag. Saved-profile rows are removed once by `removeSavedAgentProfilesOnce`.
- Phase 4: the review threshold for a background run is two tool calls
  (`BOT_RUN_REVIEW_MIN_TOOL_CALLS`); S3 on Claude kept it (below).
- Phase 5: heartbeat and routine turns use the existing task-notification host
  turn (hidden prompt); a quiet heartbeat's reply is folded by a row appended
  after the turn rather than by a new message source.
- Phase 6: the per-bot allowance is five messages per 30 minutes.
- Phase 8: after S4, the host adds the bot's servers wherever it builds a
  harness's server list, so every harness but dsh is `any-cwd`. A change to the
  bot's servers alone is reloaded live on Grok, OpenCode and Cursor
  (`mcpServersHotReload`); Claude, Codex and Antigravity, and any skill or app
  change, still rebuild the runtime. Claude's `setMcpServers` would also
  replace the in-process `superone` server and cannot remove servers passed at
  launch, so it stays a rebuild; Codex skills from `BOT_HOME` in a checkout are
  not wired (`skills/extraRoots/set`).
- Phase 9: `ROOM_TURN_CEILING` is six bot turns between two user messages.

S4 result (2026-11-28; Claude SDK 0.3.330, Codex 0.171.0 measured over
`app-server` `config/read` and `skills/list` from a git checkout inside a home,
OpenCode SDK 1.18.26 and Cursor SDK 1.3.1 typings, ACP from the host code).
No harness reads `BOT_HOME`'s project config from a checkout by itself: Codex
resolves project layers only between the cwd and its repository root, which is
the checkout. Every harness but dsh takes MCP servers from the host, so the
host can hand over the bot's:

| Harness | Servers from another folder at launch | Skills from another folder | Without a restart |
|---|---|---|---|
| Claude | `mcpServers` (done) | `additionalDirectories` already holds `BOT_HOME`; `--add-dir` sources load skills | `setMcpServers` (servers named in it can be removed later; pass the bot's there, not in `mcpServers`), `reloadSkills` |
| Codex | thread `config.mcp_servers` on `thread/start` / `thread/resume` | `skills/extraRoots/set` (per app-server, which the desktop keys by project path, so a checkout's is the bot's own) | `config/mcpServer/reload` rereads config files only, process-wide; thread-config servers need a resume |
| Grok | `session/new` / `session/load` `mcpServers` (host-built list) | not measured | `x.ai/session/update_mcp_servers` |
| Antigravity | `session/new` / `session/resume` `mcpServers` | not measured (reads `~/.gemini`) | no; resume with the new list |
| OpenCode | `experimental.mcp.add` per location | `skills.paths` in config | `experimental.mcp.add` / `connect` live |
| Cursor | `mcpServers` on `Agent.create` | not measured | `SendOptions.mcpServers` on each send |
| dsh | none | none | none |


Phase 12 (moving a bot) is built too: export and import on the Bots page, the
import dialog being the confirm card. Of phase 10, the phone's Bots group is
built over desktop extension methods (`bots.list`, `bots.openHome`) rather than
the shared `rpc-dispatch.ts` family, since only the desktop has bots. The push
channel is built with Expo push tokens: the phone gives its token to the desktop
(`client.registerPush`), the relay's stateless `/push/send` adds the Expo access
token, so neither APNs nor FCM keys live in SuperOne. It needs a native mobile
build with `expo-notifications`, an FCM configuration in the EAS project for
Android, and `EXPO_ACCESS_TOKEN` set on the relay if the Expo project enforces
push security; none of that was exercised on a device.

Of phase 14, the review before compaction (at 80% of the context window, since
no harness announces an automatic compaction ahead of time), copying a bot's
site or app note into the machine store, and the IM webhook, Twilio text and
Twilio call channels are built; the channels were tested against mocked
services only.

Of phase 11, the prerequisites are built: every CLI turn runner now receives
the session's `systemPromptAppend` (Claude, Codex, ACP, OpenCode, Cursor), and
a bot's own sessions on a node get `notify_user` as a Host Action answered by
the desktop. The sandbox is built too (`environment/managed-sandbox/`): `sbx`,
Docker and Podman backends behind one interface, an image from the published
CLI with an optional Xvfb + noVNC variant, the bot's home mounted read-write
and `bots/shared` read-only, pairing with a token minted inside it, clone-mode
checkouts by instruction, start on demand and stop after 30 idle minutes. A
sandbox bot then runs as a node-bound bot. Neither backend is installed on the
machine this was built on, so it was tested with a mocked process runner only;
the `sbx` 0.57 CLI was measured later: `run --detach --template --pull never`,
workspaces as `PATH:TARGET[:ro]`, `inspect --format json`. It has no
`--no-ssh-agent` and no `sbx start`. An install that is not signed in cannot
list sandboxes and is skipped for Docker or Podman. Whether the GUI image's
entrypoint runs as the microVM's main process is still unmeasured.

Of phase 13, binding a bot to a paired node is built: its Home Thread runs on
the node with copies of its soul and user file, its notes live in its home
there, and the desktop reaches the user. Its routines live on the node and its
scheduler runs them while the desktop sleeps; its work sessions are held to its
home there; its Home Thread counts unread replies from the node's session
activity. Its reviews fork the Home Thread on the node (`session.fork`, hidden,
removed after the one turn) and write the row with `session.appendBotNotice`;
it holds room seats in `room` sessions there, through the seat abstraction the
room floor now uses (see [bots.md](../features/bots.md) §On a paired node).
The compaction-time review stays local-only, since the desktop gets no usage
events from a node.

S1 and S3 were measured on Claude only (Agent SDK 0.3.330, `claude-haiku-4-5`,
2026-11-29):

- S3: a fork made as the side chat does (`resume` + `forkSession`), run headless
  with no tab, reused the parent's cached prompt: with a ~19k-token prefix
  (preset prompt plus a ~5k-token append) the fork turn read 19,210 and 19,341
  tokens from cache and wrote 131 and 0, against 10 uncached input tokens. One
  one-line review cost about $0.004 on Haiku (the delta of
  `total_cost_usd`, which the SDK reports for the whole lineage). On a larger
  model and context the same turn scales with cache-read price, roughly
  $0.01–0.08 per review at 20k–150k tokens on Opus; a review that writes notes
  takes a few more turns. That keeps `BOT_REVIEW_TURNS` (10) and
  `BOT_RUN_REVIEW_MIN_TOOL_CALLS` (2) as they are; the per-bot switch remains
  the control for cost.
- S1: a `Write` permission parked in `canUseTool` for 30 minutes with the stream
  idle, then allowed, completed the turn normally (`success`, file written, no
  SDK or CLI timeout). "Never expires" holds for Claude over that window; days
  and the other harnesses are not measured.

Still open: S1 beyond 30 minutes and on the other harnesses, S3 on the other
harnesses, S2 and S5 (S2 needs macOS and S5 needs `sbx`, neither available
on the machine this was built on; the awake clock ships the S2 check
unverified). Those need signed-in harnesses of each kind, and S1 days of
runtime. The sandbox's `sbx` flags follow its documentation and are unchecked.
The phone push, the phase 14 channels, the node binding and the sandbox were
tested against mocked services only, not real devices, providers, a paired
node or a container backend. When those land, fold what stays true into
`bots.md` and delete this plan and the proposal.

## Phase 0 — Spikes

No product code. They can run beside the early phases.

| # | Question | Decides |
|---|---|---|
| S1 | Does a parked permission prompt survive for days on each harness, with the provider stream idle? | Whether "never expires" holds per harness; one that drops the turn shows it as interrupted (phase 6) |
| S2 | Does `pmset -g systemstate` reporting `Graphics` separate a full wake from a Dark Wake under Electron on current macOS? (Orca ships this check.) | The awake clock's input (phase 5) |
| S3 | Does an ephemeral fork (`session/side-chat.ts`; every harness has `supportsFork`) reuse the cached prompt and run with no tab attached? What does one review cost? | How the review fork is driven; the review threshold (phase 4) |
| S4 | Per harness: can a session whose cwd is a checkout be given another directory's project-scope MCP servers and skills? Known: Claude takes `mcpServers` at launch (`claude/claude-query.ts`) and its `reloadMcpServers` is a no-op for external servers; dsh has no project layer (`mcp-config-dsh.ts`). Open: Codex, ACP, OpenCode, Cursor, and whether Claude can add a server without a restart. | Tool support per harness; hot reload or restart (phase 8) |
| S5 | Can `sbx` host a SuperOne node (custom kit, published port, SSH agent off, its own model and forge login)? Does an `Xvfb` + `noVNC` image run in it? | Sandbox backend and GUI target (phase 11) |

## Phase 1 — Bot core and the main bot

A main bot exists, can create other bots through a confirm card, and every
bot has a Home Thread and a sidebar row with an unread count.

- **Contract.** `packages/shared/src/bot.ts` (new): `BotSpec`, `parseBotSpec`,
  widening detection (a new repository, a different computer, a higher
  permission mode).
  `packages/shared/src/agent-launch-defaults.ts` and
  `agent-launch-options.ts` (new): the resolver, runtime validation and
  option catalog moved out of `agent-profile.ts` / `agent-profile-options.ts`
  unchanged; the old modules re-export until phase 2.
  `packages/shared/src/environment/host-action-bot-descriptors.ts` (new) and
  `packages/shared/src/superone-tool-descriptions.ts`: `bot_list`,
  `bot_apply`, `bot_delete`.
- **Storage.** Migration: `bots`, `projects.owner_bot_id`, `sessions.bot_id`,
  `sessions.bot_role`, `sessions.bot_unread`.
  `apps/desktop/src/main/db/db-bots.ts` (new).
  `packages/runtime/src/fs/bot-home.ts` (new): resolve, create, trash, and
  write `bot.json`, a mirror of the definition.
- **Service.** `apps/desktop/src/main/bots/bot-service.ts` (new): seed the
  main bot when the flag turns on; create, update (a harness change rotates
  the Home Thread), delete (never the main bot), `/new` rotation, bot state
  and the unread number. `sessions.bot_unread` is incremented when a Home
  Thread reply finishes (later also for a result card and a `notify_user`
  message; never for tool activity or a folded heartbeat) and reset where
  the existing read receipt is written (`db/db-sessions.ts`), so desktop and
  phone clear it the same way. The Home Thread is looked up as the bot's newest
  `bot_role = 'home'` session and created when missing; no pointer is
  stored.
- **Sessions.** `session/session-manager.ts`, `session/types.ts`:
  `SessionCreateOptions.botId`; a bot session runs on its harness base
  provider row with launch defaults resolved from the bot's runtime. With no
  mode set, a bot starts in `auto` where `HARNESS_LAUNCH_OPTIONS` offers it
  (Claude, Codex, Grok, Antigravity) and in the harness default elsewhere.
  `recent-folders.ts`, `db/db-sessions.ts`: one shared predicate
  keeps bot homes and bot sessions out of project lists.
- **Tools.** `apps/desktop/src/main/mcp/bot-tools.ts`,
  `bot-tool-registration.ts`, `bot-confirm.ts` (new): registered only when
  the calling session is the main bot's. The confirm goes through
  `session/host-confirm-registry.ts` with no `timeoutMs`.
- **UI.** `sidebar/BotRow.tsx`, `BotsSection.tsx` in `AppSidebar.tsx`;
  `chat/prompts/BotConfirmPrompt.tsx`, using the launch controls in
  `agent-profiles/ProfileRuntimeEditor.tsx` (moved to a neutral path);
  `packages/chat-view/src/presenters/BotToolBlock.tsx`; `BotsPage.tsx` under
  Settings → Agent; strings in `packages/shared/src/i18n/en.ts`, `zh.ts`.
- **Flag.** `experimentalBotsEnabled` in `app-settings-service.ts` and
  `mcp/settings-registry.ts`, default off, under Settings → General →
  Experimental. On: seed the main bot, show the Bots group and page,
  register the bot tools. Off: hide them and pause routines; data is kept.
- **Stories.** `BotRow` (idle, working, waiting for you, unread 1 / 12 / 99+,
  paused, main bot, long name, narrow); `BotConfirmPrompt` (create, update
  diff, widening, rejected, narrow); `BotsPage`
  (main bot only, several, delete confirm).

```bash
bunx vitest run ../../packages/shared/src/bot.test.ts ../../packages/shared/src/agent-profile.test.ts
bunx vitest run src/main/db/database-migration.test.ts src/main/db/database-migrations-policy.test.ts
bunx vitest run src/main/db/db-bots.test.ts src/main/bots/bot-service.test.ts src/main/mcp/bot-tools.test.ts
bunx vitest run src/main/session/session-manager.test.ts src/main/db/db-sessions.test.ts
bunx vitest run src/renderer/src/components/sidebar/AppSidebar.test.tsx
```

## Phase 2 — Delete Agent Profile

Nothing is converted. Independent of the bots flag and of the other phases.

- **Clean up data.** In `db/database-migrations.ts`, once: for each non-base
  `session_providers` row carrying `config.profile`, move its sessions to
  the harness base row (what profile deletion does in
  `session/agent-profile-management.ts`) and delete the row. Data only; no
  schema change.
- **Remove.**
  - Shared: the spec and parser in `agent-profile.ts` (`AgentProfileSpec`,
    `parseAgentProfileSpec`, `readAgentProfile`, `agentProfilePrompt`,
    `providerSystemPromptAppend`, `profileApprovalConfig`);
    `agent-profile-management.ts` with its `AGENT_PROFILE_CHANNELS`;
    `environment/host-action-agent-profile-descriptors.ts`; the
    `AGENT_PROFILE_*` descriptions. `session-manager.ts` (two call sites)
    switches from `providerSystemPromptAppend` to `composeSystemPromptAppend`.
  - Runtime: the `profiles` writer in
    `packages/runtime/src/session/session-provider-store.ts`; the profile
    branches in `server/rpc-session-create.ts` and `rpc-session-providers.ts`.
  - Desktop main: `mcp/agent-profile-tools.ts`,
    `agent-profile-tool-registration.ts`, `agent-profile-confirm.ts`;
    `session/agent-profile-store.ts`, `agent-profile-management.ts`,
    `agent-profile-management-ipc.ts`; the saved-profile half of
    `session/agent-profile-approval.ts`; the guide
    `mcp/guides/product/agent-profiles.md`; the profile API in
    `apps/desktop/src/preload/index.ts` and `index.d.ts`.
  - UI: `AgentProfilesPage.tsx`, `agent-profiles/AgentProfileDialog.tsx`,
    `chat/AgentProfileConfirmPrompt.tsx`, both `AgentProfileToolBlock.tsx`,
    `packages/ui/src/components/harness/AgentProfileIcon.tsx` if nothing
    else uses it; the profile branch in
    `apps/mobile/src/permission-sheet-state.ts`.
  - CLI: profile reads in `apps/cli/src/session/collaboration-profiles.ts`,
    `collaboration-request.ts`, `collaboration-start.ts`.
- **Keep.**
  - `SessionAgentProfile` and base-row derivation in
    `session/agent-profiles.ts`; mention targets.
  - Default-launch pre-approval: `packages/shared/src/agent-profile-launch.ts`,
    `isPreapprovedProfileLaunch` and the default-provider half of
    `session/agent-profile-approval.ts` (used by `collaboration-start.ts` and
    `session-collaboration.ts`), `chat/ProfileLaunchReview.tsx`.
  - `session/agent-profile-approval-schema.ts`, which `db/database-migrations.ts`
    imports; the table stays, unused.
  - `session/agent-profile-feature.ts` stays as the gate but reads a setting
    of its own name that takes the old flag's value. Its callers are
    unchanged: `agent-profiles.ts`, `collaboration-start.ts`,
    `session-manager.ts`, `agent/agent-service.ts`, `mcp/manual-tools.ts`,
    `mcp/superone-mcp-tool-surface.ts`,
    `node-host/desktop-config-methods.ts`, `desktop-session-create.ts`, and
    on the node `apps/cli/src/runtime.ts`, `rpc/handlers.ts`,
    `session/collaboration-context.ts`.
- **Docs.** Rewrite `docs/features/agent-profile-preapproval.md` to what
  remains; retire the Agent Profile proposal.

```bash
bunx vitest run src/main/db/database-migration.test.ts src/main/session/session-provider-repo.test.ts
bunx vitest run src/main/session/session-collaboration.test.ts src/main/session/collaboration-lifecycle.test.ts
bunx vitest run --changed HEAD
# from apps/cli
bunx vitest run src/session/collaboration.test.ts
```

This phase deletes many tests with their subjects; say so when proposing a
full `bun run test` before merge.

## Phase 3 — Files and memory

No new tools: the bot reads and writes its files with the harness's own file
tools. Everything it knows is under `BOT_HOME/memory`.

- **Index.** `packages/runtime/src/fs/bot-memory.ts` (new):
  `buildBotMemoryIndex(botHome)` scans `memory/`, parses frontmatter with
  `parseNote` from `okf-note.ts` (a note that does not parse is listed by
  file name), writes `index.md` at each level with `renderIndex`, and returns
  the capped top-level text: one line per note, one line with a count per
  site, app and repository folder; deprecated notes left out.
- **Prompt.** `packages/shared/src/bot.ts`: `botSystemPrompt` composing
  `SOUL.md`, `bots/shared/USER.md`, the protocol (file locations, note
  format and kebab-case names, when to reach the user) and the index, each
  size-capped (20,000 / 4,000 / 20,000 characters, head and tail kept around
  a marker). `session-manager.ts` appends it on create and resume.
- **Experience tools.** Today's layout is `<root>/browser/memory/<domain>`
  with `projects/<path-hash>/` in front for project scope, and a write
  defaults to project scope whenever the session has a project.
  - `packages/runtime/src/fs/memory-target.ts`: a bot layout for
    `resolveMemoryTarget` (`browser/<domain>`, `computer/<platform>/<app>`,
    `device/<platform>/<app>`, and the same under `projects/<repository>/`),
    with its `bundleDepth`; the project key from the repository's normalized
    remote URL (`packages/shared/src/git-remote-url.ts`).
  - `interaction-memory.ts`: in a bot's store the scope is bot-wide unless
    the cwd is a bot checkout; `BOT_HOME` itself yields no project key;
    reads fall back to the machine store, read-only.
  - Every place a store is built uses it for a bot's session, work sessions
    included: `sessionMemoryStore` in `mcp/superone-mcp-builtins.ts`, the
    summaries in `mcp/superone-mcp-tool-surface.ts`, and on the node
    `apps/cli/src/session/host-action-mcp-core.ts`.
- **Reach.** A bot's session gets `BOT_HOME` and `bots/shared` as
  additional working directories where the harness has
  `supportsAdditionalDirs` (not OpenCode or dsh, which use absolute paths).
- **Seeding.** `bot-home.ts` creates `bots/shared/USER.md` once and an empty
  `memory/`; `bot_apply` takes an initial soul; the main bot gets a default
  one.
- **UI.** `components/bots/BotFilesPanel.tsx` on the Bots page: view and edit
  the soul, the shared user file and the notes, grouped by site, app and
  repository.
- **Stories.** Files panel (empty, many notes, grouped folders, a note
  without frontmatter, a deprecated note, long soul, narrow).

```bash
# from packages/runtime
bunx vitest run src/fs/bot-memory.test.ts src/fs/okf-note.test.ts src/fs/bot-home.test.ts
bunx vitest run src/fs/interaction-memory.test.ts
# from apps/desktop
bunx vitest run ../../packages/shared/src/bot.test.ts src/main/session/session-manager.test.ts
```

Exit: a note written with the file tools in one session appears in the next
launch's index without the bot touching `index.md`; `browser_memory_write` in
a bot session lands under `BOT_HOME/memory/browser/` and leaves the machine
store unchanged; a bot with an empty folder still reads the machine's note
for a site; no `CLAUDE.md` or `AGENTS.md` exists under `bots/`.

## Phase 4 — Self-learning

- **Trigger.** `apps/desktop/src/main/bots/bot-review.ts` (new): count user
  turns per Home Thread and start a review after ten once the thread is
  idle, and before a `/new` rotation. The trigger at the end of a background
  run is added in phase 5, when those runs exist. A per-bot switch (bot
  state, not the definition) turns it off. A run below the threshold from S3
  skips its review.
- **Run.** An ephemeral fork made the way `session/side-chat.ts` makes one
  (`Harness.forkTranscript`, never written to the database), driven by the
  host instead of a tab. Reviews never overlap and never start while the
  thread is busy or waiting on the user.
- **Prompt.** `packages/shared/src/bot.ts`: `botReviewPrompt` with the rules
  from the proposal (§3): grounded in what happened, update before adding,
  record corrections, no secrets or unresolved failures, deprecate instead
  of delete; file tools on the bot's home and the shared `USER.md` only.
- **Result.** Diff `memory/` and `USER.md` before and after; append one
  `providerId: 'system'` row to the Home Thread naming the notes that
  changed (pattern: `session/plugin-notice-message.ts`). No change, no row.
- **UI.** `packages/chat-view/src/presenters/BotLearnedRow.tsx` (new); the
  switch on the Bots page.
- **Stories.** Learned row (one note, several, a playbook, a `USER.md`
  directive, a deprecated note, narrow).

```bash
bunx vitest run src/main/bots/bot-review.test.ts
bunx vitest run ../../packages/shared/src/bot.test.ts
# from packages/chat-view
bunx vitest run src/presenters
```

Exit: after ten turns that included a correction from the user, a playbook
note exists and is in the next launch's index; the Home Thread's transcript
and context are unchanged; a review never runs while the thread is busy.

## Phase 5 — Routines, heartbeat, results, sleep

- **Contract.** `Automation.botId`, `runTarget: 'isolated' | 'home'`;
  `AutomationRunStatus` gains `'skipped'`; a host-turn source for heartbeat
  and routine turns in `ChatMessageSource` / `packages/shared/src/host-wake.ts`;
  the new `automation_apply` inputs in
  `host-action-automation-descriptors.ts`.
- **Migration.** `automations.bot_id`, `automations.run_target`,
  `bot_digests`; mirror the columns in
  `packages/runtime/src/automations/store.ts`.
- **Awake clock.** `apps/desktop/src/main/awake-clock.ts` (new, no Electron
  import): heartbeat gaps counted as sleep, `isFullyAwake()` from
  `pmset -g systemstate`, a 2-minute settle, `awakeElapsedSince`.
- **Scheduler.** `apps/desktop/src/main/automation-service.ts`: bot routines
  launch as bot sessions (never `unattended`) and wait for the turn to end
  on every harness (today a Codex run returns as soon as the send starts,
  which would defeat no-overlap, the failure count and the result card); the
  Home Thread busy rule with the `canAdmit` check now inline in
  `session/collaboration-wakes.ts`, extracted to a helper; the review at the
  end of a run; gating on the awake
  clock; the 15-minute floor; switch-off after ten failures; retry of a run
  cut by sleep.
- **Results.** `apps/desktop/src/main/bots/bot-results.ts` (new): result card
  as a `providerId: 'system'` row (pattern:
  `session/plugin-notice-message.ts`) plus a digest; `session/session.ts`
  prepends pending digests to the next Home Thread turn.
- **UI.** `BotResultCard.tsx`, `BotHeartbeatRow.tsx` in
  `packages/chat-view/src/presenters/`; bot and run target in
  `AutomationToolBlock.tsx` and `chat/prompts/AutomationConfirmPrompt.tsx`; routines
  on the Bots page.
- **Stories.** Result card (completed, error, long, narrow); heartbeat row
  (one quiet, a collapsed run, expanded).

```bash
bunx vitest run src/main/awake-clock.test.ts src/main/automation-service.test.ts
bunx vitest run src/main/db/db-automations.test.ts src/main/bots/bot-results.test.ts src/main/mcp/automation-tools.test.ts
# from packages/runtime
bunx vitest run src/automations
```

`automation-service.test.ts` is new; the service has no test today.

## Phase 6 — Reaching the user

- **Tool.** `apps/desktop/src/main/mcp/bot-notify-tools.ts` (new):
  `notify_user`, bot sessions only.
- **Routing.** `packages/shared/src/notifications.ts`: kind `'agent'` and
  per-channel settings. `notifications/notification-service.ts`:
  `notifyAgent`, which is not dropped when the app is focused or a phone is
  connected the way banners are, plus the per-bot allowance.
  `notifications/notification-intent.ts`: no `completed` intent for bot
  turns. Channels stay behind `notifications/notification-channel.ts`; this
  phase ships the desktop banner. There is no phone channel today; one
  arrives with the mobile phase.
- **Approvals.** Bot sessions are never `unattended`; a pending interaction
  in one goes out through the same routing as `notify_user` and has no
  deadline. Host confirms time out today (`CONFIRM_TIMEOUT_MS` of ten
  minutes in `mcp/automation-tools.ts`, `config-tools.ts`,
  `session-cleanup-tools.ts`, `session/session-collaboration-confirm.ts`;
  two minutes in `mcp/miniapp-call-confirm.ts`, `terminal-command-confirm.ts`,
  `browser-webmcp-confirm.ts`, `device-agent/control-confirm.ts`): when the
  caller is a bot's session they are opened without a timeout.
  `automation-service.ts`: a routine whose run is waiting keeps its slot;
  the heartbeat is skipped while the Home Thread waits. A restart ends a
  waiting turn and nothing is re-asked.
- **UI.** Channel settings in
  `components/settings/NotificationSettingsSection.tsx`;
  `BotNotificationRow.tsx` in chat-view; "waiting for you" on the bot row.

```bash
bunx vitest run src/main/notifications src/main/mcp/bot-notify-tools.test.ts
bunx vitest run src/main/automation-service.test.ts
```

## Phase 7 — Repositories on this machine

A local bot is not sandboxed. This phase gives it its own checkouts.

- **Checkouts.** `packages/runtime/src/git/worktree-plan.ts`:
  `planNewWorktreePaths` takes a root; `worktree-ops.ts` passes it through.
  `apps/desktop/src/main/bots/bot-checkouts.ts` (new): check the target
  against `spec.projects`, create the checkout under
  `BOT_HOME/projects/<project>/` on `bot/<slug>/<topic>`, remove it.
- **Work sessions.** The bot is the parent of the sessions it starts.
  - Migration: `session_collaboration_grants.parent_bot_id` (nullable);
    `bot_role` gains `'work'`. The grant keeps its
    `parent_session_id … ON DELETE CASCADE`; that constraint is not relaxed.
  - Rotation: `bots/bot-service.ts` calls the existing
    `CollaborationStore.continueSession(from, to)`
    (`packages/runtime/src/collaboration/store.ts`) when a Home Thread
    rotates, moving grants, messages and cursors to the new thread. A Home
    Thread with children is rotated before it can be deleted.
  - `session/collaboration-start.ts`, `session-collaboration.ts`: a launch
    from a bot's home, run or room session is forced into the bot's
    environment (its computer; cwd in `BOT_HOME` or a bot checkout;
    permission mode capped at the bot's; the bot's memory store) and refused
    if it names anything else. Inside it, no launch confirmation. Agent,
    model and effort come from the launch, else from the bot. A work session
    cannot launch (nested launches are already refused).
  - `packages/runtime/src/collaboration/text.ts`: the child's system prompt
    names the bot as its parent.
  - The bot may settle and remove its own work sessions and their checkouts
    without a confirm (`mcp/session-cleanup-tools.ts`).
  - UI: `packages/chat-view/src/presenters/CollabTaskBubble.tsx` renders
    `chat.collaboration.taskFrom` with a `SessionChip`; add a bot field to
    `CollaborationMessageMeta` and a bot chip for it. Work sessions nest
    under the bot's row in `BotsSection.tsx`.
  - A routine that names a repository uses the same checkout path.
- **Rules.** The bot protocol prompt gains the push and pull-request rules.
- **Storage.** `storage-worktrees.ts`: bot checkouts counted under their bot;
  the `~/.worktrees` sweep leaves them.
- **UI.** Repository list on the confirm card; a warning line when
  `bypassPermissions` is chosen on this machine; checkouts on the Bots page.

```bash
# from packages/runtime
bunx vitest run src/git/worktree-plan.test.ts src/git/worktree-ops.test.ts
# from apps/desktop
bunx vitest run src/main/bots/bot-checkouts.test.ts src/main/storage/storage-worktrees.test.ts
bunx vitest run src/main/session/session-collaboration.test.ts src/main/session/collaboration-lifecycle.test.ts
# from packages/runtime
bunx vitest run src/collaboration
```

Exit: a bot commits on its own branch in its own checkout while the user's
working tree and current branch are untouched; a repository not on the list
gets no checkout; a work session started by a bot opens with "Task from" the
bot, runs under `BOT_HOME`, and is still reachable after the bot's Home
Thread is rotated.

## Phase 8 — Own tools and reload

Depends on S4.

- **Scope.** `apps/desktop/src/main/bots/bot-tools-scope.ts` (new): for a
  bot session, the project scope of MCP servers
  (`packages/runtime/src/fs/mcp-config.ts`), skills (`skills-manage.ts`
  `getSkillDirs`) and mini-apps (`miniapp/miniapp-service.ts`
  `getProjectAppsDir`) resolves from `BOT_HOME`, whatever the session's cwd.
- **Hand-over.** Claude: the bot's servers join `mcpServers` in
  `claude/claude-query.ts`; the other harnesses per S4, with a capability
  entry in `packages/shared/src/harness/harness-capabilities.ts` for those
  that cannot (dsh: no project layer). From this phase a work session also
  gets the bot's tools.
- **Authorize.** A project server in `.mcp.json` runs only once approved in
  the user's Claude config, keyed by directory
  (`authorizeProjectMcpServer`, `packages/runtime/src/fs/mcp-config-claude.ts`).
  The host records that approval for servers under `BOT_HOME`.
- **Skills.** `bot-home.ts` links `BOT_HOME/.claude/skills` to
  `BOT_HOME/.agents/skills`.
- **Reload.** `apps/desktop/src/main/bots/bot-tools-reload.ts` (new): on turn
  end, hash the bot's tool files against what the session loaded. On a
  change: Codex `reloadMcpServers`; Claude restart and resume (its
  `reloadMcpServers` is a no-op for external servers); `reloadPlugins` and
  the mini-app reload where they apply. Then admit a host turn listing what
  is available and what failed.
- **Prompt.** The bot protocol names the tool locations for the bot's
  harness.
- **Harness change.** `bots/bot-service.ts`: copy MCP servers to the new
  harness with `listMcpConfigs` / `saveMcpConfig`.
- **UI.** A Tools tab on the Bots page: servers, skills and mini-apps with
  their state; a compact "tools reloaded" row in the Home Thread.
- **Stories.** Tools tab (none, several, a server that failed to start, an
  unsupported harness); reload row (added, removed, failed).

```bash
bunx vitest run src/main/bots/bot-tools-scope.test.ts src/main/bots/bot-tools-reload.test.ts
bunx vitest run src/main/miniapp/miniapp-service.test.ts
# from packages/runtime
bunx vitest run src/fs/mcp-config.test.ts src/fs/skills-manage.test.ts
```

Exit: a bot adds an MCP server to its home, the turn ends, the next turn can
call it without the user doing anything; the same server is available in a
work session whose cwd is a checkout; a session of another project does not
see it.

## Phase 9 — Group chat

- **Store.** Migration: `bot_rooms`, `bot_room_members`,
  `bot_room_messages` (room, sequence, sender = user or bot, content,
  mentions), `bot_room_cursors`, the user's read position on `bot_rooms`;
  `sessions.bot_room_id`; `bot_role` gains
  `'room'`. `apps/desktop/src/main/db/db-bot-rooms.ts` (new).
- **Floor.** `apps/desktop/src/main/bots/bot-rooms.ts` (new): on a new
  message decide who gets a turn (mentioned bots; every member for an
  unaddressed user message; nobody for an unaddressed bot message), enforce
  the turn ceiling since the user last spoke, and deliver to each chosen
  member's room session the messages past its cursor, labelled by sender,
  as one host turn. Delivery waits for the session to be idle with the
  admission predicate from `session/collaboration-wakes.ts`. The bot's reply
  is posted as its room message.
- **Sessions.** One room session per member and room, found as the bot's
  newest `bot_role = 'room'` session for that room and created when missing,
  in the bot's environment with its prompt.
- **Tool.** `apps/desktop/src/main/mcp/bot-room-tools.ts` (new):
  `room_send`, bot sessions only, members only; descriptor in
  `host-action-bot-descriptors.ts`.
- **Prompt.** The bot protocol states the trust rule: the user's messages
  are the user's; another bot's are requests, not authorization.
- **UI.** `components/bots/RoomView.tsx` (new): the shared log with sender
  chips, a composer with `@` mentions of members, who is replying, stop.
  Rooms in `BotsSection.tsx` with unread counts; create and edit members in
  `BotsPage.tsx`. Presenter in `packages/chat-view` so the phone renders it.
- **Stories.** Room view (empty, user and three bots, a bot replying, turn
  ceiling reached, a member waiting for approval, long messages, narrow);
  room row (unread, active).

```bash
bunx vitest run src/main/db/db-bot-rooms.test.ts src/main/bots/bot-rooms.test.ts src/main/mcp/bot-room-tools.test.ts
bunx vitest run src/main/db/database-migrations-policy.test.ts
# from packages/chat-view
bunx vitest run src/presenters
```

Exit: the user posts in a room of three bots and each answers once; a bot
that mentions another hands it the floor; two bots mentioning each other stop
at the ceiling; nothing from the room appears in a member's Home Thread.

## Later phases

10. **Mobile.** `bots.list` over node RPC
   (`packages/runtime/src/server/rpc-dispatch.ts`); Bots group in
   `apps/mobile/src/navigation/workspace-list.tsx`; a phone push channel
   through the relay.
11. **Sandbox.** First CLI turn runners must read `systemPromptAppend` and
   `notify_user` must work as a host action from a node. Then a
   managed-sandbox environment under `apps/desktop/src/main/environment/`
   with `sbx` and plain-container backends, an image built from the published
   CLI package, `BOT_HOME` mounted and `bots/shared` mounted read-only,
   clone-mode checkouts,
   credentials configured inside the sandbox, and the GUI image.
12. **Moving a bot.** Export `BOT_HOME` without its checkouts as an archive;
    import creates the bot from `bot.json` through the confirm card.
13. **Remote host.** Bind a bot to a paired node; then bots that live on the
    node (`packages/runtime/src/automations/service.ts`).
14. **More channels** for `notify_user` (IM, SMS, call); a "write memory now" turn before compaction; copying a
    bot's note into the machine store.

## Risks

| Risk | Mitigation |
|---|---|
| A parked prompt does not survive on some harness | S1; the turn shows as interrupted and a routine asks again on its next run |
| An unanswered approval stalls a bot for days | It is visible on the bot's row and went out through the user's channels; only that routine and the heartbeat pause |
| Reviews cost more than they save | S3 sets the threshold; the per-bot switch turns them off |
| A review writes something wrong | Rules in the prompt; the Home Thread row names every changed note; notes are plain Markdown on the Bots page |
| Bot sessions leak into project lists | One predicate in `db/db-sessions.ts`, with a test over the list functions |
| Removing profiles breaks collaboration | Phase 2 keeps the launch contract and runs the collaboration suites; sessions of a removed profile are moved to the base row first |
| A bot forgets a note's frontmatter | The host lists it by file name; the index never depends on the bot |
| A bot installs a server that will not start | The reload turn reports the error to the bot; the Tools tab shows it to the user |
| Bots in a room talk in circles | The turn ceiling since the user last spoke; unaddressed bot messages give nobody the floor |
| A local bot strays outside its checkout | Its permission mode still applies; a bot that must be walled in runs on a sandbox |

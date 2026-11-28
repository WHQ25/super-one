# SuperBot

Status: planned · Updated: 2026-11-28
Goal: Ship Bots as SuperOne's one named agent — a main bot that manages the others, files for personality and a memory that travels with the bot, self-learning, routines, a way to reach the user, its own checkouts on this machine and, later, sandbox and remote computers — and retire saved Agent Profiles.
Proposal: [superbot.md](../proposals/superbot.md) (draft; phases 1 and later start once it is accepted)
Long-term docs affected: new `docs/features/bots.md`; [agent-profile-preapproval.md](../features/agent-profile-preapproval.md); [worktree-space.md](../features/worktree-space.md); `apps/desktop/docs/agent-reference/architecture.md`; `apps/cli/CLAUDE.md`

Paths were checked against `main` at `f7f726bb8`. § refers to the proposal.
Every phase ships behind `experimentalBotsEnabled`. Database changes are
additive and bump `SCHEMA_VERSION` in
`apps/desktop/src/main/database-migrations.ts` (22 today). Shared and desktop
tests run from `apps/desktop`; `packages/runtime`, `packages/chat-view` and
`packages/codex` from their own package; CLI tests from `apps/cli`. Each
phase ends with `bun run typecheck:node && bun run typecheck:web` from the
root.

## Phase 0 — Spikes

No product code. They can run beside the early phases.

| # | Question | Decides |
|---|---|---|
| S1 | Does a parked permission prompt survive for days on each harness, with the provider stream idle? | Whether "never expires" holds per harness, or a harness must re-ask after a reconnect (phase 6) |
| S2 | Does `pmset -g systemstate` reporting `Graphics` separate a full wake from a Dark Wake under Electron on current macOS? (Orca ships this check.) | The awake clock's input (phase 5) |
| S3 | Can a review run in a transcript fork on each harness with `forkTranscript`, reuse the cached prompt, and leave the parent untouched? What does one review cost? | Fork or hidden turn per harness; the review threshold (phase 4) |
| S4 | Per harness: can a session whose cwd is a checkout be given another directory's project-scope MCP servers and skills? Does `reloadMcpServers` / `reloadPlugins` pick up a changed file, or is a restart needed? (Claude takes `mcpServers` at launch in `agent/claude-query.ts`.) | Tool support per harness; hot reload or restart (phase 8) |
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
  `superone-tool-descriptions.ts`: `bot_list`, `bot_apply`, `bot_delete`.
- **Storage.** Migration: `bots`, `projects.owner_bot_id`, `sessions.bot_id`,
  `sessions.bot_role`.
  `apps/desktop/src/main/db-bots.ts` (new).
  `packages/runtime/src/fs/bot-home.ts` (new): resolve, create, trash, and
  write `bot.json`, a mirror of the definition.
- **Service.** `apps/desktop/src/main/bots/bot-service.ts` (new): seed the
  main bot when the flag turns on; create, update (a harness change rotates
  the Home Thread), delete (never the main bot), `/new` rotation, bot state
  and unread count for the sidebar from the existing read receipts
  (`db-sessions.ts`). The Home Thread is looked up as the bot's newest
  `bot_role = 'home'` session and created when missing; no pointer is
  stored.
- **Sessions.** `session/session-manager.ts`, `session/types.ts`:
  `SessionCreateOptions.botId`; a bot session runs on its harness base
  provider row with launch defaults resolved from the bot's runtime. With no
  mode set, a bot starts in `auto` where `HARNESS_LAUNCH_OPTIONS` offers it.
  `recent-folders.ts`, `db-sessions.ts`: one shared predicate
  keeps bot homes and bot sessions out of project lists.
- **Tools.** `apps/desktop/src/main/mcp/bot-tools.ts`,
  `bot-tool-registration.ts`, `bot-confirm.ts` (new): registered only when
  the calling session is the main bot's.
- **UI.** `sidebar/BotRow.tsx`, `BotsSection.tsx` in `AppSidebar.tsx`;
  `chat/BotConfirmPrompt.tsx` (lift the launch controls from
  `AgentProfileConfirmPrompt.tsx` into a shared editor);
  `packages/chat-view/src/presenters/BotToolBlock.tsx`; `BotsPage.tsx` under
  Settings → Agent; strings in `packages/shared/src/i18n/en.ts`, `zh.ts`.
- **Stories.** `BotRow` (idle, working, waiting for you, unread counts,
  paused, main bot, long name, narrow); `BotConfirmPrompt` (create, update
  diff, widening, rejected, narrow); `BotsPage`
  (main bot only, several, delete confirm).

```bash
bunx vitest run ../../packages/shared/src/bot.test.ts ../../packages/shared/src/agent-profile.test.ts
bunx vitest run src/main/database-migration.test.ts src/main/database-migrations-policy.test.ts
bunx vitest run src/main/db-bots.test.ts src/main/bots/bot-service.test.ts src/main/mcp/bot-tools.test.ts
bunx vitest run src/main/session/session-manager.test.ts src/main/db-sessions.test.ts
bunx vitest run src/renderer/src/components/AppSidebar.test.tsx
```

## Phase 2 — Retire Agent Profile

- **Convert.** `apps/desktop/src/main/bots/profile-conversion.ts` (new), once
  after migrations: each saved profile row becomes a bot (instructions kept
  for phase 3 to write as `SOUL.md`), its sessions move to the harness base
  row, the row is deleted. Idempotent.
- **Remove.** `agent-profile.ts` spec and parser, `agent-profile-management.ts`,
  `host-action-agent-profile-descriptors.ts`; the `profiles` writer in
  `packages/runtime/src/session/session-provider-store.ts`;
  `mcp/agent-profile-tools.ts`, `agent-profile-tool-registration.ts`,
  `agent-profile-confirm.ts`; `session/agent-profile-store.ts`,
  `agent-profile-management*.ts`, `agent-profile-feature.ts`;
  `AgentProfilesPage.tsx`, `agent-profiles/AgentProfileDialog.tsx`,
  `chat/AgentProfileConfirmPrompt.tsx`, both `AgentProfileToolBlock.tsx`;
  the guide `mcp/guides/product/agent-profiles.md`; profile reads in
  `apps/cli/src/session/collaboration-*.ts` and
  `apps/mobile/src/permission-sheet-state.ts`.
- **Keep.** `SessionAgentProfile` and `session/agent-profiles.ts` base-row
  derivation; default-launch pre-approval
  (`packages/shared/src/agent-profile-launch.ts`, `chat/ProfileLaunchReview.tsx`)
  under a setting of its own name that takes the old flag's value; the
  `agent_profile_approvals` table, unused.
- **Docs.** Rewrite `docs/features/agent-profile-preapproval.md` to what
  remains; mark `docs/proposals/agent-profile.md` superseded.

```bash
bunx vitest run src/main/bots/profile-conversion.test.ts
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
  format, when to reach the user, push rules) and the index, each
  size-capped (20,000 / 4,000 / 20,000 characters, head and tail kept around
  a marker). `session-manager.ts` appends it on create and resume.
- **Experience tools.** `sessionMemoryStore` in
  `apps/desktop/src/main/mcp/superone-mcp-builtins.ts`: for a bot session the
  `InteractionMemoryStore` is rooted at the bot's `memory/` folder, with a
  read-only fallback to the machine store when the bot has nothing for that
  target. `packages/runtime/src/fs/memory-target.ts`: a bot layout
  (`browser/<domain>`, `computer/<platform>/<app>`, `device/…`) and a project
  key from the repository's normalized remote URL
  (`packages/shared/src/git-remote-url.ts`) instead of the path hash. The
  same store serves the summaries entry tools attach.
- **Reach.** Every bot session gets `BOT_HOME` and `bots/shared` as
  additional working directories, so a session whose cwd is a checkout can
  still write a note.
- **Seeding.** `bot-home.ts` creates `bots/shared/USER.md` once and an empty
  `memory/`; `bot_apply` takes an initial soul; the main bot gets a default
  one; converted profiles get their instructions.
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
  idle, before a `/new` rotation, and when a background run ends. A per-bot
  switch (bot state, not the definition) turns it off. A run below the
  threshold from S3 skips its review.
- **Run.** Where `HARNESS_CAPABILITIES` says `forkTranscript`, the review
  runs in a fork made through `session/session-fork.ts`: a hidden bot session
  (`bot_role = 'review'`) that is discarded afterwards. Elsewhere it is a
  hidden host turn in the same session, using a host-turn source added to
  `ChatMessageSource` / `packages/shared/src/host-wake.ts`. Reviews never
  overlap and never start while the thread is busy or waiting on the user.
- **Prompt.** `packages/shared/src/bot.ts`: `botReviewPrompt` with the rules
  from the proposal (§3): grounded in what happened, update before adding,
  record corrections, no secrets or unresolved failures, deprecate instead
  of delete; file tools on the bot's home only.
- **Result.** Diff `memory/` and `USER.md` before and after; append one
  `providerId: 'system'` row to the Home Thread naming the notes that
  changed (pattern: `session/plugin-notice-message.ts`). No change, no row.
- **UI.** `packages/chat-view/src/presenters/BotLearnedRow.tsx` (new); the
  switch on the Bots page.
- **Stories.** Learned row (one note, several, a playbook, a `USER.md`
  directive, a deprecated note, narrow).

```bash
bunx vitest run src/main/bots/bot-review.test.ts src/main/session/session-fork.test.ts
bunx vitest run ../../packages/shared/src/bot.test.ts ../../packages/shared/src/host-wake.test.ts
# from packages/chat-view
bunx vitest run src/presenters
```

Exit: after ten turns that included a correction from the user, a playbook
note exists and is in the next launch's index; the Home Thread's transcript
and context are unchanged on a harness that forks; a review never runs while
the thread is busy.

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
  launch as bot sessions (never `unattended`); the Home Thread busy rule with
  the predicate from `session/collaboration-wakes.ts`; gating on the awake
  clock; the 15-minute floor; switch-off after ten failures; retry of a run
  cut by sleep.
- **Results.** `apps/desktop/src/main/bots/bot-results.ts` (new): result card
  as a `providerId: 'system'` row (pattern:
  `session/plugin-notice-message.ts`) plus a digest; `session/session.ts`
  prepends pending digests to the next Home Thread turn.
- **UI.** `BotResultCard.tsx`, `BotHeartbeatRow.tsx` in
  `packages/chat-view/src/presenters/`; bot and run target in
  `AutomationToolBlock.tsx` and `chat/AutomationConfirmPrompt.tsx`; routines
  on the Bots page.
- **Stories.** Result card (completed, error, long, narrow); heartbeat row
  (one quiet, a collapsed run, expanded).

```bash
bunx vitest run src/main/awake-clock.test.ts src/main/automation-service.test.ts
bunx vitest run src/main/db-automations.test.ts src/main/bots/bot-results.test.ts src/main/mcp/automation-tools.test.ts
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
  phase ships the desktop banner and the connected phone.
- **Approvals.** Bot sessions are never `unattended`; a pending interaction
  in one goes out through the same routing as `notify_user` and has no
  deadline. `automation-service.ts`: a routine whose run is waiting keeps its
  slot; the heartbeat is skipped while the Home Thread waits.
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
  - Migration: `session_collaboration_grants.parent_bot_id`; `bot_role`
    gains `'work'`. `packages/runtime/src/collaboration/store.ts`,
    `mailbox.ts`: a grant whose parent is a bot resolves "the parent" to the
    bot's current Home Thread, and is not removed when a Home Thread is.
  - `session/collaboration-start.ts`, `session-collaboration.ts`: a launch
    from any bot session is forced into the bot's environment (its computer;
    cwd in `BOT_HOME` or a bot checkout; the bot's tools; permission mode
    capped at the bot's) and refused if it names anything else. Inside it,
    no launch confirmation. Agent, model and effort come from the launch,
    else from the bot.
  - `packages/runtime/src/collaboration/text.ts`: the child's system prompt
    names the bot as its parent.
  - The bot may settle and remove its own work sessions and their checkouts
    without a confirm (`mcp/session-cleanup-tools.ts`).
  - UI: "Task from" with a bot chip in
    `packages/chat-view/src/PortableCollabTaskBubble.tsx` and the `taskFrom`
    string; work sessions nested under the bot's row in `BotsSection.tsx`.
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
bunx vitest run src/main/bots/bot-checkouts.test.ts src/main/storage-worktrees.test.ts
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
  `agent/claude-query.ts`; the other harnesses per S4, with a capability
  entry in `packages/shared/src/harness/harness-capabilities.ts` for those
  that cannot.
- **Reload.** `apps/desktop/src/main/bots/bot-tools-reload.ts` (new): on turn
  end, hash the bot's tool files against what the session loaded; on a change
  call `Session.reloadMcpServers` / `reloadPlugins` and the mini-app reload,
  or restart and resume where S4 says so; then admit a host turn listing what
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
  mentions), `bot_room_cursors`; `sessions.bot_room_id`; `bot_role` gains
  `'room'`. `apps/desktop/src/main/db-bot-rooms.ts` (new).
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
bunx vitest run src/main/db-bot-rooms.test.ts src/main/bots/bot-rooms.test.ts src/main/mcp/bot-room-tools.test.ts
bunx vitest run src/main/database-migrations-policy.test.ts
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
   CLI package, `BOT_HOME` and `bots/shared` mounted, clone-mode checkouts,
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
| A parked prompt does not survive on some harness | S1; that harness re-raises the request when the session resumes |
| An unanswered approval stalls a bot for days | It is visible on the bot's row and went out through the user's channels; only that routine and the heartbeat pause |
| Reviews cost more than they save | S3 sets the threshold; the per-bot switch turns them off |
| A review writes something wrong | Rules in the prompt; the Home Thread row names every changed note; notes are plain Markdown on the Bots page |
| Bot sessions leak into project lists | One predicate in `db-sessions.ts`, with a test over the list functions |
| Removing profiles breaks collaboration | Phase 2 keeps the launch contract and runs the collaboration suites |
| A bot forgets a note's frontmatter | The host lists it by file name; the index never depends on the bot |
| A bot installs a server that will not start | The reload turn reports the error to the bot; the Tools tab shows it to the user |
| Bots in a room talk in circles | The turn ceiling since the user last spoke; unaddressed bot messages give nobody the floor |
| A local bot strays outside its checkout | Its permission mode still applies; a bot that must be walled in runs on a sandbox |

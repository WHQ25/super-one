# SuperBot

Status: planned · Updated: 2026-11-28
Goal: Ship Bots as SuperOne's one named agent — a main bot that manages the others, files for personality and memory, routines, a way to reach the user, its own checkouts on this machine and, later, sandbox and remote computers — and retire saved Agent Profiles.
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
| S1 | Does a parked permission prompt survive for hours on each harness? | A per-harness lower bound for the approval deadline (phase 5) |
| S2 | Does `pmset -g systemstate` reporting `Graphics` separate a full wake from a Dark Wake under Electron on current macOS? (Orca ships this check.) | The awake clock's input (phase 4) |
| S3 | Can `sbx` host a SuperOne node (custom kit, published port, SSH agent off, its own model and forge login)? Does an `Xvfb` + `noVNC` image run in it? | Sandbox backend and GUI target (phase 8) |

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
  `packages/runtime/src/fs/bot-home.ts` (new): resolve, create, trash.
- **Service.** `apps/desktop/src/main/bots/bot-service.ts` (new): seed the
  main bot when the flag turns on; create, update (a harness change rotates
  the Home Thread), delete (never the main bot), `/new` rotation, bot state
  and unread count for the sidebar from the existing read receipts
  (`db-sessions.ts`). The Home Thread is looked up as the bot's newest
  `bot_role = 'home'` session and created when missing; no pointer is
  stored.
- **Sessions.** `session/session-manager.ts`, `session/types.ts`:
  `SessionCreateOptions.botId`; a bot session runs on its harness base
  provider row with launch defaults resolved from the bot's runtime.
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
tools.

- **Index.** `packages/runtime/src/fs/bot-memory.ts` (new):
  `buildBotMemoryIndex(botHome)` scans `memory/*.md`, parses frontmatter with
  `parseNote` from `okf-note.ts` (a note that does not parse is listed by
  file name), writes `memory/index.md` with `renderIndex` and returns the
  capped text for the prompt.
- **Prompt.** `packages/shared/src/bot.ts`: `botSystemPrompt` composing
  `SOUL.md`, `bots/shared/USER.md`, the protocol (file locations, note
  format, when to reach the user, push rules) and the index, each
  size-capped (20,000 / 4,000 / 20,000 characters, head and tail kept around
  a marker). `session-manager.ts` appends it on create and resume.
- **Reach.** Every bot session gets `BOT_HOME` and `bots/shared` as
  additional working directories, so a session whose cwd is a checkout can
  still write a note.
- **Seeding.** `bot-home.ts` creates `bots/shared/USER.md` once and an empty
  `memory/`; `bot_apply` takes an initial soul; the main bot gets a default
  one; converted profiles get their instructions.
- **UI.** `components/bots/BotFilesPanel.tsx` on the Bots page: view and edit
  the soul, the shared user file and the notes.
- **Stories.** Files panel (empty, many notes, a note without frontmatter,
  long soul, narrow).

```bash
# from packages/runtime
bunx vitest run src/fs/bot-memory.test.ts src/fs/okf-note.test.ts src/fs/bot-home.test.ts
# from apps/desktop
bunx vitest run ../../packages/shared/src/bot.test.ts src/main/session/session-manager.test.ts
```

Exit: a note written with the file tools in one session appears in the next
launch's index without the bot touching `index.md`; a soul edit takes effect
at the next launch; no `CLAUDE.md` or `AGENTS.md` exists under `bots/`.

## Phase 4 — Routines, heartbeat, results, sleep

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

## Phase 5 — Reaching the user

- **Tool.** `apps/desktop/src/main/mcp/bot-notify-tools.ts` (new):
  `notify_user`, bot sessions only.
- **Routing.** `packages/shared/src/notifications.ts`: kind `'agent'` and
  per-channel settings. `notifications/notification-service.ts`:
  `notifyAgent`, which is not dropped when the app is focused or a phone is
  connected the way banners are, plus the per-bot allowance.
  `notifications/notification-intent.ts`: no `completed` intent for bot
  turns. Channels stay behind `notifications/notification-channel.ts`; this
  phase ships the desktop banner and the connected phone.
- **Approvals.** `apps/desktop/src/main/bots/bot-approval-deadline.ts` (new):
  a 24 h awake-time deadline per pending interaction in a bot session,
  settled through the existing deny path (`session/host-confirm-registry.ts`
  for host confirms). Pending approvals use the same routing as
  `notify_user`.
- **UI.** Channel settings in
  `components/settings/NotificationSettingsSection.tsx`;
  `BotNotificationRow.tsx` in chat-view; "waiting for you" on the bot row.

```bash
bunx vitest run src/main/notifications src/main/mcp/bot-notify-tools.test.ts
bunx vitest run src/main/bots/bot-approval-deadline.test.ts src/main/session/host-confirm-registry.test.ts
```

## Phase 6 — Repositories on this machine

A local bot is not sandboxed. This phase gives it its own checkouts.

- **Checkouts.** `packages/runtime/src/git/worktree-plan.ts`:
  `planNewWorktreePaths` takes a root; `worktree-ops.ts` passes it through.
  `apps/desktop/src/main/bots/bot-checkouts.ts` (new): check the target
  against `spec.projects`, create the checkout under
  `BOT_HOME/projects/<project>/` on `bot/<slug>/<topic>`, remove it.
- **Launch.** A routine or Home Thread request that names an authorized
  repository starts a background bot session whose cwd is a bot checkout; an
  unauthorized one is refused before a session exists.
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
```

Exit: a bot commits on its own branch in its own checkout while the user's
working tree and current branch are untouched; a repository not on the list
gets no checkout.

## Later phases

7. **Mobile.** `bots.list` over node RPC
   (`packages/runtime/src/server/rpc-dispatch.ts`); Bots group in
   `apps/mobile/src/navigation/workspace-list.tsx`; a phone push channel
   through the relay.
8. **Sandbox.** First CLI turn runners must read `systemPromptAppend` and
   `notify_user` must work as a host action from a node. Then a
   managed-sandbox environment under `apps/desktop/src/main/environment/`
   with `sbx` and plain-container backends, an image built from the published
   CLI package, `BOT_HOME` and `bots/shared` mounted, clone-mode checkouts,
   credentials configured inside the sandbox, and the GUI image.
9. **Remote host.** Bind a bot to a paired node; then bots that live on the
   node (`packages/runtime/src/automations/service.ts`).
10. **More channels** for `notify_user` (IM, SMS, call); bots handing work
    to each other; a background memory review every few turns and a "write
    memory now" turn before compaction (Hermes and OpenClaw do these); a
    skills folder per bot.

## Risks

| Risk | Mitigation |
|---|---|
| A parked prompt fails the turn on some harness | S1; that harness shows "denied when unanswered" |
| Bot sessions leak into project lists | One predicate in `db-sessions.ts`, with a test over the list functions |
| Removing profiles breaks collaboration | Phase 2 keeps the launch contract and runs the collaboration suites |
| A bot forgets a note's frontmatter | The host lists it by file name; the index never depends on the bot |
| A bot edits its soul or the shared user file badly | They are plain Markdown the user can read and fix on the Bots page |
| A local bot strays outside its checkout | Its permission mode still applies; a bot that must be walled in runs on a sandbox |

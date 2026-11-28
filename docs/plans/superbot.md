# SuperBot

Status: planned · Updated: 2026-11-28
Goal: Ship Bots as SuperOne's one named agent — a main bot that manages the others, files for personality and memory, routines, a way to reach the user, and a computer with tiered isolation — and retire saved Agent Profiles.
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

No product code. They can run beside phases 1 to 5; S1 to S3 gate phase 6.

| # | Question | Decides |
|---|---|---|
| S1 | Does the pinned Claude SDK accept `sandbox.filesystem.allowWrite` / `denyWrite` and `failIfUnavailable: true` from `apps/desktop/src/main/agent/claude-query.ts`? Do the built-in file tools respect the same roots? (OpenBot passes these fields in production.) | Sandbox route for Claude; same check for Codex roots in `packages/codex/src/sandbox-policy.ts` |
| S2 | Does `git add` / `commit` / `stash` / `rebase` work in a linked worktree under the §5 path table, on Seatbelt and bubblewrap? Which paths does git touch that the table misses? | Worktree or clone on this machine |
| S3 | Can a whole harness process (one ACP agent, OpenCode) run inside `sandbox-runtime` with its config, login and SuperOne's loopback MCP allowed? | Whether harnesses without a sandbox get one |
| S4 | Does a parked permission prompt survive for hours on each harness? | A per-harness lower bound for the approval deadline |
| S5 | Can `sbx` host a SuperOne node (custom kit, published port, SSH agent off)? Does an `Xvfb` + `noVNC` image run in it? | Sandbox backend and GUI target (phase 8) |

## Phase 1 — Bot core and the main bot

A main bot exists, can create other bots through a confirm card, and every
bot has a Home Thread and a sidebar row with an unread count.

- **Contract.** `packages/shared/src/bot.ts` (new): `BotSpec`, `parseBotSpec`
  (`bypassPermissions` refused on `computer.kind: 'host'`), widening
  detection, the permission cap per computer.
  `packages/shared/src/agent-launch-defaults.ts` and
  `agent-launch-options.ts` (new): the resolver, runtime validation and
  option catalog moved out of `agent-profile.ts` / `agent-profile-options.ts`
  unchanged; the old modules re-export until phase 2.
  `packages/shared/src/environment/host-action-bot-descriptors.ts` (new) and
  `superone-tool-descriptions.ts`: `bot_list`, `bot_apply`, `bot_delete`.
- **Storage.** Migration: `bots`, `projects.owner_bot_id`, `sessions.bot_id`.
  `apps/desktop/src/main/db-bots.ts` (new).
  `packages/runtime/src/fs/bot-home.ts` (new): resolve, create, trash.
- **Service.** `apps/desktop/src/main/bots/bot-service.ts` (new): seed the
  main bot when the flag turns on; create, update (a harness change rotates
  the Home Thread), delete (never the main bot), `/new` rotation, bot state
  and unread count for the sidebar from the existing read receipts
  (`db-sessions.ts`).
- **Sessions.** `session/session-manager.ts`, `session/types.ts`:
  `SessionCreateOptions.botId`; a bot session runs on its harness base
  provider row, resolves launch defaults from the bot's runtime and applies
  the cap last. `recent-folders.ts`, `db-sessions.ts`: one shared predicate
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
  diff, widening, harness without a sandbox, rejected, narrow); `BotsPage`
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

- **Store.** `packages/runtime/src/fs/bot-memory.ts` (new): the OKF store in
  `interaction-memory.ts` / `okf-note.ts` pointed at `BOT_HOME/memory`
  (topics, descriptions, revisions, `index.md`); whole-file read and write
  for `SOUL.md` and the shared `USER.md` with a size cap, a backup per write
  and undo.
- **Tools.** `apps/desktop/src/main/mcp/bot-memory-tools.ts` (new):
  `bot_memory_read`, `bot_memory_write`; bot sessions only; the bot resolved
  from the session, never `cwd`; listed in `superone-host-owned-tools.ts` so
  they raise no prompt; `soul` and `user` writes refused outside the Home
  Thread. Schemas follow `BROWSER_MEMORY_TOOL_DEFS` in
  `packages/shared/src/browser-memory.ts`.
- **Prompt.** `packages/shared/src/bot.ts`: `botSystemPrompt` composing
  `SOUL.md`, `USER.md`, the protocol and the memory index.
  `session-manager.ts` appends it on create and resume.
- **Seeding.** `bot_apply` takes an initial soul; the main bot gets a default
  one; converted profiles get their instructions.
- **UI.** `packages/chat-view/src/presenters/BotMemoryToolBlock.tsx` (note
  written; soul or user changed, with undo);
  `components/bots/BotFilesPanel.tsx` on the Bots page (soul, shared user
  file, notes, history).
- **Stories.** Tool block (new note, update, soul change with undo, refused,
  long, narrow); files panel (empty, many notes, history, restore).

```bash
# from packages/runtime
bunx vitest run src/fs/bot-memory.test.ts src/fs/interaction-memory.test.ts src/fs/okf-note.test.ts
# from apps/desktop
bunx vitest run src/main/mcp/bot-memory-tools.test.ts src/main/mcp/superone-host-owned-tools.test.ts
bunx vitest run src/main/session/session-manager.test.ts
```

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

## Phase 6 — This machine

- **Checkouts.** `packages/runtime/src/git/worktree-plan.ts`:
  `planNewWorktreePaths` takes a root; `worktree-ops.ts` passes it through.
  `apps/desktop/src/main/bots/bot-checkouts.ts` (new): allowlist check,
  checkout on `bot/<slug>/<topic>`, removal.
- **Sandbox.** `packages/runtime/src/sandbox/bot-policy.ts` (new): write
  roots including the §5 `.git` grants, read denials. Applied in
  `agent/claude-query.ts` (with `failIfUnavailable: true` for bot sessions),
  `packages/codex/src/sandbox-policy.ts`, and a process wrap for other
  harnesses if S3 passes.
- **Rules.** The bot protocol prompt gains the push and pull-request rules.
- **Storage.** `storage-worktrees.ts`: bot checkouts counted under their bot.
- **UI.** Allowlist on the confirm card with the per-harness sandbox line;
  checkouts on the Bots page.

```bash
# from packages/runtime
bunx vitest run src/git/worktree-plan.test.ts src/git/worktree-ops.test.ts src/sandbox
# from apps/desktop
bunx vitest run src/main/bots/bot-checkouts.test.ts src/main/storage-worktrees.test.ts
```

Manual, recorded here: a sandboxed bot session edits, tests and commits on
its branch; it cannot write `<main>/.git/hooks`, another branch's ref,
`~/.ssh` or `SOUL.md`; `git push` raises a permission prompt; with the
sandbox unavailable the session refuses to start.

## Later phases

7. **Mobile.** `bots.list` over node RPC
   (`packages/runtime/src/server/rpc-dispatch.ts`); Bots group in
   `apps/mobile/src/navigation/workspace-list.tsx`; a phone push channel
   through the relay.
8. **Local sandbox.** First CLI turn runners must read `systemPromptAppend`
   and the bot tools must work as host actions from a node. Then a
   managed-sandbox environment under `apps/desktop/src/main/environment/`
   with `sbx` and plain-container backends, an image built from the published
   CLI package, clone-mode checkouts, and the GUI image.
9. **Remote host.** Bind a bot to a paired node; then bots that live on the
   node (`packages/runtime/src/automations/service.ts`).
10. **More channels** for `notify_user` (IM, SMS, call); an MCP credential
    relay; bots handing work to each other.

## Risks

| Risk | Mitigation |
|---|---|
| A sandbox route cannot express the `.git` path table | S1 / S2 first; fall back to clones |
| A parked prompt fails the turn on some harness | S4; that harness shows "denied when unanswered" |
| Bot sessions leak into project lists | One predicate in `db-sessions.ts`, with a test over the list functions |
| Removing profiles breaks collaboration | Phase 2 keeps the launch contract and runs the collaboration suites |
| A bot rewrites its soul badly | Every change shows a row with undo; history is kept; the computer, not the soul, sets what it can touch |

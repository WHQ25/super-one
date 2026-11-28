# SuperBot

Status: planned · Updated: 2026-11-28
Goal: Ship Bots as SuperOne's one named agent — a definition, a home, a Home Thread, host-owned memory, routines, structured notifications and a computer with tiered isolation — and retire saved Agent Profiles.
Proposal: [superbot.md](../proposals/superbot.md) (draft; phases 1 and later start once it is accepted, phase 0 can start now)
Long-term docs affected: new `docs/features/bots.md`; [agent-profile-preapproval.md](../features/agent-profile-preapproval.md); [worktree-space.md](../features/worktree-space.md); [remote-node-service.md](../architecture/remote-node-service.md); `apps/desktop/docs/agent-reference/architecture.md`; `apps/cli/CLAUDE.md`

Paths are relative to the repository root and were checked against `main` at
`f7f726bb8`. Section numbers (§) refer to the proposal.

## How to read this plan

- Each phase ships behind `experimentalBotsEnabled`.
- Phases 1 to 5 keep a bot inside `BOT_HOME`. User repositories become
  reachable in phase 6.
- Verification lists the smallest affected checks. Shared and desktop tests
  run from `apps/desktop`; `packages/runtime`, `packages/chat-view` and
  `packages/codex` tests run from their own package; CLI tests from
  `apps/cli`.
- Every database change is additive and bumps `SCHEMA_VERSION` in
  `apps/desktop/src/main/database-migrations.ts` (22 today). Read "Schema
  changes" in `apps/desktop/docs/agent-reference/architecture.md` first.

## Phase 0 — Spikes

No product code. Each spike records its finding here and, where it changes a
decision, edits the proposal. They can run beside phases 1 to 5; S1, S2 and
S5 gate phase 6, S6 gates phase 9.

| # | Question | What is already known | Method | Decides |
|---|---|---|---|---|
| S1 | Does the pinned Claude SDK (`@anthropic-ai/claude-agent-sdk` 0.3.330) accept `sandbox.filesystem.allowWrite` / `denyWrite`, `failIfUnavailable: true` and `allowUnsandboxedCommands: false`, and can read denials and a domain allowlist be set the same way? | nightly-labs OpenBot passes exactly those filesystem fields to the SDK. Codex writable roots exist in `packages/codex/src/sandbox-policy.ts` | Start a session with the policy from `apps/desktop/src/main/agent/claude-query.ts`; probe each rule from Bash and from the built-in file tools, which the Bash sandbox does not cover | `bot.scopedSandbox` for Claude, Codex, dsh, Cursor |
| S2 | Does `git add` / `commit` / `stash` / `rebase` work in a linked worktree under the §6.2 path table on Seatbelt and bubblewrap? Which paths does git touch that the table misses (`packed-refs`, `ORIG_HEAD`, `gc`)? | `sandbox-runtime` denies `.git/hooks`, `.git/config` and a worktree's `.git` pointer by default | Script the table against a scratch repository with `sandbox-runtime`; record every denied path | Worktree or clone on this machine (§13.1) |
| S3 | Can a whole harness process run inside `sandbox-runtime` (its config directory, its login, SuperOne's loopback MCP server, the model endpoint allowed)? | OpenBot wraps other CLIs with a hand-written Seatbelt profile, macOS only | Wrap one ACP agent and OpenCode on macOS and Linux dev builds | `scopedSandbox: 'wrapped'` or `'none'` for those harnesses (§13.3) |
| S4 | Does a parked permission prompt survive for hours on each harness? | Orca and both OpenBots park without a deadline | Park a prompt for 2 h per harness on a dev build | `bot.deferredPermissions`; a per-harness lower bound for the TTL |
| S5 | Are host git calls against a checkout the bot can write safe? | — | Review every host git call that takes a session cwd (`apps/desktop/src/main/git/`, `packages/runtime/src/git/run.ts`) for config-driven execution (`core.fsmonitor`, `core.hooksPath`, aliases) | Hardening list for phase 6 |
| S6 | Can `sbx` host a SuperOne node: a custom kit running `@superone/cli` as a long-lived workload, a published port for pairing, SSH agent forwarding off, the credential proxy applying to harnesses the node spawns? Does a custom image with `Xvfb` and `noVNC` work in it? | `sbx` offers microVMs, `--publish`, `--json`, kits (experimental), a credential proxy and network presets; no GUI is documented | Build the kit on an Apple-silicon Mac; pair; run one Claude and one Codex turn; try the GUI image | `sbx` as the preferred backend (§13.2); whether the GUI variant targets `sbx` or the plain container |
| S7 | Does `pmset -g systemstate` reporting the `Graphics` capability separate full wake from Dark Wake on current macOS under Electron? | Orca ships this check with a 2-minute settle | Log it with poll-tick gaps across lid-closed cycles; compare with `pmset -g log` | Confirms the awake clock inputs (phase 4) |

## Phase 1 — Bot core

A bot can be created through a confirm card, appears in a Bots group, and has
a persistent Home Thread in `BOT_HOME/work`. No memory, no schedule. Nothing
in this phase imports an `agent-profile*` module.

### Shared contract

- `packages/shared/src/agent-launch-defaults.ts` (new): move the
  harness-neutral launch machinery out of `agent-profile.ts` unchanged —
  `AgentLaunchDefaults`, `AgentProfileCatalog` (renamed `AgentLaunchCatalog`),
  `resolveAgentLaunchDefaults`, `validateAgentProfileRuntime` (renamed
  `validateAgentRuntime`), `agentLaunchErrors`, `launchConfigFromDefaults`,
  `launchDefaultsFromConfig`, `agentProfileModelSupport`,
  `composeSystemPromptAppend`. `agent-profile.ts` re-exports them until
  phase 2 so its importers keep compiling.
- `packages/shared/src/agent-launch-options.ts`: same move for
  `agent-profile-options.ts` (the harness option catalog).
- `packages/shared/src/bot.ts` (new): `BotSpec`, limits, `parseBotSpec`
  (structure, slug rules, `bypassPermissions` refused on `computer.kind:
  'host'`), `botWidenings(before, after)`, `capPermissionModeForComputer`,
  `botSystemPrompt` (identity and role block) and `botProtocolPrompt`
  (silence, memory and notification rules).
- `packages/shared/src/harness/harness-capabilities.ts`: the `bot` entry.
- `packages/shared/src/environment/host-action-bot-descriptors.ts` (new),
  registered in `host-actions.ts`; `packages/shared/src/superone-tool-descriptions.ts`:
  `bot_list`, `bot_apply`, `bot_delete`.
- `packages/shared/src/agent-types.ts`: `experimentalBotsEnabled`;
  `BotSummary` (id, slug, name, avatar, state, homeSessionId); the `BOTS_*`
  channels in `AgentIpcChannels`; `sessions` entry types gain `botId`.

### Runtime

- `packages/runtime/src/fs/bot-home.ts` (new): `resolveBotHome(botId)` on
  `resolveSuperoneHome`, `ensureBotHome` (creates `work/`, `memory/.history/`,
  `projects/`), `trashBotHome`. Refuses an id that is not one safe path
  segment.

### Desktop main

- `apps/desktop/src/main/database-migrations.ts`: `bots` table;
  `projects.owner_bot_id`; `sessions.bot_id`; bump `SCHEMA_VERSION`.
- `apps/desktop/src/main/db-bots.ts` (new): CRUD, slug uniqueness, an
  `updated_at` check so a write applies only while the row still matches the
  one the card showed.
- `apps/desktop/src/main/bots/bot-service.ts` (new): create (home, home
  `projects` row, Home Thread), update (a harness change rotates the Home
  Thread), delete (trash the home, settle its sessions), `rotateHomeThread`
  for `/new` (move unsent queued messages), bot state for the sidebar.
- `apps/desktop/src/main/recent-folders.ts`, `db-sessions.ts`: one shared
  predicate that filters `owner_bot_id IS NULL` from project lists and
  `bot_id IS NULL` from project, cross-project and settled session lists;
  `listSessionsForBot`.
- `apps/desktop/src/main/session/session-manager.ts`, `session/types.ts`:
  `SessionCreateOptions.botId`. On create and resume of a bot session,
  compose `botSystemPrompt` + `botProtocolPrompt` through
  `composeSystemPromptAppend`, resolve launch defaults from the bot's runtime
  on the harness base provider row, and apply `capPermissionModeForComputer`
  last. Default `sandboxMode: 'auto'` where `harnessSupportsSandbox` allows.
- `apps/desktop/src/main/mcp/bot-tools.ts`, `bot-tool-registration.ts`,
  `bot-confirm.ts` (new), registered from `superone-mcp-builtins.ts`:
  validation, the confirm request (`requestKind: 'bot'`), widening detection,
  the draft round-trip from an edited card. A bot may call `bot_apply` on
  itself only from its Home Thread.
- `apps/desktop/src/main/bots/bot-ipc.ts` (new) and preload
  (`apps/desktop/src/preload/index.ts`, `index.d.ts`): list, get, pause,
  rotate, delete, change events. Human-only handlers for the Bots page; not
  exposed as tools.
- `apps/desktop/src/main/app-settings-service.ts`, `mcp/settings-registry.ts`:
  the flag.
- `apps/desktop/src/main/mcp/guides/product/bots.md` (new), served by
  `read_manual`: how an agent sets a bot up.

### UI

- `apps/desktop/src/renderer/src/components/sidebar/BotRow.tsx`,
  `BotsSection.tsx` (new), mounted in `AppSidebar.tsx`.
- `apps/desktop/src/renderer/src/components/chat/BotConfirmPrompt.tsx` (new):
  click-to-edit identity and role, the composer's launch controls (lift them
  from `AgentProfileConfirmPrompt.tsx` and `agent-profiles/ProfileRuntimeEditor.tsx`
  into a shared `LaunchRuntimeEditor`), the computer with its consequence
  line, the allowlist, the memory switch, a widening banner.
- `packages/chat-view/src/presenters/BotToolBlock.tsx` (new): tool rows on
  desktop and phone.
- `apps/desktop/src/renderer/src/components/BotsPage.tsx` (new), under
  Settings → Agent.
- `packages/shared/src/i18n/en.ts`, `zh.ts`.

Stories: `BotRow.stories.tsx` (idle, working, waiting for approval, unread,
paused, long name, narrow); `BotsSection.stories.tsx` (empty, one, many);
`BotConfirmPrompt.stories.tsx` (create, update diff, widening of computer and
allowlist, harness without a scoped sandbox, long role, long allowlist,
rejected, narrow); `BotsPage.stories.tsx` (empty, list, delete confirm). Light
and dark, `zh` layout.

### Verification

```bash
# from apps/desktop
bunx vitest run ../../packages/shared/src/bot.test.ts ../../packages/shared/src/agent-launch-defaults.test.ts
bunx vitest run ../../packages/shared/src/agent-profile.test.ts ../../packages/shared/src/agent-profile-options.test.ts
bunx vitest run src/main/database-migration.test.ts src/main/database-migrations-policy.test.ts
bunx vitest run src/main/db-bots.test.ts src/main/bots/bot-service.test.ts src/main/mcp/bot-tools.test.ts
bunx vitest run src/main/session/session-manager.test.ts src/main/db-sessions.test.ts
bunx vitest run src/renderer/src/components/AppSidebar.test.tsx src/renderer/src/components/chat/BotConfirmPrompt.test.tsx
# from packages/runtime
bunx vitest run src/fs/bot-home.test.ts
# from the root
bun run typecheck:node && bun run typecheck:web
```

Exit: with the flag on, asking an agent for a bot raises the card; accepting
creates the home and a Home Thread that resumes with the bot's role; changing
the bot's harness rotates the thread and keeps the home; the home never shows
as a project; the migrated database still opens under the policy test.

## Phase 2 — Retire Agent Profile

Independent of phases 3 and later; it can slide, but two "named agent"
surfaces should not ship side by side for long.

### Convert

- `apps/desktop/src/main/bots/profile-conversion.ts` (new), run once after
  migrations: for each non-base `session_providers` row whose
  `config.profile` parses, create a bot (name, description, instructions,
  runtime; `computer: { kind: 'host' }`; no projects), rebind its stored and
  live sessions to the harness base row (the path profile deletion uses in
  `session/agent-profile-management.ts`), then delete the row. Idempotent;
  logs each conversion.

### Remove

- Shared: `agent-profile.ts` (`AgentProfileSpec`, `parseAgentProfileSpec`,
  `readAgentProfile`, `agentProfilePrompt`, `providerSystemPromptAppend`,
  `profileApprovalConfig`), `agent-profile-management.ts`,
  `environment/host-action-agent-profile-descriptors.ts`, the
  `AGENT_PROFILE_*` descriptions and `AgentProfileDraft` types.
  `providerLaunchRuntime` keeps only its legacy branch (top-level `model` /
  `effort` / `fastMode`) and moves to `agent-launch-defaults.ts`.
- Runtime: the `profiles` writer and profile parsing in
  `packages/runtime/src/session/session-provider-store.ts`; the profile
  branches in `server/rpc-session-create.ts` and `rpc-session-providers.ts`.
- Desktop main: `mcp/agent-profile-tools.ts`,
  `agent-profile-tool-registration.ts`, `agent-profile-confirm.ts`;
  `session/agent-profile-store.ts`, `agent-profile-management.ts`,
  `agent-profile-management-ipc.ts`, `agent-profile-feature.ts`; the
  saved-profile half of `session/agent-profile-approval.ts`; the guide
  `mcp/guides/product/agent-profiles.md`; call sites in
  `agent/agent-service.ts`, `mcp/manual-tools.ts`,
  `mcp/superone-mcp-tool-surface.ts`, `node-host/desktop-config-methods.ts`,
  `session/collaboration-start.ts`, `session/session-manager.ts`.
- Renderer and presenters: `AgentProfilesPage.tsx`,
  `agent-profiles/AgentProfileDialog.tsx`, `chat/AgentProfileConfirmPrompt.tsx`,
  `chat/AgentProfileToolBlock.tsx`,
  `packages/chat-view/src/presenters/AgentProfileToolBlock.tsx`, their
  stories and tests; the profile branch in
  `apps/mobile/src/permission-sheet-state.ts`.
- CLI: profile reads in `apps/cli/src/session/collaboration-profiles.ts`,
  `collaboration-request.ts`, `collaboration-start.ts`, and the
  `experimentalAgentProfilesEnabled` handling in `runtime.ts`,
  `rpc/handlers.ts`, `session/collaboration-context.ts`.

### Keep

- `SessionAgentProfile` and base-row derivation
  (`session/agent-profiles.ts`), mention targets
  (`packages/shared/src/agent-mention-tags.ts`).
- Default-launch pre-approval: `packages/shared/src/agent-profile-launch.ts`
  (rename to `default-launch-approval.ts`), the default-provider half of
  `agent-profile-approval.ts`, `chat/ProfileLaunchReview.tsx`. It is gated by
  `isAgentProfilesEnabled()` today; move it to a setting of its own name that
  takes the old flag's value (§13.11), so no user's behavior changes.
- The `agent_profile_approvals` table stays, unused. No drop.
- `experimentalAgentProfilesEnabled` stays readable in stored settings and is
  ignored.

### Docs in this phase

- `docs/features/agent-profile-preapproval.md`: rewrite to the default-launch
  behavior that remains; rename the file and fix the link in
  `docs/README.md`.
- `docs/proposals/agent-profile.md`: status `superseded`, pointing at the
  SuperBot proposal; delete once nothing links to it.

### Verification

```bash
# from apps/desktop
bunx vitest run src/main/bots/profile-conversion.test.ts
bunx vitest run src/main/session/session-collaboration.test.ts src/main/session/collaboration-lifecycle.test.ts
bunx vitest run src/main/session/session-provider-repo.test.ts src/main/mcp/superone-host-owned-tools.test.ts
bunx vitest run --changed HEAD
# from packages/runtime
bunx vitest run src/session/session-provider-store.test.ts
# from apps/cli
bunx vitest run src/session/collaboration.test.ts
# from the root
bun run typecheck:node && bun run typecheck:web
grep -rIl "agent_profile_\|AgentProfileSpec\|readAgentProfile" apps packages --include=*.ts --include=*.tsx
```

The `grep` must list nothing but the pre-approval schema file. This phase
deletes many test files with their subjects; state the coverage limit when
proposing a full `bun run test` before merge.

Exit: a database holding saved profiles opens with one bot per profile and
its sessions on the base row; `@claude` collaboration and default-launch
pre-approval behave as before; no profile surface remains.

## Phase 3 — Memory

- `packages/runtime/src/fs/bot-memory.ts` (new): entry model, per-target
  caps, `readBotMemory`, `applyBotMemoryWrite` (shape → redaction → refusal of
  hidden characters and forged tags → duplicate check → single-match rule →
  backup → atomic write), source tag for a turn the owner did not start,
  `listMemoryHistory`, `restoreMemoryVersion`, `buildMemorySnapshot` (same
  checks, budget, labelled block).
- `packages/runtime/src/fs/memory-guard.ts` (new): the redactor and the
  character and tag checks as pure functions, reused by digests in phase 4.
- `packages/shared/src/bot-memory.ts` (new): tool input and result types;
  `AGENT_MEMORY_DESCRIPTION`; a descriptor in
  `environment/host-action-bot-descriptors.ts` so a node session reaches the
  tool in phases 9 and 10.
- `apps/desktop/src/main/mcp/bot-memory-tools.ts` (new), registered only for
  sessions with `bot_id`; target resolved from the session, never `cwd`;
  listed in `superone-host-owned-tools.ts` so it raises no prompt;
  `replace` / `remove` refused outside the Home Thread.
- `session-manager.ts`: append `buildMemorySnapshot` on create and resume
  when `memory.enabled`.
- `bots/bot-ipc.ts`: memory read, edit, history, restore for the Bots page.
- UI: `packages/chat-view/src/presenters/BotMemoryToolBlock.tsx` (new);
  `apps/desktop/src/renderer/src/components/bots/BotMemoryPanel.tsx` (new).

Stories: `BotMemoryToolBlock.stories.tsx` (each action, redacted, refused, cap
reached, source-tagged, long entry, narrow); `BotMemoryPanel.stories.tsx`
(empty, filled, history, restore confirm).

```bash
# from packages/runtime
bunx vitest run src/fs/bot-memory.test.ts src/fs/memory-guard.test.ts
# from apps/desktop
bunx vitest run src/main/mcp/bot-memory-tools.test.ts src/main/mcp/superone-host-owned-tools.test.ts
bunx vitest run src/main/session/session-manager.test.ts
# from packages/chat-view
bunx vitest run src/presenters
# from the root
bun run typecheck:node && bun run typecheck:web
```

Exit: a write in one session is in the next launch's snapshot and not in the
current prompt; a seeded secret is redacted; restore works; no `CLAUDE.md` or
`AGENTS.md` exists under `BOT_HOME`.

## Phase 4 — Routines, heartbeat, results, awake clock

### Contracts and migration

- `packages/shared/src/agent-types.ts`: `Automation.botId?`,
  `runTarget?: 'isolated' | 'home'`, `missed?: 'run-once' | 'skip'`,
  `wakeHome?: boolean`; `AutomationRunStatus` gains `'skipped'`.
- `ChatMessageSource` and `packages/shared/src/host-wake.ts`: bot host-turn
  sources for heartbeat and routine turns, hidden like other model-only wakes;
  the initiator in message metadata.
- `packages/shared/src/environment/host-action-automation-descriptors.ts`:
  the new `automation_apply` inputs.
- `apps/desktop/src/main/database-migrations.ts`: `automations.bot_id`,
  `automations.run_target`, table `bot_digests`; bump `SCHEMA_VERSION`. Mirror
  the two columns in `packages/runtime/src/automations/store.ts`
  (`ensureAutomationsTable`).

### Desktop main

- `apps/desktop/src/main/awake-clock.ts` (new): injected monotonic clock and
  power probe; heartbeat gap over a minute counted as sleep;
  `isFullyAwake()` (on macOS `pmset -g systemstate` must list `Graphics`;
  unreadable = not awake, with back-off), `settled(ms)`,
  `awakeElapsedSince(t)`, `onFullWake(cb)`. No Electron import. Constructed in
  `index.ts` beside the `powerMonitor.on('resume')` handler.
- `apps/desktop/src/main/automation-service.ts`:
  - bot routines launch through a new `AgentService.runBotSession` (bot id,
    initiator, **no** `unattended`) instead of `runAutomationSession`;
  - `run_target: 'home'`: the busy rule, with the admission predicate from
    `session/collaboration-wakes.ts` extracted to a shared helper; a skipped
    run records `'skipped'` and advances `next_run_at`;
  - `checkDueAutomations` gated on `isFullyAwake()` and a 2-minute settle;
    `missed` applied on wake and at startup (today `refreshAllNextRunAt`
    drops every missed run);
  - 15-minute floor at validation; switch a routine off after ten consecutive
    failures; a run cut short by sleep is retried, not counted;
  - hold the existing power blocker (`power-management-service.ts`
    `startPowerBlocker`) while a run is active.
- `apps/desktop/src/main/bots/bot-results.ts` (new): on isolated run end
  append the Result Card as a `providerId: 'system'` row (pattern:
  `session/plugin-notice-message.ts`) and insert the digest (1,500 characters,
  passed through `memory-guard`). `wakeHome` admits a turn instead.
- `apps/desktop/src/main/session/session.ts` send path: a Home Thread turn
  takes pending digests (6,000 characters, remainder as a count) and prepends
  them as a block marked as data; mark delivered when the backend accepts the
  input.
- `apps/desktop/src/main/mcp/automation-tools.ts`: bot routines only from the
  Home Thread, and only for the calling bot.

### UI

- `packages/chat-view/src/presenters/BotResultCard.tsx`, `BotHeartbeatRow.tsx`
  (new).
- `packages/chat-view/src/presenters/AutomationToolBlock.tsx`,
  `apps/desktop/src/renderer/src/components/chat/AutomationConfirmPrompt.tsx`:
  the bot and the run target.
- Bots page: routines with last outcome, including `skipped` and switched-off.

Stories: `BotResultCard.stories.tsx` (completed, error, expired approval, long
summary, narrow); `BotHeartbeatRow.stories.tsx` (one quiet, a collapsed run,
one that notified, expanded).

```bash
# from apps/desktop
bunx vitest run src/main/awake-clock.test.ts src/main/automation-service.test.ts
bunx vitest run src/main/db-automations.test.ts src/main/bots/bot-results.test.ts
bunx vitest run src/main/mcp/automation-tools.test.ts src/main/database-migrations-policy.test.ts
bunx vitest run ../../packages/shared/src/host-wake.test.ts
# from packages/runtime
bunx vitest run src/automations
# from packages/chat-view
bunx vitest run src/presenters
# from the root
bun run typecheck:node && bun run typecheck:web
```

`automation-service.test.ts` is new; the service has no test today. Cover the
busy rule, no self-overlap while parked, sleep gating and settle with a fake
clock, `missed` in both modes, and the failure switch-off.

Exit: an isolated routine leaves a Result Card and a digest and starts no Home
Thread turn; the next turn carries the digest once; a heartbeat due during a
streaming turn is skipped; nothing starts in a simulated Dark Wake.

## Phase 5 — Silence, `notify_user`, attended-async approvals

- `packages/shared/src/notifications.ts`: `'agent'` in `NotificationKind`,
  `NOTIFICATION_KINDS`, `DEFAULT_NOTIFICATION_SETTINGS`.
- `apps/desktop/src/main/mcp/bot-notify-tools.ts` (new): `notify_user`, bot
  sessions only, host-owned; descriptor in `host-action-bot-descriptors.ts`.
- `apps/desktop/src/main/notifications/notification-service.ts`:
  `notifyAgent(intent)` beside `notifyStalled`: `notify_level`, the per-bot
  limiter (one `normal` push per hour, 24 per day, a separate `high`
  allowance; injected clock), and "mark the bot unread" when the banner is
  suppressed.
- `apps/desktop/src/main/notifications/notification-intent.ts`: `'agent'`
  bypasses `BODY_KEY` (capped model text, bot name as title);
  `intentForEvent` returns no `completed` intent for a bot turn the owner did
  not start.
- `apps/desktop/src/main/bots/bot-approval-deadline.ts` (new): for each
  pending interaction in a bot session, a 24 h awake-time deadline that
  settles through the existing deny path (the session's permission response,
  `session/host-confirm-registry.ts`), then raises the failure notice and a
  digest. One timer per request, re-armed on full wake; no polling.
- Approval cards show the initiator.
- UI: the `'agent'` switch in
  `apps/desktop/src/renderer/src/components/settings/NotificationSettingsSection.tsx`;
  `packages/chat-view/src/presenters/BotNotificationRow.tsx` (new); the
  notification level on the Bots page; "waiting for approval" and expiry on
  the bot row and in the Home Thread.

Stories: `BotNotificationRow.stories.tsx` (normal, high, rate-limited, long
body, narrow); `NotificationSettingsSection` with the new kind; `BotRow`
waiting and expired.

```bash
# from apps/desktop
bunx vitest run src/main/notifications
bunx vitest run src/main/mcp/bot-notify-tools.test.ts src/main/bots/bot-approval-deadline.test.ts
bunx vitest run src/main/session/host-confirm-registry.test.ts
bunx vitest run src/renderer/src/components/settings/NotificationSettingsSection.test.tsx
bunx vitest run ../../packages/shared/src
# from the root
bun run typecheck:node && bun run typecheck:web
```

Exit: a routine's prompt parks the run, rings `permission`, shows on the bot
row and auto-denies after 24 h of awake time on a fake clock; sleep does not
advance the deadline; a quiet heartbeat rings nothing; a second `notify_user`
within the hour is recorded and not pushed; stored settings normalize with
`'agent'` on.

## Phase 6 — This machine

Depends on S1, S2, S3, S5.

### Runtime

- `packages/runtime/src/git/worktree-plan.ts`: `planNewWorktreePaths` takes
  `rootDir?` (default `~/.worktrees`) and `dirName?` (default the repository
  basename).
- `packages/runtime/src/git/worktree-ops.ts`: `ActivateWorktreeInput.root?`;
  unchanged when absent.
- `packages/runtime/src/fs/bot-home.ts`: `botCheckoutRoot(botId,
  projectPath)`. Move `deriveProjectMemoryKey` out of `memory-target.ts` into
  a shared path-key helper both import.
- `packages/runtime/src/sandbox/bot-policy.ts` (new): `buildBotSandboxPolicy`
  → neutral `{ writeRoots, readDeny, allowedDomains }`, with the
  common-directory grants from §6.2 resolved through
  `resolveMainDirFromCommonDir`.
- `packages/runtime/src/sandbox/wrap.ts` (new, if S3 passes): launch a harness
  command inside `sandbox-runtime` with that policy.

### Harness application

- Claude: `apps/desktop/src/main/agent/claude-query.ts` and
  `session/backends/claude-backend.ts` map the policy onto the SDK sandbox
  settings, with `failIfUnavailable: true` and
  `allowUnsandboxedCommands: false` for bot sessions only.
- Codex and dsh: `packages/codex/src/sandbox-policy.ts` writable roots and
  read access from the policy.
- Wrapped harnesses: their launchers under `apps/desktop/src/main/acp/` and
  `apps/desktop/src/main/opencode/` go through `wrap.ts`.
- `scopedSandbox: 'none'`: no auto-allow; the UI shows the state.

### Desktop main

- `apps/desktop/src/main/bots/bot-checkouts.ts` (new): allowlist check
  against `spec.projects` (canonical, realpath), create the checkout on
  `bot/<slug>/<topic>` through `activateWorktree` with the bot root, set
  `gc.auto=0`, record, remove. A target outside the allowlist is refused
  before a session exists.
- `apps/desktop/src/main/bots/bot-publish.ts` (new) and tool `bot_publish`:
  the structured publish request (§6.5): a confirm card with repository,
  branch, commits and destination; the host pushes and optionally opens the
  pull request (`packages/runtime/src/git/gh-run.ts`). A second request kind
  adds a domain to the bot's sandbox policy.
- `AgentService.runBotSession`: a routine whose repository is allowlisted
  runs in a bot checkout under the policy.
- Host git hardening from S5 for calls whose cwd is a bot checkout.
- `apps/desktop/src/main/storage-worktrees.ts`, `storage-ipc.ts`: count bot
  checkouts under their bot; the `~/.worktrees` sweep leaves them.
- Tests assert `terminal_*`, `computer_*`, `browser_*` are not auto-allowed
  for sessions with `bot_id` (`mcp/superone-host-owned-tools.ts`).

### UI

- Confirm card: allowlist editing; the per-harness sandbox line.
- `BotPublishPrompt.tsx` (new) and its tool block in `packages/chat-view`.
- Bots page: checkouts (repository, branch, size, remove).

Stories: allowlist add and remove diffs; `BotPublishPrompt.stories.tsx` (push
only, push and pull request, many commits, rejected, narrow); checkouts
(empty, several, removal in progress, removal failed).

```bash
# from packages/runtime
bunx vitest run src/git/worktree-plan.test.ts src/git/worktree-ops.test.ts src/sandbox
# from apps/desktop
bunx vitest run src/main/bots/bot-checkouts.test.ts src/main/bots/bot-publish.test.ts
bunx vitest run src/main/storage-worktrees.test.ts src/main/mcp/superone-host-owned-tools.test.ts
bunx vitest run ../../packages/shared/src/bot.test.ts
# from packages/codex
bunx vitest run src
# from the root
bun run typecheck:node && bun run typecheck:web
```

Manual, on macOS and Linux dev builds, recorded here: in a bot checkout a
sandboxed session edits, tests and commits on `bot/…`; it cannot write
`<main>/.git/hooks`, `<main>/.git/config`, another branch's ref, `~/.ssh` or
`MEMORY.md`; `git push` fails and `bot_publish` raises the card; with the
sandbox made unavailable the session refuses to start; a path outside the
allowlist is refused before launch.

Exit: the matrix passes on Claude and Codex and on each wrapped harness S3
cleared; the rest show the unsupported state; §13.1 and §13.3 are settled in
the proposal.

## Phase 7 — Delegation

- `packages/shared/src/agent-mention-tags.ts`: `AgentMentionRef` gains a bot
  form (`bot:<id>`); `brandKeyForAgentRef` resolves it from the bot's harness.
- `apps/desktop/src/main/session/agent-profiles.ts`: bots listed as
  `SessionAgentProfile` entries (name, description, resolved defaults).
- `apps/desktop/src/main/session/collaboration-start.ts`,
  `session-collaboration.ts`: a launch whose agent is a bot becomes a bot
  session (initiator `delegation`) in `BOT_HOME/work` or a bot checkout of the
  requester's repository, optionally carrying uncommitted changes
  (`carryLocalChanges`); inside the bot's scope it needs no launch
  confirmation, outside it is refused with the reason.
- `apps/desktop/src/main/mcp/guides/product/collaboration.md`, `bots.md`:
  what delegating to a bot means.

```bash
# from apps/desktop
bunx vitest run src/main/session/session-collaboration.test.ts src/main/session/collaboration-lifecycle.test.ts
bunx vitest run ../../packages/shared/src/agent-mention-tags.test.ts
bun run typecheck:node && bun run typecheck:web   # from the root
```

Exit: `@<bot>` from a project session runs the bot in its own checkout and
returns the result over the collaboration channel; the requester's checkout
is untouched.

## Phase 8 — Mobile parity

- Node RPC: `bots.list` and change events in
  `packages/runtime/src/server/rpc-dispatch.ts` and the desktop host ports;
  the phone gates the group on served methods.
- `apps/mobile/src/navigation/workspace-list.tsx`: Bots group and row;
  `apps/mobile/src/session-list-state.ts`: bot sessions out of project lists;
  `apps/mobile/src/permission-sheet-state.ts`: the bot and publish cards.
- Chat rows come from the shared presenters; run `bun run build:chat-view`.
- A push channel (`NotificationChannel` for APNs/FCM through the relay) is its
  own piece of work (§13.4). This phase does not claim "approve from
  anywhere".

Verification: `bunx vitest run --config vitest.config.ts <files>` and
`bunx jest <file>` from `apps/mobile`; stories for the mobile bot row states.

## Phase 9 — Local sandbox

Prerequisites, each its own change:

1. CLI turn runners read `systemPromptAppend` (`apps/cli/src/session/`,
   `createProductionTurnRunner`).
2. `agent_memory`, `notify_user` and `bot_publish` reachable from a node
   session as host actions, executed on the desktop through the environment
   gateway.

Then:

- `apps/desktop/src/main/environment/sandbox/` (new): a managed-sandbox
  environment kind with one interface (ensure, stop, reset, list) and two
  backends, `sbx` (per S6) and a plain container. Nothing else in the app
  talks to the container runtime.
- An image built from the published CLI package
  (`apps/cli/scripts/pack-npm.ts`), separate from `apps/cli/docker/`: no
  source mount, no password login, node port on host loopback only, no SSH
  agent, no Docker socket.
- Mounts limited to `BOT_HOME/work` and `BOT_HOME/projects`.
- `bots/bot-checkouts.ts`: clone mode (`git clone --local`, `origin`
  re-pointed) for `computer.kind: 'sandbox'`; `bot_publish` fetches the
  branch from the clone before pushing.
- Model credentials: `sbx` uses its own proxy; the plain container gets the
  LLM relay (`packages/runtime/src/llm-proxy/`, desktop
  `providers/llm-proxy-manager.ts`) with a per-environment token derived from
  a host secret. Egress closed until a policy is applied.
- `capPermissionModeForComputer` lifts the cap for `sandbox`; the confirm
  card says the autonomy applies inside the sandbox only.
- GUI variant, after the base works, with its own plan: `Xvfb`, Openbox,
  `tigervnc`, `noVNC`; a Linux adapter beside
  `apps/desktop/src/main/computer-use/platform/macos-adapter.ts`; node-local
  `browser_*` / `computer_*`; an embedded take-over view; bot actions paused
  while a human has control.

Verification: targeted Vitest from `apps/cli` for the runner change; a smoke
modeled on `bun run dev:cli:docker:smoke`; a manual check that the sandbox
sees no host home, SSH agent or Docker socket and has no egress before a
policy is applied.

## Phase 10 — Remote host

- Bind a bot to a paired node; the desktop stays the control plane (§6.8).
  `projects` are validated on that host over RPC.
- Node-resident bots, with their own plan: scheduling in
  `packages/runtime/src/automations/service.ts` (columns from phase 4), bot
  state and memory in the node store, `bot_*` tools on the node. Update
  [remote-node-service.md](../architecture/remote-node-service.md).

## Phase 11 — Later

Each starts with its own proposal: MCP credential relay, channel side
threads, webhook triggers, the approval rules layer and audit log, read-only
patrol, templates and import.

## Migration summary

| Phase | Change | Kind |
|---|---|---|
| 1 | `bots`; `projects.owner_bot_id`; `sessions.bot_id` | new table, two nullable columns |
| 2 | saved-profile rows converted and deleted; `agent_profile_approvals` left in place | data only |
| 4 | `automations.bot_id`, `automations.run_target`; `bot_digests` | two nullable columns, new table |

No drops, renames or rebuilds. `automations.project_id` stays `NOT NULL`: a
routine with no repository uses the bot's home `projects` row.

## When the work is done

In the commit that completes each shipped phase:

1. Write `docs/features/bots.md` (behavior and the decisions behind it: the
   computer kinds, the `.git` path table, structured boundary requests, the
   busy rule, the frozen snapshot, awake time, notification policy) and link
   it from `docs/README.md`.
2. Update `worktree-space.md` (bot checkout root), desktop `architecture.md`
   (new tables), `apps/cli/CLAUDE.md` (the permission deadline for bot
   sessions changes its "no deadline" statement).
3. Point code comments at those docs. Delete this plan and the accepted
   proposal once the last planned phase lands or is dropped.

## Risks

| Risk | Mitigation |
|---|---|
| A sandbox route cannot express the §6.2 path table | S1 / S2 first; fall back to clones on this machine |
| Wrapping a whole harness process breaks its login or MCP | S3; that harness ships as `scopedSandbox: 'none'` with the explicit "every write asks" state |
| A parked prompt fails the turn on some harness | S4; `deferredPermissions: false` runs that harness's routines with an explicit "denied when unanswered" state |
| `sbx` kits change or cannot host the node | S6; the plain container backend is built regardless |
| Bot sessions leak into project lists | One predicate helper in `db-sessions.ts` with a test enumerating the list functions |
| Removing profiles breaks collaboration | Phase 2 keeps the contract and runs the collaboration suites; conversion is idempotent and logged |
| Standing cost of heartbeats | 15-minute floor, failure switch-off and pause in phase 4; a budget cap is §13.9 |

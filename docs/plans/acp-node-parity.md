# Node ACP parity with desktop

Status: planned · Updated: 2026-12-09
Goal: a node runs Grok and Antigravity ACP sessions the same way desktop does. Both
hosts share one ACP driver.
Decided: desktop's driver `AcpRuntime` (`apps/desktop/src/main/acp/acp-runtime.ts`
until slice 7) and its Antigravity/xAI modules move into `packages/acp`. Host differences become
ports. Desktop's `acp-backend.ts` and a new node runner that keeps the agent process
alive both build on that shared driver. A second node driver is not an option.
Long-term docs affected: [acp-grok README](../harness/acp-grok/README.md#protocol-layer-ownership)
(ownership table), [acp-antigravity README](../harness/acp-antigravity/README.md),
`apps/cli/CLAUDE.md`.

## Gap (2026-12-09)

- **The node runner restarts the agent every turn.** (Slice 1 fixes the resume.)
  - `packages/acp/src/run-turn.ts` spawns the agent for each turn, always calls
    `session/new`, stops waiting after 300 s and kills the process when the turn ends.
  - It writes `providerResume` (`acp-session:<id>`, :426) but never reads it, so every
    node ACP turn starts a fresh agent session with none of the earlier conversation.
- **Desktop's driver keeps the agent process running**, and it is about 2.2k lines.
  - It resumes sessions: `session/load` with replay draining, or `session/resume` for
    Antigravity.
  - It also carries the Antigravity bridge, xAI session operations, fs/terminal
    client capabilities, compaction, steer, subagents, background tasks and wake-ups.
- **The Antigravity code lives only in desktop.** 32 `antigravity-*` modules (10,092
  lines) plus `acp-fs` / `acp-terminals` (396 lines).
- **Electron gets into these modules indirectly**, through files that re-export others:
  - `antigravity-profile` re-exports `antigravity-account-store`. The store pulls in
    `../crypto/secret-store` (`safeStorage`), and through `antigravity-account-paths`
    it also pulls in `../superone-home` (Electron `app`).
  - `antigravity-usage` re-exports `antigravity-cli-usage`, which pulls in
    `../harness/antigravity-launch`, then `harness/service`, then the database.
    (Slice 6 deletes the re-export file.)
  - The desktop tests pass only because `apps/desktop/vitest.setup.ts` stubs `electron`.
- **The node launch has the right binary but nothing else.** #442 made it start `agy`.
  It is still missing (slice 2 fixes this):
  - the spawn context: stripping ambient Google env keys, an isolated temp dir, the
    CA bundle, turning auto-update off, and the profile dir;
  - the permission-mode launch flags.

## Rules for every slice

- Move with `git mv` into `packages/acp` and pass host services in as ports. Desktop
  behaviour stays the same, and desktop imports `@superone/acp/<file>`.
- The moved tests must pass from `packages/acp` without desktop's Electron stub. That
  is the proof that a module is free of Electron.
- Run `packages/shared/src/testing/repo-invariants.test.ts`. Update the ownership table
  in the acp-grok README in the same change.
- Check every slice the node can see with a real agent turn on a lab node: `agy` on
  the MBP, never the live alpha home.

## Slices

Each slice is one PR. They are ordered by what the node gains first, then by
dependencies.

1. **Resume across turns.**
   - Move desktop's load/resume helpers into `packages/acp`: replay draining and the
     Antigravity `session/resume` call.
   - `run-turn.ts` reads `providerResume`.
   - This fixes the lost context for Grok and Antigravity on the node. Slice 7 reuses
     the moved helpers.
2. **Launch layer.**
   - Move `oauth-url`, `account-paths`, `account-store`, `profile` and
     `applyAntigravityPermissionLaunchArgs`.
   - The home comes from `resolveSuperoneHome()`, which follows the
     `SUPERONE_HOME` that desktop exports at startup. The one port is the secret
     cipher (`antigravity-host.ts`): desktop binds `safeStorage`, and the node keeps
     plaintext. The node only reads accounts, and it never hands out another
     host's ciphertext as a key.
   - The node builds env and args for each turn from the turn's `permissionMode`.
3. **Pure modules.**
   - `db-proto`, `permission` (and move `GrokAskUserQuestionParams` out of desktop's
     `acp-xai-extensions`), `slash-commands`, `acp-fs`, `acp-terminals`.
   - The node gets `antigravityPermissionRequestOptions` through the existing
     `MapPermissionRequestOptions` option.
4. **Transcripts and protocol.** `transcript-tool-output`, `manage-task`, `protocol`,
   `background-task-transcript`, `subagent-transcript`, `wakeup-emitter`.
5. **Background tasks and subagents.**
   - `background-workflow` (with `main/antigravity-workflow-transcripts.ts`),
     `background-task` and `subagent`.
   - Port: stopping a bash-output watch.
6. **Usage and database.**
   - Split the re-exports in `usage`, then move `db-usage`, `compaction`,
     `turn-thinking` and `cli-usage`.
   - Ports: the launch resolver and the shell PATH.
7. **Driver.**
   - Move `acp-runtime.ts` and the desktop-local `acp-*` helpers it uses, plus
     `runtime-bridge`, `steer` and the Antigravity system-prompt append.
   - Ports (`AcpRuntimeHost`): logger, event trace, shell PATH, launch resolvers, CLI
     version checks, MCP config sources, registering SuperOne's MCP with agy
     (`antigravity-mcp-config` stays on desktop behind it), permission pre-decision,
     bash-output view, unsaved buffers, main-thread session guard.
   - `acp-backend.ts` keeps only the desktop session code.
8. **Node runner that keeps the agent running.**
   - Replace `run-turn.ts` with a runner built on the shared `AcpRuntime`. The
     precedent is `createManagedOpenCodeTurnRunner`.
   - It needs idle shutdown, interrupt, steer and dispose, and the node must then
     advertise fs/terminal capabilities.
   - Delete the one-shot paths, and with them the copies slice 7 left beside the
     shared driver: `grokNodePermissionMeta` (`grokSessionPermissionMeta`) and
     `run-turn`'s Antigravity permission handling (the bridge's
     `handleAntigravityPermissionRequest`).
   - The host-context append differs: the node puts the session append inside the
     `<superone-host-context>` tag (`superoneHostContext(extra)`), desktop after it
     (`acpHostContextText`). The shared driver brings the node desktop's form.

`acp-backend.ts` also holds Antigravity session logic that the node has no
equivalent for. Slice 7 decided (2026-12-09): the goal tracker and the model guard
move with the driver; slash-command caching, restarting the agent when the
permission launch profile changes, and usage recording stay in `acp-backend.ts`.
Slice 8's runner builds its own restart on the shared
`antigravityPermissionLaunchProfile`.

These stay on desktop:
- `antigravity-auth-ipc` and `antigravity-auth-service` (Electron `shell`);
- `antigravity-swarm-board` (`WebContents`);
- `antigravity-mcp-config` (variant id; reached through the host);
- `acp-permission-preapprove` (desktop MCP tool table), `acp-unsaved-buffer`,
  `acp-client-info` (Electron app version) and the `acp-process` logger wrapper;
- `acp-backend.ts`.

## Open questions

- Should `acp-antigravity` stay exposed on the node while it is degraded? (#442
  launches `agy`; the spawn context and permission flags come in slice 2.)
- Should changes to the desktop-only Antigravity modules be required to land in
  `packages/acp` first, as a review rule, until the move is done?
- Grok on a resumed node turn gets the turn's permission mode only through
  `session/load` `_meta`, the same way desktop resumes after a restart. A
  resident desktop runtime instead sends `x.ai/yolo_mode_changed` when the mode
  changes. A real check could not observe either path, because Grok made no
  permission request in default mode, even for a write outside the cwd. Slice 7
  shares the mode switch.

- How does a headless node log in to Antigravity, given that `shell.openExternal`
  doesn't exist there? Since slice 2 the node strips ambient Google credentials the
  same way desktop does (decided 2026-12-09), so today only `agy`'s own OAuth login
  (`~/.gemini`) works. One candidate is an API-key account created from the CLI.
- How long should an idle agent process live on the node, and how many can it keep
  in memory?
- `antigravity-site-customize*` and `antigravity-auto-bootstrap` have no callers
  outside tests. Delete them instead of moving them?

## Progress

- [x] #442: the node starts `agy` for `acp-antigravity`. Covered by unit tests only.
- [x] Slice 1: the node resumes the agent session across turns (Grok `session/load`,
  Antigravity `session/resume`). Checked 2026-12-09 on the MBP with real
  `grok 1.0.106` and `agy 1.5.27`: two runner turns kept the same session id,
  and the second turn recalled a word from the first.
- [x] Slice 2: the node spawns `agy` through the shared `prepareAntigravityLaunch`
  (account profile, stripped env, permission-mode flags, auth-URL filtering).
  Checked 2026-12-09 on the MBP with `agy 1.5.27` and a temporary `SUPERONE_HOME`:
  a `bypassPermissions` turn then a resumed `default` turn kept the session and
  context.
  An `auto` turn (`--sandbox`) ran a shell command, and the per-turn temp dir was gone
  after the process was killed. Linux, where nodes run, is unverified.
- [x] Slice 3: `antigravity-db-proto`, `antigravity-permission`,
  `antigravity-slash-commands`, `acp-fs` and `acp-terminals` live in `packages/acp`
  (moved as is; `GrokAskUserQuestionParams` now in `xai-elicit`). No node behaviour
  change: `antigravityPermissionRequestOptions` lives in `antigravity-protocol` and
  reaches the node in slice 4.
- [x] Slice 4: transcript, manage-task, protocol, background-task and subagent
  transcript and wake-up emitter modules live in `packages/acp`. The node applies
  `normalizeAntigravitySessionUpdate` and `antigravityPermissionRequestOptions` to
  Antigravity sessions and now passes `decisionReason` / `blockedPath` to
  permission prompts (for every ACP agent).
  Like desktop's `handleAntigravityPermissionRequest`, it sends user-input
  requests to the question UI, auto-allows what `antigravityPermissionDisposition`
  allows, and marks sandbox escapes and security warnings as needing a human.
  Desktop's host pre-decision (`decideAcpPermission`) stays desktop-only.
  Checked 2026-12-09 on the MBP with `agy 1.5.27`: a default-mode `rm -rf` reached
  `onPermission` as `Bash` with its command and decision reason, and the denial held.
- [x] Slice 5: `antigravity-background-workflow`, `-background-task`, `-subagent` and
  `-workflow-transcripts` live in `packages/acp`. Decided 2026-12-09:
  - The Antigravity workflow log parser and `normalizeWorkflowAgentState` moved down
    to `@superone/shared/workflow-log`, so `packages/acp` does not depend on
    `@superone/chat-view`; chat-view re-exports them.
  - The transcript poll in `antigravity-subagent` stays. agy reports subagents and
    background tasks only in files, and the timer runs only while one is active;
    `apps/cli/CLAUDE.md` records this as not busy polling.
  - Port: `AntigravityHostPorts.stopBashOutputWatch` (desktop binds
    `unwatchBashOutput`).
  No node behaviour change: the one-shot `run-turn.ts` does not call these trackers;
  slice 8's resident runner will.
- [x] Slice 6: `antigravity-db-usage`, `-compaction`, `-turn-thinking` and `-cli-usage`
  live in `packages/acp`; the `antigravity-usage` re-export file is gone, and
  importers name the module they use.
  - `packages/acp` depends on `better-sqlite3` like `packages/runtime` and
    `packages/cursor`: desktop and the CLI use the same library and version, and
    each host builds the native module for its own ABI (desktop through
    `electron-rebuild`, the npm CLI as an external runtime dependency).
  - Ports: `readAntigravityRateLimits` now requires `ensurePath` and
    `resolveLaunch`; desktop's `acp-usage-service` passes its shell PATH and launch
    resolver.
  - `db-usage` and `turn-thinking` have no package test of their own (their tests
    import desktop's runtime bridge); the acp typecheck shows they are Electron-free.
  No node behaviour change: nothing in `apps/cli` or `run-turn.ts` calls these
  modules yet.
- [x] Slice 7: the driver (`acp-runtime`, `antigravity-runtime-bridge`) and its
  helpers (`acp-mcp`, `acp-capabilities`, `acp-prompt`, `acp-request-error`,
  `acp-session-meta`, `acp-xai-*`, `agent-catalog`, `antigravity-steer`,
  `folder-trust`, `grok-cached-auth`, `acp-host-context`, `acp-permission-meta`,
  `antigravity-model-guard`, `antigravity-goal-tracker`) live in `packages/acp`, in
  one PR. Decided 2026-12-09:
  - Host services reach the driver as one `AcpRuntimeHost` per runtime
    (`AcpRuntimeOptions.host`), not as process-wide configuration; desktop binds
    them in `desktop-acp-runtime.ts` (`createDesktopAcpRuntime`).
  - `acp-mcp` takes `AcpMcpSources`; desktop's permission pre-decision
    (`acp-permission-preapprove`), unsaved buffers and client version stay on
    desktop behind the host.
  - The ACP and Antigravity prompt builders moved to
    `@superone/shared/superone-system-prompt`.
  - `acp-runtime-turn-failure.test.ts` runs from `packages/acp` against a test host
    (`testing/acp-runtime-host.ts`). `acp-runtime.test.ts` and the concurrent-turn,
    permission-launch and empty-catalog tests stay on desktop: they test desktop's
    binding (Grok launch, MCP config, temp SuperOne home).
  No node behaviour change. Desktop is covered by its tests; no real-agent turn was
  run for this slice.
- [ ] Slice 8.

# One Codex app-server transport for desktop and node

Status: in progress · Updated: 2026-12-12
Goal: Desktop and the remote node spawn and talk to `codex app-server` through one transport in `packages/codex`. A fix to process lifetime, writer handoff, error codes or backpressure lands once and applies to both. The node gets the same writer handoff and user-driven Force Quit that desktop got in PR #483.
Long-term docs affected: `docs/harness/codex/README.md` (integration shape table), `docs/harness/codex/contracts.md` ("One writer per thread until its process exits", "Node turn lifetime"), `docs/architecture/remote-node-service.md` if the served session operations list changes.

## Direction

- Today there are two independent clients. Desktop uses `createAppServerConnection` in `apps/desktop/src/main/codex/app-server-connection.ts`. The node uses `openCodexAppServer` in `packages/codex/src/app-server-client.ts`. They are the only places that spawn `app-server --listen stdio://`. They disagree on error shape, timeouts, close semantics, server-request handling, stderr retention, backpressure retry and writer handoff (inventory below).
- This plan moves only the transport layer: spawn, handshake, framing, request/response, notification and server-request delivery, stderr, close and exit, and the writer-handoff registry. Each client is switched over wholesale. There is no flag and no parallel transport.
- The turn logic stays where it is: desktop `codex-turn.ts` and the notification dispatcher, node `codex-turn-runner.ts`, `codex-live-turn.ts` and `runCodexAppServerTurn`. Unifying that is a separate later plan (see "Later").
- Policy stays with the callers: binary resolution, CLI `-c` overrides, environment building, `initialize` client info and capabilities, diagnostics, logging and redaction. The transport accepts them as inputs or hooks, so `packages/codex` never imports Electron or desktop modules. `repo-invariants.test.ts` already forbids relative imports across workspaces.
- Process lifetime follows the user-decides rule. Closing a connection sends SIGTERM. Nothing escalates to SIGKILL on a timer. The only SIGKILL is the user's Force Quit on a lingering SuperOne-owned process that still holds a thread's writer lock.

## Which behaviour wins

Each row is a place where the clients differ today. "Transport" means the new shared module. "Caller" means desktop or node wiring.

| Concern | Today D (desktop) / P (node) | Decision |
|---|---|---|
| Binary resolution | D resolves managed > bundled platform package > `which codex`. P only checks `existsSync`; the CLI resolves the path. | Caller. Transport takes `binaryPath`. Desktop resolution stays in desktop (it uses asar paths and `tarball-installer`). |
| Spawn options | D sets `shell` (Windows system CLI), `windowsHide`, `argv0`, and prepends to PATH. P uses an injectable `spawnFn`. | Transport takes an injectable `spawn` plus spawn options from the caller. Desktop injects `spawn` from `child_process`, so its wiring tests keep their module mock; transport tests use an injected fake child. |
| CLI args | D builds provider, account, realtime and capability-isolation overrides. P passes `cliArgs` verbatim. | Caller builds; transport appends `app-server --listen stdio://`. |
| Environment | D uses `envOverride` as-is, without merging `process.env`. Bot isolation depends on this. P always layers `buildSafeEnv` over `process.env`. | Transport takes the final env and does not merge. Desktop keeps its builders. The node keeps calling `buildSafeEnv` in its own wiring. |
| `initialize` | Different client info. D always sends `requiredHumanApproval`, P only with a native handler. Extensions and `optOutNotificationMethods` also differ. | Caller passes `initialize` params. Transport sends `initialize`, then `initialized`. |
| Init failure | D appends the stderr tail and the electron-log path. P throws `safePublicError` without stderr. | Transport throws an error that carries the stderr tail as a field, not in the message. Desktop adds the log path. The node redacts at its RPC boundary. |
| Wire shape | D omits `jsonrpc` and drops undefined params. P sends `jsonrpc: '2.0'` and `params ?? {}`. | D's shape, which matches the Codex app-server protocol. 0.177.1 accepts both shapes (step 0). |
| Write | D awaits the write callback and rejects when stdin is ended or destroyed. P writes synchronously and maps EPIPE. | D's behaviour. Write errors pass through raw; `isCodexAppServerConnectionError` matches their `EPIPE` code, so P's "broken pipe" rewording is not needed. |
| Message classification | D queues server requests together with notifications and keys responses by `String(id)`. P splits request, response and notification, and coerces response ids with `Number()`. | Responses resolve their waiters, keyed by `String(id)` (D). Notifications and server requests stay in **one ordered inbound stream**, each item tagged with its kind; desktop's dispatcher relies on strict FIFO between them. Keep the raw id of each server request for the reply. |
| Error responses | D raises `JsonRpcError(code, message)`. P raises `safePublicError`, which loses the code. | `JsonRpcError` in the transport. Writer-lock rejection, -32001 retry and resume ownership all depend on the code. The node redacts where errors leave for a remote controller. |
| Request timeouts | D: 15 s default; 70 s for `thread/start`, `thread/resume`, `plugin/reconcile`. P: 120 s default; 60 s for start/resume; 120 s for `initialize`. | One per-method table in the transport: D's values, plus 70 s for `thread/fork` and `mcpServer/tool/call` (deliberate desktop change). Callers may still pass `timeoutMs` per request. For the node this lowers the default from 120 s to 15 s for every request without an explicit `timeoutMs`, including `initialize`; step 2's audit found only MCP tool calls needing longer. The node's network-bound calls (`marketplace/add`, `plugin/install`, `externalAgentConfig/import`, `mcpServer/oauth/login`) are also sent by desktop on 15 s, and `mcpServer/resource/read` goes through the shared MCP Apps provider on both. The node turn loop has no overall deadline (contract "Node turn lifetime"), so turns are unaffected. |
| `thread/sample` cancel | D cancels on abort or timeout even before the request was sent. P cancels only after send. | D. A cancel for a request that was never sent is harmless, and keeping it avoids a desktop change. |
| User-input budget | D auto-begins only for `mcpServer/elicitation/request` and exposes begin/end to consumers. P begins when a handler exists and ends in `finally`. | Transport begins the budget when it delivers a server request that waits on a person, and ends it on reply or `serverRequest/resolved`. `beginUserInput`/`endUserInput` stay exposed for desktop's turn code. |
| Backpressure (-32001) | D retries idempotent methods 3 times with jittered backoff. P does not retry. | D, for both. Thread-owning methods stay outside the retry. |
| Notification delivery | D: pull queue, `nextNotification()` with no timeout, plus `pollNotification(ms)`. P: an `onNotification` observer that can consume, then a queue, with `nextNotification(timeout)` returning `null` when idle. | Transport offers the pull queue with an optional timeout (null when idle), and rejects on explicit close or EOF (guarded by the P test that close and EOF reject reads). An optional consuming observer covers P's use. |
| Server requests | D delivers them as notifications; consumers reply with `respond`/`respondError`. P answers inside the reader through `onNativeApproval`/`onServerRequest`, with deny, cancel and -32601 defaults and the `codexNativeApprovalResult` clamp. | Transport delivers them in the ordered inbound stream and exposes `respond`/`respondError` (D's model). P's handler routing and defaults move into a small node adapter in `packages/codex` built on that. P's deny-default and native-approval tests are the acceptance check. |
| stderr | D keeps every chunk, redacted with `redactVoiceText`; `readAppServerStderrSince` reads by offset. P keeps a rolling 8,000 characters and exposes the last 500 redacted. | An optional `stderrLimit` keeps only the tail; desktop leaves it unbounded because `readAppServerStderrSince` compares against a string baseline, and the node passes its 8,000-character limit. A redaction hook from the caller is applied on capture. |
| Diagnostics, trace, log | Desktop only (`connection-diagnostics.ts`, `trace`, electron-log). | Observer hooks on the transport (request, notification, stderr, close). Desktop wires its existing modules to them; the node wires nothing or its own logger. |
| Connection errors | D sends raw errors to `setConnectionError`; `exit` does not reject waiters. P uses `safePublicError` and rejects everything on an unexpected exit. | Reject pending waiters at reader EOF ("Codex app-server closed unexpectedly"), not on `exit`: `exit` can fire before stdout drains, which would drop trailing responses. Raw errors inside the transport. The connection-error regex is made to match every transport message. Deliberate change for the node (it rejected on `exit`), covered by a test. |
| Close and exit | D: SIGTERM, without awaiting exit or escalating; `onClosed`, `exitInfo`, connection id. P: SIGTERM, SIGKILL after 2 s, then a 500 ms grace, with `close()` resolving after exit. | D's behaviour: `close()` sends SIGTERM and resolves without waiting for exit, while `exited` is a separate promise. Thread-owning connections register a writer handoff. The node's 2 s SIGKILL escalation is removed in step 3, together with the banner and Force Quit. |
| Writer handoff | Desktop only (`threadWriterHandoffs`, `onThreadWriterWait`, `forceQuitThreadWriter`). | Moves into the transport module unchanged, so it applies to both. |
| MCP Apps catalog key | D keys both cache and invalidation on `connection.request`. P invalidates with its inner `request` closure, but the CLI caches under `live.client.request` (the handle wrapper), so invalidation never reaches the CLI cache. | Key both on the transport handle object. This fixes the node's stale catalog after `mcpServer/*/updated` and `config/mcpServer/reload`. |
| `asRecord` / `readString` | D accepts arrays and empty strings; P's private copies reject them. | The transport uses P's stricter versions internally. Desktop's exported helpers keep their behaviour in this plan. |

## Node `close()` callers once auto-kill is gone

| Caller | Owns a thread? | After the change |
|---|---|---|
| `codex-turn-runner.ts` `disposeLive` (session switch, dispose, reconnect) | Yes | SIGTERM. The next connection that resumes the thread waits through the handoff, and the user sees the banner after one second. |
| `codex-turn-runner.ts` dispose-all at node shutdown | Yes | SIGTERM to every live child; the node does not wait. Children drain and exit on their own, as they do when desktop quits (decided 2026-12-12). The handoff registry lives in process memory, so after a node restart a draining child is unknown to the new process: resume is rejected with the writer-conflict message, with no banner and no Force Quit. Desktop restart behaves the same today; accepted (decided 2026-12-12). |
| `codex-admin-service.ts`, `codex-accounts.ts`, `codex-model-catalog.ts` | No (`account/*`, `model/list`, config reads) | SIGTERM. `close()` returns promptly because it no longer awaits exit. These connections own no thread, so nothing waits on them. |
| `harness-fork.ts` | `thread/fork` owns the new thread | SIGTERM with a handoff for the forked thread. Fork does not take the source thread's lock (step 0). |
| `apps/desktop/scripts/check-codex-mcp-apps.ts`, `check-mcp-apps-oauth.ts`, `packages/codex/scripts/record-turns.ts` | Varies | SIGTERM. Scripts that must leave nothing behind await `exited` explicitly. |

## Steps

### 0. Spike: re-verify the writer lock on 0.177.1

- The writer-lock contract in `contracts.md` was observed on Codex 0.173.0. Re-run the probe on the pinned 0.177.1: lock path, rejection code and message, release on SIGTERM drain and on SIGKILL.
- In the same run, check that `thread/fork` takes or skips the source thread's lock, and that requests without the `jsonrpc` field are accepted.
- Acceptance: the contract section is updated with the 0.177.1 observation (or corrected), and the open questions in the tables above are answered.
- Progress (2026-12-12): done. 0.177.1 matches 0.173.0: `-32600` "already has an active writer" plus a stderr `ERROR`, released on exit after SIGTERM or SIGKILL. `thread/fork` of an owned thread succeeds and locks only the new thread. Both wire shapes are accepted.

### 1. Extract the transport; switch desktop

- Add `packages/codex/src/app-server-transport.ts` with the behaviour chosen above. Move the writer-handoff registry into it.
- `app-server-connection.ts` keeps binary resolution, args, env, `initialize` params and diagnostics wiring, and builds its connection on the transport. Its public API stays the same, so importers (`codex-turn.ts`, `codex-experiment-service.ts`, `codex-backend.ts`, `harness/host.ts` and the type-only importers) do not change.
- Transport-level tests move to `packages/codex` and use the injected fake child. Desktop tests keep only the wiring cases (argument order, env, PATH, diagnostics).
- Depends on PR #483 being merged.
- Acceptance: the desktop Codex tests and the new transport tests pass; full-workspace typecheck passes on CI or the MBP. Narrowed tsc missed a cross-package required field in #483. Desktop behaviour is unchanged except the rows marked "deliberate desktop change", each covered by a test.
- Progress (2026-12-12): done, uncommitted. `packages/codex/src/app-server-transport.ts` with `app-server-transport.test.ts` (19 tests); `createAppServerConnection` keeps resolution, args, env, `initialize` params and diagnostics and re-exports the moved symbols. On the MBP: desktop `vitest --changed HEAD` (269 files), the Codex package suite, `repo-invariants`, full `bun run typecheck` and ESLint on the touched files pass.

### 2. Rebuild the node client on the transport

- `openCodexAppServer` becomes node wiring on the transport: `buildSafeEnv`, the node `initialize` params, and the server-request adapter with P's handlers and defaults. Errors are redacted at the node boundary with `safePublicError`.
- Keep the node's SIGKILL escalation for now: removing it before step 3 would leave node users in a silent, unlimited wait. Fix the MCP Apps catalog key. Switch every caller in the table above at once.
- Audit node `request` call sites without an explicit `timeoutMs` (grep `client.request(` in `apps/cli` and `packages/codex`); give the ones that legitimately run long (for example MCP Apps tool calls) an explicit timeout.
- Delete `apps/cli/src/session/codex-app-server-client.ts` and its test: the re-export is imported only by that test, which duplicates the package test.
- Acceptance: `app-server-client.test.ts` (deny defaults, native approval, redaction, EOF and close rejection) and the node session tests pass, rewritten only where close semantics changed. The node's Codex turns, fork, accounts and model list work in `bun run dev:cli:lab`.
- Progress (2026-12-12): done (97785c6ff). `openCodexAppServer` is node wiring on the transport; it keeps its single reader loop that answers server requests between turns. A read-time hook was tried and dropped: with the old reader the idle-Stop and steer-split tests passed 10/10, and the idle-Stop failure was a test waiting on an already-met condition. The transport now registers a reply waiter before writing (a reply could beat the write callback). MCP Apps catalogs are keyed on the transport connection (`catalogKey` on the node handle). `mcpServer/tool/call` joined the 70 s methods; other node requests now use the 15 s default, as on desktop. The node still escalates to SIGKILL after 2 s until step 3. On the MBP the Codex package, `apps/cli` and desktop changed-file suites, full typecheck, `repo-invariants` and ESLint pass; every case of the deleted CLI client test has a counterpart in the package suite. A real 0.177.1 pass through `openCodexAppServer` on the MBP: resume while the owner is live gets `-32600`; resume right after the owner closes succeeds; with the owner stopped on SIGTERM the wait is announced after 1 s and `forceQuitThreadWriter` lets the resume through; a mid-turn SIGKILL rejects a parked `nextNotification` within 4 ms. Not yet run: `dev:cli:lab`.

### 3. Writer handoff and Force Quit on the node

- Remove the SIGKILL escalation and `killTimeoutMs` from the node close path in this step.
- `codex-turn-runner.ts` subscribes to `onThreadWriterWait` and emits `runtime_handoff` into the session's events.
- New runtime work: the node has no equivalent of desktop's `Session.getReplayEvents`. Its event log publishes live-only events (`isLiveOnlySessionEvent`) without storing or replaying them, and desktop serves late joiners by folding the replay into the snapshot (`desktop-session-reads.ts` `snapshotAt`). The node session runtime keeps the current handoff state and includes it in the session snapshot, so a controller that attaches mid-wait sees the banner.
- Serve `session.forceQuitPreviousRuntime` from the node's session operations, using the same lease mutation check as desktop. Desktop and mobile controllers already gate the button on `useEnvironmentServes` and `controlledRpc`, so no UI code changes.
- With no controller attached, the resume keeps waiting without a limit until the old process exits, and a later controller sees the banner through the replay copy (decided 2026-12-12).
- Acceptance: a node session in the lab, closed and resumed while the old app-server drains, shows the banner on desktop and on the phone. Force Quit ends the old process; Stop ends the waiting turn.
- Progress (2026-12-12): code done (this commit). The node close path only sends SIGTERM; its handle exposes `exited`, which the three scripts await before deleting their `CODEX_HOME`. A turn's resume subscribes to `onThreadWriterWait` and emits `runtime_handoff`; the Codex runner serves `session.forceQuitPreviousRuntime` (the RPC layer checks the lease). The transport now gives up a handoff wait when the request's signal aborts, so Stop ends a waiting turn on the node; desktop already raced its own abort. A thread open already sent still takes its reply, as before. Known limit: only a turn's resume shows the banner; prompt catch-up, rewind and MCP App thread opens wait silently for the drain, where the old 2 s SIGKILL used to bound them. No new snapshot code was needed: the node read model reduces live-only events too, so `session.load` carries `runtimeHandoffWaiting`, and the idle status after Stop clears it. Not yet run: the lab acceptance on desktop and the phone.

### 4. Docs and cleanup

- Update the integration shape table in `docs/harness/codex/README.md` and the "Node turn lifetime" and writer contract sections. Point the transport's code comments at them.
- Delete this plan in the same change.

## Later

- Turn logic is still split between desktop `codex-turn.ts` with its notification dispatcher, and node `codex-turn-runner.ts` with `codex-live-turn.ts` and `runCodexAppServerTurn` / `ensureCodexThread` / `steerCodexAppServerTurn`. Unifying that gets its own plan after step 3, with its own inventory. No design yet.

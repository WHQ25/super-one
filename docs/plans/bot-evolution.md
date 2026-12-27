# Bot evolution — implementation & verification ledger

Status: in progress (M11 active) · Updated: 2026-12-25
Long-term docs: [Bots](../features/bots.md), [chat core](../architecture/chat-core.md), [mobile remote control](../architecture/mobile-remote-control.md), [session continuation](../features/session-continuation.md), [desktop layout](../features/layout-control.md), [Jev fast loop](../features/jev-fast-loop.md)

## Milestone status

| Milestone | Scope | Status | Verification notes |
| --- | --- | --- | --- |
| M0 | Remove unpublished prototype, settle contracts, verify packaged TS child | Done | `packages/shared/src/bot-home.test.ts`, `ELECTRON_RUN_AS_NODE=1` TS load |
| M1 | Durable Home, tasks, invocations, interactions, change stream & auth RPCs | Done | `apps/desktop/src/main/bots/bot-home-service.test.ts`, `desktop-bot-methods.test.ts`, `database-migrations-policy.test.ts` |
| M2 | Editable forwarding `router.ts`, zero-session cold Home open, desktop/mobile send wiring, import preview boundaries | Done | `bot-home-router.test.ts`, `bot-evolution-regressions.test.ts`, `bot-import.test.ts`, `BotImportDialog.test.tsx`, `BotHomeTimeline.test.tsx` |
| M3 | Shared `@superone/runtime/bot` supervisor, packaged child entry, layout & decision bridges | Done | `packages/runtime/src/bot/`, `apps/desktop/electron.vite.config.ts`, `apps/cli/scripts/pack-npm.ts` |
| M4 | Coherent multi-file snapshot revisions, atomic working-copy publish, context policy & alternative recall | Done | `bot-home-router.test.ts` (deferred import snapshot isolation & alternative recall) |
| M5 | `bot_program` tool, synchronous & detached `askOrigin`, persisted consultation role isolation | Done | `bot-home-router.test.ts`, `bot-tool-registration.test.ts`, `bot-service.ts`, `bot-launch.ts` |
| M6 | Multi-runtime catalog, same-harness model isolation, shared task budget & cancellation tree | Done | `bot-home-router.test.ts`, `BotRuntimesPanel.tsx` + stories |
| M7 | Monotonic-cursor autonomous learning, working-copy checks, atomic publish, rollback & recovery UI | Done | `bot-learning-service.test.ts`, `bot-evolution-regressions.test.ts`, `BotLearningHistoryPanel.tsx` + stories |
| M8 | Paired node/sandbox `bot.program.*` RPC, pre-await concurrent dedup, durable node state, mobile `MobileBotHomeClient` | Done | `apps/cli/src/rpc/bot-program-handlers.test.ts`, `apps/mobile/src/bot-home-client.test.ts`, `workspace-bots.test.tsx` |
| M9 | Legacy Home session backfill wired on first Home open, idempotency & baseline schema compatibility | Done | `bot-home-migration.test.ts`, `bot-evolution-host.ts#migrateLegacyBotHome` |
| M10 | Deterministic comparison matrix & failure rehearsals; live paid-model evaluation still pending authorized eval env | Partial | `bot-evolution-matrix.test.ts` (real child processes + deterministic harnesses); live paid provider runs not yet executed |
| M11 | Unified Event Pipeline, Bot Behaviors (`behaviors/` + `pipeline.json`), reusable Actions (`actions/`), Bot KV, sandboxed dry-run & separated tests, Bot Home summary + dedicated maximized Behavior tab, updated Files tab | In progress | Final spec settled via `/grill-me`; no backward compatibility required |

## M11 — Event Pipeline, Bot Behaviors & Actions

No backward compatibility layer is required (bot evolution has not shipped).

### Five-layer Bot Home structure
- `SOUL.md`: persona and core rules.
- `memory/`: durable facts, preferences, and lessons learned.
- `skills/` (`.agents/skills/`): Markdown instructions read by Agents (`SKILL.md`).
- `actions/`: reusable executable TypeScript capabilities called on demand by Agents (`bot_action`) or Behaviors (`ctx.actions.call(...)`), with independent `actions/*.test.ts`.
- `behaviors/`: event-driven executable TypeScript behaviors plus `behaviors/pipeline.json`, with independent `behaviors/*.test.ts`.

### Minimal event set
- `message` handles Home requests. Voice, routine and room transports keep their delivery protocols and contribute summaries after completion.
- `session_settled`: `home` session rotation or `work` session completion, settled Home requests and bounded summaries (learning/review sessions are strictly excluded by the host).
- Protocol remains extensible for future events without shipping unused ones in M11.

### Pipeline semantics (`behaviors/pipeline.json`)
- One folder per behavior: `behaviors/<id>/index.ts` (exports optional `meta = { name, description }` and `run(event, ctx)`) plus `behaviors/<id>/index.test.ts`.
- Serial arrays with parallel tail blocks (strictly tree-shaped, no fan-in): `{ "message": ["topic", "send-to-home-session"], "session_settled": ["evolution"] }`. Forking uses `{ "parallel": [branch1, branch2] }`, which must be the last item in its array. Validation rejects duplicate IDs and non-final `parallel` blocks.
- No `blocking` / `async` / `mode` / `patch` / `readOnly` concepts.
- Copy-on-fork `ctx.state`: nodes receive a frozen snapshot inherited along their branch and may return `{ state: { ... } }` to pass values downstream without sibling races.
- Returning `{ stop: true }` (or `{ action: 'stop' }`) halts that branch's own remaining steps; `{ "id": "<id>", "enabled": false }` transparently **bypasses** only that node while forwarding `state` downstream.
- Dispatch to the active home session is an explicit behavior (`behaviors/send-to-home-session/index.ts`) calling `ctx.home.send(...)`; direct replies call `ctx.home.reply(...)`.
- No host-imposed learning threshold setting: `behaviors/evolution/session_settled.ts` owns its own threshold logic (`const SESSION_THRESHOLD = 5`) and embeds the `<superone-bot-evolution-guide>` prompt (shared with `buildBotEvolutionGuide` in `packages/runtime/src/bot/behavior-templates.ts`).

### Runtime safety, errors & logs
- Invalid or unhandled pipelines fall back to the default agent until an observed effect. After an effect, surface the failure to avoid duplicate dispatch.
- No silent auto-rollback: runtime failures stay visible with error details and logs so the user decides whether to fix or manually roll back to an earlier revision.
- Run logs have no host-imposed hard cap; retention/cleanup is controlled by behaviors (with query/clear APIs for UI).
- Host hard-guards: learning/review sessions never emit `session_settled`; paired nodes and sandboxes expose learning as unavailable until they provide an execution capability. Ordinary messages stay on the owning node.

### Autonomous evolution & mandatory publish gate
- Learning may edit any file under `behaviors/` (including `pipeline.json`) and `actions/`.
- Sandboxed dry-run uses an in-memory mock `ctx` (simulates KV writes, records intended replies/actions/learning/handoffs without real side effects) and returns a structured trace.
- Separated tests & publish gate:
  - Changes touching `actions/` must pass `actions/*.test.ts`, schema/import checks, and action dry-run.
  - Changes touching `behaviors/` or `pipeline.json` must pass `behaviors/*.test.ts`, schema/import checks, and behavior dry-run.
- Atomic snapshots cover `behaviors/` + `actions/` together to avoid interface skew.

### Default behaviors
- `behaviors/topic/index.ts` (`message`): reads `currentTopic` KV and uses `ctx.decisions.boolean()` to decide `state: { newSession: true }`; fails safe when no decision model is configured or result is `unresolved`.
- `behaviors/send-to-home-session/index.ts` (`message`): explicitly dispatches the message and branch `ctx.state` to the active home session via `ctx.home.send(...)`.
- `behaviors/evolution/index.ts` (`session_settled`): tracks unique `home` and `work` session IDs in `evolution.pendingSessions` KV and calls `ctx.sessions.spawn({ prompt, title, sources })` every `SESSION_THRESHOLD = 5` sessions (no decision-model dependency).

### UI surfaces
- **Bot Home intro card**: compact summary line showing counts of enabled Behaviors, Actions, and Skills; clicking Behaviors/Actions opens a dedicated maximized **Behavior** tab (not placed inside Bot Settings).
- **Behavior tab** (maximized):
  - Single-event flowchart view (`message`, `session_settled`) with contour-packed SVG tree layout, uniform fixed-size node cards (`216×76`), solid borders, name + 2-line description with overflow-only tooltip, and animated edge flow.
  - Header shows version badge/dropdown (`vN ▾`), `pipeline.json` shortcut, test runner, and refresh button (no top error banner, no header logs/history buttons).
  - Clicking an Event node opens its payload documentation with syntax-highlighted TypeScript definitions.
  - Clicking a Behavior node opens the inspector with `enabled` toggle, source link, dry-run trace, paired `index.test.ts` trigger/result, runtime error details, and per-node recent run logs with clear action.
  - Separate **Actions** tab with `actions/*.test.ts` trigger/result, dry-run, and source file link.
- **Files tab (`BotFriendlyFileTree`)**: lightweight five-layer grouping (`Shared`, `Profile`, `Memory`, `Behaviors`, `Actions`, `Skills`, `Projects`), hiding internal metadata dirs and folding `*.test.ts` under their paired item.

### Naming refactor
- Full repo rename (no compatibility aliases): `behaviors/` + `actions/` replace `system-one/` + `system-one/skills/`; `bot_behavior` / `bot_action` replace `bot_program`; `bot.behavior.*` replaces `bot.program.*`.

## Known open limits

- Independently audited and signed off across 8 review rounds (`21` test files / `150` tests passing across Desktop, Shared, CLI, and Mobile, using real program child processes, crash snapshots, SQLite databases, and deterministic harness fixtures; `desktop:node`, `@superone/runtime`, `@superone/cli`, and `apps/mobile` typechecks all pass with 0 errors).
- Live provider / paid model quality and latency benchmarks (M10) and physical iOS/Android end-to-end smoke checks have not been executed in this local sandbox.
- One pre-existing `typecheck:web` diagnostic from HEAD (`BotCreateDialog.tsx:275`) remains outside this feature's scope.

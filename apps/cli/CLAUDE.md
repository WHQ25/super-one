# CLI guidance

Headless SuperOne node: authenticated HTTP/WebSocket RPC, projects/files/git,
control leases, sessions, and harness execution. Root repository rules apply.

## Ownership and behavior

- Production `session.*` RPC uses `createProductionTurnRunner` in
  `src/session/codex-turn-runner.ts`: Claude/Codex runners plus ACP, OpenCode,
  and Cursor package adapters. Inspect that dispatcher for current support.
  Simulation is opt-in for tests (`allowSimulatedFallback: true`); missing
  production binaries or unsupported harnesses fail closed.
- ACP sessions (`acp-grok`, `acp-antigravity`, `acp`) run on the driver desktop
  uses: `@superone/acp/resident-runner` keeps one agent process per session,
  bound to `src/session/node-acp-runtime-host.ts`. Like the other resident
  harnesses it reports to the idle reaper (`listActiveRuntimes`), and the next
  turn resumes the agent session. Host differences are in the
  [Grok ownership table](../../docs/harness/acp-grok/README.md#protocol-layer-ownership).
- `HarnessManager` persists installation readiness. The advertised harness list
  includes enabled, ready harnesses; `session.create` checks readiness.
  Catalog id `acp-grok` and session id `acp` are different contracts.
- Claude/Codex readiness recognizes CLI login stores belonging to the node
  user on that machine, including custom config homes and macOS Keychain.
  `superone harness enable claude|codex` applies that login. `superone harness
  probe <id>` checks it again. This is not a controller credential. Managed
  executable installation does not require a separate SuperOne provider login.
- `@superone/runtime/session` owns lifecycle, leases, event persistence, and
  permission waiters. CLI supplies SQLite and environment ports. Structured
  events and legacy deltas must not emit the same text twice.
- Permission responses settle once. Permission, question, and plan prompts have no
  deadline (desktop parity); interrupt/close deny pending work and emit terminal
  events. Do not introduce busy polling or a second permission path. Reading an
  agent's on-disk transcripts on a timer only while its subagents or background
  tasks run (`antigravity-subagent`) is not busy polling: the agent emits no events
  for them.
- Remote capabilities go through CLI RPC → environment gateway → renderer by
  `connectionId`. Remote project keys must not reach a local SessionManager path.
- Bots live on the desktop. A node runs the sessions of a bot bound to it:
  `session.create` with `bot: { botId, role }` marks them (`botOwner`, with the
  prompt kept for restarts), and those sessions, except `work`, get
  `notify_user` as a Host Action. The catalog otherwise leaves out the bot tools
  (`DESKTOP_ONLY_SUPERONE_TOOL_NAMES`). The node runs a bound bot's routines
  (`automation.create` with `bot`, run by `AutomationService`) and holds its
  work sessions to its home (`src/session/bot-launch-policy.ts`).

## Find the relevant code

| Area | Entry |
|---|---|
| Commands, startup, pairing | `src/cli.ts` |
| Shared RPC families and host ports | `packages/runtime/src/server/rpc-dispatch.ts`, `rpc-context.ts` |
| CLI-only RPC families and wiring | `src/rpc/handlers.ts` |
| HTTP health and authenticated WebSocket | `src/server/node-server.ts` |
| Files and git | `src/workspace/` |
| Sessions and runner wiring | `src/session/`, `packages/runtime/src/session/` |
| npm package (`@super-one/cli`) | `scripts/pack-npm.ts` |
| Local/Docker verification | [labs.md](docs/agent-reference/labs.md) |

## Commands and verification

From the repository root, use `bun run dev:cli` for a foreground node or
`bun run dev:cli:lab` for the local lab. Use `bun run dev:cli:lab:restart` after
runtime changes when testing that lab; neither local nor Docker labs hot-reload.
Use Docker only when the task needs its Linux/SSH environment.

Run targeted Vitest files from `apps/cli` for the changed RPC/runner behavior;
`bun run test:cli` is the full CLI suite and follows the root explicit-request rule.
Packaging commands live in `apps/cli/package.json`; publishing follows the
repository release skill. Do not infer permission to restart unrelated nodes or
publish from permission to edit source.

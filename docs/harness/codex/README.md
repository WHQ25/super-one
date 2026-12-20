# Codex integration

Pin: `@openai/codex` `0.179.0` · Ledger version: `0.179.0` · Last updated: 2026-12-20

## Upstream

- Package: [`@openai/codex`](https://www.npmjs.com/package/@openai/codex) (npm wrapper
  around the Rust `codex` binary). Stable releases only; `-alpha` builds are not followed.
- Changelog: [openai/codex releases](https://github.com/openai/codex/releases) (`rust-v<version>` tags).
- Surface source: the app-server JSON-RPC protocol. `codex app-server generate-json-schema`
  (and `--experimental`) from the pinned binary; read the tag, not a local `main` checkout.
  The ledger splits stable and experimental `ClientRequest`, `ServerRequest` and
  `ServerNotification`; check it with `bun scripts/harness-api-inventory.ts codex`.

## Integration shape

Desktop and the remote node spawn `codex app-server` through one transport,
`packages/codex/src/app-server-transport.ts`, and speak JSON-RPC over stdio
with `experimentalApi` enabled. The transport owns the process, the handshake,
request deadlines (15 s; 70 s for thread opens, `plugin/reconcile` and
`mcpServer/tool/call`), the `-32001` retry for idempotent reads, the
user-input budget and the thread writer handoff. Each side keeps its own
policy: binary resolution, CLI overrides, environment, `initialize` params,
diagnostics and redaction. Closing an app-server only sends SIGTERM; see the
[writer contract](contracts.md#one-writer-per-thread-until-its-process-exits).

| Runtime | Entry | Notes |
|---|---|---|
| Desktop sessions | `apps/desktop/src/main/session/backends/codex-backend.ts`, `apps/desktop/src/main/codex/app-server-connection.ts` | Thread and turn lifecycle, server requests; desktop wiring on the transport |
| Shared core | `packages/codex/src` | `app-server-transport.ts`, `agent-event-mapper.ts`, per-version protocol shims (`protocol-v154.ts`, …), `fork-thread.ts` |
| Remote node | `apps/cli/src/session/codex-turn-runner.ts`, `packages/codex/src/app-server-client.ts` | Node wiring on the transport: server-request defaults, notification queue, redacted errors |

Prompt suggestions share `packages/codex/src/prompt-prediction.ts` and
`packages/codex/src/prompt-sample.ts` across desktop and remote node connections.
After a successful root turn, and when an idle composer opens a thread whose
latest turn already finished, SuperOne calls experimental `thread/sample` with
its own prompt and emits the existing `prompt_suggestion` event. Desktop ghost
text / Tab-to-fill and mobile tappable rows are unchanged. The sample is
cancelled when the user sends again, the thread is compacted, or the connection
is disposed. Plan mode and custom base URLs stay on the notification receiver.
`thread/prediction/request` is not called. See
[prompt-prediction.md](prompt-prediction.md) and the
[prediction contract](contracts.md#prediction-protocol-declarations-do-not-imply-a-working-suggestion-engine).

Desktop and production remote-node connections declare `requiredHumanApproval`
and present `humanCommand` checkpoints as fresh one-time decisions, including
resume replay. Native command/file and managed network approvals use the existing
lease-gated permission UI on the controlling desktop or phone. The node verifies
child-thread ancestry, serializes native prompts and retains its session-owned
handler for child and voice work between text turns. Provider resolution, Stop
and connection loss clear pending requests without late acceptance. Administrative
clients without a native handler omit the capability. See the
[0.167.0 upgrade follow-up](upgrades/0.167.0.md#8-remote-native-approval-completion).

## Pin locations

| Location | What |
|---|---|
| `apps/desktop/package.json` | `@openai/codex` dependency |
| `packages/runtime/src/harness/managed-official.ts` | `OFFICIAL_CODEX_NPM_VERSION`, the managed install |

`packages/runtime/src/harness/managed-official-lockstep.test.ts` keeps them equal.

## Documents

- [multi-account.md](multi-account.md) — ChatGPT accounts bound per conversation
- [prompt-prediction.md](prompt-prediction.md) — `thread/sample` prompt suggestions and the earlier fork-generation notes
- [api-surface.md](api-surface.md) · [contracts.md](contracts.md) · [backlog.md](backlog.md)
- [upgrades/](upgrades/) — `0.147/` and `0.154/` are multi-part plans written in Chinese
  before this folder existed.

## Version history

| Version | Date | Status | Upgrade doc | Commit |
|---|---|---|---|---|
| 0.179.0 | 2026-12-20 | executed | [0.179.0](upgrades/0.179.0.md) | — |
| 0.177.1 | 2026-12-11 | executed | [0.177.1](upgrades/0.177.1.md) | — |
| 0.173.0 | 2026-12-04 | executed | [0.173.0](upgrades/0.173.0.md) | — |
| 0.171.0 | 2026-11-22 | executed | [0.171.0](upgrades/0.171.0.md) | — |
| 0.169.0 | 2026-11-15 | executed | [0.169.0](upgrades/0.169.0.md) | — |
| 0.167.0 | 2026-11-06 | executed | [0.167.0](upgrades/0.167.0.md) | — |
| 0.165.0 | 2026-10-29 | executed | [0.165.0](upgrades/0.165.0.md) | — |
| 0.163.0 | 2026-10-17 | executed | [0.163.0](upgrades/0.163.0.md) | — |
| 0.162.1 | 2026-10-11 | executed | [0.162.1](upgrades/0.162.1.md) | — |
| 0.160.0 | 2026-10-05 | executed | [0.160.0](upgrades/0.160.0.md) | — |
| 0.159.0 | 2026-09-30 | executed | [0.159.0](upgrades/0.159.0.md) | — |
| 0.155.1 | 2026-09-22 | executed | — | `a9291b513` |
| 0.154.0 | 2026-09-12 | executed | [0.154](upgrades/0.154/README.md) | `18654457f` |
| 0.153 | 2026-09-04 | executed | — | `92622b658` |
| 0.149 | 2026-08-22 | executed | — | `f53bfa2a0` |
| 0.147.0 | 2026-08-14 | executed | [0.147](upgrades/0.147/README.md) | `04d46bdcd` |
| 0.146.1 | 2026-08-06 | executed | — | `bf57d2e14` |

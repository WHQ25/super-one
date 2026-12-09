# Grok (ACP) integration

Pin: `@agentclientprotocol/sdk` `2.12.1` · Ledger version: not started ·
Last updated: 2026-12-03

## Upstream

- Protocol: [Agent Client Protocol](https://agentclientprotocol.com) through
  `@agentclientprotocol/sdk`, plus xAI's `_x.ai` extension notifications.
- Runtime: the user's own `grok` binary (Grok Build), launched as an ACP agent; SuperOne
  does not pin it. Each source check is still an upgrade doc. The version is
  `xai-grok-version`'s crate version plus the grok-build commit that was read
  (`<crate>+<shortsha>`). A release binary stamps `GROK_VERSION` and can be ahead
  of that crate version; record both when they differ.
- The SDK dependency is a caret range. Pin it exactly before starting a ledger.
  That pin is separate from the grok-build upgrade trail.

## Integration shape

| Runtime | Entry | Notes |
|---|---|---|
| Desktop sessions | `apps/desktop/src/main/session/backends/acp-backend.ts`, `packages/acp/src/acp-runtime.ts` | Resident session: steer, fork, cancel fallback, host fs/terminals |
| Node turns | `packages/acp/src/run-turn.ts` | Spawns one agent process per turn |
| Protocol layer (both hosts) | `packages/acp/src` | `agent-event-mapper.ts`, `tool-normalization.ts`, `tool-result-map.ts`, `config-map.ts`, `permission-map.ts`, `process.ts`, `xai-event-map.ts`, `xai-state.ts`, `xai-elicit.ts` |
| Runtime discovery | `packages/runtime/src/harness/grok-runtime.ts` | Resolves `grok` |

### Protocol layer ownership

`packages/acp` owns the resident ACP driver (`acp-runtime`), ACP mapping, tool
normalization, config parsing, permission mapping, process spawn, session
load/resume (`session-resume`) and xAI notification state. Desktop deep-imports
these modules (`@superone/acp/<file>`) and keeps its session backend
(`acp-backend.ts`) and Electron glue; `desktop-acp-runtime.ts` binds the driver's
host.
Change ACP protocol behaviour in the package, not in desktop.

Host differences are options, not copies:

| Option | Desktop | Node |
|---|---|---|
| `AcpKnownToolCalls` (`MapSessionUpdateOptions.knownToolCalls`) | One per runtime, spanning turn and wake scopes | One per `createAcpAgentEventMapper` |
| `yoloBaseline` | Tracked Ask/Auto/Always mode | The turn's permission mode |
| `hostHandlesModelsUpdate`, `hostHandlesInterjections` | `true`: the runtime refreshes the model cache, the backend echoes interjections | unset: the mapper emits `acp_models` and `user_message_appended` |
| `MapPermissionRequestOptions` | Antigravity raw-input rewrite and security warning (`antigravityPermissionRequestOptions`) for every agent | The same options for Antigravity sessions |
| `SpawnAcpProcessOptions.log`, `createXaiCorrelationState({ debug })` | Main-process logger | none |
| `AcpRuntimeHost` (`AcpRuntimeOptions.host`) | `desktopAcpRuntimeHost`: main-process logger and event trace, shell PATH, harness launch resolvers and CLI version checks, MCP config sources, permission pre-decision, live Bash view, unsaved editor buffers, main-thread guard | Not bound yet (slice 8) |
| `AntigravityUsageReadDeps` (`readAntigravityRateLimits`) | Login-shell PATH and the desktop `agy` launch resolver | Not called yet |
| `AntigravityHostPorts` (`configureAntigravityHost`) | `safeStorage` cipher for API keys; stops the bash-output log tail when a background Bash task ends | Plaintext keys; no log tail |

Node reopens the previous turn's agent session the same way desktop does, and
launches `agy` through the shared Antigravity profile and launch modules. It
normalizes Antigravity tool updates and permission prompts with the shared
`antigravity-protocol`. The background-task, subagent and workflow trackers are
in `packages/acp`, as are the usage, compaction and turn-thinking readers, but only
desktop's resident runtime drives them; elicitation is still desktop-only
([parity plan](../../plans/acp-node-parity.md)). `acp-fs` and
`acp-terminals` are in `packages/acp`, but node still advertises no fs/terminal
client capabilities to non-Grok agents.

## Pin locations

| Location | What |
|---|---|
| `packages/acp/package.json` | `@agentclientprotocol/sdk` |
| `apps/desktop/package.json` | `@agentclientprotocol/sdk` |

## Documents

- Runtime contracts: [grok-acp-permissions.md](grok-acp-permissions.md),
  [grok-build-parity.md](grok-build-parity.md),
  [grok-xai-ext-notifications.md](grok-xai-ext-notifications.md)
- [api-surface.md](api-surface.md) · [contracts.md](contracts.md) · [backlog.md](backlog.md)
- Upgrade docs: [upgrades/](upgrades/) — one file per grok-build revision that was read

## Version history

| Version | Date | Status | Upgrade doc | Commit |
|---|---|---|---|---|
| ACP SDK 2.12.1 | 2026-12-03 | executed | [sdk-2.12.1](upgrades/sdk-2.12.1.md) | |
| grok 1.0.46 installed | 2026-10-04 | not in the public source | — | `2765805b9442` is not in the local clone or on `origin` |
| grok 1.0.45 (2bdd1d6a) | 2026-10-04 | executed | [1.0.45+2bdd1d6a](upgrades/1.0.45+2bdd1d6a.md) | public `origin/main` that was read; crate `1.0.45`; `SOURCE_REV` `559751fd` |
| grok 1.0.32 (48271133) | 2026-10-04 | planned | [1.0.32+48271133](upgrades/1.0.32+48271133.md) | stale checkout that was read; 6 commits behind `origin/main` |

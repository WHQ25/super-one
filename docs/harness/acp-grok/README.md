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
| Node sessions | `packages/acp/src/resident-runner.ts`, `apps/cli/src/session/node-acp-runtime-host.ts` | Same driver as desktop, one agent process per session: steer, interrupt, rewind, idle release |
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

Both hosts run the same driver. Host differences are ports and options, not copies:

| Port or option | Desktop | Node |
|---|---|---|
| `AcpRuntimeHost` (`AcpRuntimeOptions.host`) | `desktopAcpRuntimeHost`: main-process logger and event trace, shell PATH, harness launch resolvers and CLI version checks, MCP config sources, permission pre-decision, live Bash view, unsaved editor buffers, main-thread guard | `createNodeAcpRuntimeHost`: warnings and errors to the console, the launch the router already resolved, the same CLI version checks, SuperOne's host-action MCP over loopback HTTP plus a bound bot's MCP servers; no user MCP config, pre-decision, Bash view, buffers or guard |
| `MapPermissionRequestOptions` | Antigravity raw-input rewrite and security warning (`antigravityPermissionRequestOptions`) for every agent | The same options for Antigravity sessions |
| Session control | `acp-backend.ts`: live model, effort, MCP login and reconnect, fork, `/compact` | `resident-runner.ts`: applies the turn's permission mode and model before each prompt; restarts the agent with resume when the launch, session append, extra roots or session MCP servers change |
| `AntigravityUsageReadDeps` (`readAntigravityRateLimits`) | Login-shell PATH and the desktop `agy` launch resolver | Not called |
| `AntigravityHostPorts` (`configureAntigravityHost`) | `safeStorage` cipher for API keys; stops the bash-output log tail when a background Bash task ends | Plaintext keys; no log tail |

Both auto-trust the folder (`x.ai/folderTrust`): adding the project is the trust
decision. Both hold the session status at `background` while a monitor or
background Bash runs (`MonitorSessionHold`). The node's idle reaper releases an
agent through `listActiveRuntimes` / `disposeSession` like other resident
harnesses; the next turn resumes the agent session.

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

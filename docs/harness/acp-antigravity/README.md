# Antigravity (ACP) integration

Minimum external CLI version: `agy >= 1.5.26` (`@agentclientprotocol/sdk` `2.12.1`) ·
Last updated: 2026-12-10

## Upstream

- Protocol: [Agent Client Protocol](https://agentclientprotocol.com) through
  `@agentclientprotocol/sdk`.
- Runtime: External Antigravity CLI (`agy acp`), minimum version enforced via `EXTERNAL_CLI_MIN_VERSIONS['acp-antigravity'] = '1.5.26'`.

## Integration shape

| Runtime | Entry | Notes |
|---|---|---|
| Desktop sessions | `apps/desktop/src/main/session/backends/acp-backend.ts` | Shared ACP session backend with `acpAgentId: 'antigravity'` |
| Desktop ACP runtime | `packages/acp/src/acp-runtime.ts`, `packages/acp/src/antigravity-runtime-bridge.ts`, `packages/acp/src/antigravity-protocol.ts` | Handles JSON-RPC filtering, models, effort config options, auth methods, and `agent_ask_user` permissions |
| Node sessions | `packages/acp/src/resident-runner.ts` | The same driver and bridge on a resident agent; a permission-mode change that alters `agy`'s launch flags restarts the agent and resumes the session |
| Shared ACP protocol layer | `packages/acp/src` | The driver, the Antigravity bridge, protocol, launch, transcript, task, usage and compaction modules, shared with node; see [Grok protocol layer ownership](../acp-grok/README.md#protocol-layer-ownership). Desktop keeps the Electron and desktop-variant parts in `apps/desktop/src/main/acp`: sign-in (`antigravity-auth-*`), the swarm board, `antigravity-mcp-config` (removes legacy global MCP entries) and host setup. |
| Profile & launch | `packages/acp/src/antigravity-launch.ts`, `antigravity-profile.ts`, `antigravity-account-store.ts`; the API-key cipher port in `antigravity-host.ts` (desktop binds `safeStorage` in `apps/desktop/src/main/acp/antigravity-host-setup.ts`) | Shared by desktop and node: isolated `GEMINI_HOME` profile, 4 auth methods, stripped ambient Google env, permission-mode launch flags, auth-URL lines kept off the NDJSON stream |
| Interactive login | `apps/desktop/src/main/acp/antigravity-auth-service.ts` | Desktop-only browser OAuth interception |
| Runtime delivery | `packages/runtime/src/harness/antigravity-runtime.ts` | Resolves the user-installed `agy` CLI on PATH or known bin dirs (no download); migrates a saved legacy `agy_acp_server` command |
| Usage quota probe | `packages/acp/src/antigravity-cli-usage.ts`, `packages/runtime/src/usage/antigravity.ts` | `agy usage --json` CLI probe and quota summary parser |

## Pin locations

| Location | What |
|---|---|
| `packages/shared/src/environment/external-cli-install.ts` | `EXTERNAL_CLI_MIN_VERSIONS['acp-antigravity'] = '1.5.26'` |
| `packages/acp/package.json` | `@agentclientprotocol/sdk` |
| `apps/desktop/package.json` | `@agentclientprotocol/sdk` |

## Documents

- [api-surface.md](api-surface.md) · [contracts.md](contracts.md) · [backlog.md](backlog.md)

## Version history

| Version | Date | Status | Upgrade doc | Commit |
|---|---|---|---|---|
| 1.3.0 | 2026-11-03 | executed | — | Initial Antigravity ACP harness integration |
| >= 1.5.16 | 2026-11-27 | executed | — | Enforced external CLI minimum version gate and retired legacy `< 1.5.15` transcript-wakeup workaround |
| >= 1.5.22 | 2026-12-02 | executed | — | Switched quota probe to `agy usage --json` and bumped minimum external CLI version to `1.5.22` |
| ACP SDK 2.12.1 | 2026-12-03 | executed | [acp-grok sdk-2.12.1](../acp-grok/upgrades/sdk-2.12.1.md) | Shared ACP SDK bump; `agy` minimum unchanged |
| >= 1.5.26 | 2026-12-10 | executed | — | `session/new` MCP servers load lazily; SuperOne MCP moved from the global `mcp_config.json` back to `session/new` ([contract 17](contracts.md#17-session-mcp-servers-load-lazily-from-1526-and-legacy-global-superone-entries)) |

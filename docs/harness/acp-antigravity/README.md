# Antigravity (ACP) integration

Minimum external CLI version: `agy >= 1.5.22` (`@agentclientprotocol/sdk` `2.12.1`) ·
Last updated: 2026-12-03

## Upstream

- Protocol: [Agent Client Protocol](https://agentclientprotocol.com) through
  `@agentclientprotocol/sdk`.
- Runtime: External Antigravity CLI (`agy acp`), minimum version enforced via `EXTERNAL_CLI_MIN_VERSIONS['acp-antigravity'] = '1.5.22'`.

## Integration shape

| Runtime | Entry | Notes |
|---|---|---|
| Desktop sessions | `apps/desktop/src/main/session/backends/acp-backend.ts` | Shared ACP session backend with `acpAgentId: 'antigravity'` |
| Desktop ACP runtime | `apps/desktop/src/main/acp/acp-runtime.ts`, `apps/desktop/src/main/acp/antigravity-runtime-bridge.ts`, `apps/desktop/src/main/acp/antigravity-protocol.ts` | Handles JSON-RPC filtering, models, effort config options, auth methods, and `agent_ask_user` permissions |
| Shared ACP protocol layer | `packages/acp/src` | Session-update mapping, tool normalization, config parsing, permission mapping and process spawn shared with node; see [Grok protocol layer ownership](../acp-grok/README.md#protocol-layer-ownership). The Antigravity protocol modules stay desktop-only. |
| Profile & auth | `apps/desktop/src/main/acp/antigravity-profile.ts`, `apps/desktop/src/main/acp/antigravity-auth-service.ts` | Isolated `GEMINI_HOME` profile, 4 auth methods, browser OAuth interception |
| Runtime delivery | `packages/runtime/src/harness/antigravity-release.ts`, `packages/runtime/src/harness/antigravity-runtime.ts`, `packages/runtime/src/harness/antigravity-zip.ts` | SHA-256 verified ZIP download and extraction |
| Usage quota probe | `apps/desktop/src/main/acp/antigravity-cli-usage.ts`, `apps/desktop/src/main/acp/antigravity-usage.ts` | `agy usage --json` CLI probe and quota summary parser |

## Pin locations

| Location | What |
|---|---|
| `packages/shared/src/environment/external-cli-install.ts` | `EXTERNAL_CLI_MIN_VERSIONS['acp-antigravity'] = '1.5.22'` |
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

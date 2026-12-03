# ACP TypeScript SDK `@agentclientprotocol/sdk` 1.4.0 → 2.12.1

Status: executed · Date: 2026-12-03 · Shared by [acp-grok](../README.md) and [acp-antigravity](../../acp-antigravity/README.md)

## 1. Scope

Move `packages/acp` and `apps/desktop` from `^1.4.0` (installed 1.4.0) to an
exact `2.12.1` pin (2026-12-03). The 1.x line stopped at 1.9.0 (2026-10-16);
2.x is the maintained line. `PROTOCOL_VERSION` is still `1` in every release,
so the wire protocol to Grok and `agy` does not change; ACP v2 is reachable only
through `/experimental/v2`, which SuperOne does not import.

## 2. Upstream changes

| Version | Change | Tag | Note |
|---|---|---|---|
| 1.5–1.9 | Schema v1.21 → v1.26: `notice`, `subagent_update`, `session_message(_chunk)` updates; `clientCapabilities.subagents`, `session.notices`; `systemPrompt` on `session/new` | [none] | Additive and capability-gated; not advertised by the host |
| 1.5.1 | Incoming messages capped at 32 MiB | [none] | Far above observed traffic |
| 2.0.0 | `ClientSideConnection`, `AgentSideConnection`, `Client`/`Agent`, `createLegacyAgent` removed | [none] | SuperOne already uses the `client()` / `methods` app API |
| 2.0.0 | Root import exposes the stable v1 schema only; unstable features move to `/unstable`; incoming params parsed with the stable schema | [none] | Every method SuperOne calls is in the stable list |
| 2.0.0 | Unversioned JSON schema export removed; peers `zod ^3.25.76 \|\| ^4`, optional `@modelcontextprotocol/server` | [none] | zod 4.4.3 satisfies it |
| 2.1–2.2 | `RequestError.sessionNotFound`; `ActiveSession.configOptions` tracks config updates | [none] | Candidates |
| 2.4 | Callers can stop waiting on a cancelled request | [none] | Candidate |
| 2.8–2.9 | Notifications before peer stream close are dispatched; messages dispatched in arrival order; queued messages delivered before a read failure | [benefit] | May remove the early `available_commands_update` race in [antigravity contracts](../../acp-antigravity/contracts.md) §6 (not re-tested) |

## 3. Surface diff

Imported symbols all still exist. `PromptResponse.usage` is unstable-only in
2.x, but Antigravity reads usage through its own `usage?: unknown` shape, and
responses to host requests are not schema-validated. Grok's
[API ledger](../api-surface.md) covers model discovery/control only; its rows
are unchanged.

## 4. Required changes

| Upstream change | SuperOne change |
|---|---|
| Pin 2.12.1 | Exact pin in `packages/acp` and `apps/desktop`, lockfile |

## 5. Adopted capabilities

- [VERIFY] Initialize, authenticate, session new/load/prompt/cancel/setMode/setConfigOption, fs, terminal and elicitation flows.
- [DEFERRED] Subagent updates, notices, `systemPrompt`, `RequestError.sessionNotFound` — useful once Grok or `agy` emit them.

## 6. Verification

Checked on 2026-12-03 against the installed package. No live Grok or `agy` run.

```bash
cd packages/acp && ../../node_modules/.bin/tsc --noEmit -p tsconfig.json && ../../node_modules/.bin/vitest run
# exit 0; 13 files, 92 tests passed
cd apps/desktop && ../../node_modules/.bin/vitest run --testTimeout=60000 src/main/acp/{acp-runtime,acp-runtime-concurrent-turn,acp-runtime-turn-failure,acp-event-map,acp-request-error,acp-fs,acp-terminals,acp-auth,acp-interactive-auth,antigravity-protocol,antigravity-slash-and-usage,antigravity-subagent,acp-xai-extensions,acp-xai-session-ops,acp-session-meta}.test.ts
# 15 files, 306 tests passed
```

## 7. Follow-ups

- Live smoke of Grok and `agy` (load, steer, usage, elicitation) on the next desktop build.

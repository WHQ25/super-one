# LLM proxy transformer convergence

Status: draft · Updated: 2026-12-03

## Context

When a credential speaks only OpenAI Chat Completions, SuperOne puts a loopback
proxy in front of the harness. The proxy converts Anthropic Messages (Claude) and
OpenAI Responses (Codex) to Chat Completions. Each host has its own copy of the
protocol transformers:

| Host | Process model | Server | Transformers |
|---|---|---|---|
| Desktop | `llm-proxy-manager.ts` forks `llm-proxy-entry.js` as a child process per upstream (Node runtime from `getNodeRuntime('llm-proxy')`, `argv0` process title, IPC `listening`/`busy`, restarts on crash, 5 min idle sweep) | `@musistudio/llms` (Fastify) | Codex: desktop `providers/codex-responses` registered into musistudio. Claude: musistudio's built-in `openai,reasoning` chain plus desktop's `OpenAiNormalizedTrace` / `OpenAiReasoningDiagnostic` |
| Node / CLI | `packages/runtime/src/llm-proxy/manager.ts`, in process, single-flight `ensureProxy` | Native `node:http` (`server.ts`) | Runtime `claude-messages` and `codex-responses` via `forward()` |

The runtime manager's header comment already states the intended split: keep
the process lifecycles separate (desktop needs process isolation and Event
Trace; node needs no Electron) and later share the protocol transformers by
importing them from runtime into desktop. That second step never happened.

### Why `providers/` has its own build entry

`electron.vite.config.ts` lists `llm-proxy-entry` as its own Rollup input because
the manager runs it with `fork(join(__dirname, 'llm-proxy-entry.js'))`. It is a
child-process entry, not a worker. The same config bundles every `@superone/*`
workspace package into main instead of externalizing it (see the comment above
`mainExternalDeps`). So the entry can import `@superone/runtime/llm-proxy/...`
like the other 290 main files that import `@superone/runtime`. Only
`@musistudio/llms` stays external; the entry loads it with `createRequire`.

## Findings

### File comparison (desktop `apps/desktop/src/main/providers/` vs `packages/runtime/src/llm-proxy/`)

| File | Status | Difference |
|---|---|---|
| `claude-messages/capabilities.ts` | identical | |
| `claude-messages/helpers.ts` | identical | |
| `claude-messages/request.ts` | identical | |
| `claude-messages/request.test.ts` | identical | |
| `claude-messages/response.ts` | identical | |
| `claude-messages/response.test.ts` | identical | |
| `claude-messages/stream.ts` | identical | |
| `claude-messages/stream.test.ts` | identical | |
| `codex-responses/helpers.ts` | identical | |
| `codex-responses/reasoning.ts` | identical | |
| `codex-responses/reasoning.test.ts` | identical | |
| `codex-responses/response.test.ts` | identical | |
| `codex-responses/stream.test.ts` | identical | |
| `claude-messages/transformer.ts` | drifted (14 lines) | Desktop adds four Event Trace `trace()` calls in `forward()`. Runtime has none. |
| `codex-responses/transformer.ts` | drifted (81 lines) | Desktop: namespace-tool name map plus `[codex-mcp-tools]` stderr counts. Runtime: config-object constructor, `name,` model-prefix strip, `forward()`. |
| `codex-responses/request.ts` | drifted (13 lines) | Desktop flattens Responses `namespace` tools and namespaced history calls. Runtime drops them. |
| `codex-responses/response.ts` | drifted (35 lines) | Desktop restores `name` + `namespace` on returned function calls. |
| `codex-responses/stream.ts` | drifted (23 lines) | The same namespace restore for streamed `function_call` items. |
| `codex-responses/request.test.ts` | drifted (16 lines) | Desktop-only test for namespaced history flattening. |
| `codex-responses/transformer.test.ts` | drifted (74 lines) | Desktop-only tests for the log counts and namespace restore (JSON and SSE). Runtime adds two type casts. |
| `codex-responses/tool-names.ts` (+ test) | desktop only | `chatToolName` / `flattenNamespaceTools` / `responsesToolName`, with SHA-1 truncation to 64 characters |
| `from-resolved.ts`, `server.ts`, `manager.ts` (+ test), `types.ts`, `index.ts` | runtime only | Node host: inbound key handling, server, lifecycle |
| `llm-proxy-entry.ts`, `llm-proxy-manager.ts` (+ 2 tests), `openai-reasoning-diagnostic.ts` (+ test) | desktop only | Desktop host: child process, musistudio wiring, reasoning diagnostics, adaptive-thinking normalization |

That is 13 identical files, 7 drifted files and 2 desktop-only transformer files.
The identical files hold 2,664 lines, counting tests.

### Desktop `claude-messages/` is dead code

No desktop module imports `providers/claude-messages/*`. A `git grep` outside the
directory returns nothing. 498eff1ed (2026-07-24) added it and never registered
it with musistudio. Desktop's Claude-over-chat path uses musistudio's built-in
transformers. The directory still costs 1,393 source lines and 789 test lines
that desktop Vitest runs. Its only drift, the `trace()` calls, came from a fix
(36b3fc185, "correct Claude transformer trace import") to code that never runs.

### Drift by feature

| Feature | Side | Commits | Intent | Assessment |
|---|---|---|---|---|
| Codex `namespace` tool flattening and restore (MCP servers, including SuperOne's own, plus subagent tools) | desktop only | d631484eb, 2026-12-01 | Accidental drift: a fix landed on one side | Node runs Codex `0.171.0` (`OFFICIAL_CODEX_NPM_VERSION` in `packages/runtime/src/harness/managed-official.ts`), the version that sends namespaces. On a remote node with a Chat Completions provider, Codex most likely sees no MCP tools, the bug d631484eb fixed on desktop. This needs a live remote check. |
| `[codex-mcp-tools]` per-type tool counts on stderr | desktop only | c2b5372f1, 2026-09-18 | Diagnostics; the mechanism is desktop-specific, the need is not | The proxy writes to the sidecar's stderr, which `llm-proxy-manager` persists. In process on node, writing to stderr directly would be wrong. Use an injectable hook. |
| Event Trace in the Claude transformer | desktop only | 498eff1ed, 36b3fc185 | Moot: the code never runs | Drop it with the dead directory. The entry already traces `raw_request` in its `preValidation` hook. |
| `forward()`, config-object constructor, `providerName,` prefix strip | runtime only | fbc3a7ba5, 2026-08-06 | Node needs them for its native server (no musistudio routing) | Keep. They have no effect under musistudio because desktop passes the bare reasoning config, and runtime's `transformer.test.ts` already covers the "@musistudio endpoint surface". |
| Auth headers to upstream | same | | | Both send `Authorization: Bearer <key>` upstream. Desktop's Codex path gets this from musistudio. |
| Model mapping, streaming, error mapping, reasoning | same | | | `request`/`response`/`stream` differ only in tool names. `reasoning.ts` and `helpers.ts` are identical. |

History: the runtime copy came from desktop in fbc3a7ba5 (2026-08-06) and has had
one change since, fd885c95f (test fixture types). Desktop has had two behavioural
commits since the fork (c2b5372f1, d631484eb). Desktop is newer everywhere
except the node-host additions.

### Tests

- Runtime: transformer unit tests (copies of desktop's, minus the namespace
  tests) and `manager.test.ts` (upstream building, reuse, inbound key, config
  mapping). Neither side has a Claude `transformer.test.ts`.
- Desktop: the same unit tests plus namespace and log tests, `tool-names.test.ts`
  and manager lifecycle tests. Nothing tests that the entry registers the
  transformer with musistudio, and nothing would catch a drift between the two
  copies.

### Adjacent duplication (out of scope, noted)

- `buildProxyConfig` and `ProxyUpstream` exist on both sides. Runtime labels its
  copy a "parity helper" that only desktop's design uses.
- Two resolver paths build the upstream: desktop `main/index.ts` (Claude) plus
  `ensureCodexProxyUrl`, and runtime `proxyUpstreamFromResolved`. They differ in
  small ways: runtime keeps a provided `/chat/completions` suffix, merges
  `resolved.models` and strips `[1m]` for both harnesses.

## Options

**A. Runtime owns the transformers; desktop's sidecar imports them (recommended).**
The desktop entry keeps musistudio and its child-process lifecycle. It registers
`@superone/runtime/llm-proxy/codex-responses/transformer` instead of the local
copy. Desktop deletes its `claude-messages/` and `codex-responses/` copies.
Lifecycles stay split, as the runtime comment intends.

**B. Desktop's sidecar runs runtime's server (`startLlmProxyServer`) and drops musistudio.**
This gives one implementation end to end. It changes desktop's Claude-over-chat
behaviour, because musistudio's `openai,reasoning` chain would become runtime's
`ClaudeMessagesTransformer`. It would also need to port desktop's
adaptive-thinking normalization, reasoning diagnostics, Event Trace hooks and
`transformerUse` semantics, which runtime ignores today. This overlaps phase 2
of `docs/proposals/ai-gateway.md` ("grow the chat proxy into the local
gateway"). Decide it there, not here.

**C. Keep both copies and add a CI sync check.** This is cheap, but it keeps two
copies to maintain. It does not fix the missing namespace handling on node
unless someone ports it by hand.

## Recommendation

Option A, in this order:

| PR | Change | Risk | Verify |
|---|---|---|---|
| 1 | Delete desktop `providers/claude-messages/` (dead) | Low. No importers. | `git grep` for importers; CI typecheck |
| 2 | Port `tool-names.ts`, namespace flattening and restore, and tests into runtime. `transformResponseIn(response, context?)` accepts musistudio's `{ req }`; `forward()` derives the name map from the request body. Add an optional `onToolSummary` hook (default no-op) in place of the direct stderr write. | Medium. It changes node Codex behaviour with chat providers, as a fix. | Runtime Vitest for the `codex-responses` files; remote-node smoke: Codex + chat provider calls an MCP tool |
| 3 | Desktop: `llm-proxy-entry`, `llm-proxy-manager`, `codex/app-server-connection`, `codex/codex-experiment-service` import from `@superone/runtime/llm-proxy/...` (deep subpaths, so the entry does not pull in `server`/`manager`). The entry wires `onToolSummary` to stderr. Delete desktop `codex-responses/`. Update `apps/desktop/docs/agent-reference/debugging.md` and the ai-gateway table paths. | Medium. Bundling of the forked entry, and musistudio passing `context`. | Desktop Vitest for `llm-proxy-manager*`; packaged-build smoke with Codex + chat provider: `[codex-mcp-tools]` line present, namespaced MCP call round-trips |
| 4 (optional) | Desktop uses runtime's `buildProxyConfig` / `ProxyUpstream`; consider sharing upstream construction with `proxyUpstreamFromResolved` | Low to medium. The `[1m]` and suffix differences become one behaviour. | Manager unit tests |

After step 3, runtime is the only place to change Responses or Messages
conversion. Desktop keeps only host concerns: process lifecycle, musistudio,
reasoning diagnostics and Event Trace.

## Open questions

1. Has the namespace bug been seen on a remote node (Codex + Chat Completions
   provider, MCP tool missing)? If so, PR 2 is a user-facing fix with a
   changelog entry.
2. Should `[codex-mcp-tools]` counts also go to the node log? The hook allows it,
   but node log persistence differs from desktop's.
3. Option B (drop musistudio on desktop): fold it into the ai-gateway phase 2
   decision, or reject it explicitly?

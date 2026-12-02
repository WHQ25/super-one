# Desktop ACP host and `@superone/acp` convergence

Status: draft · Updated: 2026-12-03

## Context

Two ACP clients exist. Desktop's is `apps/desktop/src/main/acp/` plus
`session/backends/acp-backend.ts`. The node's is `packages/acp` (`@superone/acp`),
which the CLI uses through `createAcpTurnRunner`, `@superone/acp/model-catalog`
and `@superone/acp/grok-rewind`. `docs/development/repository.md` says "enable
harness = depend on package". In practice ACP is the only harness whose desktop
runtime ignores its package:

| Harness package | Desktop files importing it | In `apps/desktop/package.json` |
|---|---|---|
| `@superone/claude` | 17 | yes |
| `@superone/codex` | 19 | yes |
| `@superone/opencode` | 18 | yes |
| `@superone/cursor` | 29 | yes |
| `@superone/deepseek` | 17 | yes |
| `@superone/acp` | 0 | no |

For the other harnesses, desktop keeps its lifecycle and Electron glue and
imports protocol leaves from the package, for example
`@superone/codex/collab-item` and `@superone/opencode/opencode-v2-event-map`.

## Findings

### Size

| Tree | Source | Tests |
|---|---|---|
| Desktop `main/acp/` | 68 files, 19,697 lines (Antigravity 32 files / 9,649; Grok/xAI 10 files / 3,220) | 48 files, 16,313 lines |
| Desktop `acp-backend.ts` | 2,518 lines | 2,609 lines |
| `packages/acp/src` | 19 files, 4,894 lines | 2,421 lines |

Of the package's non-trivial source lines (25 characters or more, excluding
comments and imports), 1,654 of 2,234 (74%) also appear verbatim in desktop.
Comparing top-level declarations by name, with comments and whitespace ignored,
about 1,950 declaration lines are identical, about 1,480 have drifted, and
about 1,400 are package-only. The package-only lines are mostly the node turn
driver.

### Module map (package → desktop)

| Package file | Desktop counterpart | Status | Difference |
|---|---|---|---|
| `slash-filter.ts` | `acp-slash-filter.ts` | identical | |
| `auth-method.ts` | `acp-auth.ts` | drifted, small | Same picker; desktop adds `parseGrokAuthUrl` and `isInteractiveAcpAuthMethod` |
| `config-map.ts` | `acp-config.ts` | 224 identical / 60 drifted lines | Desktop de-duplicates repeated model display names and adds session-catalog helpers (`deriveSessionCatalog`, `coalesce*`). The package adds `sortEffortModeOptions` and `modelsFromSessionResult`. |
| `tool-normalization.ts` | inside `acp-event-map.ts` | 292 identical / 311 drifted | Desktop is ahead: Antigravity and generic MCP envelope unwrap (`_meta.mcp`, server/tool fields, SuperOne server canonicalization), a known-tool-call registry, and the Bash description summary. The package handles only Grok `use_tool`. |
| `tool-result-map.ts` | inside `acp-event-map.ts` | 60 identical / 170 drifted | Mostly desktop ahead in `toolResultFromUpdate` |
| `agent-event-mapper.ts` | inside `acp-event-map.ts` | 52 identical / 223 drifted; the package adds a stateful `createAcpAgentEventMapper` wrapper | Desktop is ahead: Antigravity turn usage from `_meta.antigravityTurnUsage` (the package reports 0 tokens), thinking timestamps, `current_mode_update` → `permission_mode_change`, `_meta.isSkill`. Desktop's `trackOpenTools` / `cancelOpenToolEvents` are the package's `*AcpTools` under other names. |
| `xai-event-map.ts` | `acp-xai-session-notify.ts` | 897 identical / 402 drifted | Both directions. The package maps `x.ai/models/update` → `acp_models` and echoes interjections as `user_message_appended`; desktop does both in `acp-runtime` / `acp-backend`, so the difference in placement is intentional. Desktop has goal-driven subagent `hostSpawned`. |
| `xai-state.ts` | `acp-xai-session-notify.ts`, `acp-xai-extensions.ts` | 359 identical / 114 drifted | The correlation-state shape differs slightly |
| `permission-map.ts` | `acp-permission-map.ts` | 7 identical / 64 drifted | Desktop is ahead: it normalizes the tool (name, input, file path), normalizes Antigravity raw input and appends the Antigravity security warning to `decisionReason`. The package shows the raw title. The decision mapping is equivalent. |
| `process.ts` | `acp-process.ts` | 14 identical / 64 drifted | Desktop adds a stdout line filter (Antigravity JSON-RPC filtering), `onExit` / `onStderrData` hooks, a Windows `.exe`/`.par` shell rule, logging and a test-settable kill timeout. Both build env from `@superone/runtime` spawn-env helpers. |
| `xai-elicit.ts` | `acp-xai-extensions.ts` | partial (25%) | The package formats node reverse-RPC replies; desktop answers through the backend and UI |
| `grok-rewind.ts` | `acp-xai-session-ops.ts` | partial (15%) | Same wire constants; different drivers (node reloads the session, desktop has a resident session) |
| `initialize.ts`, `client-version.ts` | `acp-runtime.ts`, `acp-client-info.ts` | parallel | Desktop reads the version through a soft `require('electron')` |
| `model-catalog.ts` | `acp-model-cache.ts` | parallel, different | Node runs a cold probe session; desktop keeps a SQLite-backed cache |
| `run-turn.ts`, `simulated-runner.ts` | `acp-runtime.ts` (2,226 lines) | different by design | Node spawns per turn (spawn → initialize → session → prompt → dispose). Desktop keeps a resident session with steer, fork, cancel fallback and host terminals. |
| `grok-turn-meta.ts` | none | package only | Node permission meta |

Desktop-only (about 55 files):

| Group | Files | Electron-bound? |
|---|---|---|
| Electron IPC and windows | `antigravity-auth-ipc`, `grok-auth-ipc`, `antigravity-auth-service`, `antigravity-swarm-board` (a `WebContents` type) | yes; these are the only files importing `electron` |
| Desktop infrastructure | `acp-runtime` (agent, mcp, harness, shell-path, bash-output-watcher), `acp-resources-storage` (desktop database), `acp-mcp` (bots, mcp-config-service), `acp-detect`, `acp-recap-focus`, `acp-host-context`, `acp-usage-service`, `antigravity-runtime-bridge`, `antigravity-mcp-config`, `antigravity-account-paths/-store`, `acp-model-cache` | no, but they depend on desktop services |
| Pure ACP or vendor protocol | `antigravity-protocol`, `-permission`, `-subagent*`, `-background-*`, `-compaction`, `-db-*`, `-transcript-tool-output`, `-turn-thinking`, `-wakeup-emitter`, `-steer`, `-slash-commands`, `-usage`/`-cli-usage`, `acp-fs`, `acp-terminals`, `acp-unsaved-buffer`, `acp-capabilities`, `acp-prompt`, `acp-request-error`, `acp-session-meta`, `acp-xai-config/-mcp-status/-session-ops`, `grok-sandbox`, `folder-trust` | no |

Most of desktop's ACP code is Electron-free and lives in desktop only because of
where it was written. Antigravity is desktop-only in practice. The node accepts
`acp-antigravity` but has none of the runtime bridge, stdout filtering,
permission normalization, transcripts or usage. The node also advertises no
fs/terminal client capabilities to non-Grok agents, whereas desktop serves them
through `acp-fs` and `acp-terminals`.

### Why desktop does not use the package

No commit or doc gives a reason. The history shows a copy that was never
switched over:

- 22dc23621 (2026-08-02) created `@superone/acp` as an "opt-in" node harness
  package (`permission-map`, `process`, `run-turn`).
- d7ecfed2d (2026-08-03) copied desktop's mappers into it because "CLI remote
  turns need the same AgentEvent semantics as desktop without pulling Electron".
  Desktop stayed on its own copy.
- 548195695 (2026-08-07) said "Desktop and package ACP mappers carried separate
  alias and output-envelope logic, so Grok tools could render differently" and
  moved shared helpers into `@superone/shared/tool-ui`. That treated the symptom.
- Since then: 39 of the package's 56 commits also edited desktop `main/acp` (the
  same change written twice). 85 of 124 desktop `main/acp` commits touched
  desktop only, which is where the drift above comes from.
- The harness docs list both paths for nearly every behaviour (for example
  `docs/harness/acp-grok/api-surface.md` and `contracts.md`), and the
  `acp-grok/README.md` "Core: `packages/acp/src`" row suggests desktop uses the
  package, which it does not.

The only real architectural difference is the driver: desktop keeps a resident
session, node runs one process per turn. The other harnesses have the same split
and still share the protocol layer.

## Options

**A. Status quo.** Keep two clients and keep editing both. Cost: about half of
ACP changes are written twice, the other half drift (permission prompts, MCP
tool names, Antigravity usage on node). This contradicts the repository's
ownership rule.

**B. The package owns the ACP protocol layer; desktop imports it leaf by leaf
(recommended).** Drivers stay split: desktop `acp-runtime` / `acp-backend`,
node `run-turn`. Mapping, normalization, config parsing, permission mapping,
process spawn and xAI state move to the package, taking the richer desktop
behaviour and desktop's tests. Desktop-only host concerns are injected as
options or hooks: stdout line filter, logger, known-tool registry, interjection
and models-update placement.

**C. One driver for both.** Replace `acp-runtime` with `run-turn`. Rejected: the
lifecycles differ on purpose (resident session with steer, fork and terminals,
versus spawn per turn), and no other harness does this.

## Recommendation

Option B. Each PR moves one module family, deletes the desktop copy, moves or
merges its tests into `packages/acp`, adds `@superone/acp` to desktop's
dependencies (first PR), and updates the "Code" columns in
`docs/harness/acp-grok/*` and `docs/harness/acp-antigravity/*`.

| PR | Scope | Behaviour change | Risk |
|---|---|---|---|
| 1 | `slash-filter`, `auth-method` (desktop keeps `parseGrokAuthUrl` locally or moves it), identical `config-map` declarations; add the dependency | none | Low |
| 2 | `config-map`: adopt desktop's de-duplication of model display names and catalog helpers; desktop `acp-config` re-exports or imports | node model names de-duplicated | Low |
| 3 | `tool-normalization` + `tool-result-map`: move desktop's MCP/Antigravity unwrap; the known-tool-call registry becomes per-mapper state, not a module global | node renders Antigravity and generic MCP tools like desktop | Medium: every ACP tool block. Guard with the merged `acp-event-map.test.ts` cases. |
| 4 | `agent-event-mapper`: port Antigravity turn usage, thinking timestamps, `current_mode_update` (`yoloBaseline` option), `isSkill`; desktop `acp-event-map` becomes a thin adapter | node gains usage and mode events | Medium |
| 5 | `xai-event-map` / `xai-state`: port goal-driven spawn; make interjection echo and `models/update` mapping options so desktop keeps handling them in the runtime and backend | none on desktop | Medium: Grok workflows and subagents. Guard with `acp-xai-session-notify.test.ts` (1,208 lines) |
| 6 | `permission-map` + `process`: package adopts tool normalization in requests and the stdout filter, exit/stderr hooks, Windows rule and logger injection; move the Antigravity raw-input and security-warning helpers it needs | node permission prompts show normalized names | Medium: permission UX and process spawn; review the Windows shell rule |
| 7 (product decision) | Move Electron-free Antigravity protocol modules and `acp-fs`/`acp-terminals` into the package to reach node parity | node Antigravity support | High and large (about 10k lines); do it only if node Antigravity is a goal |

PRs 1–6 remove about 4,000 duplicated desktop lines across `acp-event-map`,
`acp-xai-session-notify`, `acp-config`, `acp-permission-map`, `acp-process`,
`acp-auth` and `acp-slash-filter`. The Electron files and the resident driver
stay in desktop.

Main risks:
- `acp-runtime.ts` changes often (73 commits). Keep PRs small and rebase-friendly.
- Behaviour on node changes in PRs 3, 4 and 6. These are fixes toward desktop,
  but node sessions render differently afterwards.
- The two test suites overlap little (for example, 217 of 914 lines of
  `xai-event-map.test.ts` also appear in desktop's test). Merge them rather than
  picking one side's suite.

## Open questions

1. Is node parity for Antigravity a goal? That decides whether PR 7 exists, and
   whether `acp-antigravity` on node should stay exposed meanwhile.
2. Should non-Grok ACP agents on node get the fs/terminal client capabilities
   (`acp-fs`, `acp-terminals`), or should node keep advertising none?
3. During PRs 1–6, should new ACP protocol changes be required to land in
   `packages/acp` first, as a review rule?

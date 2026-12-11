# Per-Experience Touchpoints

Use this when a harness needs to catch up on **one** capability. Find the row, do every cell in it.
Paths are relative to repo root; `R/` = `apps/desktop/src/renderer/src/`, `M/` = `apps/desktop/src/main/`.

The completeness bar is **Claude / Codex / Grok** ([integration.md](integration.md)). Matrix columns for those three
are the spec; OpenCode / Cursor / dsh are gap audits against that spec, not models to copy.

The support column reflects what was true when this was written — **verify before quoting it**, and
update this file when you change it. `HARNESS_CAPABILITIES` is the machine-readable version of the
same claim, and the two drift.

## Contents

- [Support matrix](#matrix)
- [1. Model / effort / mode selection](#models)
- [2. Permission modes & HITL](#permission)
- [3. Sandbox](#sandbox)
- [4. Plan mode](#plan)
- [5. Slash commands, skills, mentions](#slash)
- [6. Todos & subagents](#todos)
- [7. MCP](#mcp)
- [8. Context usage, rate limits, cost](#usage)
- [8b. Turn failure reporting](#errors)
- [9. Fork, rewind, checkpoints](#fork)
- [10. Identity: icon, hue, label, ordering](#identity)
- [11. Install catalog, auth, visibility](#install)
- [12. Automation & collaboration](#automation)
- [13. Remote node & mobile](#remote)

---

<a id="matrix"></a>
## Support matrix

| Experience | claude | codex | acp (grok) | opencode | cursor | dsh (DeepSeek) |
|---|:--:|:--:|:--:|:--:|:--:|:--:|
| MCP | ✅ | ✅ host-injected | ✅ host-injected | ✅ V1 + V2 native OAuth | ✅ | ❌ |
| Plan mode | ✅ host | ✅ | ✅ agent-driven | ✅ | ✅ | ❌ |
| Todos | ✅ | ❌ | ✅ `todos_updated` | ✅ | ✅ | ✅ |
| Subagents | ✅ | ❌ | ❌ | ✅ | ✅ | ❌ |
| Compact | ✅ | ✅ | ✅ `/compact` → `x.ai/compact_conversation` | ✅ | ✅ desktop local `/compact`; cloud self-compacts; node one-shot off | ❌ |
| Streaming tool input | ✅ | ❌ | ❌ | ✅ desktop V2 + paired phone | ✅ | ❌ |
| Sandbox toggle | ✅ off/on/auto | folded into presets | ❌ | ❌ | ✅ off/on | ❌ |
| Slash commands | ✅ | ✅ | ✅ | ✅ | host + `.cursor` and `.agents/skills` | host `/compact` + `ctx.skills` via `session_commands` |
| Session recap | ❌ | ❌ | ✅ grok only | ❌ | ❌ | ❌ |
| Steer mid-turn | ✅ `priority: next` | ✅ `turn/steer` | ✅ `x.ai/interject` (agy: concurrent `session/prompt`) | ✅ V2 `delivery: steer` | ✅ desktop local `run.steer` | ❌ |
| Typed failure code | ✅ SDK enum | ⚠️ text + retry count | ⚠️ JSON-RPC code + status | ⚠️ SDK error name | ⚠️ text only | ⚠️ text only |

---

<a id="models"></a>
## 1. Model / effort / mode selection

The chat bar's model control is per-harness by construction: each harness has its own catalog source,
its own notion of "effort", and its own persistence.

| Cell | File |
|---|---|
| Register the controls | `R/harness-ui/<id>/controls.tsx` — `ModelControl` (composer), `LaunchModelControl` (collab/automation launch rows) |
| Your selector | `R/harness-ui/<id>/<Harness>ModelSelector.tsx` |
| Grouped model+effort UI (reusable) | `R/components/chat/model-selector/GroupedModelEffortSelector.tsx` |
| Launch-row helpers | `R/harness-ui/launch-model.tsx` (effort rules, API-key providers, flat catalog control) |
| Provider list for the picker | `R/components/chat/model-selector/useSelectorProviders.ts`; built-in entry in `R/harness-ui/api-key-defaults.ts` |
| Resource fetch + apply | `R/stores/chat-store/harness/<harness>-handler.ts` |
| Per-session model state | `R/stores/chat-store/types.ts` (`PerSessionState`), `defaults.ts` |
| Where the pick is stored, seeded, restored | `R/harness-ui/<id>/strategy.ts` — `selection`, `seed`, `missingDefaults`, `restore`, `liveRestore`, `resetFields`/`onSelect` on a harness switch, `runModel` for the turn |
| Apply to a live session | `SessionBackend.setModel()` / `setSessionMode()` |
| Disk cache of the catalog | `M/harness/resource-cache.ts` |
| Enable/disable subset + prefs | `R/stores/chat-store/helpers/<harness>-model-prefs.ts` (Cursor pattern) |

OpenCode desktop V2 uses leased `session.refreshResources` for the current
session, plus location-scoped native catalog notifications. Its global reload
requires a managed private idle server with no pending interactions; V1 keeps
cold discovery. Desktop and phone consume the same `session_agents` catalog.

Notes that bite:
- **"Effort" is not universal.** Claude/Codex have reasoning effort; ACP models it as a session config
  option; Cursor exposes model params. Don't force a shared effort enum onto a harness that lacks one —
  mapped third-party providers deliberately show no effort picker, and that is by design.
- **ACP derives models from `configOptions`**, with `extraModels`/`extraModes` for agents (Grok) that
  put them elsewhere. `acp-handler.ts` `sessionCatalogFromConfig()` is the whole story.
  Grok reasoning effort is config id `reasoning_effort` (category `thought_level`) and stays on the
  model slider via `session/set_config_option`. OpenCode `mode` stays a status-bar session mode.
  A null config id is the legacy x.ai effort catalog (`session/set_model` + `_meta.reasoningEffort`).
  `acpModeCatalog` (`packages/shared/src/harness/acp-mode-catalog.ts`) is the one split of effort
  from session modes; the composer, launch rows, agent profiles and Remote Control all read it.
- A model id ending in `[1m]` means the 1M-context variant (a Claude Code convention), surfaced as an
  optional toggle only when the catalog says the model supports it.

---

<a id="permission"></a>
## 2. Permission modes & HITL

The shared `PermissionMode` enum (`default` / `acceptEdits` / `plan` / `bypassPermissions`) is a
lowest-common-denominator wire type. Each harness maps it onto its own vocabulary in one option
list, which the status bar and launch rows both render.

| Cell | File |
|---|---|
| Mode vocabulary + list UI | `R/harness-ui/<id>/<Harness>PermissionModeList.tsx` (option list, icons, tones) |
| Selector | `R/harness-ui/<id>/<Harness>PermissionSelector.tsx` |
| **Register it** | `R/harness-ui/<id>/controls.tsx` — `PermissionControl` (status bar) and `launchPermission` (launch-row popover; absent = no modes) |
| Offered modes + default | `HARNESS_LAUNCH_OPTIONS` (`permissionModes`, `defaultPermissionMode`) in `packages/shared/src/launch-options.ts` |
| Shortcut cycle + plan toggle | `R/harness-ui/<id>/strategy.ts` — `permissionCycle` / `cyclePermission`, `togglePlan`, `inPlanMode` |
| Mobile copy | `apps/mobile/scripts/generate-permission-modes.ts` reads the desktop option lists |
| Backend round-trip | `SessionBackend.setPermissionMode()` + `onPermissionModeApplied()` |

The request/response side (`permission_request` → `respondToPermission`) needs **no** new UI —
`PermissionPrompt.tsx` renders any harness's request once the event shape is right. Same for
`ask_user_question`. That's the payoff of the shared union; see `event-contract.md`.

`onPermissionModeApplied` exists because some harnesses can't honour a mode change immediately (or at
all). Emit it with what actually took effect, not what was requested — the UI trusts it.

Cold settings can arrive before `Backend.start`, including during native session creation after a
Claude → Codex draft switch. `Session` retains the permission mode for its next start options;
Codex must accept that cold update and discard a thread prewarmed with the previous permissions.
Requiring a started backend here rejects creation and subsequent sends with `CodexBackend not started`.
`M/session/backends/codex-cold-permission.test.ts` checks both cold and prewarmed first turns at the
app-server boundary; active-turn reviewer updates remain in `codex-backend-permissions.ts`.

---

<a id="sandbox"></a>
## 3. Sandbox

Sandbox is a **separate axis** from permission mode, and only some harnesses have one.

| Cell | File |
|---|---|
| Does this harness have a sandbox, and which modes | `packages/shared/src/harness/harness-sandbox.ts` |
| Selector | `R/components/chat/SandboxModeSelector.tsx` |
| Status bar | `R/components/chat/chat-status-bar/StatusBarSandbox.tsx` |
| Backend | `SessionBackend.setSandbox(SandboxInfo)`, `BackendStartOptions.sandboxInfo` |

`harness-sandbox.ts` carries three decisions: whether the control exists (`harnessSupportsSandbox`),
which modes (`harnessSandboxModes` — Cursor has no `auto`), and how to coerce a stored mode the
harness can't express (`coerceSandboxModeForHarness`). A harness that folds sandbox into permission
presets (Codex) returns `false` and offers nothing — that's the correct answer, not a gap.

Cursor's SDK locates `cursorsandbox` by walking from `argv[1]` / `execPath` and throws if
`sandboxOptions.enabled` is true but the helper is missing (Windows always throws — proxy-only).
SuperOne remaps `argv[1]` to the platform package during `Agent.create` / `resume`
(`packages/cursor/src/cursor-platform-binaries.ts`) and retries unsandboxed if the SDK still rejects.

---

<a id="plan"></a>
## 4. Plan mode

Two genuinely different protocols share one UI:

- **Host-driven** (Claude): the host sets `permissionMode: 'plan'`, the agent produces a plan, the
  host renders approval, approval flips the mode back.
- **Agent-driven** (Grok/ACP via `x.ai/exit_plan_mode`, Codex): the agent decides it's done planning
  and asks. The host only responds.

| Cell | File |
|---|---|
| Approval prompt | `R/components/chat/prompts/PlanApprovalPrompt.tsx` (shared) |
| Event | `plan_approval` → `SessionBackend.respondToPlanApproval()` |
| Codex-specific path | `codex_plan_approval` event + `BackendCommand{kind:'codex.plan_approval'}` |
| Mode flip after approval | `chat-store` `respondToPlanApproval` → `patchSessionSettings({ permissionMode })` IPC |

Set `supportsPlanMode` only when approve **and** reject both change what the agent does next.

---

<a id="slash"></a>
## 5. Slash commands, skills, mentions

| Cell | File |
|---|---|
| Catalog dispatch | `R/components/chat/composer/chat-input/resolveSlashCommandsForProvider.ts` |
| What `/name` does | `R/harness-ui/<id>/strategy.ts` `slash` — `hostCommands` the desktop runs instead of sending, `spacedCommands`, `enterPlan`, `reviewCommand`, `expandsPromptBody`, `run` (RPC commands like Grok `/recap`). One policy for the popup and typed sends |
| Popups | `R/components/chat/composer/slash/{ProviderSlashPopup,McpSlashPopup,WorkflowsSlashPopup}.tsx` |
| Placeholder text | `R/components/chat/composer/chat-input/resolveChatInputPlaceholder.ts` (plan copy follows `inPlanMode`) |
| Localized placeholder keys | `packages/shared/src/i18n/{en,zh}.ts` — ask and plan copy for every harness |
| Mentions + capability gating | `packages/shared/src/mention-capability-match.ts`, `R/components/chat/composer/mentions/MentionPopup.tsx` |
| Source of the catalog | `init_ready` event (`skills`, `projectCommands`, `projectAgents`) or the harness's own list (ACP `available_commands_update` cached in `AcpAgentConfigCatalog.slashCommands`; `session_commands` with `scope: 'session'` → `sessionSlashCommands`; without a scope it rebuilds Claude's project catalog) |
| OpenCode V2 skills and runtime gates | [`skill.list` and `session.prompt`](../../../../docs/harness/opencode/api-surface.md): sanitized native catalog + runtime capabilities cached/replayed in `session_agents`; native skill dispatch attaches stable IDs |
| Regression tests | `R/components/chat/composer/chat-input/{resolveChatInputPlaceholder,resolveSlashCommandsForProvider}.test.ts` |

Both dispatches must be exhaustive over `ChatProvider`; do not add a `default` branch. A harness must
**never** fall through to Claude's placeholder or project-level skills. Cursor lists host `/mcp`
and `/clear`, plus `/compact` when the resolved session can compact (sent as text; the desktop
backend intercepts it before a turn) and scanned project plus user `~/.cursor/skills`, `.agents/skills`, and `.cursor/commands`. Skill folders may be symlinks. A project name wins a clash; other user skills are listed first.
`/add-dir` comes from the resolved `supportsAdditionalDirs`, not from that catalog. A node
one-shot Cursor session reports both off, so the composer does not offer them. Cursor never
shows Claude's catalog. A harness
without slash support still needs an explicit empty catalog. Otherwise the UI advertises commands
that will not run, and a new harness appears to speak Claude's vocabulary without any type error.

---

<a id="todos"></a>
## 6. Todos & subagents

Both are pure event-driven — no per-harness UI, only the capability flag and the events.

| Cell | Contract |
|---|---|
| Todos | emit `todos_updated`, set `supportsTodos` |
| Subagents | emit `task_started` + tool blocks carrying `parentToolUseId`, set `supportsSubagents` |

ACP plan entries and a completed `todo_write` emit `todos_updated` after the hidden TodoWrite pair. The phone drops that pair. The merged list is `rawOutput.TodosUpdated.state.todos`.

Subagent nesting is rebuilt from `parentToolUseId` **recursively** — a single-level grouping leaks
deep agents' output into the parent. Running-state is decided solely by
`taskProgress.completed !== true`; background tasks routinely have empty input and
`isStreaming === false`, so don't infer from those.

---

<a id="mcp"></a>
## 7. MCP

Host SuperOne tools are required at P2 for a complete harness. Injection recipes (Claude SDK
server / Codex HTTP `mcp_servers.superone` / Grok `session/new`) live in [integration.md](integration.md) — do not
fork a fourth shape without a reason.

| Cell | File |
|---|---|
| Panel data | `SessionBackend.getMcpServerStatus()` |
| Controls | `reconnectMcp` / `toggleMcpServer` / `reloadMcpServers` / `authenticateMcp?` |
| Host MCP injection | `M/mcp/superone-mcp-server.ts`; Claude: `M/claude/claude-query.ts`; Codex: thread `mcp_servers`; Grok: `M/acp/acp-mcp.ts` `session/new` |
| Tool kind → existing ToolBlock | event mapper + `packages/shared/src/tool-ui.ts` (ACP: `packages/acp/src/tool-normalization.ts`) |
| Settings registry | `M/mcp/settings-registry.ts` |

OpenCode V2 OAuth uses `packages/opencode/src/opencode-oauth.ts`: exact MCP integration IDs,
native attempt/status/code/cancel, local browser launch, shared controller forms
and exact-server reconnection. See [OAuth and catalog contracts](../../../../docs/harness/opencode/upgrades/oauth-catalog-2.0.27.md).

Two things that have burned time: Codex snapshots `tools/list` **once** and ignores
`list_changed`, so everything must be registered before its handshake; and Codex elicitation carries
no tool arguments, so the tool name is scraped from prompt text. A successful call that still
renders as generic `use tool` is not done.

---

<a id="usage"></a>
## 8. Context usage, rate limits, cost

| Cell | File |
|---|---|
| Context gauge | `R/components/chat/composer/ContextUsage.tsx` + `SessionBackend.getContextUsage()`, gated by `HARNESS_CAPABILITIES.supportsContextUsage` |
| Account limits gauge | `packages/runtime/src/usage/<provider>.ts` (exported from `index.ts`) — reads the CLI login directly, no session needed; omit when the provider has none |
| Per-turn accounting | `message_usage` event (tokens, cost, contextWindow) |
| Usage page | `M/usage-stats-service.ts` (`HarnessKind`, provider→kind mapping), `R/components/settings/pages/UsagePage.tsx`, `R/components/settings/pages/usage-model-presentation.ts` |

`HarnessKind` in `usage-stats-service.ts` is **not** `HarnessId` — it splits ACP into `grok` / `antigravity`. Adding a
harness id without adding a `HarnessKind` gives a permanently empty usage row with no error.

Grok workflow agents that finish during the spawning prompt are already inside that prompt's
`message_usage`. Agents that finish after the prompt returns are session-only: their cumulative
`tokens_used` arrives on `task_progress` / `task_notification` and is written to `usage_daily` from
there. Do not add that number to the context ring or to `message_usage` again. The wire total is
input+output combined, so the delta is stored in `output_tokens`.

---

<a id="errors"></a>
## 8b. Turn failure reporting

A failed turn renders as a footer badge whose title is plain language ("Service Busy") and whose
popover explains the next step. The badge is **harness-neutral and already works everywhere** —
`reduceLifecycle` synthesizes `{ raw: event.error }` for any harness that sends only a string. What
varies per harness is how good the classification is, so the gap is never "no UI", it is always
"badge says Request Failed when it could say Sign-in Expired".

| Cell | File |
|---|---|
| Event payload | `message_error` carries `errorInfo?: AgentErrorInfo` (`packages/shared/src/agent-types.ts`) |
| Shared classifier | `packages/shared/src/agent-error.ts` — `buildAgentErrorInfo(raw, overrides)`; explicit overrides always beat the text regex |
| Renderer state | `packages/chat-core/src/lifecycle.ts` → `metadata.errorInfo` (no text block) |
| **Persistence** | `M/agent/message-session-runtime.ts` (every `message-lifecycle` harness) **and** `M/agent/codex-session-runtime.ts` (codex); `M/session/message-dialect.ts` maps harness → reducer — two reducers, both must store it |
| Presentation | `packages/chat-view/src/presenters/agent-error-presentation.ts` (code→kind), `MessageErrorBadge.tsx`, i18n `chat.error.title.*` / `chat.error.hint.*` |
| Mobile | `stripMessagesForRemote` in `packages/runtime/src/stream/delivery/remote-content.ts` re-materializes the raw text — mobile has no badge |

Per-harness sources, all funnelled through `buildAgentErrorInfo`:

| Harness | Structured signal | Where |
|---|---|---|
| claude | `assistant.error` enum, `api_error_status`, `terminal_reason`, `system/api_retry` ladder | `M/claude/claude-query.ts` |
| codex | error text + `willRetry` flag counted into `retries.attempts` | `packages/codex/src/agent-event-mapper.ts` |
| acp | JSON-RPC code (`-32003` = rate limit) + the HTTP status inside `API error (status NNN)` | `M/acp/acp-request-error.ts` → `describeAcpRequestFailure()` |
| opencode | `error.name` (`ProviderAuthError`, `MessageOutputLengthError`) | `packages/opencode/src/agent-event-mapper.ts` |
| cursor / dsh / remote node | text only | their event maps + `packages/shared/src/node-session-event-map.ts` |

Traps:

- **Two persistence reducers.** The renderer reducer only feeds the UI; the DB is written by the
  main-process reducer, and `dsh` shares Codex's, not Claude's. Change one and the badge is right
  live but gone after reload — a class of bug no unit test catches. Assert on `session.snapshot`.
- **Never guess a label.** A wrong badge tells the user to do the wrong thing, so an unrecognized
  failure must fall through to `unknown`, which leads with the raw text. Do not map an abort or a
  cancel onto a request-rejected code.
- **Anchor status parsing.** A bare `\d{3}` matches version strings and byte counts; require a
  `status`/`http`/`code` keyword or a following status phrase.
- **`retries` must survive a harness with no delays.** Claude reports a backoff ladder, Codex only a
  count — hence `retries: { attempts, delaysMs?, max? }` rather than a bare array.

---

<a id="fork"></a>
## 9. Fork, rewind, checkpoints

| Cell | File |
|---|---|
| Fork | `M/session/backends/<harness>-fork.ts`, registered as `Harness.forkTranscript`, driven by `M/session/session-fork.ts` |
| File rewind | `SessionBackend.rewindFiles()` |
| Checkpoints | `checkpoint_captured` event |

Fork semantics differ sharply: Claude resume is cwd-scoped so forking into a worktree needs
`forkSession()` plus relocating the `.jsonl`; Codex uses `thread/fork` + `lastTurnId` from
`metadata.codex`; older sessions resolve the boundary via `thread/turns/list` and
`beforeTurnId` (0.159 removes `thread/rollback`). Grok is a cold
`x.ai/session/fork` (spawn + initialize, no `session/new`) that copies session files and
returns `newSessionId`. Read the existing `*-fork.ts` before designing yours —
"copy the transcript" is almost never right.

`rewind_conversation` in the Claude SDK is still a placeholder; the current rewind is cosmetic.
Grok rewind is real: `x.ai/rewind/execute` with `conversation_only` / `files_only` / `all`.

---

<a id="identity"></a>
## 10. Identity: icon, hue, label, ordering

Cheap individually, and *always* the last thing anyone remembers.

| Cell | File |
|---|---|
| Icon component | `packages/ui/src/components/harness/<Harness>SessionIcon.tsx` |
| Official brand assets | `@lobehub/icons` first (`<Harness>`, `.Color`, `.Text`); add it to the importing package's dependency manifest rather than relying on workspace hoisting |
| Icon resolution (2 paths!) | `packages/ui/src/components/harness/resolve-session-icon.tsx` — both `resolveSessionIcon()` **and** `resolveSessionIconFromBrandKey()` |
| Brand hue + tokens | `packages/shared/src/harness/harness-brand.ts` |
| Hue picker label | `R/components/sidebar/AppearancePopover.tsx` |
| Suggestion ordering | `packages/shared/src/suggestion-harness-order.ts`, `R/components/chat/chat-suggestions/ChatSuggestions.tsx` (icon = `HarnessControls.PickerIcon`; visibility = `isPickerHarnessEnabled` in `R/lib/harness-visibility.ts`) |
| Order validation + persistence | `M/app-settings-service.ts` — `HARNESS_IDS`, `parseSuggestionHarnessKey`, `isHarnessOrderKey`, `readHarnessOrder`, default/secondary derivation |
| Harness settings catalog | `R/components/settings/pages/HarnessesSettingsPage.tsx` — exhaustive `CATALOG_HARNESS_META` (`R/components/settings/harnesses-settings/HarnessesSettingsParts.tsx`) over `NODE_HARNESS_IDS` |
| Session create menu | `R/lib/session-menu-items.ts` |
| Onboarding | `R/components/onboarding/OnboardingDiscover.tsx` |
| Strings | `packages/shared/src/i18n/{en,zh}.ts` — **both** |
| Regression tests | `M/app-settings-service.test.ts`, `R/lib/suggestion-harness-order.test.ts`, `R/components/settings/pages/HarnessesSettingsPage.test.tsx` |

Brand hue only applies in light mode by design; dark mode never reads it. Non-React consumers must
stamp the hue explicitly at their entry CSS (default 240).

The renderer's drag list and the main process do not share one validator. A new key can render and
move optimistically, then be removed by `readHarnessOrder()` during `saveAppSettings()`. The returned
settings and `APP_SETTINGS_CHANGED` broadcast immediately replace renderer state, so the row snaps
back with no error. Treat persistence as part of identity: test the new key in object form, string
form, and a full `harnessOrder` read/save round trip.

For session icons, reuse the official LobeHub mark when it exists. `HarnessIconFallback` supplies
running/background/unseen/automation chrome around a static mark; the glyph itself should not be a
generic Lucide placeholder. Use `.Color` when the product calls for the brand-colored mark and
`.Text` for settings detail headers.

---

<a id="install"></a>
## 11. Install catalog, auth, visibility

| Cell | File |
|---|---|
| Catalog identity | `packages/shared/src/environment/harness-installation.ts` (`NodeHarnessId`, `NODE_HARNESS_DEFINITIONS`) |
| Base SessionProvider identity | `packages/shared/src/session-provider-definitions.ts`; desktop `M/db/database-migrations.ts`; node `packages/runtime/src/{db/database.ts,session/session-provider-store.ts}` |
| Runtime resolution | `M/harness/{host,resolve-runtime,scan-cli,bundled-fallback,tarball-installer}.ts` |
| Enable / readiness | `packages/runtime/src/harness/{enable,runtime-ready}.ts` |
| Settings UI | `R/components/settings/pages/HarnessesSettingsPage.tsx` — add exhaustive catalog metadata and cover enabled/disabled rendering in its test |
| Auth UI | `R/components/settings/harnesses-settings/<Harness>AuthSettings.tsx`, `AppSettingsPage.tsx` |
| **Visibility gate** | `R/lib/harness-visibility.ts` |

`NodeHarnessId` and `HarnessId` now share ids (`acp-grok`, `acp-antigravity`), but stored rows may still say
legacy `acp` — convert with `normalizeSessionHarnessId` / `nodeHarnessIdToSessionHarnessId`, never compare directly.

Visibility fails closed: a null catalog means "not enabled". A harness absent from
`NODE_HARNESS_DEFINITIONS` is invisible in every picker with no error anywhere. This is the first
thing to check when a newly added harness "doesn't show up".

Diagnostics are allowlisted codes only (`HARNESS_DIAGNOSTIC_CODES`) — never surface raw provider
error text, it leaks credentials.

The install catalog and SessionProvider catalog are independent. A harness can be enabled, visible,
and constructible while its first send still fails because `<harness>-base` was never seeded. Test
the base row in both desktop and runtime databases. For id renames, migrate the provider catalog,
session rows, and installation rows together while keeping an explicit read alias for old data.

---

<a id="automation"></a>
## 12. Automation & collaboration

| Cell | File |
|---|---|
| Run config type | `packages/shared/src/agent-types.ts` (`ClaudeRunConfig` / `CodexRunConfig` / …) |
| Tool-side parse + defaults | `M/mcp/automation-tools.ts` |
| Pane and confirm | `R/components/automation/AutomationPane.tsx` (launch controls in `AutomationPromptComposer.tsx`), `R/components/chat/prompts/AutomationConfirmPrompt.tsx` |
| Session collaboration | `M/session/session-collaboration.ts`, `SessionAgentsConfirmPrompt.tsx` → `SessionAgentsLaunchPanel.tsx` (renders `HarnessControls.LaunchModelControl`) |

HITL confirmation for host-owned tools must resolve at the **Session** layer to work across all
harnesses — an executor-level confirm only covers Claude and Codex.

---

<a id="remote"></a>
## 13. Remote node & mobile

| Cell | File |
|---|---|
| CLI harness surface | `apps/cli/src/session/{harness-cli,harness-enable,harness-host,harness-runners}.ts` |
| Real runner | `packages/<harness>/src/` (`create<Harness>TurnRunner`) |
| Capability advertisement | `packages/shared/src/environment/capabilities.ts`, `readySessionHarnessIds()` |
| Mobile | shared `AgentEvent` stream — mostly free |

Simulated runners exist so parity tests can run without provider CLIs. They must be unreachable in
production: `createAcpOpenCodeProductionRouter` requires an explicit `allowSimulatedFallback: true`,
and `undefined`/`false` both fail closed. Never relax that.

Mobile strips tool input and truncates results to ~200 chars; a harness emitting rich tool payloads
needs an explicit exemption or the mobile view degrades silently.


### OpenCode V2 observation and native pending input

`packages/opencode/src/opencode-recovery.ts` restores facts from an exclusive durable cursor,
with a bounded current-turn projection fallback for native 2.0.24 replay gaps.
It never retries prompts or tool effects. Pending inputs use native inbox controls
and shared desktop/WebView state. Capture frontend mutation proofs before entering
host-owned backends and check them inside the lazy SDK mutation callback. Native
tool IDs need assistant-step scope; projected text requires stable block IDs.
See [recovery and inbox contracts](../../../../docs/harness/opencode/upgrades/recovery-inbox-2.0.27.md).

### OpenCode V2 on headless nodes

The desktop V2 client, translator and recovery are shared under
`packages/opencode/src`; desktop imports them from `@superone/opencode/*`. The node runner uses
native cold catalogs and persists its resume ID and agent in SQLite. Resolve
catalog launch settings on every turn, including endpoint-only configurations.
Keep native permission scopes in durable waiters; node once/reject approval must
not reuse generic remembered tool names or bypass presets. Native success events
are authoritative when an HTTP acknowledgement is lost, and unknown delivery
must never trigger automatic resubmission. Persistent managed V2 nodes now expose
leased Steer/inbox/OAuth/reload/manual Retry and native rewind/fork through the
shared runtime. Node API-key provider bindings keep model catalogs scoped to the
selected credential. See [completion](../../../../docs/harness/opencode/upgrades/completion-2.0.27.md).

### OpenCode V2 owned executor isolation

Native 2.0.24 startup resumes suspended sessions from its database. Separate
ports and MCP config alone do not isolate executors: each logical SuperOne
session needs a stable private `OPENCODE_DB`, and cold catalog probes need a
disposable credentials-only copy. Import with a read-only WAL snapshot, retain
the requested native conversation/children, drop unrelated actors and clear old
executor claims before startup. Never submit synthetic recovery input. Service
mode owns its password in native service config, so also isolate configuration
and registration files; never ensure/stop the user default. Seed authenticated
host MCP before location boot and allow the observed 100ms tool-catalog debounce
to settle before input. Real concurrent same-directory MCP calls and cold native
conversation import tests guard these contracts.

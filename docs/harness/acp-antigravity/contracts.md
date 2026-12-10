# Antigravity (ACP) runtime contracts

Non-obvious upstream behaviors that SuperOne depends on.

## 1. Sibling `localharness_external` binary requirement (retired; observed in 1.3.0)

- **Status**: retired. SuperOne runs the user-installed `agy` CLI in place and no longer downloads or extracts `agy_acp_server`, so nothing depends on this layout.
- **Behavior**: `agy_acp_server.par` (`agy_acp_server.exe` on Windows) spawns a sibling `localharness_external` (`localharness_external.exe` on Windows) executable from the same directory.
- **SuperOne code**: none. `packages/runtime/src/harness/antigravity-runtime.ts` only migrates a saved legacy `agy_acp_server` command to `agy`.
- **Guard**: `packages/runtime/src/harness/antigravity-runtime.test.ts` covers that migration.

## 2. Plaintext OAuth prompt lines on stdout (observed in 1.3.0)

- **Behavior**: During Google OAuth (`oauth-personal` / `oauth-business`), `agy_acp_server.par` may write human-readable OAuth instructions and the `https://accounts.google.com/...` URL directly to `stdout`, which is otherwise the NDJSON ACP transport stream.
- **SuperOne code**: `packages/acp/src/process.ts` (`onStdoutLine` filter), `packages/acp/src/antigravity-runtime-bridge.ts`, `apps/desktop/src/main/acp/antigravity-auth-service.ts`
- **Guard**: `apps/desktop/src/main/acp/antigravity-protocol.test.ts`, `apps/desktop/src/main/acp/antigravity-auth-service.test.ts`

## 3. Native `~/.gemini` & OS Keyring reuse, per-process `TMPDIR`, and ambient env stripping (observed in 1.3.0 / 1.5.3)

- **Behavior**:
  1. `agy` `1.5.3` (`acpLanguageServer`) natively reads user customizations, MCP servers, skills, rules, brain transcripts, and conversation SQLite databases from `~/.gemini` (`~/.gemini/antigravity-cli/...`) and stores OAuth tokens in the OS Keyring (`keyringAuth` / `jetski-standalone-oauth-token`), ignoring `GEMINI_HOME` and `AGY_ACP_FORCE_FILE_STORAGE`.
  2. SuperOne does **not** override `--gemini-dir` or `GEMINI_HOME`, so Antigravity ACP sessions reuse the user's native `~/.gemini` configuration and existing CLI Keyring login directly. Because Keyring-backed OAuth leaves no `oauth_creds.json` file on disk, `AntigravityAuthService` and `authenticateAntigravityRuntime` persist `oauthSignedIn` in `~/.superone/antigravity/auth-config.json` and abort session startup immediately (`ANTIGRAVITY_AUTH_REQUIRED`) if `authenticate` emits an interactive OAuth URL prompt on `stdout` or `stderr`.
  3. Each spawned process still receives an isolated `TMPDIR` under `~/.superone/antigravity/tmp` and strips ambient `GEMINI_*` / `GOOGLE_*` / `CLOUD_SHELL` variables from `baseEnv` so unrelated shell credentials cannot override the configured authentication method.
- **SuperOne code**: `packages/acp/src/antigravity-profile.ts`, `packages/acp/src/antigravity-oauth-url.ts`, `apps/desktop/src/main/acp/antigravity-auth-service.ts`, `packages/acp/src/antigravity-runtime-bridge.ts`, `packages/acp/src/antigravity-db-usage.ts`
- **Guard**: `apps/desktop/src/main/acp/antigravity-auth-service.test.ts`

## 4. `interaction_*` and `agent_ask_user` permission request payload (observed in 1.3.0 / 1.4.5)

- **Behavior**: When the agent asks the user clarifying questions, it sends a `session/request_permission` request with `toolCallId` prefixed by `interaction_` (or `toolCall.rawInput.tool_name === 'agent_ask_user'`) without a corresponding `tool_call` / `tool_call_update` session update. `AcpBackend.handleAskUserQuestion` emits streaming and completed `AskUserQuestion` `tool_use` + `tool_result` `content_delta` events so the question and user response render in the chat transcript, while `acp-runtime.ts` closes and advances the Antigravity thinking step around the interaction.
- **SuperOne code**: `packages/acp/src/antigravity-protocol.ts`, `packages/acp/src/acp-runtime.ts`, `apps/desktop/src/main/session/backends/acp-backend.ts`, `packages/acp/src/permission-map.ts`, `apps/desktop/src/main/acp/acp-permission-preapprove.ts`
- **Guard**: `apps/desktop/src/main/acp/antigravity-protocol.test.ts`, `apps/desktop/src/main/session/backends/acp-backend.test.ts`

## 5. Per-turn real-time token usage and SQLite `steps` schema evolution (observed in 1.4.5 / 1.4.8 / 1.5.3)

- **Behavior**:
  1. Conversation `.db` files use either `steps(idx INTEGER PRIMARY KEY, step_type, metadata, step_payload, ...)` (`1.4.8+`), `steps(idx INTEGER PRIMARY KEY, step_payload BLOB)` (`1.4.5`), or `steps(step_index, step_type, step_payload, metadata)` (`1.3.0`). Only `step_type = 15` (`STEP_TYPE_PLANNER_RESPONSE`) represents conversation planner steps; `step_type = 23` is an internal context-compaction checkpoint call (~250k tokens) and must be excluded from turn usage.
  2. During a turn, `localharness_external` emits `StepUpdate` followed by `UsageUpdate`. At turn end, `agy acp` returns `PromptResponse(stop_reason, usage=turn_usage)`.
  3. On the ACP wire, `PromptUsage.input_tokens` sums full prompt tokens across all LLM calls in the turn (including uncached re-uploads and subagent steps), and in `1.5.3+` `PromptUsage.output_tokens` already includes `thought_tokens` (`total_tokens == input_tokens + output_tokens`). In SQLite `StepMetadata.ModelUsageStats` (protobuf field 9), each planner step $k$ has total prompt occupancy `stepPrompt(k) = input_tokens + cache_read_tokens` and total output `stepOut(k) = max(output_tokens, candidates_tokens + thoughts_tokens)`. Because Gemini implicit caching aligns to 4,096-token blocks, takes multiple steps to warm up (`cache_read_tokens = 0`), and expires after 5 minutes of idle time, summing raw `input_tokens` across steps re-counts uncached prompt prefixes. Instead, incremental input added to the context window on step $k$ is `max(0, stepPrompt(k) - max(prevContext, cache_read_tokens(k)))`, seeded with `prevContext` from the last planner step before the current turn's `USER_INPUT` boundary (and resetting `prevContext` if `stepPrompt(k) < prevPrompt` after context compaction). When SQLite turn usage is available, `syncAntigravityTurnFromDb` uses the SQLite incremental turn summary directly rather than taking `Math.max` against cumulative `PromptResponse.usage`.
  4. Thinking steps are opened lazily upon receipt of actual non-empty `agent_thought_chunk` updates (never eagerly on prompt dispatch or tool-advance), and empty thinking frames are retracted so the UI never displays phantom "reasoning..." states.
  5. `agy` `1.5.3` does not emit an ACP compaction lifecycle (`compaction_update` / `auto_compact_*` / `x.ai/compact_conversation`). `step_type = 23` is one finished checkpoint, not a start: `created_at` and `completed_at` on that row are the duration, the previous planner step's occupancy is the pre-token count, and the next planner step's prompt is the post-token count. SuperOne sends `/compact` as a normal `session/prompt` (that turn is the manual start and end) and reads the conversation db once per new `tool_call`, plus once when the turn settles, to emit an automatic end only.
- **SuperOne code**: `packages/acp/src/antigravity-db-usage.ts`, `packages/acp/src/antigravity-db-proto.ts`, `packages/acp/src/antigravity-compaction.ts`, `packages/acp/src/antigravity-subagent-transcript.ts`, `packages/acp/src/antigravity-runtime-bridge.ts`, `packages/acp/src/acp-runtime.ts`, `apps/desktop/src/main/session/backends/acp-backend.ts`, `apps/desktop/src/main/usage-stats-backfill.ts`
- **Guard**: `apps/desktop/src/main/acp/antigravity-slash-and-usage.test.ts`, `packages/acp/src/antigravity-compaction.test.ts`, `packages/acp/src/antigravity-subagent.test.ts`, `apps/desktop/src/main/session/backends/acp-backend.test.ts`, `apps/desktop/src/main/usage-stats-service.test.ts`

## 6. Slash command advertisement timing, skills discovery, and `/workflows` exclusion (observed in 1.4.5)

- **Behavior**:
  1. `AgyAdapter.new_session` and `_restore_session` schedule `_send_available_commands_update` with `asyncio.sleep(0)`, which can flush in the same stdout chunk as `NewSessionResponse` before `@agentclientprotocol/sdk` attaches the session on the client side, and only advertises `plan`, `logout`, `usage` without `SKILL.md` skills.
  2. Antigravity disables `run_workflow` in `antigravitySessionMeta` and does not support Grok `/workflows`.
- **SuperOne code**: `packages/acp/src/antigravity-slash-commands.ts`, `packages/acp/src/antigravity-profile.ts`, `apps/desktop/src/main/session/backends/acp-backend.ts`, `apps/desktop/src/renderer/src/components/chat/composer/ChatInput.tsx`, `apps/desktop/src/renderer/src/stores/chat-store/helpers/send-message.ts`
- **Guard**: `apps/desktop/src/main/acp/antigravity-slash-and-usage.test.ts`

## 7. MCP, `run_command`, and `edit_file` tool `step.content` timestamp header, `.system_generated/steps/<N>/output.txt` spill files, and full input/output/diff preservation (observed in 1.4.5 / 1.5.3 / 1.23.2)

- **Behavior**:
  1. `localharness_external` and `acpLanguageServer` prepend `Created At: <ISO>\nCompleted At: <ISO>\n` to `step.content` (which `AgyAdapter._stream_live_step` / `ACPServer.sendStepUpdatesWithMode` emits as `rawOutput` and `content[0].content.text` on `tool_call_update(status="completed")`).
  2. When an MCP or built-in tool output (including `run_command`) exceeds the step inline limit (~10 KB), Antigravity writes the full body to `file:///.../.system_generated/steps/<N>/output.txt` and replaces `step.content` with either `The output was large and was saved to: file:///.../.system_generated/steps/<N>/output.txt` (`1.4.5`) or `The tool's output was truncated due to being too long. You can find the full output in a file at file:///.../.system_generated/steps/<N>/output.txt.\n\nHere is a preview with the middle of the output truncated:\n...` (`1.5.3`). For `run_command`, the spilled `output.txt` body starts with `Command exited with code <N>.\n\nCommand output:\n` (or `The command exited with code <N>.\nOutput:\n`).
  3. On `tool_call_update(status="completed")` for `edit_file` (`code_action`), `agy` 1.5.3 (`ACPServer.getToolOutput` -> `GetCodeActionDiff` -> `unifiedDiffToOldAndNewTexts`) emits a `{ type: "diff", path, oldText, newText }` block containing the **entire file** before and after the edit, while omitting `rawInput` on the completion frame. If `boundText` (8,000-char tail slicing) runs on `diff.oldText`/`diff.newText` or if the full-file diff overwrites the `Target`/`Replacement` snippet from `tool_call`, edits in the upper/middle portion of a large file (> 8 KB) produce identical tail-sliced `old_string`/`new_string` with `[Earlier output truncated]` and lose the `+N/-M` line delta badge.
  4. Applying `[Earlier output truncated]` tail-slicing (`boundText` at 8,000 chars) or ACP `tool_result` head-slicing (`summary.slice(0, 4000)`) to `rawInput`, `rawOutput`, `content` blocks, MCP outputs, `Edit`/`Write` diffs, or Bash (`run_command`) outputs truncates terminal command outputs, corrupts `Edit` diffs, and breaks inline `widget_code` HTML/CSS/JS.
- **SuperOne code**: `packages/acp/src/antigravity-protocol.ts` (`sanitizeAntigravityToolInput`, `unwrapAntigravityToolOutputText`, `compactDiffPair`, `normalizeAntigravitySessionUpdate`), `packages/acp/src/tool-result-map.ts` (`shouldKeepFullToolResult`)
- **Guard**: `apps/desktop/src/main/acp/antigravity-protocol.test.ts`

## 8. Mid-turn message queueing and native concurrent `session/prompt` Steer (observed in 1.5.3)

- **Behavior**:
  1. In `agy` `1.5.3` (`acpLanguageServer`), `(*ACPServer).Prompt` calls `(*Session).acquireTurn`: when a turn is already active (`turnDone != nil`), `isSteer` is `true`. Instead of rejecting concurrent prompts, `Prompt` sends `SendUserMessage` into the running cascade (`MessageHub` queues it for the next step boundary without cancelling active tools), calls `s.finishSteer()` to close the previous leg's `steerCh` so the earlier `session/prompt` RPC resolves immediately with `{ stopReason: "end_turn", usage: preSteerTurnUsage }`, and blocks in `s.awaitTurn(ctx, turnDone, steerCh)` until either another steer arrives or the cascade goes idle.
  2. Both `agy`'s wire `consumeTurnUsageLocked` (`idx > s.lastConsumedStep`) and SuperOne's SQLite step query (`idx > MAX(STEP_TYPE_USER_INPUT)`) reset per-turn token counters after the steered `USER_INPUT` step, so each steered bubble receives its own non-cumulative leg usage.
  3. SuperOne parks mid-turn sends in the host queue and exposes a single `Steer` action (`acp.steer_queued` -> `runtime.interject` -> `createAntigravitySteerablePrompt`), which dispatches the concurrent `session/prompt` without `session/cancel`, splits the live assistant bubble (`splitLiveAssistantAfterInterject`) without subtracting pre-steer usage from post-steer usage, and keeps `runtime.prompt` alive until the latest steered leg settles cleanly. If the steered `session/prompt` rejects before admission, the active leg stays alive and the queued message is restored.
- **SuperOne code**: `packages/acp/src/antigravity-steer.ts`, `packages/acp/src/antigravity-subagent.ts`, `packages/acp/src/acp-runtime.ts`, `apps/desktop/src/main/session/backends/acp-backend.ts`
- **Guard**: `apps/desktop/src/main/acp/acp-runtime-concurrent-turn.test.ts`, `apps/desktop/src/main/session/backends/acp-backend-queued-send.test.ts`

## 9. `write_to_file` / `multi_replace_file_content` permission frame vs. `code_action` execution step reconciliation (retired; observed in 1.4.5 / 1.23.2)

- **Status**: retired. The mismatch lived in the Python `agy_acp_server` adapter (`AgyAdapter._resolve_permission_frame`), which SuperOne patched through a `sitecustomize.py` bootstrap. SuperOne has launched the `agy` CLI instead since it stopped downloading that server, and the patch was deleted.
- **Behavior**: the adapter queued a permission frame under the model's tool name (`write_to_file`, `replace_file_content`, `multi_replace_file_content`), but the executed `code_action` step always arrived as `replace_file_content` without the diff fields, so a `Write` card stayed in progress and a second `Edit` card opened.
- **SuperOne code**: `packages/shared/src/content-delta.ts` still keeps a `Write` block from being downgraded by a later `Edit` update without replacement fields.
- **Guard**: `packages/shared/src/content-delta.test.ts`

## 10. Cloud Code PA quota endpoint resolution (`daily-cloudcode-pa` vs `cloudcode-pa`) (observed in 1.4.5)

- **Behavior**:
  1. `agy_acp_server.par` (`google3/cloud/developer_experience/antigravity_extensions/acp_server/ccpa_connection/onboard.py`, `_determine_endpoint`) selects a single Cloud Code PA endpoint from the `v1internal:loadCodeAssist` response based on `paidTier.usesGcpTos`:
     - When `paidTier.usesGcpTos` is falsy (Consumer tiers: Free, Google AI Pro, Google AI Ultra), Antigravity connects to `https://daily-cloudcode-pa.googleapis.com` (`_PROD_DAILY_ENDPOINT`).
     - When `paidTier.usesGcpTos === true` (Enterprise / Workspace GCP ToS tiers), Antigravity connects to `https://cloudcode-pa.googleapis.com` (`_PROD_ENDPOINT`).
  2. Both endpoints accept the same OAuth access token and respond `200 OK` to `v1internal:retrieveUserQuotaSummary` and `v1internal:fetchAvailableModels`, but they maintain separate backend quota states (`cloudcode-pa.googleapis.com` can hold an independent or exhausted bucket from other Cloud Code surfaces while `daily-cloudcode-pa.googleapis.com` holds the active Antigravity consumer quota, e.g. `remainingFraction: 0.98` vs `0.02`).
  3. Querying both endpoints in parallel and merging windows by maximum `usedPercent` overwrites the active endpoint's real remaining quota with stale/exhausted values from the inactive endpoint. Quota probing must resolve the ordered endpoint list from `usesGcpTos` (`resolveAntigravityQuotaEndpoints`) and stop once the primary active endpoint returns quota windows.
- **SuperOne code**: `packages/runtime/src/usage/antigravity.ts`
- **Guard**: `apps/desktop/src/main/acp/antigravity-protocol.test.ts`

## 11. External CLI minimum version (`agy >= 1.5.22`), live background task/subagent tracking, and retirement of legacy `< 1.5.15` wakeup workaround

- **Behavior**:
  1. Asynchronous background execution in `agy` spans `invoke_subagent`, backgrounded `run_command` (when exceeding `WaitMsBeforeAsync`), `schedule`, `run_workflow`, and `swarm` (`action: "add"`).
  2. Upstream fixes:
     - In `agy` `1.5.15`, `agy acp` keeps `session/prompt` open across non-daemon background task and subagent wake-ups until that work finishes, streaming all wakeup steps and reporting combined token usage natively on the ACP wire (while daemon tasks such as dev servers still let the turn end immediately). `session/cancel` also closes in-progress tool calls cleanly.
     - In `agy` `1.5.16`, subagent and workflow permission requests, form prompts, and questions forward natively to the ACP client without stalling for 60 seconds.
  3. SuperOne enforces a strict external CLI minimum version gate (`EXTERNAL_CLI_MIN_VERSIONS['acp-antigravity'] = '1.5.22'`, alongside `acp-grok >= 1.0.92` and `opencode >= 2.0.0`):
     - Outdated CLIs are marked `state: 'incompatible'` (`diagnostic.code = 'incompatible'`) in harness discovery, readiness probes, and Settings → Harnesses (with an inline one-click upgrade block), and blocked fail-closed (`HarnessNotReadyError`) before process launch and on `initialize` `agentInfo.version`.
     - Because `agy >= 1.5.16` handles wakeups natively on the ACP wire, the legacy `< 1.5.15` transcript-replay wakeup workaround (`acp_wake_*` bubble synthesis, `idleWatchStepIndex` polling, `resumeInteractionStream`, and pre-`user_message_chunk` replay suppression) has been removed completely.
     - SuperOne retains live in-turn progress tracking for subagents, swarm workers, workflows, and background `Bash` tasks (`task_started`, `task_progress`, `subagent_usage`, `watchBashOutput`, `pollWorkflowTaskProgress`, `task_notification`, `Bash` `tool_result` + `outputPath` backfill from `<SYSTEM_MESSAGE>`, saved image paths, and kill reconciliation).
- **SuperOne code**: `packages/shared/src/environment/external-cli-install.ts`, `packages/runtime/src/harness/external-cli-version.ts`, `packages/runtime/src/harness/runtime-ready.ts`, `apps/desktop/src/main/harness/resolve-runtime.ts`, `packages/acp/src/antigravity-subagent.ts`, `packages/acp/src/antigravity-background-task.ts`, `packages/acp/src/antigravity-background-task-transcript.ts`, `packages/acp/src/antigravity-wakeup-emitter.ts`, `packages/acp/src/antigravity-subagent-transcript.ts`, `packages/acp/src/antigravity-steer.ts`, `packages/acp/src/acp-runtime.ts`
- **Guard**: `packages/shared/src/environment/external-cli-install.test.ts`, `packages/runtime/src/harness/external-cli-version.test.ts`, `packages/acp/src/antigravity-subagent.test.ts`, `packages/acp/src/antigravity-subagent-kill.test.ts`, `packages/acp/src/antigravity-background-wakeup.test.ts`, `packages/acp/src/antigravity-background-workflow.test.ts`, `packages/acp/src/antigravity-background-task-transcript.test.ts`, `apps/desktop/src/renderer/src/components/settings/pages/HarnessesSettingsPage.test.tsx`

## 12. Built-in `GENERIC` subhandler tools (`manage_task`, `manage_subagents`, `schedule`, `define_subagent`, `send_message`), MCP resource tools (`list_resources`, `read_resource`), and native `getToolKindTitleAndLocations` wire titles (observed in 1.23.2 / 1.5.3)

- **Behavior**:
  1. Antigravity's built-in orchestration, scheduling, messaging, and MCP resource tools emit PascalCase `rawInput` fields (`manage_task`: `{ Action, TaskId, Input }`; `manage_subagents`: `{ Action, ConversationIds }`; `schedule`: `{ Prompt, DurationSeconds, CronExpression, IsDaemon, ExactTiming, MaxIterations, TimerCondition }`; `define_subagent`: `{ Name, Description, SystemPrompt, EnableWriteTools, EnableMCPTools, EnableSubagentTools }`; `send_message`: `{ Recipient, Message }`; `list_resources`: `{ ServerName }`; `read_resource`: `{ ServerName, Uri }`). Note that `isTrackedBackgroundCandidateTool` in `antigravity-background-task.ts` matches `toolName.toLowerCase() === 'schedule'`, so `schedule` normalizes to canonical UI name `'Schedule'`.
  2. On `tool_call_update(status: "completed" | "failed")`, `(*ACPServer).getToolOutput` omits `rawOutput` and `content` for `CortexStepGeneric` subhandlers (`manage_task`, `manage_subagents`, `schedule`, `define_subagent`, `send_message`, `manage_inbox`), while writing the full `GENERIC` step output to `<brainRoot>/<sessionId>/.system_generated/logs/transcript_full.jsonl` (and `transcript.jsonl`). `normalizeAntigravitySessionUpdate` caches open inputs by `toolCallId` and resolves completed `GENERIC` step outputs from the session transcript when `rawOutput` and `content` are empty.
  3. When `agy` `1.5.3` `(*ACPServer).getToolKindTitleAndLocations` emits human titles instead of `"Running <tool>"`:
     - `CortexStepReadResource` emits `kind: "read", title: 'Resource "<uri>"'` (mapped to `ReadMcpResource` rather than file `Read`).
     - `CortexStepReadUrlContent` emits `kind: "read", title: "URL https://..."` (mapped to `WebFetch` rather than file `Read`).
     - `CortexStepCommandStatus` (`title: "Waiting for command completion", kind: "execute"`) and `CortexStepSendCommandInput` (`title: 'Send "..." to command', kind: "execute"`) map to `TaskOutput` and `ManageTask` (`send_input` / `kill`) rather than `Bash`.
     - `CortexStepEditNotebook` / `CortexStepExecuteNotebook` (`title: "Notebook <path>"`) map to `NotebookEdit`, and sparse `call_mcp_tool` frames before `ServerName`/`ToolName` arrive map to `UseTool` (`HIDDEN_UI_TOOL_NAMES`).
- **SuperOne code**: `packages/acp/src/antigravity-manage-task.ts`, `packages/acp/src/antigravity-protocol.ts`, `packages/acp/src/tool-normalization.ts`, `packages/shared/src/tool-ui.ts`, `packages/shared/src/tool-ui-builtin.ts`
- **Guard**: `apps/desktop/src/main/acp/antigravity-protocol.test.ts`, `packages/acp/src/antigravity-builtin-tools.test.ts`

## 13. Unadvertised Streamable HTTP MCP transport in `initialize` (observed in 1.5.3)

- **Behavior**:
  1. `agy acp` `1.5.3` omits `agentCapabilities.mcpCapabilities` in its `initialize` response (`agentCapabilities` contains only `loadSession`, `promptCapabilities`, and `_meta.antigravity`, alongside `agentInfo: { name: "Antigravity ACP Server", version: "1.5.3" }`).
  2. Despite omitting `mcpCapabilities.http`, `acpLanguageServer` natively supports ACP `McpServerHttp` (`{ type: "http", name, url, headers }`) in `session/new` and `session/resume`, forwarding `Authorization` and `X-SuperOne-Session-Id` headers and maintaining stateful `mcp-session-id` across `initialize`, `notifications/initialized`, `tools/list`, and `tools/call` without spawning a per-session Node/Electron helper process.
  3. `readAgentCapabilities` and `mcpTransportCapsFromAgent` enable `mcp.http = true` when Antigravity is identified via `agentCapabilities._meta.antigravity`, `agentInfo.name`, or `agentId === 'antigravity'`.
- **SuperOne code**: `packages/acp/src/acp-capabilities.ts`, `packages/acp/src/config-map.ts`, `packages/acp/src/acp-mcp.ts`
- **Guard**: `packages/acp/src/acp-capabilities.test.ts`, `packages/acp/src/acp-mcp.test.ts`

## 14. Process-level permission flags (`--sandbox`, `--dangerously-skip-permissions`) and runtime restart + `session/resume` on `auto` / `bypassPermissions` transitions (observed in 1.5.3)

- **Behavior**:
  1. In `agy` `1.5.3` (`(*ACPServer).setSessionMode` and `(*ACPServer).applySettings`), ACP `session/set_mode` only accepts `"default"` and `"plan"` (returning `-32602` for any other mode ID), and `session/new` / `session/resume` `_meta.antigravity` only consumes `systemPrompt` (`modeId` is ignored). Backend tool auto-execution (`SetToolPermissionMode` and `SetAutoExecutionPolicy`) is fixed at `agy acp` process startup from `settings.json` plus CLI flags:
     - Default (`agy acp`): `SetToolPermissionMode("request-review")` + `SetAutoExecutionPolicy(1)`. Tools requiring approval emit `RequestedInteraction` (`session/request_permission` while `*streamFence` is open; parked indefinitely when `*streamFence` is closed during post-turn background wakeups).
     - `agy acp --sandbox --dangerously-skip-permissions`: `SetTerminalSandboxSettings(true)` + `SetToolPermissionMode("always-proceed")` + `SetAutoExecutionPolicy(3)`. Enforces OS Seatbelt sandboxing while allowing tools (including post-turn background wakeup tools) to execute without blocking on `RequestedInteraction`.
     - `agy acp --dangerously-skip-permissions`: `SetToolPermissionMode("always-proceed")` + `SetAutoExecutionPolicy(3)` with `SetTerminalSandboxSettings(false)`.
  2. SuperOne maps `PermissionMode` to three launch profiles (`antigravityPermissionLaunchProfile` / `applyAntigravityPermissionLaunchArgs`): `'standard'` (`default`, `acceptEdits`, `plan`), `'auto'` (`--sandbox --dangerously-skip-permissions`), and `'bypass'` (`--dangerously-skip-permissions`). Transitions within `'standard'` stay in-process (`session/set_mode` + client-side `acceptEdits` approval), while transitions across `'standard'` <-> `'auto'` <-> `'bypass'` tear down the `agy acp` process (immediately when idle, or deferred to the next `ensureRuntime()` boundary if a turn or background task is active) and respawn with `resumeSessionId` set to the live `sessionId` (`session/resume`).
- **SuperOne code**: `packages/acp/src/antigravity-runtime-bridge.ts`, `packages/acp/src/acp-runtime.ts`, `apps/desktop/src/main/session/backends/acp-backend.ts`
- **Guard**: `apps/desktop/src/main/acp/antigravity-permission-launch.test.ts`

## 15. Per-model `thought_level` options and suffixed `models.availableModels` overlay (observed in 1.5.9)

- **Behavior**:
  1. In `agy` `1.5.9`, `session/new` and `session/resume` return both `configOptions` (base model IDs in `id: "model"`, permission modes `default, accept-edits, auto, plan` in `id: "mode"`, and `id: "thought_level"` for the **currently active** model only) and `models.availableModels` (containing suffixed model-effort pairs alongside unsuffixed fixed-effort models).
  2. Specifically, only `gemini-4-hydrogen` advertises 4 `thought_level` tiers (`low`, `medium`, `high`, `xhigh`); `gemini-4-carbon`, `gemini-4-argon`, `gemini-3.8-flash`, `claude-opus-5-5`, and `claude-sonnet-5-5` advertise 3 tiers (`low`, `medium`, `high`); and `gemini-pro-orchestrator`, `gemini-pro-orchestrator-argon`, and `gpt-oss-120b-medium` advertise 0 tiers (when selected via `session/set_model`, `agy` omits `thought_level` from `configOptions` while keeping `id: "mode"`).
  3. Because `session/new` starts on `gemini-4-hydrogen` by default, reading `configOptions.thought_level` globally without per-model metadata exposes 4 effort tiers for every model, and when `thought_level` disappears on a 0-tier model, a naive `category === "mode"` fallback misidentifies `id: "mode"` (`default, accept-edits, auto, plan`) as session modes.
  4. SuperOne overlays `models.availableModels` (`extraModels`) onto `configOptions` base models via `overlayAcpModelList` to populate per-model `supportsEffort` and `supportedEffortLevels`, excludes permission-mode value sets (`isAcpPermissionModeValues`) from `extractModesFromNewSessionResult` / `extractModeConfig`, preserves `extraModels` across `config_option_update` and SQLite cache refreshes (`isCatalogFresh` invalidates cached Antigravity catalogs lacking per-model effort metadata), and scopes/clamps effort options per model (`acpEffortOptionsForModel` / `clampAcpEffortForModel`) across desktop, preferences, agent profiles, remote system info, and mobile.
- **SuperOne code**: `packages/shared/src/harness/acp-mode-catalog.ts`, `packages/shared/src/effort-labels.ts`, `packages/acp/src/config-map.ts`, `apps/desktop/src/main/acp/acp-model-cache.ts`, `apps/desktop/src/main/acp/acp-resources-storage.ts`, `packages/chat-core/src/reducer.ts`, `apps/desktop/src/renderer/src/stores/chat-store/harness/acp-handler.ts`, `apps/desktop/src/renderer/src/harness-ui/acp/AcpModelSelector.tsx`, `apps/mobile/src/model-selection-state.ts`
- **Guard**: `packages/shared/src/harness/acp-mode-catalog.test.ts`, `apps/desktop/src/main/acp/antigravity-effort-catalog.test.ts`, `apps/desktop/src/main/acp/acp-model-cache.test.ts`, `apps/desktop/src/main/agent/remote-harness-system-info.test.ts`, `apps/mobile/src/model-selection-state.test.ts`

## 16. Degraded empty model catalog on Cloud Code PA fetch failure during `session/new` / `session/resume` (observed in 1.5.9)

- **Behavior**:
  1. If `agy acp` fails or times out fetching models from Cloud Code PA during startup (for example, proxy interruption or `FAILED_PRECONDITION: User location is not supported for the API use`), `session/new` and `session/resume` still succeed (`200`), returning `configOptions` with only `id: "mode"` (`configOptions.length === 1`) and no `models` (`currentModelId: ""`, `availableModels: []`).
  2. In that degraded process, every `session/set_model` call fails with `RequestError: Unknown model ID: <id>`, and calling `session/prompt` emits an `agent_message_chunk` error (`failed to construct executor: plan model not specified; you must specify a valid model` on new trajectories, or `failed to construct executor: unknown model key MODEL_PLACEHOLDER_...: model not found` on resumed trajectories) before ending the turn.
  3. SuperOne preserves previously cached `model` and `thought_level` `configOptions` in `mergeAgentCatalog` (and invalidates cached Antigravity catalogs lacking `id: "model"` in `isCatalogFresh`), respawns degraded `models=0` Antigravity runtimes once before `setModel`/`send` (dropping uncommitted 0-turn session IDs so a clean `session/new` runs), and surfaces an explicit Cloud Code network/region `message_error` while tearing down the broken runtime if the catalog remains empty.
- **SuperOne code**: `packages/acp/src/antigravity-model-guard.ts`, `apps/desktop/src/main/acp/acp-model-cache.ts`, `apps/desktop/src/main/session/backends/acp-backend.ts`
- **Guard**: `apps/desktop/src/main/acp/antigravity-empty-catalog.test.ts`, `apps/desktop/src/main/acp/acp-model-cache.test.ts`

## 17. Global MCP lazy loading (`ForceAllToolsEager` on `session/new` `mcpServers`) and inactive bridge cache preservation (observed in 1.5.24)

- **Behavior**:
  1. `agy acp` loads MCP servers declared in `~/.gemini/config/mcp_config.json` lazily via `call_mcp_tool` (writing tool schemas under `<appDataDir>/mcp/<serverName>/*.json`), whereas passing external MCP servers through ACP `session/new` / `session/resume` `mcpServers` activates `ForceAllToolsEager = true` (`google-antigravity/antigravity-cli#1530`). Under `ForceAllToolsEager`, all MCP tools compete for a shared ~20k-token eager cap without falling back to `call_mcp_tool` / `Lazy:`, evicting large-schema tools and leaving `# superone` with 0 tools.
  2. When a global `mcp_config.json` server responds to `tools/list` with `{ tools: [] }` (or omits `capabilities.tools`), `agy` overwrites `<appDataDir>/mcp/<serverName>/` to 0 files — so any session-less `agy` run (model-catalog probes, auth checks, standalone CLI invocations, or another SuperOne variant) wipes the live session's cached `superone` schemas. Responding to `tools/list` with JSON-RPC `-32601` (`MethodNotFound`) after a normal `initialize` keeps the server silent outside active sessions while leaving `<appDataDir>/mcp/<serverName>/` intact with no retry loop or `session/new` delay.
  3. SuperOne injects `superone` into `~/.gemini/config/mcp_config.json`, omits Claude disk configs (`~/.claude.json`, `.claude/settings.json`, `.mcp.json`) from Antigravity `session/new` / `session/resume` `mcpServers` (`includeDiskConfigs: false`), and uses `createInactiveSuperoneBridgeServer()` when session IPC env vars are absent or the variant does not match.
- **SuperOne code**: `packages/acp/src/acp-mcp.ts`, `packages/acp/src/acp-runtime.ts`, `apps/desktop/src/main/acp/antigravity-mcp-config.ts`, `apps/desktop/src/main/session/backends/acp-backend.ts`, `apps/desktop/src/main/mcp/superone-mcp-stdio-inactive.ts`, `apps/desktop/src/main/mcp/superone-mcp-stdio-bridge.ts`
- **Guard**: `packages/acp/src/acp-mcp.test.ts`, `apps/desktop/src/main/acp/acp-runtime.test.ts`, `apps/desktop/src/main/acp/antigravity-mcp-config.test.ts`, `apps/desktop/src/main/mcp/superone-mcp-stdio-bridge.test.ts`

## 18. Built-in `image-generator` and `browser` subagent types on `invoke_subagent` (observed in 1.5.27)

- **Behavior**:
  1. `invoke_subagent` names its target in `rawInput.TypeName`. Besides agents the model defines with `define_subagent`, `agy` ships built-in types: `image-generator` (`customizations/builtin/agents/image_generator.go`, gated by the `enable-image-generator-subagent` flag) and `browser`. Across 63 local transcripts these were the only two `TypeName` values (26 and 6 calls).
  2. `TypeName` is a plain string, and another harness can carry a custom agent called `image-generator`. `normalizeAntigravityRawInput` therefore sets `isImageGenerator: true` on the normalized `Agent` input next to `subagent_type`; the ACP mapper and the remote input projection keep the flag, and the subagent card reads only the flag for its banana glyph, "Nano Banana" tag and fixed colour. The saved-image gallery fallback still keys on the type name.
  3. With a `Subagents: [...]` batch, only the first entry's type is read.
- **SuperOne code**: `packages/acp/src/antigravity-protocol.ts`, `packages/acp/src/tool-normalization.ts`, `packages/shared/src/tool-ui.ts`, `packages/shared/src/remote-tool-input.ts`, `packages/chat-view/src/presenters/SubagentBlock.tsx`, `packages/chat-view/src/presenters/subagent-colors.ts`, `packages/chat-view/src/presenters/media-generation.ts`
- **Guard**: `packages/acp/src/antigravity-subagent.test.ts`, `packages/acp/src/agent-event-mapper.test.ts`, `packages/shared/src/remote-tool-input.test.ts`, `apps/desktop/src/renderer/src/components/chat/subagent/subagent-utils.test.ts`, `packages/chat-view/src/presenters/subagent-colors.test.ts`

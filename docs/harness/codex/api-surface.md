# Codex API surface

Ledger version: `0.179.0` · Check: `bun scripts/harness-api-inventory.ts codex`

Inventoried from the pinned npm binary, with and without `--experimental`. The
checker covers RPC method names; field-level changes and feature flags are
reviewed in [the upgrade record](upgrades/0.177.1.md). A notification appearing
in the stable generated schema does not make its underlying feature stable.

Statuses describe actual SuperOne integration, not every upstream field. `used`
means the method is called or its event is consumed; `partial` names runtime or
payload limits. Generic routing or safe rejection alone does not count as a
feature integration. Unlisted new optional fields are tolerated and unused.

Desktop custom-provider startup omits the retired
`model_supports_reasoning_summaries` CLI override. See the
[startup configuration contract](contracts.md#obsolete-reasoning-summary-override-prevents-startup).

## Stable client requests

| Name | Status | Usage | Code |
|---|---|---|---|
| `account/gatewayOAuth/cancel` | unused | No client call or dedicated handler. | — |
| `account/gatewayOAuth/login` | unused | No client call or dedicated handler. | — |
| `account/gatewayOAuth/read` | unused | No client call or dedicated handler. | — |
| `account/login/cancel` | used | Calls the app-server RPC. | `packages/codex/src/account-manager.ts`, `packages/codex/src/codex-admin.ts` |
| `account/login/start` | used | Calls the app-server RPC. | `packages/codex/src/account-manager.ts`, `packages/codex/src/codex-admin.ts` |
| `account/logout` | used | Calls the app-server RPC. | `packages/codex/src/account-manager.ts`, `packages/codex/src/codex-admin.ts` |
| `account/rateLimitResetCredit/consume` | used | Calls the app-server RPC. | `packages/codex/src/codex-admin.ts`, `apps/desktop/src/main/codex/codex-experiment-service.ts` |
| `account/rateLimits/read` | used | Calls the app-server RPC. | `packages/codex/src/codex-admin.ts` |
| `account/read` | used | Calls the app-server RPC. | `packages/codex/src/account-manager.ts`, `packages/codex/src/codex-admin.ts` |
| `account/securitySetup/read` | unused | Optional account security reminder. The read does not change account state. | — |
| `account/sendAddCreditsNudgeEmail` | unused | No client call or dedicated handler. | — |
| `account/usage/read` | used | Preserves nativeUsageUsdMicros independently of credit estimates. Calls the app-server RPC. | `packages/codex/src/codex-admin.ts`, `apps/desktop/src/main/codex/codex-experiment-service.ts` |
| `account/workspaceMessages/read` | unused | No client call or dedicated handler. | — |
| `app/installed` | used | Calls the app-server RPC. | `apps/desktop/src/main/session/backends/codex-backend.ts` |
| `app/list` | unused | No client call or dedicated handler. | — |
| `app/read` | unused | No client call or dedicated handler. | — |
| `command/exec` | unused | No client call or dedicated handler. | — |
| `command/exec/resize` | unused | No client call or dedicated handler. | — |
| `command/exec/terminate` | unused | No client call or dedicated handler. | — |
| `command/exec/write` | unused | No client call or dedicated handler. | — |
| `config/batchWrite` | unused | No client call or dedicated handler. | — |
| `config/mcpServer/reload` | used | Calls the app-server RPC. | `apps/desktop/src/main/session/backends/codex-backend.ts` |
| `config/read` | unused | No client call or dedicated handler. | — |
| `config/value/write` | unused | No client call or dedicated handler. | — |
| `configRequirements/read` | used | Calls the app-server RPC. | `packages/codex/src/protocol-v149.ts` |
| `experimentalFeature/enablement/set` | unused | No client call or dedicated handler. | — |
| `experimentalFeature/list` | unused | No client call or dedicated handler. | — |
| `externalAgentConfig/detect` | used | Calls the app-server RPC. | `packages/codex/src/codex-admin.ts`, `apps/desktop/src/main/codex/codex-experiment-service.ts` |
| `externalAgentConfig/import` | used | Calls the app-server RPC. | `packages/codex/src/codex-admin.ts`, `apps/desktop/src/main/codex/codex-experiment-service.ts` |
| `externalAgentConfig/import/readHistories` | unused | No client call or dedicated handler. | — |
| `externalAgentConfig/import/recordHistory` | unused | No client call or dedicated handler. | — |
| `feedback/save` | unused | No client call. SuperOne does not write a local feedback ZIP. | — |
| `feedback/upload` | unused | No client call or dedicated handler. | — |
| `fs/copy` | n/a | SuperOne owns projects, remote hosts, sidebar sections and filesystem operations. | — |
| `fs/createDirectory` | n/a | SuperOne owns projects, remote hosts, sidebar sections and filesystem operations. | — |
| `fs/getMetadata` | n/a | SuperOne owns projects, remote hosts, sidebar sections and filesystem operations. | — |
| `fs/readDirectory` | n/a | SuperOne owns projects, remote hosts, sidebar sections and filesystem operations. | — |
| `fs/readFile` | n/a | SuperOne owns projects, remote hosts, sidebar sections and filesystem operations. | — |
| `fs/remove` | n/a | SuperOne owns projects, remote hosts, sidebar sections and filesystem operations. | — |
| `fs/unwatch` | n/a | SuperOne owns projects, remote hosts, sidebar sections and filesystem operations. | — |
| `fs/watch` | n/a | SuperOne owns projects, remote hosts, sidebar sections and filesystem operations. | — |
| `fs/writeFile` | n/a | SuperOne owns projects, remote hosts, sidebar sections and filesystem operations. | — |
| `fuzzyFileSearch` | unused | No client call or dedicated handler. | — |
| `hooks/list` | used | Calls the app-server RPC. `preModelRequest` and `postModelRequest` are dropped by the event allowlist. | `apps/desktop/src/main/codex/codex-hooks-service.ts` |
| `initialize` | partial | Desktop and production node connections advertise requiredHumanApproval with one-time human enforcement. Administrative clients without a native handler omit it. Advertises io.modelcontextprotocol/ui with text/html;profile=mcp-app in extensions. | `packages/codex/src/app-server-client.ts`, `apps/desktop/src/main/codex/app-server-connection.ts` |
| `marketplace/add` | used | Calls the app-server RPC. | `packages/codex/src/codex-admin.ts`, `apps/desktop/src/main/codex/codex-marketplace-service.ts` |
| `marketplace/remove` | used | Calls the app-server RPC. | `packages/codex/src/codex-admin.ts`, `apps/desktop/src/main/codex/codex-marketplace-service.ts` |
| `marketplace/upgrade` | used | Calls the app-server RPC. | `packages/codex/src/codex-admin.ts`, `apps/desktop/src/main/codex/codex-marketplace-service.ts` |
| `mcpServer/oauth/login` | used | Calls the app-server RPC. | `packages/codex/src/codex-admin.ts`, `apps/desktop/src/main/codex/codex-experiment-service.ts` |
| `mcpServer/resource/read` | partial | Public MCP Apps resource reads use the originating root or child threadId through environment RPC. Saved child Views validate provider ancestry and resume the child on the current connection. Hosted connector/link target stays deferred. | `packages/codex/src/mcp-apps.ts`, `packages/codex/src/mcp-app-thread.ts`, `apps/desktop/src/main/session/backends/codex-backend.ts` |
| `mcpServer/tool/call` | used | Bound-server App calls use the originating threadId through environment RPC; host gates visibility and approval. | `packages/codex/src/mcp-apps.ts`, `apps/desktop/src/main/session/backends/codex-backend.ts` |
| `mcpServerStatus/list` | partial | Status panels use full inventory. MCP Apps tool discovery uses toolsAndAuthOnly; full resource inventory is a lazy fallback for missing read-content UI metadata. httpOrigin/serverCapabilities remain unused. | `packages/codex/src/mcp-apps.ts`, `apps/desktop/src/main/index.ts`, `apps/desktop/src/main/session/backends/codex-backend.ts` |
| `model/list` | partial | Desktop and remote-node catalogs, efforts and speed tiers. A model can advertise the opt-in `persistent` effort. `modelProvider` is omitted, so the catalog stays the app-server default. The node's static slug table is only the fallback when this probe is empty. Fast stays a toggle; an extra tier such as Ultrafast is a Standard / Fast / Ultrafast choice. availableAccessPrograms is not mapped. | `apps/desktop/src/main/codex/codex-experiment-service.ts`, `apps/cli/src/session/codex-model-catalog.ts` |
| `modelProvider/capabilities/read` | unused | No client call or dedicated handler. | — |
| `modelProvider/config/write` | unused | No custom gateway, Bedrock, or GCP provider editor. | — |
| `modelProvider/default/set` | unused | No provider administration; SuperOne owns provider configuration. | — |
| `modelProvider/list` | unused | No provider browser. SuperOne owns provider configuration. | — |
| `permissionProfile/list` | unused | No client call or dedicated handler. | — |
| `plugin/install` | used | Local entries use marketplacePath/name; remote entries use remoteMarketplaceName/backend remotePluginId on desktop and nodes. | `packages/codex/src/codex-admin.ts`, `packages/codex/src/plugin-target.ts`, `apps/desktop/src/main/codex/codex-plugins-service.ts` |
| `plugin/installed` | partial | Desktop reads installed ids to mark curated shelf cards. It is not the plugins page list. | `apps/desktop/src/main/codex/codex-plugins-service.ts` |
| `plugin/list` | used | Installed and marketplace management still list marketplaces, including null remote paths. The Codex shelves do not use the unfiltered call; personal plugins pass explicit marketplace kinds. | `packages/codex/src/codex-admin.ts`, `apps/desktop/src/main/codex/codex-plugins-service.ts` |
| `plugin/read` | partial | Desktop local and remote detail; local file exploration requires sourcePath. Remote skills without paths and onboardingSkill are not exposed. | `apps/desktop/src/main/codex/codex-plugins-service.ts`, `packages/codex/src/plugin-target.ts` |
| `plugin/reconcile` | used | Calls the app-server RPC. | `apps/desktop/src/main/session/backends/codex-backend.ts` |
| `plugin/share/checkout` | unused | No client call or dedicated handler. | — |
| `plugin/share/delete` | unused | No client call or dedicated handler. | — |
| `plugin/share/list` | unused | No client call or dedicated handler. | — |
| `plugin/share/save` | unused | No client call or dedicated handler. | — |
| `plugin/share/updateTargets` | unused | No client call or dedicated handler. | — |
| `plugin/skill/read` | unused | No client call or dedicated handler. | — |
| `plugin/uninstall` | used | Calls the app-server RPC. | `packages/codex/src/codex-admin.ts`, `apps/desktop/src/main/codex/codex-plugins-service.ts` |
| `review/start` | used | Calls the app-server RPC. | `packages/codex/src/app-server-client.ts`, `apps/desktop/src/main/codex/codex-turn.ts` |
| `skills/config/write` | used | Calls the app-server RPC. | `apps/desktop/src/main/codex/codex-skills-rpc-service.ts` |
| `skills/extraRoots/set` | unused | No client call or dedicated handler. | — |
| `skills/list` | used | Calls the app-server RPC (including `{ cwds, forceReload: true }` in `CodexBackend.reloadSkills` and `codex-turn-runner.ts` for live bot skill reloads). | `apps/desktop/src/main/codex/codex-skills-rpc-service.ts`, `apps/desktop/src/main/session/backends/codex-backend.ts`, `apps/cli/src/session/codex-turn-runner.ts` |
| `thread/approveGuardianDeniedAction` | unused | No client call or dedicated handler. | — |
| `thread/archive` | unused | No client call or dedicated handler. | — |
| `thread/attachment/add` | unused | No client call or dedicated handler. | — |
| `thread/attachment/list` | unused | No client call or dedicated handler. | — |
| `thread/attachment/remove` | unused | No client call or dedicated handler. | — |
| `thread/attachmentOwner/list` | unused | Reverse provider attachment lookup; SuperOne owns its attachment identities. | — |
| `thread/compact/start` | used | Calls the app-server RPC. | `packages/codex/src/app-server-client.ts`, `apps/desktop/src/main/codex/codex-turn.ts` |
| `thread/delete` | unused | No client call or dedicated handler. | — |
| `thread/fork` | partial | Native session forks are integrated. Conversation rewind falls back to `thread/fork` when `thread/revert` only supports paginated threads. Experimental prediction-mode generation is live-verified but not yet a product caller; attached forks and prediction-MCP disablement are unused. See prompt-prediction.md. | `packages/codex/src/fork-thread.ts`, `apps/desktop/src/main/session/backends/codex-backend.ts`, `apps/cli/src/session/node-rewind.ts` |
| `thread/goal/clear` | used | Calls the app-server RPC. | `apps/desktop/src/main/codex/codex-goal-controller.ts`, `apps/desktop/src/main/codex/codex-goal-service.ts` |
| `thread/goal/get` | used | Calls the app-server RPC. | `apps/desktop/src/main/codex/codex-goal-controller.ts`, `apps/desktop/src/main/codex/codex-goal-service.ts` |
| `thread/goal/set` | used | Calls the app-server RPC. | `apps/desktop/src/main/codex/codex-goal-controller.ts`, `apps/desktop/src/main/codex/codex-goal-service.ts` |
| `thread/inject_items` | unused | No client call or dedicated handler. | — |
| `thread/items/list` | unused | No client call or dedicated handler. | — |
| `thread/list` | unused | No client call or dedicated handler. | — |
| `thread/loaded/list` | unused | No client call or dedicated handler. | — |
| `thread/metadata/update` | unused | No client call or dedicated handler. | — |
| `thread/name/set` | unused | No client call or dedicated handler. | — |
| `thread/read` | used | Calls the app-server RPC. | `apps/desktop/src/main/codex/codex-turn.ts` |
| `thread/resume` | partial | Resumes model/effort/tier; preserves the stored identity on failure instead of starting blank. Node persists the identity before turn input. `collaborationMode` is read so a restored plan thread is not sampled. `disabledPluginIds` stays unused. | `packages/codex/src/app-server-client.ts`, `apps/cli/src/session/codex-turn-runner.ts`, `apps/desktop/src/main/codex/codex-turn.ts` |
| `thread/revert` | used | Conversation rewind on the desktop session and the node. `beforeTurnId` is exclusive. | `apps/desktop/src/main/session/backends/codex-backend.ts`, `apps/cli/src/session/codex-turn-runner.ts`, `apps/cli/src/session/node-rewind.ts` |
| `thread/section/move` | n/a | SuperOne owns projects, remote hosts, sidebar sections and filesystem operations. | — |
| `thread/shellCommand` | unused | No client call or dedicated handler. | — |
| `thread/start` | used | Calls the app-server RPC. | `packages/codex/src/app-server-client.ts`, `apps/desktop/src/main/codex/codex-turn.ts` |
| `thread/turns/list` | partial | Legacy fork boundary lookup, and the newest turn for a prompt-suggestion catch-up (`sortDirection: desc`, `itemsView: notLoaded`, `limit: 1`). General native history paging remains unused. | `packages/codex/src/fork-thread.ts`, `packages/codex/src/prompt-sample.ts` |
| `thread/unarchive` | unused | No client call or dedicated handler. | — |
| `thread/unsubscribe` | used | Calls the app-server RPC. | `apps/desktop/src/main/codex/codex-turn.ts` |
| `threadSection/create` | n/a | SuperOne owns projects, remote hosts, sidebar sections and filesystem operations. | — |
| `threadSection/delete` | n/a | SuperOne owns projects, remote hosts, sidebar sections and filesystem operations. | — |
| `threadSection/list` | n/a | SuperOne owns projects, remote hosts, sidebar sections and filesystem operations. | — |
| `threadSection/update` | n/a | SuperOne owns projects, remote hosts, sidebar sections and filesystem operations. | — |
| `turn/interrupt` | used | Calls the app-server RPC. | `apps/desktop/src/main/codex/codex-turn.ts`, `apps/desktop/src/main/codex/connection-diagnostics.ts` |
| `turn/start` | used | Accepts explicit provider parentTurnId/rootTurnId and records returned rootTurnId separately. Direct user work supplies neither by default. Desktop sends a staged instruction once as `additionalContext` and clears the active map on later input. Node text turns pass the effective speed as `serviceTierForTurn` (`default` for explicit Standard), preserving the native thread default when unset. | `apps/desktop/src/main/codex/codex-turn.ts`, `packages/codex/src/app-server-client.ts`, `apps/cli/src/session/codex-live-turn.ts` |
| `turn/steer` | used | Steers the live turn. Desktop clears the active `additionalContext` map. Node queue promotion rechecks control before input handoff. | `packages/codex/src/app-server-client.ts`, `apps/desktop/src/main/codex/codex-turn.ts`, `apps/cli/src/session/codex-turn-runner.ts`, `packages/runtime/src/session/queued-controls.ts` |
| `windowsSandbox/readiness` | unused | No client call or dedicated handler. | — |
| `windowsSandbox/setupStart` | unused | No client call or dedicated handler. | — |

## Experimental client requests

| Name | Status | Usage | Code |
|---|---|---|---|
| `account/bedrock/checkGovCloudRequirements` | unused | No Bedrock GovCloud onboarding flow. | — |
| `account/bedrock/discover` | unused | No client call or dedicated handler. | — |
| `account/bedrock/setup` | unused | No client call or dedicated handler. | — |
| `account/gcp/setup` | unused | No native GCP onboarding flow. | — |
| `account/voiceSettings/read` | used | Desktop voice preference for the default Codex account, with `spokenLanguage` from the UI locale. Preview URLs pass only for plain HTTPS on `persistent.oaistatic.com`. | `apps/desktop/src/main/codex/codex-realtime.ts`, `apps/desktop/src/main/codex/codex-experiment-service.ts` |
| `account/voiceSettings/write` | used | Desktop voice picker saves the default Codex account's ChatGPT voice. The settings tool cannot change it. | `apps/desktop/src/main/codex/codex-realtime.ts`, `apps/desktop/src/main/codex/codex-experiment-service.ts` |
| `accountSession/add` | unused | SuperOne uses its own account profiles. | — |
| `accountSession/list` | unused | SuperOne owns isolated account profiles. | — |
| `accountSession/switch` | unused | Conversations remain bound to their selected account. | — |
| `collaborationMode/list` | unused | No client call or dedicated handler. | — |
| `environment/add` | unused | No client call or dedicated handler. | — |
| `environment/info` | unused | No client call or dedicated handler. | — |
| `environment/status` | unused | No client call or dedicated handler. | — |
| `fs/createUniqueDirectory` | unused | No client call or dedicated handler. | — |
| `fuzzyFileSearch/sessionStart` | unused | No client call or dedicated handler. | — |
| `fuzzyFileSearch/sessionStop` | unused | No client call or dedicated handler. | — |
| `fuzzyFileSearch/sessionUpdate` | unused | No client call or dedicated handler. | — |
| `mcpServer/event/stream/start` | unused | No client call or dedicated handler. | — |
| `mcpServer/event/stream/stop` | unused | No client call or dedicated handler. | — |
| `memory/reset` | unused | No client call or dedicated handler. | — |
| `memory/status` | unused | No client call or dedicated handler. | — |
| `mock/experimentalMethod` | unused | No client call or dedicated handler. | — |
| `plugin/search` | used | Public search on the Codex plugin shelves. An empty term is not sent. | `apps/desktop/src/main/codex/codex-plugins-service.ts` |
| `process/kill` | unused | No client call or dedicated handler. | — |
| `process/resizePty` | unused | No client call or dedicated handler. | — |
| `process/spawn` | unused | No client call or dedicated handler. | — |
| `process/writeStdin` | unused | No client call or dedicated handler. | — |
| `project/create` | n/a | SuperOne owns projects, remote hosts, sidebar sections and filesystem operations. | — |
| `project/delete` | n/a | SuperOne owns projects, remote hosts, sidebar sections and filesystem operations. | — |
| `project/import` | n/a | SuperOne owns projects, remote hosts, sidebar sections and filesystem operations. | — |
| `project/list` | n/a | SuperOne owns projects, remote hosts, sidebar sections and filesystem operations. | — |
| `project/move` | n/a | SuperOne owns projects, remote hosts, sidebar sections and filesystem operations. | — |
| `project/read` | n/a | SuperOne owns projects, remote hosts, sidebar sections and filesystem operations. | — |
| `project/update` | n/a | SuperOne owns projects, remote hosts, sidebar sections and filesystem operations. | — |
| `remoteControl/client/list` | n/a | SuperOne owns projects, remote hosts, sidebar sections and filesystem operations. | — |
| `remoteControl/client/revoke` | n/a | SuperOne owns projects, remote hosts, sidebar sections and filesystem operations. | — |
| `remoteControl/disable` | n/a | SuperOne owns projects, remote hosts, sidebar sections and filesystem operations. | — |
| `remoteControl/enable` | n/a | SuperOne owns projects, remote hosts, sidebar sections and filesystem operations. | — |
| `remoteControl/pairing/start` | n/a | SuperOne owns projects, remote hosts, sidebar sections and filesystem operations. | — |
| `remoteControl/pairing/status` | n/a | SuperOne owns projects, remote hosts, sidebar sections and filesystem operations. | — |
| `remoteControl/status/read` | n/a | SuperOne owns projects, remote hosts, sidebar sections and filesystem operations. | — |
| `rollout/compress` | unused | No client call or dedicated handler. | — |
| `server/diagnostics` | used | Calls the app-server RPC. | `packages/codex/src/protocol-v149.ts` |
| `thread/backgroundTerminals/clean` | unused | No client call or dedicated handler. | — |
| `thread/backgroundTerminals/list` | unused | No client call or dedicated handler. | — |
| `thread/backgroundTerminals/terminate` | unused | No client call or dedicated handler. | — |
| `thread/decrement_elicitation` | unused | No client call or dedicated handler. | — |
| `thread/environment/attach` | unused | SuperOne does not select remote environments mid-turn. | — |
| `thread/guardianReview` | unused | No injected-command review caller. | — |
| `thread/increment_elicitation` | unused | No client call or dedicated handler. | — |
| `thread/images/read` | unused | Deferred image lookup for native Codex history. | — |
| `thread/items/read` | unused | Experimental bounded item lookup; SuperOne owns transcript pagination. | — |
| `thread/memory/read` | unused | Experimental memory-summary read. No client call. | — |
| `thread/memoryMode/set` | unused | No client call or dedicated handler. | — |
| `thread/metadata/list` | unused | No client call or dedicated handler. | — |
| `thread/prepareApprovedPlan` | unused | Experimental plan handoff into a fresh thread. SuperOne owns plan approval. | — |
| `thread/prediction/request` | unused | Unused. Source through rust-v0.169.0 still returns not implemented. The last live probe was 0.165.0. Suggestions use `thread/sample`. | — |
| `thread/queue/add` | used | Calls the app-server RPC. | `apps/desktop/src/main/session/backends/codex-backend.ts` |
| `thread/queue/delete` | used | Calls the app-server RPC. | `apps/desktop/src/main/session/backends/codex-backend.ts` |
| `thread/queue/list` | used | Calls the app-server RPC. | `apps/desktop/src/main/session/backends/codex-backend.ts` |
| `thread/queue/reorder` | unused | No client call or dedicated handler. | — |
| `thread/queue/start` | used | Calls the app-server RPC. | `apps/desktop/src/main/codex/codex-turn.ts` |
| `thread/queue/update` | unused | No client call or dedicated handler. | — |
| `thread/readState/update` | unused | Experimental provider read receipts; SuperOne owns completion/seen state. | — |
| `thread/realtime/appendAudio` | unused | No client call or dedicated handler. | — |
| `thread/realtime/appendSpeech` | unused | No client call or dedicated handler. | — |
| `thread/realtime/appendText` | unused | No client call or dedicated handler. | — |
| `thread/realtime/list` | unused | Voice timeline uses `thread/timeline/list`; dedicated realtime query unused. | — |
| `thread/realtime/listVoices` | unused | The voice picker reads `account/voiceSettings/read`; realtime sessions no longer accept a voice. | — |
| `thread/realtime/start` | partial | Desktop and paired-phone official-account WebRTC. The voice is the ChatGPT account preference; 0.176 removed the `voice` parameter. backendReasoningStatus, voiceSessionId, and custom-provider audio are unused. | `apps/desktop/src/main/codex/codex-realtime.ts` |
| `thread/realtime/stop` | partial | Host-owned desktop/paired-phone voice lifecycle; stop preserves delegated turns. | `apps/desktop/src/main/codex/codex-realtime.ts` |
| `thread/sample` | used | After a successful root turn, and when an idle composer shows a thread whose latest turn already completed, desktop and node request one prompt suggestion at `effort: low`. Plan mode, custom providers, child threads, and in-flight turns are skipped. `allowInProgressTurn` and `model` are omitted. The server uses the parent model and keeps the parent effort when a cache-preserving change is unsupported. Unreadable text leaves the composer unchanged. | `packages/codex/src/prompt-sample.ts`, `packages/codex/src/prompt-prediction.ts` |
| `thread/sample/cancel` | used | Abort or the 30s sample timeout cancels that request id. | `packages/codex/src/app-server-client.ts`, `apps/desktop/src/main/codex/app-server-connection.ts` |
| `thread/search` | unused | No client call or dedicated handler. | — |
| `thread/search/cancel` | unused | No client call or dedicated handler. | — |
| `thread/search/stream` | unused | No client call or dedicated handler. | — |
| `thread/search/stream/cancel` | unused | No client call or dedicated handler. | — |
| `thread/searchOccurrences` | unused | No client call or dedicated handler. | — |
| `thread/settings/update` | partial | Desktop realtime/model/effort/tier synchronization; disabledPluginIds is unused. | `packages/codex/src/app-server-client.ts`, `apps/desktop/src/main/codex/codex-thread-selection.ts` |
| `thread/timeline/list` | partial | Desktop voice transcript projection; item lifecycle timestamps are unused. | `apps/desktop/src/main/codex/codex-realtime.ts` |
| `turn/settings/update` | used | Calls the app-server RPC. | `apps/desktop/src/main/session/backends/codex-backend.ts` |
| `userVerification/cancel` | unused | No client call or dedicated handler. | — |
| `userVerification/delete` | unused | No client call or dedicated handler. | — |
| `userVerification/enroll` | unused | No client call or dedicated handler. | — |
| `userVerification/status` | unused | No client call or dedicated handler. | — |
| `userVerification/verify` | unused | No client call or dedicated handler. | — |

## Stable server requests

| Name | Status | Usage | Code |
|---|---|---|---|
| `account/chatgptAuthTokens/refresh` | unused | No client call or dedicated handler. | — |
| `applyPatchApproval` | partial | Legacy request routing on desktop; shared client does not implement the old approval shape. | `apps/desktop/src/main/codex/codex-notification-dispatcher.ts` |
| `attestation/generate` | unused | No client call or dedicated handler. | — |
| `execCommandApproval` | unused | No client call or dedicated handler. | — |
| `item/commandExecution/requestApproval` | partial | Both hosts support native command/network decisions, humanCommand checkpoints and visible additional grants. Node decisions use the lease-gated durable permission channel, bounded child ancestry validation and shared interaction FIFO, including resume/idle/voice paths. | `packages/codex/src/native-approval.ts`, `packages/codex/src/app-server-client.ts`, `apps/cli/src/session/codex-turn-runner.ts`, `apps/desktop/src/main/codex/codex-turn.ts` |
| `item/fileChange/requestApproval` | used | Both hosts route native file-change approvals through the existing permission UI. Node responses are lease-gated; session grants remain provider-owned. | `packages/codex/src/native-approval.ts`, `packages/codex/src/app-server-client.ts`, `apps/cli/src/session/codex-turn-runner.ts`, `apps/desktop/src/main/codex/codex-turn.ts` |
| `item/permissions/requestApproval` | unused | No client call or dedicated handler. | — |
| `item/tool/call` | unused | No client call or dedicated handler. | — |
| `item/tool/requestUserInput` | partial | Desktop/production CLI question handling; minimal shared client denies. | `packages/codex/src/server-request.ts`, `apps/desktop/src/main/codex/codex-turn.ts` |
| `mcpServer/elicitation/request` | partial | Desktop structured _meta.tool_name is preferred for host-tool mapping, with an older-message fallback. Form responses on desktop and production nodes, including matched standalone View calls between turns; node forms use durable lease-gated permission waiters and preserve notification ordering. Local desktop supports trusted stdio `userOptions` picking and `resource_link` previews. Tool previews, remote/phone pickers and previews remain deferred. URL responses remain desktop-specific; user verification cancels without explicit opt-in. | `packages/codex/src/app-server-client.ts`, `packages/codex/src/elicitation.ts`, `packages/codex/src/mcp-app-elicitation.ts`, `apps/desktop/src/main/codex/codex-form-resources.ts`, `packages/codex/src/server-request.ts` |

## Experimental server requests

None in the pinned schema.

## Stable server notifications

| Name | Status | Usage | Code |
|---|---|---|---|
| `account/gatewayOAuth/changed` | unused | No client call or dedicated handler. | — |
| `account/login/completed` | used | Consumes the notification. | `packages/codex/src/account-manager.ts` |
| `account/rateLimits/updated` | used | Merges rolling rate-limit snapshots for Codex auto-resume reset resolution. | `packages/codex/src/agent-event-mapper.ts`, `apps/desktop/src/main/codex/codex-session-dispatcher.ts` |
| `account/updated` | unused | No client call or dedicated handler. | — |
| `app/list/updated` | unused | No client call or dedicated handler. | — |
| `autoApprovalReview/strictReviewRequired` | used | Consumes the notification. | `packages/codex/src/agent-event-mapper.ts`, `apps/desktop/src/main/codex/codex-turn.ts` |
| `command/exec/outputDelta` | unused | No client call or dedicated handler. | — |
| `configWarning` | unused | No client call or dedicated handler. | — |
| `deprecationNotice` | unused | No client call or dedicated handler. | — |
| `error` | used | Consumes the notification. | `packages/codex/src/agent-event-mapper.ts`, `packages/codex/src/app-server-client.ts` |
| `externalAgentConfig/import/completed` | used | Consumes the notification. | `packages/codex/src/codex-admin.ts`, `apps/desktop/src/main/codex/codex-experiment-service.ts` |
| `externalAgentConfig/import/progress` | unused | No client call or dedicated handler. | — |
| `fs/changed` | n/a | SuperOne owns projects, remote hosts, sidebar sections and filesystem operations. | — |
| `fuzzyFileSearch/sessionCompleted` | unused | No client call or dedicated handler. | — |
| `fuzzyFileSearch/sessionUpdated` | unused | No client call or dedicated handler. | — |
| `guardianWarning` | unused | No client call or dedicated handler. | — |
| `hook/completed` | unused | No client call or dedicated handler. | — |
| `hook/started` | unused | No client call or dedicated handler. | — |
| `item/agentMessage/delta` | used | Consumes the notification. | `packages/codex/src/agent-event-mapper.ts`, `packages/codex/src/app-server-client.ts` |
| `item/autoApprovalReview/completed` | unused | No client call or dedicated handler. | — |
| `item/autoApprovalReview/started` | unused | No client call or dedicated handler. | — |
| `item/commandExecution/outputDelta` | used | Consumes the notification. | `packages/codex/src/agent-event-mapper.ts`, `apps/desktop/src/main/codex/codex-fork-listener.ts` |
| `item/commandExecution/terminalInteraction` | unused | No client call or dedicated handler. | — |
| `item/completed` | partial | Both hosts map matching live sleep item completion to the end of the sleeping indicator. Recorded reasoning times and image durations are mapped on both hosts. Captures data-only subAgentActivity metadata without adding transcript card items. Maps native MCP Apps presentation and private View results onto the translated tool blocks. Harness-neutral host updates persist snapshots/context on those blocks and node catalog rows. Desktop and paired-node View acceptance passes, including public Excalidraw, real next-turn context, native fullscreen/PiP lifecycle and restart activation gating. | `packages/codex/src/agent-event-mapper.ts`, `apps/desktop/src/main/codex/codex-fork-listener.ts`, `apps/desktop/src/main/mcp-apps/executor.ts` |
| `item/fileChange/outputDelta` | unused | No client call or dedicated handler. | — |
| `item/fileChange/patchUpdated` | unused | No client call or dedicated handler. | — |
| `item/mcpToolCall/progress` | unused | No client call or dedicated handler. | — |
| `item/plan/delta` | used | Consumes the notification. | `packages/codex/src/agent-event-mapper.ts`, `apps/desktop/src/main/codex/codex-turn.ts` |
| `item/reasoning/summaryPartAdded` | used | Consumes the notification. | `packages/codex/src/agent-event-mapper.ts`, `apps/desktop/src/main/codex/codex-fork-listener.ts` |
| `item/reasoning/summaryTextDelta` | used | Consumes the notification. | `packages/codex/src/agent-event-mapper.ts`, `apps/desktop/src/main/codex/codex-fork-listener.ts` |
| `item/reasoning/textDelta` | used | Consumes the notification. | `packages/codex/src/agent-event-mapper.ts`, `apps/desktop/src/main/codex/codex-fork-listener.ts` |
| `item/started` | partial | Projects live sleep items on both hosts without closing the turn. Captures subAgentActivity as data-only child creation/activity metadata on desktop and nodes, separately from requested legacy spawn configuration. Maps MCP Apps presentation and full private result. Observed 0.159 fixture items use mcpAppResourceUri with mcpAppUi:null; modern mcpAppUi stays preferred. | `packages/codex/src/agent-event-mapper.ts`, `apps/desktop/src/main/codex/codex-fork-listener.ts` |
| `mcpServer/event/stream/notification` | unused | No client call or dedicated handler. | — |
| `mcpServer/oauthLogin/completed` | used | Consumes the notification. | `packages/codex/src/codex-admin.ts`, `apps/desktop/src/main/codex/codex-experiment-service.ts` |
| `mcpServer/startupStatus/updated` | used | Consumes the notification. | `packages/codex/src/agent-event-mapper.ts`, `apps/desktop/src/main/codex/codex-turn.ts` |
| `model/rerouted` | unused | No client call or dedicated handler. | — |
| `model/safetyBuffering/updated` | unused | No client call or dedicated handler. | — |
| `model/verification` | unused | No client call or dedicated handler. | — |
| `modelProvider/authRecoveryCompleted` | unused | No client call or dedicated handler. | — |
| `modelProvider/authRecoveryStarted` | unused | No client call or dedicated handler. | — |
| `process/exited` | unused | No client call or dedicated handler. | — |
| `process/outputDelta` | unused | No client call or dedicated handler. | — |
| `project/changed` | n/a | SuperOne owns projects, remote hosts, sidebar sections and filesystem operations. | — |
| `remoteControl/status/changed` | n/a | SuperOne owns projects, remote hosts, sidebar sections and filesystem operations. | — |
| `serverRequest/resolved` | used | Cancels matching pending requests by connection, thread and raw request id; suppresses late replies and releases input budgets on desktop and node. Both hosts also clear requests when their owning turn completes. | `packages/codex/src/server-request-lifecycle.ts`, `packages/codex/src/app-server-client.ts`, `apps/desktop/src/main/codex/codex-notification-dispatcher.ts` |
| `skills/changed` | used | Consumes the notification. | `apps/desktop/src/main/codex/codex-notification-dispatcher.ts` |
| `thread/archived` | unused | No client call or dedicated handler. | — |
| `thread/attachment/updated` | unused | No client call or dedicated handler. | — |
| `thread/closed` | unused | No client call or dedicated handler. | — |
| `thread/compacted` | used | Consumes the notification. | `packages/codex/src/agent-event-mapper.ts`, `apps/desktop/src/main/codex/codex-turn.ts` |
| `thread/deleted` | unused | No client call or dedicated handler. | — |
| `thread/environment/connected` | unused | No client call or dedicated handler. | — |
| `thread/environment/disconnected` | unused | No client call or dedicated handler. | — |
| `thread/goal/cleared` | unused | No client call or dedicated handler. | — |
| `thread/goal/updated` | unused | No client call or dedicated handler. | — |
| `thread/name/updated` | unused | No client call or dedicated handler. | — |
| `thread/prediction/updated` | partial | Session-owned receiver still maps a completed result on the current root thread's latest successful turn to `prompt_suggestion`. The pinned server does not emit it. Suggestions are generated with `thread/sample`. | `packages/codex/src/prompt-prediction.ts`, `apps/desktop/src/main/codex/codex-session-dispatcher.ts`, `apps/cli/src/session/codex-turn-runner.ts` |
| `thread/project/updated` | unused | No client call or dedicated handler. | — |
| `thread/queue/changed` | used | Consumes the notification. | `apps/desktop/src/main/codex/codex-notification-dispatcher.ts` |
| `thread/readState/changed` | unused | Generated in the stable bundle but source marks the feature experimental; host unread state remains authoritative. | — |
| `thread/realtime/closed` | used | Consumes the notification. | `apps/desktop/src/main/codex/codex-realtime.ts` |
| `thread/realtime/error` | used | Consumes the notification. | `apps/desktop/src/main/codex/codex-realtime.ts` |
| `thread/realtime/item/completed` | partial | Desktop transcriptSegment projection only. | `apps/desktop/src/main/codex/codex-realtime.ts` |
| `thread/realtime/item/started` | partial | Desktop transcriptSegment projection only. | `apps/desktop/src/main/codex/codex-realtime.ts` |
| `thread/realtime/item/transcript/delta` | used | Consumes the notification. | `apps/desktop/src/main/codex/codex-realtime.ts` |
| `thread/realtime/itemAdded` | unused | No client call or dedicated handler. | — |
| `thread/realtime/outputAudio/delta` | unused | No client call or dedicated handler. | — |
| `thread/realtime/sdp` | used | Consumes the notification. | `apps/desktop/src/main/codex/codex-realtime.ts` |
| `thread/realtime/started` | used | Consumes the notification. | `apps/desktop/src/main/codex/codex-realtime.ts` |
| `thread/realtime/transcript/delta` | used | Consumes the notification. | `apps/desktop/src/main/codex/codex-realtime.ts` |
| `thread/realtime/transcript/done` | used | Consumes the notification. | `apps/desktop/src/main/codex/codex-realtime.ts` |
| `thread/reverted` | unused | No client call or dedicated handler. | — |
| `thread/sample/textDelta` | unused | Prompt suggestions omit `stream`, so the server does not emit it. | — |
| `thread/section/changed` | n/a | SuperOne owns sidebar organization. | — |
| `thread/search/partial` | unused | Streaming search partials; no `thread/search/stream` caller. | — |
| `thread/settings/updated` | partial | Diagnostic logging only; no complete settings reducer. | `apps/desktop/src/main/codex/codex-notification-dispatcher.ts` |
| `thread/started` | used | Consumes the notification. | `packages/codex/src/agent-event-mapper.ts`, `apps/desktop/src/main/codex/codex-turn.ts` |
| `thread/status/changed` | partial | Diagnostic logging/routing only; UI state follows session lifecycle. | `apps/desktop/src/main/codex/codex-notification-dispatcher.ts` |
| `thread/tokenUsage/updated` | used | Consumes the notification. | `packages/codex/src/agent-event-mapper.ts`, `apps/desktop/src/main/codex/codex-fork-listener.ts` |
| `thread/unarchived` | unused | No client call or dedicated handler. | — |
| `turn/completed` | used | Preserves provider turn/root identities, including failure and interruption; child roots are stored per turn. | `packages/codex/src/agent-event-mapper.ts`, `packages/codex/src/app-server-client.ts` |
| `turn/diff/updated` | unused | No client call or dedicated handler. | — |
| `turn/moderationMetadata` | unused | No client call or dedicated handler. | — |
| `turn/plan/updated` | used | Consumes the notification. | `packages/codex/src/agent-event-mapper.ts`, `apps/desktop/src/main/codex/codex-turn.ts` |
| `turn/started` | used | Preserves provider turn/root identities; child roots are stored per turn. | `apps/desktop/src/main/codex/codex-fork-listener.ts`, `apps/desktop/src/main/codex/codex-turn.ts` |
| `warning` | unused | No client call or dedicated handler. | — |
| `windows/worldWritableWarning` | unused | No client call or dedicated handler. | — |
| `windowsSandbox/setupCompleted` | unused | No client call or dedicated handler. | — |

## Experimental server notifications

None in the pinned schema.

# Codex behavioral contracts

Upstream behavior SuperOne depends on that the app-server schema does not state.
"Observed" names the version and method; re-check an entry when an upgrade touches
its area. Realtime is experimental upstream (`features.realtime_conversation`,
enabled by `apps/desktop/src/main/codex/app-server-connection.ts`).

## Obsolete reasoning summary override prevents startup

- **Behavior:** `-c model_supports_reasoning_summaries=true` makes Codex 0.179.0
  exit with an unknown configuration field error before initialization.
- **Observed:** An isolated stdio launch with the desktop custom-provider
  arguments reproduced the error on 0.179.0. Omitting the override allowed
  initialization. Codex 0.177.4 ignored the override and initialized.
- **Guard:** `app-server-connection.test.ts` checks the spawned arguments for a
  reasoning-capable custom provider.

## Resume identity is independent of the chat archive

- **Behavior:** `thread/start` returns a resumable thread identity before a turn
  completes. SuperOne's durable chat events do not restore Codex's model context:
  continuing a conversation requires `thread/resume` with the original identity.
  Starting another thread with only the next user input creates a blank context,
  even when the UI still displays the previous conversation.
- **Observed:** Codex 0.166.0 node rollouts across an interrupted first turn and
  host update. Both the original and replacement rollout remained on disk.
- **Depends on it:** The node `codex-turn-runner.ts` invokes `onProviderResume`
  immediately after thread setup, before input delivery. A cold session with
  previous delivered history but no identity fails rather than starting blank.
  Desktop `codex-turn.ts` preserves a stored identity when resume fails; its
  empty-rollout retry may create a thread only for a new conversation.
- **Guard:** Node `codex-turn-runner.test.ts` checkpoints SQLite during the first
  streaming turn, reloads after interruption or restart, and verifies the next
  send uses `thread/resume`. Desktop `codex-turn.test.ts` covers missing/empty
  rollouts, retained identity, and retries on fresh conversations.

## One writer per thread until its process exits

- **Behavior:** an app-server that opened a thread (`thread/start`, `thread/resume`,
  `thread/fork`) holds an OS lock under `$CODEX_HOME/thread-writer-locks/` until
  the process exits. Another process's `thread/resume` fails with JSON-RPC
  `-32600` "thread … already has an active writer" and logs an `ERROR` line to
  stderr. The lock file names no PID. On SIGTERM Codex drains in-flight work
  before exiting (21 s observed); SIGKILL releases the lock at once.
  `thread/fork` of a thread another process owns succeeds and locks only the
  new thread. Requests are accepted with or without the `jsonrpc` field.
- **Observed:** Codex 0.173.0 and 0.177.1 `app-server`, two processes on one
  `CODEX_HOME` after a first turn (the rollout must exist; before it, resume
  fails with "no rollout found"), with SIGTERM and SIGKILL.
- **Depends on it:** the shared transport
  (`packages/codex/src/app-server-transport.ts`) records the threads each
  app-server opened; when it is closed, a resume of one of them on another
  connection waits for that exit and announces a wait longer than a second
  (`runtime_handoff`). The user may force quit the old process
  (`session.forceQuitPreviousRuntime`); nothing kills it on a timer. A writer
  that is not SuperOne's own surfaces as a readable resume error. A JSON-RPC
  refusal does not recycle the shared connection, even with fresh stderr.
  Desktop and the node both go through it; Stop gives up the wait, leaving the
  old process to drain. A thread open already sent still takes its reply. On
  the node only a turn's resume shows the wait; a background open (prompt
  catch-up, rewind, an MCP App thread) waits silently until the old process
  exits.
- **Guard:** `app-server-transport.test.ts` in the Codex package (handoff,
  announcement, force quit, Stop, refused resume, fork ownership), the node
  runner's `codex-turn-runner.test.ts` (banner, force quit, Stop) and
  `read-model.test.ts` (the wait in a late joiner's state), desktop
  `codex-connection-reuse.test.ts` (shared resume, refusal keeps the connection,
  Stop during a resume), `codex-backend.test.ts` (`runtime_handoff` events and
  force quit).

## Remote plugin catalog identity

- **Behavior:** A remote-only marketplace has `path: null`; its plugin source is
  `{ type: "remote" }` and has no local filesystem path, including after install.
  `plugin/read` and `plugin/install` require `remoteMarketplaceName` plus the
  backend `remotePluginId` in `pluginName`. Local marketplace entries retain
  `marketplacePath` plus their local plugin name. Display names and local plugin
  keys are not backend remote IDs.
- **Observed:** Exact 0.163.0 protocol/source and a live read-only `plugin/list`
  on 2026-10-18. Remote read/install request shapes are covered by fixtures;
  no live installation was performed.
- **Depends on it:** Desktop `codex-plugins-service.ts` and shared
  `codex-admin.ts` retain remote marketplaces. Both use
  `packages/codex/src/plugin-target.ts` to address read/install requests.
  Desktop displays remote artwork URLs and catalog versions without reading a
  local manifest or scanning files when no source path exists.
- **Guard:** Desktop `codex-plugins-service.test.ts`, node
  `codex-handlers.test.ts`, and the `CodexRemoteMarketplace` PluginsPage story.
  Remote skill file exploration and plugin onboarding remain outside this path.

## Curated plugin home

- **Behavior:** The Codex app's plugin home is `GET /ps/plugins/home` on the
  ChatGPT plugin service, not `featuredPluginIds` and not the full
  `plugin/list` catalog. Observed on 2026-10-18: 17 ordered sections, nine
  plugins each. The app renders six per section. Opening a category calls
  `GET /ps/plugin-categories/{urlSlug}/plugins?scope=GLOBAL&limit=50` and
  follows `pagination.next_page_token` as `pageToken`. The slug is the home
  section `url_slug`. The server returns up to about 700 plugins per page.
  Popular is one page of 50. Productivity is 1640 plugins across three pages.
  Opening a plugin calls `GET /ps/plugins/{pluginId}`. That document's
  `release.interface` carries the long description, developer, category,
  version, https links, capabilities, and screenshots. Apps come from
  `release.app_templates` (name, description, and logo). Skills come from
  `release.skills`, using the skill name, short description, and icon. MCP
  names come from `release.mcp_servers`. Installed state is
  not on the document; the page stamps it from `plugin/installed`. The page
  does not call `plugin/read` or `plugin/list`. A card installs with
  `plugin/install` using `remoteMarketplaceName: openai-curated-remote` and
  `pluginName` set to the
  plugin id, without listing the catalog. `NOT_AVAILABLE` and
  `DISABLED_BY_ADMIN` are not installable. Public search is `plugin/search`
  and is not sent for an empty term. Personal plugins are `plugin/list` with
  `marketplaceKinds` `created-by-me-remote` and `shared-with-me` only.
- **Observed:** Live read-only home, category, and plugin-detail responses
  and the installed Codex app client, 2026-10-18, Codex 0.163.0. No plugin
  was installed. The sampled detail document was the GitHub curated plugin.
- **Depends on it:** Desktop `codex-plugin-home.ts` fetches the shelves,
  category pages, and plugin documents with the existing Codex login and does
  not return the access token. The Codex plugins page renders those shelves,
  category pages, and plugin pages and does not call the unfiltered
  `plugin/list`.
- **Guard:** `packages/shared/src/codex-plugin-shelf.test.ts`,
  `codex-plugin-home.test.ts`, `CodexPluginDirectory.test.tsx`, and the
  `Settings/Harnesses/Plugins/Codex` stories.

## Compaction boundaries inside a turn

`contextCompaction` items have their own IDs. SuperOne deduplicates their
completion by item ID, allowing multiple compactions within one turn. The
legacy `thread/compacted` notification is a fallback when no item lifecycle is
active; it must not duplicate a completed item. Covered by mapper fixtures,
without a live provider acceptance run.

Boundary rows persist a cursor into the original provider message. Desktop and
mobile split its display at that cursor while later output keeps the original
message ID. Accepted async answers capture the same cursor before
steering, so subsequent output appears below the answer bubble immediately.

## Remote async question replies

The CLI serves `session.answerAsyncQuestion` through the shared session operation
dispatcher. It validates the stored question item and the caller's control lease,
then runs the reply through the Codex runner: a live turn is steered, while an
ended turn starts normally on the resumed thread. Acceptance, not turn completion,
acknowledges the RPC and persists the `codex_async_answer:<itemId>` user row with
its questions and pre-delivery transcript cursor. Failed handoff leaves the
question pending. Dismiss uses the same path with the shared cancellation text.
Concurrent calls share a handoff; retries replay the accepted reply, including
after restart when the original question's streaming delta is no longer present.
Covered by runtime `rpc-async-question.test.ts` and CLI `codex-turn-runner.test.ts`.
## Node turn lifetime

- **Behavior:** A turn can run for more than five minutes, including silent tool
  work and automatic compaction. A local wait timeout does not interrupt the
  provider turn: Codex may finish compaction and emit its final response after
  the host has stopped consuming notifications. A subsequent `turn/start` can
  still refer to that active provider turn.
- **Observed:** Packaged node 0.76.0 with Codex 0.163.0, cross-checked against
  durable node events and the provider rollout. Four local waits failed at
  300 seconds while Codex continued; a reported compaction failure was followed
  by a successful provider compaction and eventual task completion.
- **Depends on it:** `apps/cli/src/session/codex-live-turn.ts` and
  `packages/codex/src/app-server-client.ts` consume notifications until matching
  turn completion, cancellation, or a real connection error. There is no overall
  turn deadline. Five-second notification polls observe cancellation; individual
  RPCs keep the shared transport's per-method deadlines and user-input budget
  handling.
- **Guard:** `codex-live-turn-lifecycle.test.ts` in the node session workspace
  and `app-server-turn-lifecycle.test.ts` in the Codex package cover long work,
  compaction completion across five minutes, cancellation and connection errors.
  `app-server-client.test.ts` verifies explicit close and stdout EOF reject
  notification reads, rather than returning idle polls to an unbounded turn loop.

## Turn content

Codex turns reach clients as shared content blocks; see
[chat-core](../../architecture/chat-core.md#codex-turns) for the stored format
and legacy item history.

### Item text only grows, and text items do not interleave

- **Behavior:** Agent message, plan and reasoning text is append-only: a
  completed item's text extends its accumulated deltas. A text item's deltas
  arrive between its own `item/started` and `item/completed`. A command's output
  can still arrive after a later item starts (a steered user message).
- **Observed:** 0.162.1 with `gpt-6.1-sol`, recorded by
  `packages/codex/scripts/record-turns.ts` into `packages/codex/src/fixtures/recordings/`
  (raw notifications, machine paths and user name replaced). `todo_list`, image
  generation, async questions, MCP auth and strict-review errors were not
  reproducible live; their tests use hand-built items.
- **Depends on it:** `createCodexContentStream` (`packages/shared/src/codex-content.ts`)
  sends each item's latest state as id-located deltas: text as appended
  suffixes (`replace` only for a non-prefix rewrite), tools as upserts by call id.
- **Guard:** `packages/codex/src/fixtures/codex-content.recordings.test.ts`
  (the stream reduces to `codexItemsToContent` of the final items), desktop
  `event-reducer/codex-content.recordings.test.ts` (chat-core renders the same
  turn) and shared `codex-content.test.ts`.

### Item mapping

| Item | Content |
|---|---|
| `agent_message` | `text {id}`; an async question keeps `codexAsyncQuestions` on the block and draws nothing |
| `reasoning` | `thinking {id, startedAt, endedAt}` |
| `plan` | `plan {id}`; approval stays `codex_plan_approval` and `metadata.codex.planApproval`, drawn on the latest plan |
| `command_execution` | `Bash` `tool_use {command, cwd, commandActions}`, output as `outputDelta`; `tool_result {summary, exitCode}`, `isError` only when failed without an exit code |
| `file_change` | one `FileChange` `tool_use` per change (`<item id>:<index>`) with its `tool_result`; a failed item without changes is one error row |
| `mcp_tool_call` | `mcp__<server>__<tool>` with `app`, `suggestedTask` and `authRequired`; the result is its text, else JSON |
| `web_search` | `WebSearch` |
| `collab_tool_call` | an `Agent` container (`taskThreadId`, `taskStatus` once terminal, usage, result text) whose own `childItems` become child blocks; a completed `wait` is hidden; close or resume without output is dropped |
| `todo_list` | a hidden `TodoWrite` call without a result; producers send `todos_updated` for the live list |
| `error` | `notice {level: 'error'}`, hidden when the message itself failed |
| `review` | `review {phase}` |
| `compaction` | `notice {kind: 'compaction'}`, drawn like the compact marker |
| `image_generation` | a hidden `ImageGeneration` call with its status in the input, collected into the turn-end gallery |

Codex 0.162 reports spawned and follow-up subagents only as `subAgentActivity`
metadata; `collabAgentToolCall` remains for `wait`, and stored `spawnAgent`
items still map to Agent cards.

## Shell command presentation

### One execution can contain multiple read/search/list actions

- **Behavior:** `commandActions` describes an ordered array, while output, status
  and exit code belong to the containing command execution. Consecutive reads
  can produce multiple actions. Best-effort upstream parsing can mark
  `cat a.ts b.ts` unknown or report only the first file for multi-file `head` / `sed`.
- **Observed:** 0.159.0 local source inspection, `shell-command/src/parse_command.rs`
  and `app-server-protocol/src/protocol/v2/item.rs`; not a live provider probe.
- **Depends on it:** `packages/codex/src/command-item.ts` retains execution `cwd`
  and all actions for desktop and CLI. `packages/shared/src/codex-command-actions.ts`
  supplements literal reads using a bounded grammar for `cat`, `head`, `tail`
  and numeric `sed -n` print ranges. Variables, globs, redirects, pipes and
  unsupported scripts are left to upstream metadata; unknown mixed actions stay
  Bash. Relative operands use the execution directory, preserving upstream paths
  when that directory is unavailable or disagrees with an individual action.
  Desktop/mobile use one expandable call with file/action rows and one shared
  Command section for command/output, using the Claude Bash edit layout.
  Exploration groups count unique
  full read paths, not calls. Remote projection resolves paths before truncating
  commands; full output remains deferred until expansion.
- **Guard:** Shared `codex-command-actions.test.ts`, Codex `command-item.test.ts`,
  desktop `CodexCommandBlock.test.tsx` / `progressive-tools.test.ts`, and mobile
  `e2e/codex-command-actions.spec.ts` cover multi-file recognition, mixed actions,
  path/count preservation, previews, combined output and deferred retry.

## Models and thread forks

### Cold resume keeps the host's current explicit permission policy

- **Behavior:** 0.163.0 restores provider-owned historical permissions when
  loading a cold thread, but explicit resume sandbox/approval/network settings
  still take precedence. SuperOne continues sending the current host policy.
  Its permission preset is a live session setting, not a persisted grant;
  application restart initializes it from host defaults.
- **Observed:** CDP cold restart retained the provider thread and history. A
  current read-only selection replaced the previous workspace-write policy;
  the resumed rollout recorded `approval_policy: on-request` and
  `sandbox_policy.type: read-only`.
- **Guard:** `codex-backend.test.ts`, `app-server-connection.test.ts`, and
  `session-settings.contract.test.ts` (permission preset lifetime).

### Interrupting a turn does not guarantee terminating its native shell

- **Behavior:** `turn/interrupt` cancels the turn and active Code Mode cells.
  Native unified-exec processes have separate background-terminal ownership
  and termination APIs; turn completion is not proof of OS-process exit.
- **Observed:** 0.163.0 CDP interrupted an active `sleep 30` turn in about three
  seconds, cleared the busy state and preserved the next queued message.
  Later timeline lookup still showed the native command's successful output.
  The task-abort path inspected in 0.162.1 is equivalent; no old-binary live
  reproduction was performed.
- **Depends on it:** Host cancellation must fence late events and must not
  equate an interrupted assistant turn with proof that all shell work stopped.
  Explicit terminal cleanup remains a separate product decision (backlog #25).

### Prediction protocol declarations do not imply a working suggestion engine

- **Behavior:** 0.163.0 declares experimental `thread/prediction/request` and
  `thread/prediction/updated { threadId, sourceTurnId, result }`, but the server
  returns JSON-RPC `-32601` with `thread/prediction/request is not implemented yet`.
  The release source contains no prediction notification producer. The same
  handler string is still the only implementation at `rust-v0.165.0`
  (`message_processor.rs`); that release also does not construct
  `ThreadPredictionUpdated`. These facts apply to the dedicated RPC/event, not
  to client-driven generation. The official app's older build used experimental
  ephemeral `thread/fork` plus ordinary `turn/start`, which works on 0.163.0.
  A later installed build prefers experimental `thread/sample` (0.164.0).
  SuperOne calls `thread/sample` after a successful root turn, and once more
  when an idle composer opens a thread whose latest turn already finished
  (`session.catchUpPrompt`, `prediction_trigger: catch_up`). The request
  carries a SuperOne-owned prompt, `effort: low`, `threadSource` / `turnTrigger`
  `composer_predictions`, and `disableMcp: true`. Assistant `text` is parsed as
  JSON `{ "suggestion": string | null }`. `text: null` or a null suggestion
  clears the composer. Unreadable text does not replace a suggestion already
  shown. Abort, the 30 second timeout, a new turn, compaction, and connection
  disposal send `thread/sample/cancel` for that request id. Plan mode, custom
  base URLs, child threads, and ephemeral threads are not sampled.
  `allowInProgressTurn` is not sent. The notification receiver still accepts a
  `thread/prediction/updated` result for the same source turn. See
  [prompt-prediction.md](prompt-prediction.md).
  A dedicated-event completed result allows nullable `text`; a failed result
  contains no suggestion.
- **Observed:** Exact `rust-v0.163.0` source and an isolated npm-binary RPC check
  on 2026-10-17. Its stable generated notification schema includes the event
  despite the experimental source annotation and unavailable implementation.
  Rechecked `rust-v0.165.0` source on 2026-10-29; the handler text is unchanged
  and no producer was added. An isolated 0.165.0 npm binary returned the same
  `-32601` for `thread/prediction/request` after `initialize`.
  A subsequent inspection of installed official app 26.1007.71326 and a live
  0.163.0 inference probe verified the separate fork-based generator. On
  2026-11-15 the dedicated request was still unimplemented on `rust-v0.169.0`,
  and installed app 26.1029.61003 preferred `thread/sample`. SuperOne's
  generator is that sample call; this change does not add a new live inference
  probe.
- **Depends on it:** `packages/codex/src/prompt-prediction.ts` is shared by the
  desktop notification dispatcher and node client observer, both alive between
  turns. It accepts the current root thread's latest observed successful
  `sourceTurnId` after `turn/completed`, and a catch-up of a completed turn this
  process did not watch. Unknown, child, older, active, failed and
  interrupted turns cannot update the composer. A catch-up of the same turn,
  or of any turn while another turn is still running, does not sample again. A new full input invalidates
  the previous source before its submission RPC; new turn/compaction notifications
  also invalidate it. Failed, null or blank prediction results clear a shown
  suggestion through an empty `prompt_suggestion` event. Desktop reuses ghost text
  and Tab-to-fill; mobile reuses tappable rows. Neither edits a nonempty draft or
  sends input automatically. Node delivery uses the session's ambient sink after
  the original user request settles. The sample generator emits that same event
  and leaves the empty-draft and explicit-accept behavior unchanged.
- **Guard:** `prompt-prediction.test.ts`, `prompt-sample.test.ts`, desktop
  dispatcher-to-chat-core tests, the desktop and shared-client sample-cancel
  tests, node fake-process tests (including an aborted settled request), shared
  reducer and existing composer tests. Native prediction-event production
  remains unavailable. Fork-based suggestion generation was exercised
  separately and is not the path SuperOne calls.

### Model discovery depends on the app-server client version

- **Behavior:** The same CLI account and `clientInfo.name: "super-one"` returned
  no `gpt-6.1-sol` from 0.155.1, but returned a visible `gpt-6.1-sol` from 0.159.0.
  A newer official desktop app or global CLI does not change SuperOne's managed
  runtime. Catalog access also depends on account/workspace entitlements.
- **Observed:** 2026-09-30, isolated live `model/list` calls on both versions;
  0.159.0 selected the model and completed two real turns.
- **Depends on it:** `apps/desktop/src/main/codex/codex-experiment-service.ts#fetchModelsFromAppServer`
  and `packages/runtime/src/harness/managed-official.ts#OFFICIAL_CODEX_NPM_VERSION`.
- **Guard:** `packages/runtime/src/harness/managed-official-lockstep.test.ts`
  guards pin equality; entitlement and live catalog visibility require a live check.

### Explicit provider catalogs are authoritative

- **Behavior:** With `model_catalog_url`, 0.160.0 does not merge bundled models,
  matches metadata by exact model ID, requires unique non-empty slugs, and clears
  runtime/disk catalog entries after failed refresh. An empty catalog without an
  explicitly configured model fails startup rather than choosing a bundled model.
- **Observed:** 0.160.0 upstream [PR #49135](https://github.com/openai/codex/pull/49135)
  and its regression tests; not exercised against a live custom catalog here.
- **Depends on it:** `apps/desktop/src/main/codex/codex-experiment-service.ts#fetchModelsFromAppServer`
  for app-server catalog configurations. SuperOne's custom-provider `/models`
  fetch and application cache are separate and do not inherit this behavior.
- **Guard:** Upstream model-manager/model-list tests; SuperOne custom-provider
  tests guard its separate path. No dedicated live explicit-catalog check.

### Legacy fork boundaries resolve against provider turns before creating a fork

- **Behavior:** 0.159.0 removes `thread/rollback`. For old SuperOne messages without
  `metadata.codex.turnId`, read descending `thread/turns/list` pages with
  `itemsView: "notLoaded"`, identify the oldest excluded turn, and call
  `thread/fork { beforeTurnId }`. The boundary and later turns are excluded;
  the source history is unchanged. Explicit `lastTurnId` remains inclusive.
- **Observed:** 0.155.1→0.159.0 stable/experimental schema comparison; 0.159.0 live
  two-turn source fork retained its first turn and left both source turns intact.
- **Depends on it:** `packages/codex/src/fork-thread.ts`, shared by desktop and CLI.
- **Guard:** `packages/codex/src/fork-thread.test.ts` and
  `apps/desktop/src/main/session/session-fork.test.ts`; invalid/missing boundaries
  fail before an unbounded fork is created.

## Inline code review

### Review results belong to the submitted turn, not its worker

- **Behavior:** `review/start { delivery: "inline" }` returns a review turn ID.
  In 0.162.1, a subsequent `turn/started` can identify an internal worker with
  a different ID and `rootTurnId` equal to the submitted review ID. Review
  items and `turn/completed` use the submitted ID. Replacing the active review
  with the worker drops its output and completion; Stop also addresses the
  wrong turn.
- **Observed:** 2026-10-12 real desktop review of an isolated public git fixture
  with 0.162.1. The pre-migration build dropped the completed review even though
  its raw notification trace and provider rollout contained the findings.
- **Depends on it:** Desktop captures `review/start`'s turn for event filtering,
  metadata and interruption. Desktop and the shared node client ignore that
  review's worker-start notification while waiting for its completion.
- **Guard:** Desktop `codex-review-turn.test.ts` covers findings, completion and
  interruption; shared `review-turn.test.ts` checks one completion and retained
  identity. Real desktop and isolated CLI node reviews each complete once and return
  their findings.

## Realtime voice

### The realtime voice is the ChatGPT account preference

- **Behavior:** From 0.176, `thread/realtime/start` has no `voice` parameter and
  `realtime.voice` is ignored. The session uses the ChatGPT account's voice,
  read and written with experimental `account/voiceSettings/read|write`. Both
  act on the serving app-server's own login and fail with `invalid_request`
  unless it is ChatGPT auth. Read proxies `settings/voices?voice_mode=wingman`
  (with optional `spokenLanguage`) and returns `selected` plus `voices[]` in the
  account voice ID space (`fathom`, `glimmer`, `orbit`, …), so no aliasing is
  needed. An empty `previewUrl` becomes `null`, and a missing `name` falls back
  to the voice ID. A write changes the voice in ChatGPT as well.
- **Observed:** `rust-v0.177.1` `account_processor/voice_settings.rs`,
  `backend-client/src/client.rs`, and
  [openai/codex#63810](https://github.com/openai/codex/pull/63810). No live
  read or write was run here; this node has no Codex login.
- **Depends on it:** `codex-realtime.ts#mapCodexVoiceSettings`,
  `CodexExperimentService#readVoiceSettings/writeVoiceSettings`, and
  `CodexRealtimeVoicePreference`. They use the default Codex account; when Codex
  chat is bound to another provider they use that provider's auth, and the
  picker shows the voices as unavailable. A conversation bound to another
  account speaks with that account's voice, and a voice call hosted on a remote
  node (`apps/cli/src/rpc/voice-handlers.ts`) uses the node account's voice,
  which SuperOne offers no picker for.
- **Guard:** `codex-realtime.test.ts` (mapping and preview URL filter),
  `codex-experiment-service.test.ts` (account selection),
  `codex-voice-ipc.test.ts` and `CodexRealtimeVoicePreference.test.tsx`;
  stories cover loading, sign-in failure with retry, write failure, missing
  samples, playback failure and narrow layouts.

### Voice samples come from ChatGPT HTTP, independently of the selectable catalog

- **Retired in 0.177.1:** `account/voiceSettings/read` returns the same samples
  and accents through the app-server. SuperOne no longer calls the endpoint.

- **Behavior:** `GET /backend-api/settings/voices` with `voice_mode=wingman` and
  `spoken_language` returns primary language/accent labels in `accent` and
  prerecorded `preview_url` values. These are public
  HTTPS samples on `persistent.oaistatic.com`. The HTTP catalog can differ from
  App Server's supported voices; never use it to expand the selectable catalog.
  The official client maps account IDs `fathom`, `glimmer`, and `orbit` to realtime
  IDs `arbor`, `sol`, and `spruce`. Unknown aliases must not be guessed.
- **Observed:** Installed Codex App 26.1013.40934 and live Codex OAuth requests on
  2026-10-18. Chromium `net.fetch` succeeded where plain Bun fetch returned a
  Cloudflare challenge. The catalog returned 24 samples; Cove downloaded without
  authorization and completed HTML audio playback. This is an internal client
  endpoint, so failure must leave voice selection usable.
- **Depends on it:** Desktop preloads metadata for the default Codex account
  alongside the selectable catalog when preferences mount. The picker becomes
  available after metadata settles, so its first visible list is already grouped.
  Closing and reopening retain the metadata without a second request or
  regrouping. Credentials remain in main and are never refreshed by this reader.
  Results are discarded if the default account or
  credentials change. Closing, selecting a voice, disabling or unmounting the
  picker stops playback; late results cannot revive a previous player.
  Group supported voices by their upstream `accent`, translating known labels
  and retaining unknown labels. Unlabelled voices go under Other; a failed
  metadata request preserves the flat selectable list. Accent describes the
  primary voice style, not an exhaustive supported-language list.
- **Guard:** `codex-voice-previews.test.ts`, `codex-voice-ipc.test.ts` and
  `CodexRealtimeVoicePreference.test.tsx`; colocated stories cover loading,
  missing samples, retry, playback failure and narrow Chinese dark layouts.

### Generated images keep `savedPath`; bytes and file ids are alternatives

- **Behavior:** From 0.164.0, an `imageGeneration` item flattens
  `GeneratedImageRef`. An inline image still has top-level `result` (base64).
  A stored image has `fileId` and may omit `result`. `savedPath` stays optional.
  `inputImages` (`path`, `sha256`) is present only after a completed generation
  that recorded local inputs, and is absent on older items.
- **Observed:** `rust-v0.165.0` `codex-rs/ext/items/src/image_generation.rs` and
  the protocol diff from `rust-v0.163.0`. No live image turn on 0.165.0.
- **Depends on it:** `packages/codex/src/agent-event-mapper.ts` and
  `apps/desktop/src/main/codex/codex-turn.ts` render from `savedPath`,
  `revisedPrompt`, `failure`, and `status`. They ignore `result`, `fileId`, and
  `inputImages`. A completed item with only `fileId` stays without a local file.
- **Guard:** Existing mapper and turn tests cover camelCase `savedPath` and a
  follow-up that omits it. They do not cover a `fileId`-only item.

### V3 owns its catalog but still uses the legacy default field

- **Retired in 0.177.1:** realtime sessions no longer take a voice, and the
  picker reads the account voice list instead of `thread/realtime/listVoices`.

- **Behavior:** 0.163.0 validates v3 voices against the dedicated `voices.v3`
  catalog (25 voices). `voices.v1` remains the nine legacy voices and
  `defaultV1` is still the default for v3; there is no `defaultV3` field.
  Prefer a nonempty v3 list and fall back to v1 for older runtimes. Validate
  the default against the chosen list, and reject an unusable catalog.
- **Observed:** Exact `rust-v0.163.0` source and pinned npm binary; SuperOne
  already sends `version: v3` and needs no realtime model override.
- **Depends on it:** `codex-realtime.ts#mapCodexRealtimeVoiceCatalog` and the
  shared string-based voice preference used by desktop and phone.
- **Guard:** `codex-realtime.test.ts` covers dedicated v3, legacy/empty-v3
  fallback, malformed entries, duplicates and missing/mismatched defaults.
  `CodexRealtimeVoicePreference.stories.tsx` covers 25 choices and selection,
  loading/error/disabled states, and the narrow Chinese dark layout.

### A realtime session is a voice connection on the existing thread

- **Behavior:** `thread/realtime/start` attaches a short-lived realtime session
  (`realtimeSessionId`) to an existing, already started or resumed thread; it
  creates no second thread. Work the voice model delegates runs as an ordinary
  turn on that thread, with the thread's sandbox, permission profile and approval
  requests. `thread/timeline/list` returns one timeline mixing `realtime` entries
  (transcript segments, session start/close, promoted items) with turn entries.
- **Observed:** 0.150.1, live voice sessions and rollouts; 0.155.1, experimental
  JSON schema from the pinned binary.
- **Depends on it:** `apps/desktop/src/main/codex/codex-realtime.ts#startCodexRealtime`
  (resolves the thread through `withThreadConnection`, then streams delegated turns
  through the normal turn path in `pumpRealtimeDelegatedTurns`),
  `#listCodexRealtimeTimelinePages` and `#mapCodexRealtimeTimeline` (voice and
  thread views are two projections of one timeline; SuperOne persists only the
  `threadId`).
- **Guard:** `apps/desktop/src/main/codex/codex-realtime.test.ts` (timeline
  projections); `apps/desktop/src/main/codex/app-server-connection.test.ts`
  (feature flag); `codex-realtime-lifecycle.test.ts` (closure barrier and delegated-task continuation).

### Prompt fields replace defaults; empty is not unset

- **Behavior:** `prompt` replaces Codex's built-in voice backend prompt; a
  non-blank `experimental_realtime_ws_backend_prompt` config beats it, and
  `prompt: ""` clears the built-in prompt instead of leaving it alone.
  `includeStartupContext` appends thread context after whichever prompt won.
  `initialItems` (V3 only, at most 128 items and 8,192 estimated tokens) sit
  beside the prompt. `realtimeStartInstructions` / `realtimeEndInstructions` go to
  the backing Codex model, once per transition into or out of realtime, and each
  replaces Codex's default fragment rather than appending to it.
- **Observed:** 0.150.1, source reading; 0.155.1, source reading
  (`codex-rs/core/src/realtime_prompt.rs#prepare_realtime_backend_prompt`,
  `codex-rs/core/src/context/world_state/realtime.rs`).
- **Depends on it:** `apps/desktop/src/main/codex/codex-realtime.ts#buildCodexRealtimeStartParams`
  sends a field only when its constant in
  `apps/desktop/src/main/agent/superone-system-prompt.ts` (`CODEX_REALTIME_*`) is
  non-blank. Only `initialItems` is sent today, as one `developer` item.
- **Guard:** `apps/desktop/src/main/codex/codex-realtime.test.ts` (blank fields
  absent; the `initialItems` text).

### No realtime model override

- **Behavior:** A model on a Codex-managed realtime session was rejected with
  `Field session.model is not allowed for this Codex realtime session`; the App
  Server picks the realtime model and its required headers. 0.155.1 adds
  `ThreadRealtimeStartParams.model` ("overrides the configured realtime model");
  it has not been exercised.
- **Observed:** 0.150.1, live session error; 0.155.1, schema only.
- **Depends on it:** `apps/desktop/src/main/codex/codex-realtime.ts#buildCodexRealtimeStartParams`
  (never sends `model`).
- **Guard:** `apps/desktop/src/main/codex/codex-realtime.test.ts`
  (`not.toHaveProperty('model')`).

### Delegation envelope and timing are observed, not contracted

- **Behavior:** A delegated request reaches the thread as a user message wrapped
  in `<realtime_delegation>` with `<input>` and an optional `<transcript_delta>`
  (each field capped at 4 KiB); the transcript tail flushed at session end
  (`flushTranscriptTailOnSessionEnd`) adds `<source>transcript_tail_flush</source>`.
  Delegation fires at the voice model's own utterance and intent boundaries, not
  on an interval, and one session can delegate several times. Neither the format
  nor the timing is in the schema.
- **Observed:** format: 0.150.1 rollouts, 0.155.1 source
  (`codex-rs/core/src/context/realtime_delegation.rs`); timing: 0.150.1 rollouts
  only.
- **Depends on it:** `packages/shared/src/realtime-timeline.ts#isRealtimeDelegationText`
  (marks delegated turns in `codex-realtime.ts#mapCodexRealtimeTimeline`; the voice
  view renders them as delegation rows instead of raw XML).
- **Guard:** `packages/shared/src/realtime-timeline.delegation.test.ts` covers the
  parser against fixtures only; unguarded against upstream change.

## Native public MCP Apps

- **Observed:** 2026-10-01, pinned 0.159.0, isolated fixture stdio server:
  the initialize extension reaches the server as
  `capabilities.extensions["io.modelcontextprotocol/ui"].mimeTypes`.
  The model catalog excludes the app-only `fixture_next_page` tool while
  the host can call it with `mcpServer/tool/call {threadId,server,tool,arguments}`.
  A bound `mcpServer/resource/read {threadId,server,uri}` reads its HTML.
- **Item shape:** model calls carry `appContext:null`, content,
  structuredContent and private `_meta`. This fixture emits the legacy
  `mcpAppResourceUri` while `mcpAppUi` is null, even on 0.159.0. Read the
  modern field first, then the pinned schema's legacy compatibility field.
- **Outcome:** no retry after a dispatched call whose reply is lost. The
  node transport must not automatically resend `mcpApps.provider`.
- **Discovery cost (0.159.0, 2026-10-01):** `mcpServerStatus/list` creates
  a discovery connection set rather than reading only the thread's live
  connections. `detail: full` also lists resources and templates from every
  server, including the automatic hosted `codex_apps` server. With Bits &
  Bolts, that took 4.3–9.2 s. `toolsAndAuthOnly` took 93–151 ms after tool
  discovery was warm, but its first hosted tool discovery still took
  3.95–4.78 s. The protocol has no per-server inventory filter.
  Resource reads and tool calls reuse the bound thread and took 9–27 ms.
- **App catalog lifetime:** cache tool descriptors by connection, thread and
  binding configuration, invalidating on reload, startup-status updates and
  sign-in. Missing tools get one single-flight refresh, throttled to one per
  thread every 10 s; `notLoggedIn` snapshots are not retained. The provider
  starts light discovery when a live native App attachment arrives, sharing
  that pending request with View admission. Ordinary thread startup does not
  prewarm; the cold cost is paid once per connection/thread/configuration
  until explicit invalidation (or cache eviction).
  The provider prefers read-content `_meta.ui`; only missing UI metadata requires an
  awaited full-inventory fallback before building the document's CSP.
  Optional tool/server presentation loads after the HTML snapshot is ready;
  its late update is discarded if the attachment binding changes.
- **Guards:** `apps/desktop/src/main/mcp-apps/codex-provider.test.ts`,
  `apps/desktop/src/main/environment/node-rpc-client.test.ts`, and
  `apps/desktop/scripts/check-codex-mcp-apps.ts` (live, isolated auth copy).
- **Child View routing:** recursive `collab_tool_call.childItems` attachments use
  their child thread, not the root. Restoration validates `thread/read` ancestry
  (`source.subAgent.thread_spawn.parent_thread_id`, or `forkedFromId`) before
  `thread/resume`. The validation/resume is single-flight per connection and
  root/child pair. Root session/account/config binding is rechecked before every
  native request; unrelated threads and ancestry cycles fail closed.
- **Child validation:** pinned 0.159 protocol-event replay covers active-turn and
  after-turn fork listeners carrying modern `mcpAppUi`, structured/private result,
  and root-thread isolation. `mcp-apps-subagents.test.ts` covers ancestry and child
  native resource/tool routing. A 2026-10-03 isolated live subagent probe stopped
  at `workspace routing discovery failed`; no live subagent turn was verified.
- **Remote elicitation:** production nodes negotiate `openai/elicitation` form
  and Codex's `openai/standard-form-input` alongside MCP Apps. The native client
  dispatches user-waiting requests independently of its ordered notification and
  RPC-reply reader. Forms reuse SessionRuntime's durable permission waiter and
  lease-gated response RPC; answers are validated before accepting and forms do
  not enter `alwaysAllowedTools`. User-input time is excluded from RPC/turn
  budgets. Form, cancellation, snapshot/replay and per-thread ordering are tested
  with protocol fixtures; this change has no new authenticated live acceptance.
- **Between-turn View forms:** native resource/tool invocation scopes route
  standalone `mcpServer/elicitation/request` (`turnId:null` or absent) to the
  session-lifetime permission handler on desktop and nodes. The pinned schema
  carries thread/server and optional turn correlation, but no tool-call id;
  parallel same-thread/server calls share the host handler and unrelated forms
  do not inherit the scope. The last call ending/cancelling clears the scope's
  form; a single call cannot cancel another call's prompt. Dispatcher notifications
  remain FIFO. The node host callback
  comes from SessionRuntime, not a completed turn's abort signal. Cancellation
  removes the pending approval and does not retry the native tool. Replay tests
  cover idle resource/tool calls, cancellation and subsequent notification order;
  authenticated end-to-end acceptance remains unverified for this change.
  The existing remote provider route does not forward a View's AbortSignal to
  the node. Remote View teardown alone therefore does not cancel the native RPC;
  permission cancel and session interrupt/close still settle its prompt.
- **Local form resources:** file/directory `userOptions` require an enabled stdio
  config and a main-process native picker. Only that pending form field's trusted
  picked URIs augment structural answer validation; renderer paths never grant
  access. Main rechecks pending ownership and session/account/configuration after
  async work and before accept. `resource_link` previews read the declared option
  target through the original eliciting server/thread; native provider caps apply,
  without another local IPC cap. Tool previews, remote/phone pickers and previews
  are deferred. Phone clients reject implicit selection and retain supplied
  explicit options.


### Paired-phone voice retains the desktop thread and its account

- **Behavior:** The phone creates a native WebRTC offer and sends it through its
  authenticated LAN/relay channel. Desktop uses the existing Session/account to
  call `thread/realtime/start`. Only the initiating endpoint receives the answer;
  audio flows between the phone and the service. No account credential or
  ephemeral API token is sent to the phone.
- **Ownership:** One host reservation covers starting, active and stopping calls
  across renderer windows and phones. Endpoint identity, attempt ID, host epoch
  and generation fence readiness, stop and stale signaling. Session retains the
  phone's call interest through navigation; confirmed teardown releases it.
- **Teardown:** A stop RPC receipt alone does not free the reservation. Voice
  closure or authoritative runtime disposal does. An uncertain start retains a
  cleanup handle; a cleanup failure holds admission until teardown is confirmed.
  Voice stop does not interrupt the ordinary Codex turn or its pending approvals.
- **Privacy:** SDP bypasses Session reduction, normal event fanout and replay.
  Generic broadcasters refuse signaling events. Trace serialization redacts SDP
  fields and echoed SDP in errors, including app-server wire/receipt diagnostics.
- **Guard:** `realtime-voice-host.test.ts`, `realtime-voice-interest.test.ts`,
  `agent-service.test.ts` (actual remote ingress), `session.test.ts`,
  `event-trace.test.ts`, phone-contract `voice.contract.test.ts`,
  `codex-realtime-selection.test.ts` and mobile `src/voice/*test*`.
- **Boundary:** Native builds and mocks do not establish actual upstream mobile
  media behavior. The real acceptance matrix is in
  [mobile voice](../../features/mobile-codex-realtime-voice.md).

## Subagent creation metadata and turn provenance

- **Observed:** pinned `rust-v0.162.1` protocol/source; integration checked with
  protocol fixtures, not a new authenticated live subagent run.
- **Resolved versus requested:** native `ThreadItem.subAgentActivity` carries
  nullable `model` and `reasoningEffort` resolved at creation. Legacy
  `collabAgentToolCall` carries requested spawn values. The shared collab mapper
  stores requested values per receiver in `agentsStates.requestedConfiguration`;
  it never substitutes them for confirmed creation configuration or copies
  unrelated values from multi-child wait/input tools.
- **Data-only activity:** `codex_subagent_activity` records item identity, source
  thread/turn, child thread/path, kind and available configuration. The shared
  reducer stores deduplicated activities and a per-child creation snapshot in
  `CodexTurnInfo.subagents`, alongside requested configuration and child turn
  provenance. Sparse interactions and terminal records do not clear creation
  fields. No parent defaults are guessed. These records do not
  append transcript content or create additional cards; UI consumption and
  native-activity lifecycle presentation remain deferred.
- **Turns:** `codex_turn_metadata` stores genuine provider thread/turn/root IDs.
  Old/null roots remain unknown, and sparse completion does not erase a known
  root for the same turn. Root-thread notifications update the owning message;
  child listeners retain provenance per turn in `agentsStates.turns`, including
  after the parent turn has ended. A reused child has separate records for each
  turn rather than one permanent root attribution.
- **Requests:** desktop `CodexRunRequest`/`CodexSendExtras`, the shared App Server
  client, node live-turn helper and lease-gated node send options accept explicit
  `parentTurnId`/`rootTurnId`. Callers must supply provider IDs from the originating
  Codex turn. No automatic SuperOne session/message-ID conversion is performed.
  Requests are retained as `requestedProvenance`, separately from returned root
  identity: `turn/start` can add input to an active turn, in which case upstream
  ignores attribution. `turn/steer`, review and compact do not send these fields.
  The upstream `Turn` response reports root identity, **not** parent identity;
  no confirmed parent is fabricated. Automatic collaboration attribution and
  permission-context use are deferred; attribution grants no authorization.
- **Delivery:** shared events and complete-message metadata retain these fields
  through persistence/replay and compact phone snapshots/events without loading
  tool detail. Compact collab deltas carry the new metadata index separately from
  the existing omitted `agentsStates`; the UI retains its current read behavior.
  Desktop fork activity uses the owning collaboration item/message,
  while source thread and turn identities remain explicit. The shared completion
  reducer merges data instead of replacing it with a sparse terminal snapshot.
- **Guards:** `packages/codex/src/protocol-v162.test.ts`,
  `packages/chat-core/src/codex-metadata.test.ts`, desktop `codex-turn.test.ts`,
  `codex-backend.test.ts`, `codex-fork-listener.test.ts`,
  `packages/runtime/src/stream/delivery/projection.test.ts`, the node Codex
  runner/client/live-turn tests, and runtime turn-source/queue tests.

### Data-layer validation (2026-10-11)

- 297 targeted tests across desktop, shared Codex, chat-core, node CLI and runtime
  cover source identity, nullable/partial values, duplicate activity, late fork
  delivery, per-turn roots, sparse completion, replay, requested attribution and
  compact phone projection. The UI does not read the new metadata.
- Desktop main, shared Codex and CLI typechecks pass. Chat-core and desktop
  renderer production plus other tests pass with only the unchanged failing
  test files excluded: `packages/chat-core/src/realtime.test.ts:26-27` (phase on
  a broad AgentEvent union) and renderer `session-chip.test.tsx:40,45` (Element
  passed to a narrower DOM matcher). Full typechecks still report those errors.
- Harness API inventory and whitespace checks pass. Authenticated native subagent
  turns and a physical phone session were not exercised in this change.


## 0.169 optional fields stay ignored

Observed: `rust-v0.169.0` app-server protocol, compared with `rust-v0.167.0`.

- `agentMessage.moderation` is optional. `display.action` is an open string, and
  the protocol says unknown actions stay with the producing client. The mapper
  keeps `text` and delivery. This tag does not define show, hide, or block.
- `item/completed.contentTokenCount` is optional completion telemetry. It is
  not stored on the thread item and is not read.
- `thread/sample.allowInProgressTurn` defaults false. SuperOne does not send
  it, so a sample still requires an idle finished source turn.
- `model/list.modelProvider`, `thread/list.currentAccountOnly`,
  `thread/items/list.deferOutput`, settings `environments`, and gateway
  `deviceAuth` default off when omitted. Existing callers omit them.
- `CodexErrorInfo.inferenceHookDenied` is a camelCase unit variant. The error
  reader already keeps a string code.

Guards: `packages/codex/src/agent-event-mapper.test.ts`,
`packages/codex/src/protocol-v149.test.ts`, and
`packages/codex/src/prompt-sample.test.ts`.

## Managed command checkpoints require a fresh human decision

Observed: 0.167.0 tagged protocol/README and generated binary schema.
`kind: humanCommand` requires the `requiredHumanApproval` initialization opt-in.
Only one-time `accept`, `decline`, and `cancel` decisions are valid. The checkpoint
is not an execution item, and unavailable capable clients cause rejection.
Desktop carries `requiresHumanApproval` through shared permission data, hides
remember actions, and clamps old-client always-allow responses to one-time accept.
The generic node runtime does not bypass this semantic flag via permission mode
or previously saved tool grants. The initial upgrade omitted the node opt-in; that restriction was retired by the remote-native-approval follow-up on 2026-11-06 (below).

Guards: `codex-turn.test.ts` checkpoint/replay tests,
`app-server-connection.test.ts` initialization, shared node event/snapshot replay,
`PermissionPrompt.test.tsx`, and runtime `session-runtime.interaction.test.ts`
fresh-human scenarios. Live authenticated managed-policy execution is unverified.

## Server resolution ends the host interaction independently of a turn

Observed: 0.167.0; the notification itself predates this upgrade.
`serverRequest/resolved` can mean another client answered or the underlying request
ended. It is scoped by connection, thread and raw JSON-RPC request ID. A resolved
request can still be waiting in a turn inbox, so registration precedes inbox
routing. A cancelled waiter must not send a late answer, and the input deadline
must resume without waiting for that answer. Root, child, standalone MCP App and
idle checkpoint paths use the same connection-local tracker. A connection closing
aborts its waiters. Answered requests remain deduplicated until acknowledgement.

Guards: `packages/codex/src/server-request-lifecycle.test.ts`,
`app-server-client.test.ts`, `user-input-budget.test.ts` and desktop
`codex-turn.test.ts`. Existing form resources are released by the waiter finally
path. UI cancellation uses the shared `interaction_resolved` event.

## Thread item timing remains flat and nullable

Observed: 0.166.0–0.167.0 tagged protocol. Internal Rust `ThreadItemPayload` is
flattened on the JSON wire. `startedAtMs` and `completedAtMs` may be absent/null
for older history. Both host mappers prefer valid recorded times for reasoning
and image generation, retaining the old live fallback when absent. Reversed
recorded times never produce a negative duration. Native dollar usage is separate
from credit-derived estimates; absent/null is unknown, and zero is a valid value.

Guards: `packages/codex/src/agent-event-mapper.test.ts`,
`codex-admin.test.ts`, and shared `item-timing.ts` used by both host mappers.


## Remote native approval ownership and lifetime

Observed: 0.167.0 host integration, completed 2026-11-06. Production node
connections opt into `requiredHumanApproval` only when a native handler is present.
The handler maps command/file/network requests into the existing durable
permission channel. `SessionRuntime` owns pending snapshots, event replay and
control-lease checks; its provider-response callback skips host auto-approval and
preserves explicit allow/deny/cancel/session decisions. Session-wide approvals
are returned to Codex, not copied into a blanket host tool grant. Checkpoints
cannot become session grants, even with a stale or incorrectly behaving client.

The callback is session-owned rather than bound to the latest text turn. Saved
View and voice-opened sessions install it before thread resume; ordinary text
runs also install it before resume/start. Native child requests must resolve
through a bounded provider ancestry chain to the session root, without resuming
or changing the child. An independent 15-second ancestry deadline and the
approval's abort signal bound reads even while user input pauses RPC deadlines.
The runtime controller slot serializes native permissions, MCP forms, questions,
plans, agent-launch confirms and cleanup confirms in runtime admission order.
Child ancestry checks precede admission, so a later root request may be
presented before a child whose origin check is still running.
Root completion clears root requests without cancelling another child turn.
Stop aborts pending and queued decisions, including while the root is idle;
normal turn completion retains child approval support. Connection loss aborts
its waiters. The transport still suppresses replies for provider-resolved requests.

Desktop turn cleanup selects approvals by thread and owning controller, including
realtime worker turns. Child/idle requests survive root completion. Both desktop
and node Stop cancel the currently pending requests while idle as well as active;
future requests can ask again without requiring a new text turn. Desktop user
wait budgets begin when a native approval is presented, so an ordinary approval
parked in an idle inbox cannot suspend unrelated RPC deadlines. Terminal cleanup
releases the budget even when provider resolution suppresses the reply.

Node live/snapshot prompt projections use `lifetime: session`; a late root
`message_interrupted` cannot remove a newly presented queued prompt. The host's
`interaction_resolved` event owns removal. Desktop Codex prompts use the same
explicit lifetime. Decision reasons, blocked paths and additional permission
grants survive projection. Extra filesystem/network grants appear next to the
command before confirmation on both desktop and phone; the exact metadata also
remains available in technical details. Extra-grant approvals are one-time, and
both wire responders clamp unavailable persistent decisions to `accept`.

Guards: `apps/cli/src/session/codex-native-approval.test.ts` exercises the real
runner + SessionRuntime + durable pending state and lease gate with a fake stdio
process. It covers resume replay, descendant validation, root/child completion,
FIFO decisions, active/idle Stop, disconnect, voice-first ownership, file/network
approval and stale controller generations. Core `app-server-client.test.ts` tests
wire-level one-time enforcement when a host incorrectly returns `acceptForSession`.
Desktop turn/connection tests cover owner cleanup, idle Stop, turn resolution and
idle RPC deadlines. `session.test.ts` also checks the production Session interrupt
entrypoint reaches a backend with pending approvals in idle/ended states,
preserves that state after cancellation, and remains a no-op without a prompt.
Chat-core's `node-interaction-interrupt.test.ts` covers queued
prompt survival through root cancellation in both live and snapshot projections.
`PermissionPrompt.test.tsx` and mobile `ScopedPermissionContent.test.tsx` check
the command and extra grants are visible without opening technical details.
No authenticated remote model invocation or physical controller UI was used in
these checks.

## Optional 0.171.0 protocol changes

- `AgentMessageDisplay` changed in `0.171.0` from `{ action: string, ... }`
  to a `version: 1` union on `mode: 'show' | 'hide' | 'block'`. `mapCodexThreadItem`
  in `packages/codex/src/agent-event-mapper.ts` ignores `moderation` and
  preserves `text` for both shapes.
- MCP status/tool/resource/OAuth/elicitation payloads gained optional
  `environmentId?: string | null` in `0.170.0+`. SuperOne omits `environmentId`,
  relying on the upstream guarantee that omission preserves legacy name-only
  server selection.
- `ThreadRealtimeItem` gained `frame`, `turnInputAccepted`, `sessionEndInputSaved`,
  and optional `observedAtMs`. `apps/desktop/src/main/codex/codex-realtime.ts`
  maps only `transcriptSegment` and ignores non-transcript realtime items.

## 0.173.0 input delivery and approval replay

- On `turn/start` and `turn/steer`, omitting `additionalContext` or sending `null`
  preserves the active map. A map replaces it after the submitted input passes
  its hooks. `{}` clears the map and leaves history intact. Desktop sends its
  staged side-chat instruction before the first user message and supplies `{}`
  for subsequent start and steer input. Connection reuse and steer tests verify
  the outgoing payloads, and an isolated 0.173.0 smoke verifies that the
  prior developer message appears once in the follow-up model input.
- Resume sends its response before replaying pending requests. Each outstanding
  replay write must drain before the next request is sent. The desktop and node
  install persistent handlers before resume and deduplicate by request ID.
  The isolated 0.173.0 smoke exercised command approval replay, decline, and
  the resulting `serverRequest/resolved` notification.
- `sessionInputSaved` replaces the realtime `sessionEndInputSaved` item and adds
  `reason: 'chunk' | 'sessionEnd'`. The `transcriptSegment` projection still
  filters it out.

## Persistent effort and live sleep items

Observed in 0.179.0. `model/list` advertises `persistent` per model and provider.
The App Server wire value is `turn/start.effort: "persistent"`. An explicit effort
updates the thread for subsequent turns. The client sends an ordinary supported
effort when the user switches back.

An active turn can emit an interruptible `sleep` item. Match its start and
completion by item and turn ID, and clear the indicator when the turn ends.
Keep steering and interruption on the owning turn, including while sleeping.
App Server can replay an unfinished item when a client rejoins a live turn.

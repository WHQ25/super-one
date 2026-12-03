# Cursor SDK behavioral contracts

## Local MCP restrictions and compatibility routing

- **Behavior:** Session sandbox requests reach SDK `local.sandboxOptions.enabled`.
  MCP permission checks can fail closed in sandbox/auto-review runs. Separately,
  authenticated SDK dashboard services read team admin MCP/network controls and
  can start stdio servers through `buildMcpSandboxPolicy` / `spawnInSandbox`,
  even when the session filesystem sandbox is disabled.
- **Observed:** SDK 1.0.30 installed `dist/esm/357.js` (`DefinitionMcpLoader`,
  team settings service and local executor initialization); `options.d.ts`
  documents the fail-closed MCP behavior. Team settings come from internal
  `getTeamAdminSettingsOrEmptyIfNotInTeam`, cached in a `settingsPromise` for
  300000 ms, and a feature gate participates in policy selection.
- **Depends on it:** Desktop compatibility discovery is skipped when sandbox is
  requested, before any stdio spawn. Existing compat clients are closed and
  servers stay in the native list. Session settings override config settings,
  matching the core adapter; requests still skip compat if SDK platform support
  would later disable the sandbox.
- **Detection limit:** SDK package exports and public declarations expose no
  team/MCP policy query or service injection. `Cursor.me()` / `SDKUser` do not
  report team membership or controls, and SuperOne's account resources cannot
  establish that restrictions are absent. No durable team-policy cache was
  found. Disabling the session sandbox is not proof that rerouting is permitted.
- **User opt-in:** Desktop rerouting defaults off. Only the person using
  Settings → Harnesses → Cursor → Preferences can enable
  `cursor-base.mcpAppsCompatEnabled`; agent config tools intentionally cannot.
  The setting discloses that SuperOne starts local App servers outside Cursor's
  team MCP allowlist, network controls and sandbox. Off means no compat probe,
  connection or omission. Changes apply at the next runtime start/rebuild;
  disabling closes previous compat clients then. Sandbox requests stay native
  even when opted in. This is explicit user acceptance of the policy boundary,
  not a claim that SuperOne can enforce Cursor's private team restrictions.
- **Guard:** Desktop `cursor-runtime.test.ts` checks create/prewarm, existing
  client cleanup, default-off discovery, native list restoration and setting
  precedence. Team-policy detection has no supported API or asserted guarantee.

## MCP App compatibility results

- **Behavior:** SDK 1.0.30's MCP client sends `{name, arguments}` without the
  harness call id, and returns only `{content, isError}` from MCP tool calls.
  `structuredContent` and private `_meta` do not reach the model/SDK events.
- **Observed:** Installed `dist/esm/357.js`, `McpSdkClient.callTool`; exercised
  through the real Cursor event mapper with a stdio fixture result.
- **Depends on it:** Desktop `mcp-apps/compat-session.ts` and `compat-records.ts`.
  The first text block carries the host record id; the View reads original
  structured/private data from that record. The model gets a bounded text
  summary of structured output.
- **Guard:** Desktop `compat-session.test.ts` and `compat-records.test.ts`.

## Exclusive live content sources

- **Behavior:** `onDelta` and `Run.stream()` can describe the same live output.
  SuperOne maps live content from deltas, uses steps for correlated tool detail,
  and disables content emission in the concurrent stream consumer.
- **Observed:** Current 1.0.30 adapter.
- **Depends on it:** `packages/cursor/src/cursor-runtime.ts`, `cursor-event-map.ts`.
- **Guard:** Runtime and event-map tests.

## Local store and prewarm identity

- **Behavior:** Local create/resume use an explicit workspace store. Workspace
  prewarm options must match the execution plan, including credentials, settings,
  sandbox, MCP and auto-review; a mismatched plan does not warm that executor.
- **Observed:** Current 1.0.30 local-session/prewarm adapter.
- **Depends on it:** `cursor-local-options.ts`, `cursor-workspace-prewarm.ts`.
- **Guard:** Local-options, workspace-prewarm and store tests.

## SDK helper lookup under Electron

- **Behavior:** SDK helper discovery can miss platform packages when argv points
  at a flag or app.asar. Resolve matching assets and unpacked paths explicitly;
  preserve executable permissions.
- **Observed:** Current 1.0.30 adapter and platform tests.
- **Depends on it:** `cursor-platform-binaries.ts`.
- **Guard:** `cursor-platform-binaries.test.ts`; packaged execution is separate.

## Login stores have separate lifetimes

- **Behavior:** SDK login mints a key and stores SDK auth state; desktop copies
  the key into its vault. SDK logout alone does not remove the vault copy.
- **Observed:** `cursor-sdk-auth.ts` and desktop auth IPC handlers at pin 1.0.30.
- **Depends on it:** Credential settings and session rebuild flow.
- **Guard:** Source-level contract; combined logout behavior has no asserted
  product guarantee here.

## Local summarize, steer, and extra roots (SDK 1.3.1)

- **Behavior:** `SDKAgent.summarize()` is local only. It throws `ConfigurationError`
  on cloud agents, before a saved conversation, and while another run is active.
  The method takes no options, so a summary run has no `onDelta`. Stream
  `SDKSummaryMessage` is the compact UI: `error` leaves the conversation
  unchanged, and `fallback: true` is still a boundary. Summary text is not
  rendered as a chat bubble. `Run.steer` returns `complete_delivered` or
  `revert_to_followup` and has no persistent queue. `LocalAgentOptions.dirs`
  is create/resume only; `cwd` stays the shell and the store scope. Cloud
  create options omit `dirs`.
- **Observed:** Installed `@cursor/sdk` `1.3.1` `agent.d.ts`, `run.d.ts`,
  `options.d.ts`, `messages.d.ts`, and the package README “Summarize the
  conversation” section.
- **Depends on it:** `packages/cursor/src/cursor-runtime.ts`,
  `cursor-event-map.ts`, `cursor-local-options.ts`, and desktop
  `cursor-backend.ts`. `/compact` is intercepted before a turn. Desktop queue
  policy is `always`. Node one-shot turns report queued steer, compact, and
  additional directories off, and reject a `/compact` prompt.
  `AgentOptions.systemPrompt` is not set.
- **Guard:** `cursor-runtime.session-controls.test.ts`,
  `cursor-event-map.test.ts`, `cursor-workspace-prewarm.test.ts`, and desktop
  `cursor-backend.session-controls.test.ts`. Live account and cloud runs are
  not covered.

## Cloud steer and team MCP policy (SDK 1.5.3)

- **Behavior:** Since 1.4.0 a cloud `Run.steer` calls the REST `steerRun` and can
  return `{ outcome: "queued", run? }`: the server starts a follow-up run that a
  runtime streaming the original run never observes. Local runs still return
  only the two strings. Since 1.5.0 a team MCP policy that rejects inline
  `mcpServers` throws `InlineMcpServersBlockedError` while loading MCP for a
  local run (message lists each server and reason) instead of skipping them.
- **Observed:** Installed `@cursor/sdk` `1.5.3` `run.d.ts`, `errors.d.ts`, and
  `dist/esm/448.js` / `931.js`; changelog <https://cursor.com/docs/sdk/changelog>.
- **Depends on it:** `CursorRuntime.steer` never steers a cloud run, so the
  queued item goes out as the next ordinary send; the blocked-MCP error reaches
  the user through `formatCursorError` unchanged.
- **Guard:** `cursor-runtime.session-controls.test.ts` (cloud steer and queued
  outcome cases). The MCP policy path has no test or live coverage.

## Fork and context claims

- **Behavior:** The adapter's weak fork creates a blank provider agent, so it
  cannot advertise transcript fork. Context occupancy and model window are
  separate from cumulative usage; a missing window is not a fabricated limit.
- **Observed:** Current backend, fork adapter and model/event mapping.
- **Depends on it:** `cursor-fork.ts`, `cursor-backend.ts`, shared capabilities.
- **Guard:** Fork, context/model mapping and backend tests.

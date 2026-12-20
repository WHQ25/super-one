# Subscription usage estimates

Claude and Codex subscription meters estimate when the included quota will run
out at the average consumption rate since the current cycle started, matching
[OpenUsage pacing](https://github.com/robinebers/openusage/blob/main/Sources/OpenUsage/Support/Pace.swift). Desktop
and mobile use the same host observations and shared forecast/risk functions.
Session token counts are not
used: the provider's account quota also includes usage from other clients.

For a remote project, the desktop subscription list reads every signed-in
subscription on that node in one `environment.usage` request. Account details
reuse that report; manual refresh and retry also target the node. Loading,
empty and failed reads never substitute the controller desktop's subscriptions.
A node lists its Claude, Codex, Grok, Cursor and OpenCode Go logins, and its
Antigravity CLI login when the Antigravity harness is enabled there.

The phone's composer meter is `harness.usage` on the host that runs the session.
Desktop and node pick the source the same way (`readHarnessUsage` in
`@superone/runtime/usage`): Claude OAuth account, Claude gateway (GLM, MiniMax),
Codex ChatGPT account, Grok, Antigravity, Cursor and OpenCode Go. Each host
reads its own logins; a node reads Antigravity only for its CLI login. An
OpenCode session shows the Go subscription unless it runs on a SuperOne
credential, and Cursor's login is read on macOS only. A node lists newer
subscription kinds in `environment.usage` only to a caller that names them in
`harnesses`, so an older desktop never receives a row it cannot show.

## Adding a subscription

1. Register the platform and add a typed adapter to the desktop
   [subscription registry](../../apps/desktop/src/renderer/src/subscriptions/registry.ts).
   Define the host scope, remote permissions, account discovery, signed-in
   count and supported actions. Give every quota-bearing login a stable id and
   an identity that changes when the credential or organization changes.
   Supply a default id when a session can omit the account id.
2. Provide an allowlisted [summary](../../apps/desktop/src/renderer/src/subscriptions/summaries.ts)
   for cold starts. Only display fields can survive a restart. Keep tokens,
   keys, login URLs, challenges and usage out of storage. The
   [account store](../../apps/desktop/src/renderer/src/subscriptions/accounts.ts)
   expires these summaries after 24 hours, coalesces discovery for 30 seconds
   and requires host confirmation for account management. Bind the login UI
   in [OfficialProviderPanel](../../apps/desktop/src/renderer/src/components/settings/providers/OfficialProviderPanel.tsx).
3. For account quotas, define a [reading](../../apps/desktop/src/renderer/src/subscriptions/readings.ts)
   per independent metric and use the same resource in settings and the usage
   hub. Reads share a request by host and account. Login changes detach old
   requests. Keep thread estimates and agent costs (such as Cursor) scoped to
   the session. Use the registry's account snapshots for model selection.
4. For node support, add the harness to
   [SUBSCRIPTION_HARNESSES](../../packages/shared/src/environment/subscription-usage.ts)
   and implement its [runtime reader](../../packages/runtime/src/usage/index.ts).
   Keep the legacy set fixed. The [RPC handler](../../packages/runtime/src/server/rpc-subscription-usage.ts)
   discovers only requested logins and reports account-list failures per
   provider. Preserve the upstream timestamp in `fetchedAt` when available.
   Older nodes can omit it. Wire session-specific readings into `harness.usage`
   if the provider supports them.
5. Test account replacement while a read is pending, switching hosts with the
   same account id, a failed metric alongside a successful one, and sharing a
   manual refresh across settings and the sidebar. Cover legacy and current
   node requests when adding a remote source.

## Sampling and estimates

The host tracks each account, quota window and reset independently. Claude
identities include the organization; Codex identities include the credential
profile. Opaque keys, never credentials, cross the UI/remote boundary.

- Active turns and an open desktop usage popover refresh every five minutes.
  Starting/finishing turns also request readings. Claude and Codex coalesce
  concurrent upstream reads and reuse each account's reading for five minutes;
  failed attempts are throttled too. Codex thread statistics have a separate
  cache per account/thread, while changing threads retains the account quota.
- Manual refresh bypasses the normal cache interval, but never a 429 backoff.
  Codex App Server HTTP 429 errors use a five-minute backoff because the RPC
  does not expose response headers. Sidebar and Provider settings use the same
  host cache on local desktops and remote nodes. Refresh failures preserve the
  last successful data and timestamp; Codex shows a failure hint alongside it.
- The Claude and ChatGPT account pages reuse fresh renderer readings for five
  minutes. Missing, failed or expired readings go through the host throttle.
  Each card can force a refresh for its own account. Refreshing the account
  list leaves other fresh readings intact.
- With a known duration and future reset, positive consumption is divided by
  elapsed time since cycle start (reset minus duration). Remaining quota divided
  by that rate gives the projected time to exhaustion. No recent-rate estimator
  or inactivity cutoff is used.
- Estimation starts after the greater of one minute or 1% of the cycle duration.
  Zero consumption, missing duration/reset, and inactive cycles have no estimate.
- Cached and failed requests do not advance the source timestamp. Readings less
  than a minute apart cannot confirm a forecast. Observations more than ten
  minutes old lose forecast coloring and cannot suppress warnings.
- Only the latest independent reading is retained per account/window. A different
  reset, consumption decrease, or gap over 15 minutes clears confirmation, but
  a valid cycle average is available immediately. Storage is bounded to 256
  account/window entries; inactive entries expire after one hour.

## Presentation and warnings

An approximate exhaustion time is shown only when exhaustion falls strictly
before reset, using cycle-average wording. Insufficient data shows no forecast
line; stale data is labelled. Remaining percentages and reset times stay visible.
Readings without a valid forecast use percentage thresholds for meter colors.
Zero consumption is always green; fills use only green, amber and red.

Projected consumption at reset determines pacing: at most 90% is safe/green,
above 90% through 100% is close/amber, and above 100% means exhaustion before
reset (red). Exhaustion within 30 minutes also receives urgent alert severity. Two independent observations must agree on the risk before a forecast
triggers a bubble or suppresses the provider's early warning. These confirmation
and alert rules remain SuperOne-specific.

Desktop selects the earliest relevant window and shows a six-second bubble.
Model-specific pools only generate forecasts for the selected model. Bubbles
are deduplicated per account/window/reset across sessions in the renderer;
severity escalation and ten minutes of confirmed recovery can re-arm them.
Restarting the renderer clears this notification ledger. Mobile displays the
same estimates and risk colors in its usage panel without adding unsolicited
popups.

An actual provider rejection always takes priority. A safe forecast only
suppresses an early warning for a matching window, with no newer reported
consumption spike. Missing or ambiguous window identifiers do not permit
guessing. Expired provider warnings are discarded. Other providers retain
their existing threshold behavior.

## Verification

- Shared forecast and alert tests cover reset timing, cycle-average rates, initial-window protection, inactivity,
  stale/cache handling, account separation, window selection and alert episodes.
- Claude/Codex source tests cover cache timestamps, failed reads and login
  changes. Harness transport tests preserve forecasts on the phone.
- Desktop `UsageStatusIcon` and mobile usage-panel tests cover safe-warning
  suppression and rejection precedence.
- Storybook `Sidebar/SubscriptionUsage` has safe, risky, urgent, boundary,
  missing-duration, quiet, stale and rejected scenarios. `Mobile/ContextRing` includes
  forecast panel scenarios.

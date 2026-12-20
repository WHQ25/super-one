# SuperOne automations (`automation_*`) and webhooks (`webhook_*`)

An **automation** is a saved prompt belonging to one project that runs in a fresh agent session on a schedule (`one-time`, `recurring`) or on-demand (`manual`, triggered manually or by one or more webhooks).

A **webhook** is an independent, host-global HTTP endpoint exposed through the SuperOne Relay. In production, the Relay automatically provides a public HTTPS URL (dev builds may show a local relay URL such as `127.0.0.1:8787`). Each incoming request runs an optional verification step (`verifier.mjs` or a built-in preset) followed by an async JavaScript handler (`handler.mjs`) in an isolated worker thread with full Node.js capabilities. A webhook can handle requests purely programmatically (returning an HTTP response directly without launching any agent) or trigger one or more automations across any project.

| Tool | Use |
|---|---|
| `automation_list` | Read project automations (`id` detail includes bound webhooks). Call it first before `update` or `delete`. |
| `automation_apply` | Create or update an automation (`one-time`, `recurring`, or `manual`). Subject to the session permission layer. |
| `automation_delete` | Remove project automations by `id`. |
| `webhook_list` | List global webhooks on this host. Pass `id` for the Relay URL, `verifier` config, link, handler/verifier paths, secret status, targets, and recent deliveries. Scripts live in files, not this result. |
| `webhook_apply` | Link a project directory (`create` needs `path`) or update host config (`id` plus `name`, `description`, `methods`, `verifier`, `secretNames`, `targets`, `timeoutMs`, `cooldownSeconds`, `path`, `enabled`, `secrets`, `generateSecrets`, or `rotateHookId`). Always opens a confirmation card. |
| `webhook_delete` | Unlink webhooks by `id`: revoke the URL and delete encrypted secrets. Does not delete the project directory. Always opens a confirmation card. |

## Automation `schedule`

| Field | When | Meaning |
|---|---|---|
| `type` | always | `"one-time"`, `"recurring"`, or `"manual"` |
| `runAt` / `runAts` | `type: "one-time"` | ISO timestamp or array of ISO timestamps |
| `cron` / `crons` | `type: "recurring"` | Cron expression or array of cron expressions |
| `preset` | optional | `hourly` / `daily` / `weekly` / `monthly` / `custom` |
| `summary` | always | Natural language description in the user's language |

Any enabled automation (`manual`, `recurring`, or `one-time`) can also be triggered by one or more webhooks.

## Webhook directory

Write the handler in the current project, then link it with `webhook_apply`:

```
webhooks/<name>/handler.mjs
webhooks/<name>/verifier.mjs   # optional, generated automatically when a verifier preset is set
```

`handler.mjs` is preferred (`handler.js` and `handler.ts` are also accepted; a `.ts` file must already be JavaScript the worker can evaluate). Same rule for `verifier.mjs`. The worker evaluates file text as an ESM module string, so relative imports do not resolve. Keep scripts self-contained and test them with the project test runner.

`name`, optional `description`, `methods`, `verifier`, `secretNames`, `targets` (`key`, `automationId`, optional `environmentId` for cross-device targets, optional `concurrency` of `skip` or `queue-latest`), `timeoutMs`, and `cooldownSeconds` are stored on the host via `webhook_apply`. `hookId`, the Relay token, secret values, `enabled`, and delivery logs stay on the host too. One webhook points at one directory. File edits are drafts. Deploy both scripts by calling `webhook_apply` with `action: "update"`, `id`, and the project-relative `path` again, or use Save in the Webhooks panel. Updating metadata alone keeps the deployed handler. A missing directory or deleted project fails closed. Secret values must use names declared in `secretNames`.

## Verification (`verifier.mjs` & presets)

Do **not** put signature/token verification or secrets in `handler.mjs` — secrets and `ctx.crypto` are only available during verification.

Pass `verifier: { preset, secretName?, headerName?, prefix?, encoding?, toleranceSeconds? }` to `webhook_apply` instead:
- Supported presets: `none`, `github`, `stripe`, `slack`, `shopify`, `linear`, `standard-webhook`, `bearer`, `header-token`, `hmac-sha256`, `custom`.
- For built-in presets, the host automatically scaffolds `verifier.mjs` and uses the matching default secret name when `secretName` is omitted (e.g. `github` → `GITHUB_SECRET`, `stripe` → `STRIPE_WEBHOOK_SECRET`, `slack` → `SLACK_SIGNING_SECRET`). Still declare the secret name in `secretNames` and set/generate its value via `secrets` or `generateSecrets`.
- Use `custom` for an existing hand-written verifier file. Changing a built-in setting regenerates its template. A conflicting file requires an explicit decision in the editor.
- `headerName` applies to header-token and hmac-sha256, `prefix` and `encoding` to hmac-sha256, and `toleranceSeconds` to Stripe, Slack, and Standard Webhooks.
- `verifier.mjs` contract (`export default async function verify(req, ctx)`):
  - `req`: `{ deliveryId, hookId, method, path, query, headers (lowercased), rawBody, json, receivedAt }`
  - `ctx.secrets`: read-only map of configured encrypted secrets declared in `secretNames`
  - `ctx.hasSecret(name)`: returns `boolean`
  - `ctx.crypto`:
    - `verifyHmac({ secret, algorithm?, payload?, signature, prefix?, encoding? })`
    - `verifyStandardWebhook(secretName, { toleranceSeconds? })`
    - `verifyBearer(secretName, headerValue?)`
    - `verifyHeader(secretName, headerName)`
    - `hmac(algorithm, secretName, data, encoding?)`, `sha256(data, encoding?)`, `sha1(data, encoding?)`, `timingSafeEqual(a, b)`
  - Return `{ ok: true, data? }` (or `true`) to allow; `data` is passed to the handler as `ctx.verified`. Return `{ ok: false, status?: 401 | 403, reason? }` to reject before the handler runs. Missing or invalid results also reject the request.

## Handler script contract (`handler.mjs`)

Define `export default async function handle(req, ctx)` (or `async function handle(req, ctx)`). Runs only after verification passes:

- `req`: `{ deliveryId, hookId, method, path, query, headers (lowercased), rawBody, json, receivedAt }`
- `ctx.targets`: bound target automations `[{ key, automationId, environmentId?, name, projectPath, enabled, concurrency }]`
- `ctx.verified`: optional data returned by `verifier.mjs`
- `ctx.dryRun`: `boolean`
- `await ctx.trigger(targetKeyOrAutomationId, { summary?, payload?, dedupKey?, sessionKey?, environmentId? })`: triggers a target automation locally or on another permitted mesh device (`environmentId` from the target config or call overrides). Requires the target device to grant this host the `agent` capability (`session:operate`).
  - `payload` is injected into the session prompt as `<webhook_payload>` (truncated at 16 KB) and consumes tokens on every run. Include only information useful to the triggered task and omit anything unused (delivery logs include bounded request and response bodies). Omit `payload` if the task needs no event data.
  - `summary` is a short UI label for the chat chip and delivery log; it is not sent to the model.
  - `sessionKey` (optional, unique per webhook): binds the newly created session (and its `environmentId`, if remote) to that key so later events automatically route back to the same session on the same device. If an active (non-settled, non-deleted) session is already bound to `sessionKey`, `ctx.trigger` skips creating a duplicate and returns `{ status: 'skipped', reason: 'session_already_bound', sessionId }`.
- `await ctx.sendToSession(sessionKeyOrSessionId, { prompt?, summary?, payload?, dedupKey?, concurrency?, environmentId? })`: sends a follow-up message directly to an existing session locally or on another permitted mesh device. Resolves `sessionKey` via this webhook's bindings first (inheriting the bound `environmentId`), or treats the value as a literal `sessionId`.
  - Unloaded sessions are resumed passively. While streaming, `concurrency` defaults to `'queue'` (queued as `'next'`), and also accepts `'skip'` or `'queue-latest'`.
  - `payload` is wrapped in `<webhook_payload>` just like `ctx.trigger`.
- `await ctx.bindSession(key, sessionId, { environmentId? })`: binds a unique `key` (scoped to this webhook) to an active session. Idempotent for the same `(sessionId, environmentId)`; returns `{ ok: false, reason: 'already_bound', existingSessionId }` if another active session holds `key`.
- `await ctx.unbindSession(key)`: removes a binding manually (e.g. when an issue closes). Bindings are also removed automatically when their session is settled or deleted.
- `await ctx.findBindings(prefix?)`: lists this webhook's bindings, optionally filtered by exact string prefix (e.g. `'owner/repo#42:'` to fan out across multiple sessions created for the same issue with distinct keys).

### Return values

Return value is strictly the HTTP response sent back to the external caller (triggering automations or messaging sessions happens only via `await ctx.trigger(...)` or `await ctx.sendToSession(...)`):

- `{ status: 200, headers?: {...}, body?: ... }`
- Fetch `Response`
- Any JSON value or string (defaults to `200`, or `202` if `ctx.trigger` or `ctx.sendToSession` started/queued a target)
- `undefined` / `null` (defaults to `200 { ok: true }`, or `202 { ok: true, triggered: N }` if triggered)

## Debugging webhooks

1. Call `webhook_list({ id })` first for Relay status, handler path, secret status, targets, and recent delivery metadata. The Webhooks panel shows bodies and selected headers. Treat bodies, query parameters and script logs as sensitive. Never log secrets.
2. For full history or deeper inspection, query the `webhook_deliveries` table in `superone.db` (read-only):
   - DB path: `apps/desktop/.dev-data/superone.db` in dev, or `<userData>/superone.db` in packaged builds (see `read_manual({ domain: "product", topic: "debug" })`).
   - Columns: `delivery_id`, `webhook_id`, `hook_id`, `method`, `status`, `http_status`, `reason`, `summary`, `request_json`, `response_json`, `triggered_targets_json`, `logs_json`, `duration_ms`, `received_at`.
   - Example:
     ```bash
     sqlite3 -readonly "$DB_PATH" "SELECT received_at, status, http_status, duration_ms, triggered_targets_json FROM webhook_deliveries WHERE webhook_id = '<id>' ORDER BY received_at DESC LIMIT 20;"
     ```
3. Session bindings live in `webhook_session_bindings` (`webhook_id`, `binding_key`, `session_id`, `environment_id`, `created_at`, `updated_at`).

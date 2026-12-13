# SuperOne automations (`automation_*`) and webhooks (`webhook_*`)

An **automation** is a saved prompt belonging to one project that runs in a fresh agent session on a schedule (`one-time`, `recurring`) or on-demand (`manual`, triggered manually or by one or more webhooks).

A **webhook** is an independent, host-global HTTP endpoint exposed through the SuperOne Relay. Each incoming request executes an async JavaScript handler in an isolated worker thread with full Node.js capabilities. A webhook can handle requests purely programmatically (returning an HTTP response directly without launching any agent) or route/fan-out to one or more automations across any project.

| Tool | Use |
|---|---|
| `automation_list` | Read project automations (`id` detail includes bound webhooks). Call it first before `update` or `delete`. |
| `automation_apply` | Create or update an automation (`one-time`, `recurring`, or `manual`). Subject to the session permission layer. |
| `automation_delete` | Remove project automations by `id`. |
| `webhook_list` | List global webhooks on this host (`id` detail includes Relay URL, secret status, targets, script, and recent deliveries). |
| `webhook_apply` | Create or update a global webhook (always opens a confirmation card). |
| `webhook_delete` | Permanently delete webhooks by `id` (always opens a confirmation card). |
| `webhook_test` | Dry-run a webhook script in an isolated worker thread against a mock HTTP request without launching any automation. |

## Automation `schedule`

| Field | When | Meaning |
|---|---|---|
| `type` | always | `"one-time"`, `"recurring"`, or `"manual"` |
| `runAt` / `runAts` | `type: "one-time"` | ISO timestamp or array of ISO timestamps |
| `cron` / `crons` | `type: "recurring"` | Cron expression or array of cron expressions |
| `preset` | optional | `hourly` / `daily` / `weekly` / `monthly` / `custom` |
| `summary` | always | Natural language description in the user's language |

Any enabled automation (`manual`, `recurring`, or `one-time`) can also be triggered by one or more webhooks.

## Webhooks & worker-thread script contract

Define `export default async function handle(req, ctx)` (or `async function handle(req, ctx)`):

- `req`: `{ deliveryId, hookId, method, path, query, headers (lowercased), rawBody, json, receivedAt }`
- `ctx.secrets`: read-only map of configured encrypted secrets declared in `secretNames`
- `ctx.hasSecret(name)`: returns `boolean`
- `ctx.crypto`:
  - `verifyHmac({ secret, algorithm?, payload?, signature, prefix?, encoding? })`
  - `verifyStandardWebhook(secretName, { toleranceSeconds? })`
  - `verifyBearer(secretName, headerValue?)`
  - `verifyHeader(secretName, headerName)`
  - `hmac(algorithm, secretName, data, encoding?)`, `sha256(data, encoding?)`, `sha1(data, encoding?)`, `timingSafeEqual(a, b)`
- `ctx.targets`: bound target automations `[{ key, automationId, name, projectPath, enabled, concurrency }]`
- `await ctx.trigger(targetKeyOrAutomationId, { summary?, payload?, dedupKey? })`: triggers a target automation across any project (may be called 0, 1, or many times for routing/fan-out)

### Return values

- **Programmatic HTTP reply** (no agent needed): return `{ status: 200, headers?: {...}, body?: ... }` or a Fetch `Response` or any JSON value.
- **Declarative decision**:
  - `{ action: "reject", status?: 401 | 403, reason? }`
  - `{ action: "ignore", reason? }` (replies `204`)
  - `{ action: "respond", status?: 200, headers?, body }`
  - `{ action: "trigger", targets?: string[], summary?, payload?, dedupKey?, response? }` (triggers specified target keys/ids, or all enabled bound targets when `targets` is omitted)

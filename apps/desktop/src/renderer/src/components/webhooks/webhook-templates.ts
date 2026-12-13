import type { WebhookMethod } from '@superone/shared/agent-types'

export const WEBHOOK_METHODS: readonly WebhookMethod[] = ['POST', 'GET', 'PUT', 'PATCH', 'DELETE']

export const DEFAULT_WEBHOOK_SCRIPT = `export default async function handle(req, ctx) {
  return {
    action: 'trigger',
    summary: \`\${req.method} \${req.path}\`,
    payload: req.json ?? req.rawBody,
  }
}`

export const WEBHOOK_SCRIPT_TEMPLATES: ReadonlyArray<{
  id: string
  label: string
  description: string
  script: string
}> = [
  {
    id: 'programmatic',
    label: 'Programmatic JSON',
    description: 'Handle request in code and reply directly without waking an agent',
    script: `export default async function handle(req, ctx) {
  console.log('Handled programmatically:', req.method, req.path)
  return {
    status: 200,
    headers: { 'content-type': 'application/json' },
    body: {
      ok: true,
      receivedAt: req.receivedAt,
      echo: req.json ?? req.rawBody,
    },
  }
}`,
  },
  {
    id: 'hmac-trigger',
    label: 'HMAC + Trigger',
    description: 'Verify HMAC signature then trigger all bound automations',
    script: `export default async function handle(req, ctx) {
  if (!ctx.crypto.verifyHmac({
    secret: 'WEBHOOK_SECRET',
    signature: req.headers['x-hub-signature-256'],
    prefix: 'sha256=',
  })) {
    return { action: 'reject', status: 401, reason: 'invalid_signature' }
  }
  return {
    action: 'trigger',
    summary: req.headers['x-github-event'] || 'Webhook event',
    payload: req.json ?? req.rawBody,
  }
}`,
  },
  {
    id: 'router',
    label: 'Multi-Target Router',
    description: 'Route or fan-out events to different automations by key',
    script: `export default async function handle(req, ctx) {
  const event = req.headers['x-event-type'] || req.json?.type
  if (event === 'ping') {
    return { status: 200, body: { pong: true } }
  }
  if (event === 'pull_request') {
    await ctx.trigger('pr-review', { summary: 'PR update', payload: req.json })
    return { status: 202, body: { routed: 'pr-review' } }
  }
  for (const target of ctx.targets) {
    if (target.enabled) {
      await ctx.trigger(target.key, { summary: \`Event: \${event || 'unknown'}\`, payload: req.json })
    }
  }
  return { status: 202, body: { ok: true } }
}`,
  },
]

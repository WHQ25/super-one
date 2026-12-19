import type { WebhookVerifierConfig, WebhookVerifierPreset } from './webhook-types'

export const WEBHOOK_VERIFIER_PRESETS: readonly WebhookVerifierPreset[] = [
  'none',
  'github',
  'stripe',
  'slack',
  'shopify',
  'linear',
  'standard-webhook',
  'bearer',
  'header-token',
  'hmac-sha256',
  'custom',
]

export const WEBHOOK_VERIFIER_PRESET_SECRET_DEFAULTS: Partial<Record<WebhookVerifierPreset, string>> = {
  github: 'GITHUB_SECRET',
  stripe: 'STRIPE_WEBHOOK_SECRET',
  slack: 'SLACK_SIGNING_SECRET',
  shopify: 'SHOPIFY_SECRET',
  linear: 'LINEAR_SECRET',
  'standard-webhook': 'WEBHOOK_SECRET',
  bearer: 'BEARER_TOKEN',
  'header-token': 'WEBHOOK_TOKEN',
  'hmac-sha256': 'WEBHOOK_SECRET',
}

export function getVerifierPresetScript(config: WebhookVerifierConfig): string {
  const { preset, secretName } = config
  const header = config.headerName?.trim().toLowerCase()
  const tolerance = Number.isFinite(config.toleranceSeconds) ? config.toleranceSeconds : 300
  const secret = secretName?.trim() || WEBHOOK_VERIFIER_PRESET_SECRET_DEFAULTS[preset] || 'WEBHOOK_SECRET'
  switch (preset) {
    case 'none':
      return ''
    case 'github':
      return `export default async function verify(req, ctx) {
  const ok = ctx.crypto.verifyHmac({
    secret: ${JSON.stringify(secret)},
    algorithm: 'sha256',
    signature: req.headers['x-hub-signature-256'],
    prefix: 'sha256=',
    encoding: 'hex',
  })
  return ok ? { ok: true } : { ok: false, status: 401, reason: 'invalid_signature' }
}
`
    case 'stripe':
      return `export default async function verify(req, ctx) {
  const header = req.headers['stripe-signature'] || ''
  const parts = header.split(',').map((p) => p.split('=').map((s) => s.trim()))
  const ts = Number(parts.find(([key]) => key === 't')?.[1])
  if (!Number.isFinite(ts) || Math.abs(Math.floor(ctx.nowMs / 1000) - ts) > ${tolerance}) {
    return { ok: false, status: 401, reason: 'invalid_signature' }
  }
  const expected = ctx.crypto.hmac('sha256', ${JSON.stringify(secret)}, \`\${ts}.\${req.rawBody}\`, 'hex')
  const ok = Boolean(expected && parts.some(([key, sig]) =>
    key === 'v1' && sig && ctx.crypto.timingSafeEqual(sig.toLowerCase(), expected.toLowerCase())))
  return ok ? { ok: true } : { ok: false, status: 401, reason: 'invalid_signature' }
}
`
    case 'slack':
      return `export default async function verify(req, ctx) {
  const ts = req.headers['x-slack-request-timestamp']
  const parsed = Number.parseInt(ts, 10)
  if (!Number.isFinite(parsed) || Math.abs(Math.floor(ctx.nowMs / 1000) - parsed) > ${tolerance}) {
    return { ok: false, status: 401, reason: 'invalid_signature' }
  }
  const ok = ctx.crypto.verifyHmac({
    secret: ${JSON.stringify(secret)},
    algorithm: 'sha256',
    payload: \`v0:\${ts}:\${req.rawBody}\`,
    signature: req.headers['x-slack-signature'],
    prefix: 'v0=',
    encoding: 'hex',
  })
  return ok ? { ok: true } : { ok: false, status: 401, reason: 'invalid_signature' }
}
`
    case 'shopify':
      return `export default async function verify(req, ctx) {
  const ok = ctx.crypto.verifyHmac({
    secret: ${JSON.stringify(secret)},
    algorithm: 'sha256',
    signature: req.headers['x-shopify-hmac-sha256'],
    encoding: 'base64',
  })
  return ok ? { ok: true } : { ok: false, status: 401, reason: 'invalid_signature' }
}
`
    case 'linear':
      return `export default async function verify(req, ctx) {
  const ok = ctx.crypto.verifyHmac({
    secret: ${JSON.stringify(secret)},
    algorithm: 'sha256',
    signature: req.headers['linear-signature'],
    encoding: 'hex',
  })
  return ok ? { ok: true } : { ok: false, status: 401, reason: 'invalid_signature' }
}
`
    case 'standard-webhook':
      return `export default async function verify(req, ctx) {
  const ok = ctx.crypto.verifyStandardWebhook(${JSON.stringify(secret)}, { toleranceSeconds: ${tolerance} })
  return ok ? { ok: true } : { ok: false, status: 401, reason: 'invalid_signature' }
}
`
    case 'bearer':
      return `export default async function verify(req, ctx) {
  const ok = ctx.crypto.verifyBearer(${JSON.stringify(secret)})
  return ok ? { ok: true } : { ok: false, status: 401, reason: 'invalid_token' }
}
`
    case 'header-token':
      return `export default async function verify(req, ctx) {
  const ok = ctx.crypto.verifyHeader(${JSON.stringify(secret)}, ${JSON.stringify(header || 'x-webhook-secret')})
  return ok ? { ok: true } : { ok: false, status: 401, reason: 'invalid_token' }
}
`
    case 'hmac-sha256':
      return `export default async function verify(req, ctx) {
  const ok = ctx.crypto.verifyHmac({
    secret: ${JSON.stringify(secret)},
    algorithm: 'sha256',
    signature: req.headers[${JSON.stringify(header || 'x-signature')}],
    prefix: ${JSON.stringify(config.prefix ?? '')},
    encoding: ${JSON.stringify(config.encoding ?? 'hex')},
  })
  return ok ? { ok: true } : { ok: false, status: 401, reason: 'invalid_signature' }
}
`
    case 'custom':
    default:
      return `export default async function verify(req, ctx) {
  return { ok: false, status: 401, reason: 'verification_not_configured' }
}
`
  }
}

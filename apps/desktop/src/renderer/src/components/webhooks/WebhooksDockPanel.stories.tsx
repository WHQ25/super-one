import type { Meta, StoryObj } from '@storybook/react-vite'
import { useEffect } from 'react'
import type { Automation, Webhook, WebhookDetail } from '@superone/shared/agent-types'
import { WebhooksDockPanel } from './WebhooksDockPanel'

const SAMPLE_AUTOMATIONS: Automation[] = [
  {
    id: 'auto-pr',
    name: 'PR Risk Review',
    prompt: 'Inspect the pull request diff and post a concise risk checklist.',
    agentConfig: { type: 'claude', permissionMode: 'bypassPermissions' },
    schedule: { type: 'manual', summary: 'Manual / Event triggered' },
    projectPath: '/Users/dev/super-one',
    enabled: true,
    createdAt: '2026-12-13T00:00:00.000Z',
    updatedAt: '2026-12-13T00:00:00.000Z',
  },
  {
    id: 'auto-sentry',
    name: 'Sentry Incident Triage',
    prompt: 'Analyze stack trace and open a root-cause summary.',
    agentConfig: { type: 'codex', permissionMode: 'auto' },
    schedule: { type: 'recurring', cron: '0 9 * * *', preset: 'daily', timeOfDay: '09:00', summary: 'Daily at 9:00 AM' },
    projectPath: '/Users/dev/backend-api',
    enabled: true,
    createdAt: '2026-12-13T00:00:00.000Z',
    updatedAt: '2026-12-13T00:00:00.000Z',
  },
]

const SAMPLE_WEBHOOKS: Webhook[] = [
  {
    id: 'wh-github',
    hookId: 'whk_github_router_abc123',
    name: 'GitHub Organization Router',
    description: 'Verifies HMAC and routes PR / Sentry events across repositories',
    enabled: true,
    methods: ['POST'],
    script: `export default async function handle(req, ctx) {\n  if (!ctx.crypto.verifyHmac({ secret: 'GITHUB_SECRET', signature: req.headers['x-hub-signature-256'], prefix: 'sha256=' })) {\n    return { action: 'reject', status: 401, reason: 'invalid_signature' }\n  }\n  const event = req.headers['x-github-event']\n  if (event === 'ping') return { status: 200, body: { pong: true } }\n  if (event === 'pull_request') {\n    await ctx.trigger('pr-review', { summary: 'PR #' + req.json?.number, payload: req.json })\n  }\n  return { status: 202, body: { ok: true } }\n}`,
    secretNames: ['GITHUB_SECRET'],
    targets: [
      { key: 'pr-review', automationId: 'auto-pr', concurrency: 'skip' },
      { key: 'incident', automationId: 'auto-sentry', concurrency: 'queue-latest' },
    ],
    timeoutMs: 10000,
    cooldownSeconds: 0,
    createdAt: '2026-12-13T00:00:00.000Z',
    updatedAt: '2026-12-13T00:00:00.000Z',
  },
  {
    id: 'wh-health',
    hookId: 'whk_health_check_xyz789',
    name: 'Programmatic Status Responder',
    description: 'Replies directly in worker thread without waking an agent',
    enabled: true,
    methods: ['GET', 'POST'],
    script: `export default async function handle(req) {\n  return { status: 200, body: { ok: true, method: req.method, at: req.receivedAt } }\n}`,
    secretNames: [],
    targets: [],
    timeoutMs: 5000,
    cooldownSeconds: 0,
    createdAt: '2026-12-13T00:00:00.000Z',
    updatedAt: '2026-12-13T00:00:00.000Z',
  },
]

const SAMPLE_DETAIL: WebhookDetail = {
  webhook: SAMPLE_WEBHOOKS[0]!,
  webhookUrl: 'https://relay.superone.ai/hooks/sealed_token_preview_001',
  relayConnected: true,
  secretNames: ['GITHUB_SECRET'],
  secrets: { GITHUB_SECRET: 'whsec_demo_secret_value_1234567890' },
  recentDeliveries: [
    {
      deliveryId: 'dlv_01',
      webhookId: 'wh-github',
      hookId: 'whk_github_router_abc123',
      method: 'POST',
      status: 'triggered',
      httpStatus: 202,
      summary: 'PR #142 opened',
      triggeredTargets: [{ automationId: 'auto-pr', targetKey: 'pr-review', status: 'started' }],
      logs: ['verified github hmac'],
      durationMs: 14,
      receivedAt: '2026-12-13T01:20:00.000Z',
    },
  ],
}

function SeedWebhookAppMock({ empty = false, children }: { empty?: boolean; children: React.ReactNode }) {
  useEffect(() => {
    const win = window as unknown as { app?: Record<string, unknown> }
    const prev = { ...win.app }
    win.app = {
      ...win.app,
      listWebhooks: async () => (empty ? [] : SAMPLE_WEBHOOKS),
      listAllAutomations: async () => SAMPLE_AUTOMATIONS,
      getWebhook: async (id: string) => {
        const wh = SAMPLE_WEBHOOKS.find((item) => item.id === id)
        if (!wh) return null
        return wh.id === SAMPLE_DETAIL.webhook.id
          ? SAMPLE_DETAIL
          : { webhook: wh, webhookUrl: `https://relay.superone.ai/hooks/${wh.hookId}`, relayConnected: true, secretNames: wh.secretNames, secrets: {}, recentDeliveries: [] }
      },
      createWebhook: async () => SAMPLE_WEBHOOKS[0],
      updateWebhook: async () => SAMPLE_WEBHOOKS[0],
      deleteWebhook: async () => true,
      testWebhook: async () => ({
        ok: true,
        httpReply: { status: 202, body: JSON.stringify({ ok: true }) },
        triggeredTargets: [{ automationId: 'auto-pr', targetKey: 'pr-review', summary: 'PR #142' }],
        logs: ['simulated dry run'],
        durationMs: 6,
      }),
      onWebhooksChanged: () => () => {},
      onAutomationsChanged: () => () => {},
    }
    return () => {
      win.app = prev
    }
  }, [empty])
  return <div className="h-[680px] w-full border border-border">{children}</div>
}

const meta: Meta<typeof WebhooksDockPanel> = {
  title: 'Webhooks/WebhooksDockPanel',
  component: WebhooksDockPanel,
}

export default meta
type Story = StoryObj<typeof WebhooksDockPanel>

export const Populated: Story = {
  render: () => (
    <SeedWebhookAppMock>
      <WebhooksDockPanel initialWebhookId="wh-github" />
    </SeedWebhookAppMock>
  ),
}

export const Empty: Story = {
  render: () => (
    <SeedWebhookAppMock empty>
      <WebhooksDockPanel />
    </SeedWebhookAppMock>
  ),
}

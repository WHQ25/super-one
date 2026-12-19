import type { Meta, StoryObj } from '@storybook/react-vite'
import i18n from 'i18next'
import { expect, userEvent, within } from 'storybook/test'
import { mockIpc } from '../../../../../.storybook/mock-ipc'
import { withWidth } from '../story-helpers'
import type { Automation, Webhook, WebhookDetail, WebhookSource } from '@superone/shared/agent-types'
import { WebhooksDockPanel } from './WebhooksDockPanel'

function hostSource(id: string, status: WebhookSource['status'] = 'ok'): WebhookSource {
  const directory = `/Users/dev/.superone/webhooks/${id}`
  return {
    path: directory,
    directory,
    handlerFile: `${directory}/handler.mjs`,
    status,
    ...(status === 'missing' ? { reason: 'Handler file is missing.' } : {}),
  }
}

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
    verifier: { preset: 'github' },
    script: `export default async function handle(req, ctx) {\n  const event = req.headers['x-github-event']\n  if (event === 'ping') return { status: 200, body: { pong: true } }\n  if (event === 'pull_request') {\n    await ctx.trigger('pr-review', { summary: 'PR #' + req.json?.number, payload: req.json })\n  }\n  return { status: 202, body: { ok: true } }\n}`,
    secretNames: ['GITHUB_SECRET'],
    targets: [
      { key: 'pr-review', automationId: 'auto-pr', concurrency: 'skip' },
      { key: 'incident', automationId: 'auto-sentry', concurrency: 'queue-latest' },
    ],
    timeoutMs: 10000,
    cooldownSeconds: 0,
    source: hostSource('wh-github'),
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
    source: hostSource('wh-health'),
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
      request: {
        method: 'POST',
        path: '/github',
        query: { repo: 'super-one' },
        headers: {
          'content-type': 'application/json',
          'x-github-event': 'pull_request',
        },
        body: JSON.stringify({ action: 'opened', number: 142, title: 'Improve webhook logs' }),
      },
      response: {
        status: 202,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ok: true, triggered: 1 }),
      },
      triggeredTargets: [{ automationId: 'auto-pr', targetKey: 'pr-review', status: 'started', sessionId: 'sess_pr_142' }],
      logs: ['verified github hmac'],
      durationMs: 14,
      receivedAt: '2026-12-13T01:20:00.000Z',
    },
  ],
}

function seedWebhooks({ empty = false, failOnce = false, missing = false, relayUnconfigured = false } = {}) {
  const webhooks = empty
    ? []
    : SAMPLE_WEBHOOKS.map((item) => (
      missing && item.id === 'wh-github'
        ? { ...item, source: hostSource(item.id, 'missing') }
        : item
    ))
  mockIpc('app', 'getRelayStatus', async () => true)
  mockIpc('app', 'listWebhooks', async () => [...webhooks])
  mockIpc('app', 'listAllAutomations', async () => SAMPLE_AUTOMATIONS)
  mockIpc('app', 'getWebhook', async (id) => {
    const webhook = webhooks.find((item) => item.id === id)
    if (!webhook) return null
    if (webhook.id === 'wh-github') {
      return {
        ...SAMPLE_DETAIL,
        webhook,
        secretNames: webhook.secretNames,
        ...(relayUnconfigured
          ? {
              webhookUrl: null,
              webhookUrlStatus: 'relay_unconfigured' as const,
              webhookUrlError: 'Webhook routing secret not configured',
            }
          : {}),
      }
    }
    return {
      webhook, webhookUrl: 'https://relay.example.com/hooks/' + webhook.hookId,
      relayConnected: true, secretNames: webhook.secretNames, secrets: {}, recentDeliveries: [],
    }
  })
  mockIpc('app', 'createWebhook', async (data) => {
    if (failOnce) {
      failOnce = false
      throw new Error('Could not save webhook. Try again.')
    }
    const request = data as { scaffoldName?: string }
    const id = 'new-' + webhooks.length
    const webhook: Webhook = {
      id,
      hookId: 'preview-' + webhooks.length,
      name: request.scaffoldName?.trim() || 'New Webhook',
      enabled: true,
      methods: ['POST'],
      script: '',
      secretNames: [],
      targets: [],
      timeoutMs: 10000,
      cooldownSeconds: 0,
      source: hostSource(id),
      createdAt: '2026-12-13T00:00:00.000Z',
      updatedAt: '2026-12-13T00:00:00.000Z',
    }
    webhooks.push(webhook)
    return webhook
  })
  mockIpc('app', 'updateWebhook', async () => SAMPLE_WEBHOOKS[0])
  mockIpc('app', 'deleteWebhook', async () => true)
  mockIpc('app', 'testWebhook', async () => ({
    ok: true,
    httpReply: { status: 202, body: JSON.stringify({ ok: true }) },
    triggeredTargets: [{ automationId: 'auto-pr', targetKey: 'pr-review', summary: 'PR #142' }],
    logs: ['simulated dry run'],
    durationMs: 6,
  }))
}

const meta: Meta<typeof WebhooksDockPanel> = {
  title: 'Webhooks/WebhooksDockPanel',
  component: WebhooksDockPanel,
  beforeEach: () => seedWebhooks(),
  decorators: [(Story) => <div className="h-[680px] w-full border border-border"><Story /></div>],
}

export default meta
type Story = StoryObj<typeof WebhooksDockPanel>

export const ListOnly: Story = {}

export const Populated: Story = {
  args: { initialWebhookId: 'wh-github' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(await canvas.findByRole('button', { name: 'handler.mjs' })).toBeVisible()
    await expect(canvas.getByText(/verifyHmac/)).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Open folder' })).toBeVisible()
    await expect(canvas.queryByRole('button', { name: 'webhook.json' })).not.toBeInTheDocument()
    await expect(canvas.queryByText(/\.superone\/webhooks/)).not.toBeInTheDocument()
    await expect(canvas.getByRole('button', { name: i18n.t('common.save') })).toBeVisible()
    await expect(canvas.getByRole('tab', { name: 'Scripts' })).toBeVisible()
    await expect(canvas.getByRole('tab', { name: 'Tests' })).toBeVisible()
    await expect(canvas.getByRole('tab', { name: 'Logs' })).toBeVisible()
    await expect(canvas.queryByRole('tab', { name: /Secrets/ })).not.toBeInTheDocument()
  },
}

export const Empty: Story = {
  beforeEach: () => seedWebhooks({ empty: true }),
}

export const Created: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(canvas.getByRole('button', { name: i18n.t('common.add') }))
    await expect(await canvas.findByText('https://relay.example.com/hooks/preview-2')).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'handler.mjs' })).toBeVisible()
    await expect(canvas.getByRole('button', { name: i18n.t('common.save') })).toBeVisible()
    await expect(canvas.getByRole('tab', { name: 'Tests' })).toBeVisible()
  },
}

export const CreateFailed: Story = {
  beforeEach: () => seedWebhooks({ failOnce: true }),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(canvas.getByRole('button', { name: i18n.t('common.add') }))
    await canvas.findByText('Could not save webhook. Try again.')
    await expect(canvas.queryByTestId('webhooks-detail-pane')).not.toBeInTheDocument()
    await userEvent.click(canvas.getByRole('button', { name: i18n.t('common.add') }))
    await expect(await canvas.findByText('https://relay.example.com/hooks/preview-2')).toBeVisible()
  },
}

export const SourceMissing: Story = {
  beforeEach: () => seedWebhooks({ missing: true }),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(await canvas.findByText('Source missing')).toBeVisible()
  },
}

export const RelayUnconfigured: Story = {
  beforeEach: () => seedWebhooks({ relayUnconfigured: true }),
  args: { initialWebhookId: 'wh-github' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(await canvas.findByText(i18n.t('resources.automation.webhookRelayUnconfigured'))).toBeVisible()
    await expect(canvas.getByTestId('webhook-url-warning')).toBeVisible()
    await expect(canvas.getByRole('button', { name: i18n.t('resources.automation.copyWebhookUrl') })).toBeDisabled()
  },
}

export const RotateUrlConfirm: Story = {
  args: { initialWebhookId: 'wh-github' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(await canvas.findByRole('button', { name: i18n.t('webhooks.rotateUrl') }))
    const dialog = within(await within(canvasElement.ownerDocument.body).findByRole('dialog'))
    await expect(dialog.getByText(i18n.t('webhooks.rotateUrlConfirmDescription'))).toBeVisible()
    await expect(dialog.getByRole('button', { name: i18n.t('common.cancel') })).toBeVisible()
    await expect(dialog.getByRole('button', { name: i18n.t('webhooks.rotateUrl') })).toBeVisible()
  },
}

export const ExpandedLogs: Story = {
  args: { initialWebhookId: 'wh-github' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(await canvas.findByRole('tab', { name: i18n.t('webhooks.tabLogs') }))
    await userEvent.click(await canvas.findByRole('button', { name: /triggered.*202.*14ms/i }))
    await expect(canvas.getByTestId('webhook-log-request')).toBeVisible()
    await expect(canvas.getByTestId('webhook-log-response')).toBeVisible()
  },
}

export const ManyLogs: Story = {
  beforeEach: () => {
    seedWebhooks()
    const allDeliveries = Array.from({ length: 80 }, (_, idx) => ({
      deliveryId: `dlv_${String(80 - idx).padStart(3, '0')}`,
      webhookId: 'wh-github',
      hookId: 'whk_github_router_abc123',
      method: 'POST',
      status: idx % 7 === 0 ? 'error' as const : idx % 3 === 0 ? 'ok' as const : 'triggered' as const,
      httpStatus: idx % 7 === 0 ? 500 : idx % 3 === 0 ? 200 : 202,
      summary: `Event #${80 - idx}`,
      request: {
        method: 'POST',
        path: '/github',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ eventNumber: 80 - idx }),
      },
      response: {
        status: idx % 7 === 0 ? 500 : idx % 3 === 0 ? 200 : 202,
        body: JSON.stringify({ ok: idx % 7 !== 0 }),
      },
      durationMs: 8 + (idx % 25),
      receivedAt: new Date(Date.parse('2026-12-19T02:00:00.000Z') - idx * 60_000).toISOString(),
    }))
    mockIpc('app', 'listWebhookDeliveries', async (_id, rawOpts) => {
      const opts = (rawOpts ?? {}) as { limit?: number; cursor?: string }
      const limit = opts.limit ?? 30
      const startIndex = opts.cursor
        ? allDeliveries.findIndex((item) => `${item.receivedAt}|${item.deliveryId}` === opts.cursor) + 1
        : 0
      const items = allDeliveries.slice(startIndex, startIndex + limit)
      const hasMore = startIndex + limit < allDeliveries.length
      const last = items[items.length - 1]
      return {
        items,
        nextCursor: hasMore && last ? `${last.receivedAt}|${last.deliveryId}` : null,
        hasMore,
      }
    })
  },
  args: { initialWebhookId: 'wh-github' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(await canvas.findByRole('tab', { name: i18n.t('webhooks.tabLogs') }))
    await expect(await canvas.findAllByRole('button', { name: /ms/i })).not.toHaveLength(0)
  },
}

export const Narrow: Story = {
  decorators: [withWidth(400)],
  args: { initialWebhookId: 'wh-github' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(await canvas.findByRole('button', { name: i18n.t('common.back') })).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'handler.mjs' })).toBeVisible()
  },
}

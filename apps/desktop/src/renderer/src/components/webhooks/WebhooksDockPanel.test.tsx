/** @vitest-environment jsdom */

import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Automation, Webhook, WebhookDetail } from '@superone/shared/agent-types'
import { WebhooksDockPanel } from './WebhooksDockPanel'

const mockWebhook: Webhook = {
  id: 'wh-1',
  hookId: 'whk_abc123',
  name: 'GitHub Router',
  description: 'Routes repo events',
  enabled: true,
  methods: ['POST'],
  script: 'export default async function handle() { return { status: 200, body: { ok: true } } }',
  secretNames: ['GITHUB_SECRET'],
  targets: [{ key: 'pr', automationId: 'auto-1', concurrency: 'skip' }],
  timeoutMs: 10000,
  cooldownSeconds: 0,
  createdAt: '2026-12-13T00:00:00.000Z',
  updatedAt: '2026-12-13T00:00:00.000Z',
}

const mockAutomation: Automation = {
  id: 'auto-1',
  name: 'PR Review',
  prompt: 'Review PR',
  agentConfig: { type: 'claude' },
  schedule: { type: 'manual', summary: 'Manual / Event triggered' },
  projectPath: '/tmp/repo-a',
  enabled: true,
  createdAt: '2026-12-13T00:00:00.000Z',
  updatedAt: '2026-12-13T00:00:00.000Z',
}

const mockDetail: WebhookDetail = {
  webhook: mockWebhook,
  webhookUrl: 'https://relay.example.com/hooks/tok_1',
  relayConnected: true,
  secretNames: ['GITHUB_SECRET'],
  secrets: { GITHUB_SECRET: 'whsec_test' },
  recentDeliveries: [],
}

describe('WebhooksDockPanel', () => {
  const listWebhooks = vi.fn(async () => [mockWebhook])
  const listAllAutomations = vi.fn(async () => [mockAutomation])
  const getWebhook = vi.fn(async () => mockDetail)
  const updateWebhook = vi.fn(async () => mockWebhook)
  const testWebhook = vi.fn(async () => ({
    ok: true,
    httpReply: { status: 200, body: '{"ok":true}' },
    triggeredTargets: [],
    logs: ['hello'],
    durationMs: 4,
  }))

  beforeEach(() => {
    vi.clearAllMocks()
    const win = window as unknown as { app: Record<string, unknown> }
    win.app = {
      ...(win.app ?? {}),
      listWebhooks,
      listAllAutomations,
      getWebhook,
      updateWebhook,
      testWebhook,
      onWebhooksChanged: vi.fn(() => () => {}),
      onAutomationsChanged: vi.fn(() => () => {}),
    }
  })

  it('loads global webhooks and renders detail editor', async () => {
    render(<WebhooksDockPanel initialWebhookId="wh-1" />)
    await waitFor(() => {
      expect(screen.getByDisplayValue('GitHub Router')).toBeInTheDocument()
    })
    expect(screen.getByText('https://relay.example.com/hooks/tok_1')).toBeInTheDocument()
  })

  it('saves updated script through updateWebhook IPC', async () => {
    render(<WebhooksDockPanel initialWebhookId="wh-1" />)
    await waitFor(() => {
      expect(screen.getByDisplayValue('GitHub Router')).toBeInTheDocument()
    })
    const textarea = screen.getByDisplayValue(/export default async function handle/)
    fireEvent.change(textarea, {
      target: { value: 'export default async function handle() { return { status: 201, body: { saved: true } } }' },
    })
    fireEvent.click(screen.getByRole('button', { name: /save/i }))
    await waitFor(() => {
      expect(updateWebhook).toHaveBeenCalledWith(
        'wh-1',
        expect.objectContaining({
          script: 'export default async function handle() { return { status: 201, body: { saved: true } } }',
        }),
      )
    })
  })
})

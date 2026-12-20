/** @vitest-environment jsdom */

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Automation, Webhook, WebhookDetail, WebhookSource } from '@superone/shared/agent-types'
import { remoteProjectKey } from '@superone/shared/remote-resource-key'
import { useAppStore } from '@/stores/app'
import { useMultiHostSidebarStore } from '@/stores/multi-host-sidebar'
import { WebhooksDockPanel } from './WebhooksDockPanel'

function sourceFor(id: string, status: WebhookSource['status'] = 'ok'): WebhookSource {
  const directory = `/tmp/superone/webhooks/${id}`
  return {
    path: directory,
    directory,
    handlerFile: `${directory}/handler.mjs`,
    status,
    ...(status === 'missing' ? { reason: 'Handler file is missing.' } : {}),
  }
}

const mockWebhook: Webhook = {
  id: 'wh-1',
  hookId: 'whk_abc123',
  name: 'GitHub Router',
  description: 'Routes repo events',
  enabled: true,
  methods: ['POST'],
  script: 'export default async function handle() { return { status: 200, body: { ok: true } } }',
  verifier: { preset: 'github', secretName: 'GITHUB_SECRET' },
  secretNames: ['GITHUB_SECRET'],
  targets: [{ key: 'pr', automationId: 'auto-1', concurrency: 'skip' }],
  timeoutMs: 10000,
  cooldownSeconds: 0,
  source: sourceFor('wh-1'),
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
  const getWebhook = vi.fn(async (id: string) => (id === mockWebhook.id ? mockDetail : null))
  const createWebhook = vi.fn(async () => mockWebhook)
  const updateWebhook = vi.fn(async () => mockWebhook)
  const deleteWebhook = vi.fn(async () => true)
  const deleteWebhookSecret = vi.fn(async () => true)
  const saveFile = vi.fn(async () => ({ ok: true }))

  beforeEach(() => {
    vi.clearAllMocks()
    if (!Range.prototype.getClientRects) {
      Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: function* () {} } as DOMRectList)
    }
    listWebhooks.mockResolvedValue([mockWebhook])
    getWebhook.mockImplementation(async (id: string) => (id === mockWebhook.id ? mockDetail : null))
    const win = window as unknown as { app: Record<string, unknown> }
    win.app = {
      ...(win.app ?? {}),
      listWebhooks,
      listAllAutomations,
      getWebhook,
      createWebhook,
      updateWebhook,
      deleteWebhook,
      deleteWebhookSecret,
      saveFile,
      onWebhooksChanged: vi.fn(() => () => {}),
      onAutomationsChanged: vi.fn(() => () => {}),
      showInFolder: vi.fn(async () => undefined),
    }
  })

  it('loads a webhook with scripts, tests, and logs tabs', async () => {
    render(<WebhooksDockPanel initialWebhookId="wh-1" />)
    expect(await screen.findByRole('textbox', { name: 'Name' })).toHaveValue('GitHub Router')
    expect(screen.getByText('https://relay.example.com/hooks/tok_1')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'handler.mjs' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'webhook.json' })).not.toBeInTheDocument()
    expect(screen.getByTestId('webhook-verifier-section')).toBeInTheDocument()
    const handlerSection = screen.getByTestId('webhook-handler-section')
    expect(handlerSection).toBeInTheDocument()
    expect(within(handlerSection).getByTestId('webhook-script-editor')).toHaveTextContent(/status: 200/)
    await waitFor(() => {
      expect(within(handlerSection).getByText('export').style.color).toBe('rgb(215, 58, 73)')
    })
    expect(screen.queryByText('/tmp/superone/webhooks/wh-1')).not.toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'Description' })).toHaveValue('Routes repo events')
    expect(screen.getByRole('button', { name: 'POST', pressed: true })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Scripts', 'Tests', 'Logs'])
    expect(screen.getAllByText('GITHUB_SECRET').length).toBeGreaterThan(0)
    expect(screen.queryByRole('tab', { name: /Secrets/ })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Open folder' }))
    expect(window.app.showInFolder).toHaveBeenCalledWith('/tmp/superone/webhooks/wh-1', '')
  })

  it('scaffolds a host webhook from Add and selects it', async () => {
    const created: Webhook = {
      ...mockWebhook,
      id: 'wh-2',
      name: 'New Webhook',
      description: undefined,
      secretNames: [],
      targets: [],
      source: sourceFor('wh-2'),
    }
    const rows = [mockWebhook]
    listWebhooks.mockImplementation(async () => rows)
    createWebhook.mockImplementation(async () => {
      rows.push(created)
      return created
    })
    getWebhook.mockImplementation(async (id: string) => {
      if (id === created.id) {
        return { ...mockDetail, webhook: created, webhookUrl: 'https://relay.example.com/hooks/new', secretNames: [], secrets: {} }
      }
      return id === mockWebhook.id ? mockDetail : null
    })

    render(<WebhooksDockPanel />)
    await screen.findByText('GitHub Router')
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    expect(await screen.findByRole('textbox', { name: 'Name' })).toHaveValue('New Webhook')
    expect(createWebhook).toHaveBeenCalledWith({ scaffoldName: 'New Webhook' })
    expect(screen.getByText('https://relay.example.com/hooks/new')).toBeInTheDocument()
    expect(screen.getByTestId('webhook-verifier-section')).toBeInTheDocument()
  })

  it('shows a create error and leaves the list in place', async () => {
    createWebhook.mockRejectedValueOnce(new Error('Could not save webhook. Try again.'))
    render(<WebhooksDockPanel />)
    await screen.findByText('GitHub Router')
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not save webhook. Try again.')
    expect(screen.queryByTestId('webhooks-detail-pane')).not.toBeInTheDocument()
    expect(screen.getByText('GitHub Router')).toBeInTheDocument()
  })

  it('marks a broken link in the list and in the detail pane', async () => {
    const broken: Webhook = { ...mockWebhook, source: sourceFor('wh-1', 'missing') }
    listWebhooks.mockResolvedValue([broken])
    getWebhook.mockResolvedValue({ ...mockDetail, webhook: broken })
    render(<WebhooksDockPanel initialWebhookId="wh-1" />)
    expect(await screen.findByText('Handler file is missing.')).toBeInTheDocument()
    expect(screen.getAllByText('Source missing').length).toBeGreaterThan(0)
  })

  it('opens the detail pane from a row and closes it on Back', async () => {
    render(<WebhooksDockPanel />)
    await waitFor(() => {
      expect(screen.getByText('GitHub Router')).toBeInTheDocument()
    })
    expect(screen.queryByTestId('webhooks-detail-pane')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /GitHub Router/ }))
    expect(await screen.findByTestId('webhooks-detail-pane')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await waitFor(() => {
      expect(screen.queryByTestId('webhooks-detail-pane')).not.toBeInTheDocument()
    })
  })

  it('toggles enabled state from the list row switch', async () => {
    render(<WebhooksDockPanel />)
    await waitFor(() => {
      expect(screen.getByRole('switch', { name: 'GitHub Router' })).toBeInTheDocument()
    })
    fireEvent.click(screen.getByRole('switch', { name: 'GitHub Router' }))
    await waitFor(() => {
      expect(updateWebhook).toHaveBeenCalledWith('wh-1', { enabled: false })
    })
  })

  it('requires confirmation before rotating the Relay URL', async () => {
    render(<WebhooksDockPanel initialWebhookId="wh-1" />)
    await screen.findByRole('textbox', { name: 'Name' })
    fireEvent.click(screen.getByRole('button', { name: 'Rotate URL' }))
    expect(updateWebhook).not.toHaveBeenCalled()
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveTextContent('Rotate URL for "GitHub Router"?')
    expect(dialog).toHaveTextContent(/external service calling this webhook must be reconfigured/i)

    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })
    expect(updateWebhook).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Rotate URL' }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Rotate URL' }))
    await waitFor(() => {
      expect(updateWebhook).toHaveBeenCalledWith('wh-1', { rotateHookId: true })
    })
  })

  it('closes the rotate confirmation dialog and shows an error when rotation fails', async () => {
    updateWebhook.mockRejectedValueOnce(new Error('Relay unreachable'))
    render(<WebhooksDockPanel initialWebhookId="wh-1" />)
    await screen.findByRole('textbox', { name: 'Name' })
    fireEvent.click(screen.getByRole('button', { name: 'Rotate URL' }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Rotate URL' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Relay unreachable')
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })
  })

  it('requires confirmation before unlinking a webhook', async () => {
    render(<WebhooksDockPanel initialWebhookId="wh-1" />)
    await screen.findByTestId('webhooks-detail-pane')
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect(deleteWebhook).not.toHaveBeenCalled()
    expect(screen.getByText(/Project files stay where they are/)).toBeInTheDocument()
    const confirmButtons = screen.getAllByRole('button', { name: 'Delete' })
    fireEvent.click(confirmButtons[confirmButtons.length - 1]!)
    await waitFor(() => {
      expect(deleteWebhook).toHaveBeenCalledWith('wh-1')
    })
  })

  it('shows bound automation names and a popover for multiple targets', async () => {
    const secondAutomation: Automation = {
      ...mockAutomation,
      id: 'auto-2',
      name: 'Deploy Notifier',
    }
    const multiTargetWebhook: Webhook = {
      ...mockWebhook,
      id: 'wh-2',
      name: 'Multi Router',
      targets: [
        { key: 'pr', automationId: 'auto-1', concurrency: 'skip' },
        { key: 'deploy', automationId: 'auto-2', concurrency: 'skip' },
      ],
    }
    const scriptOnlyWebhook: Webhook = {
      ...mockWebhook,
      id: 'wh-3',
      name: 'Health Check',
      targets: [],
    }
    listWebhooks.mockResolvedValueOnce([mockWebhook, multiTargetWebhook, scriptOnlyWebhook])
    listAllAutomations.mockResolvedValueOnce([mockAutomation, secondAutomation])

    render(<WebhooksDockPanel />)
    expect(await screen.findByRole('button', { name: 'PR Review' })).toBeInTheDocument()
    expect(screen.getByText('Script only')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '2 Automations' }))
    expect(await screen.findByRole('button', { name: 'Deploy Notifier' })).toBeInTheDocument()
    expect(screen.queryByTestId('webhooks-detail-pane')).not.toBeInTheDocument()
  })

  it('edits targets and methods through the host record', async () => {
    render(<WebhooksDockPanel initialWebhookId="wh-1" />)
    await screen.findByRole('textbox', { name: 'Name' })
    expect(screen.getAllByRole('button', { name: 'PR Review' }).length).toBeGreaterThan(0)
    expect(screen.getAllByText('Automations').length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: 'Add automation' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Remove automation' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Open automation' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'GET' }))
    expect(updateWebhook).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      expect(updateWebhook).toHaveBeenCalledWith('wh-1', {
        name: 'GitHub Router',
        description: 'Routes repo events',
        methods: ['POST', 'GET'],
        verifier: { preset: 'github', secretName: 'GITHUB_SECRET' },
        secretNames: ['GITHUB_SECRET'],
        script: mockWebhook.script,
        verifierScript: expect.stringContaining('GITHUB_SECRET'),
        targets: mockWebhook.targets,
        timeoutMs: 10000,
        cooldownSeconds: 0,
      })
    })
  })

  it('removes a declared secret and deletes its stored value', async () => {
    render(<WebhooksDockPanel initialWebhookId="wh-1" />)
    await screen.findAllByText('GITHUB_SECRET')
    fireEvent.click(screen.getByRole('button', { name: 'Remove secret' }))
    await waitFor(() => {
      expect(deleteWebhookSecret).toHaveBeenCalledWith('wh-1', 'GITHUB_SECRET')
      expect(updateWebhook).toHaveBeenCalledWith('wh-1', { secretNames: [] })
    })
  })

  it('shows secrets and verifier.mjs editor for non-none presets without extra preset inputs', async () => {
    render(<WebhooksDockPanel initialWebhookId="wh-1" />)
    const verifierSection = await screen.findByTestId('webhook-verifier-section')
    const verifierRow = screen.getByTestId('webhook-verifier-row')
    const secretBadge = screen.getByText('GITHUB_SECRET')
    expect(verifierSection).toContainElement(secretBadge)
    expect(verifierSection).toContainElement(verifierRow)
    expect(within(verifierRow).getByRole('button', { name: 'verifier.mjs' })).toBeInTheDocument()
    expect(secretBadge.compareDocumentPosition(verifierRow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.queryByText(/Header:/)).not.toBeInTheDocument()

    fireEvent.click(verifierRow)
    await waitFor(() => {
      const editors = screen.getAllByTestId('webhook-script-editor')
      expect(editors).toHaveLength(2)
      expect(editors[0]).toHaveTextContent(/x-hub-signature-256/)
    })
  })

  it('shows line diff next to file chip when draft script differs from deployed script', async () => {
    const withDraft: Webhook = {
      ...mockWebhook,
      script: 'line1\nline2',
      draftScript: 'line1\nline2_edited\nline3',
    }
    listWebhooks.mockResolvedValue([withDraft])
    getWebhook.mockResolvedValue({ ...mockDetail, webhook: withDraft })

    render(<WebhooksDockPanel initialWebhookId="wh-1" />)
    const diff = await screen.findByTestId('webhook-handler-row-diff')
    expect(diff).toHaveTextContent('+2')
    expect(diff).toHaveTextContent('-1')
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled()
  })

  it('keeps verifier preset switch as draft with line diff and replaces old secrets until Save', async () => {
    render(<WebhooksDockPanel initialWebhookId="wh-1" />)
    await screen.findByTestId('webhook-verifier-section')
    expect(screen.getByText('GITHUB_SECRET')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('combobox', { name: 'Verification preset' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Stripe (stripe-signature)' }))

    expect(updateWebhook).not.toHaveBeenCalled()
    expect(screen.queryByText('GITHUB_SECRET')).not.toBeInTheDocument()
    expect(screen.getByText('STRIPE_WEBHOOK_SECRET')).toBeInTheDocument()
    expect(screen.getByTestId('webhook-verifier-row-diff')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled()
  })

  it('shows unready status and disables copy when relay lacks routing secret', async () => {
    getWebhook.mockResolvedValue({
      ...mockDetail,
      webhookUrl: null,
      relayConnected: true,
      webhookUrlStatus: 'relay_unconfigured',
      webhookUrlError: 'Webhook routing secret not configured',
    })

    render(<WebhooksDockPanel initialWebhookId="wh-1" />)
    expect(await screen.findByText('Relay missing routing secret')).toBeInTheDocument()
    expect(screen.queryByText('Relay connected')).not.toBeInTheDocument()
    expect(screen.getByText('whk_abc123')).toBeInTheDocument()
    expect(screen.getByTestId('webhook-url-warning')).toHaveTextContent('Webhook routing secret not configured')
    expect(screen.getByRole('button', { name: 'Copy webhook URL' })).toBeDisabled()
  })

  it('shows persisted request input and handler output in expanded delivery logs', async () => {
    getWebhook.mockResolvedValue({
      ...mockDetail,
      recentDeliveries: [
        {
          deliveryId: 'dlv_io_1',
          webhookId: 'wh-1',
          hookId: 'whk_abc123',
          method: 'POST',
          status: 'triggered',
          httpStatus: 202,
          summary: 'PR #42 opened',
          request: {
            method: 'POST',
            path: '/github',
            query: { source: 'ci' },
            headers: { 'content-type': 'application/json', 'x-github-event': 'pull_request' },
            body: JSON.stringify({ action: 'opened', number: 42 }),
          },
          response: {
            status: 202,
            headers: { 'x-handler': 'router' },
            body: JSON.stringify({ ok: true, routed: 1 }),
          },
          triggeredTargets: [{ automationId: 'auto-1', targetKey: 'pr', status: 'started', sessionId: 'sess_123' }],
          logs: ['verified signature'],
          durationMs: 18,
          receivedAt: '2026-12-19T01:20:00.000Z',
        },
      ],
    })

    render(<WebhooksDockPanel initialWebhookId="wh-1" />)
    await screen.findByTestId('webhooks-detail-pane')
    const logsTab = screen.getByRole('tab', { name: 'Logs' })
    fireEvent.mouseDown(logsTab)
    fireEvent.click(logsTab)
    const logButton = await screen.findByRole('button', { name: /triggered.*202.*18ms/i })
    expect(logButton.querySelector('svg:last-child')).toBeTruthy()
    fireEvent.click(logButton)
    expect(logButton).toHaveAttribute('aria-expanded', 'true')

    const reqSection = screen.getByTestId('webhook-log-request')
    expect(screen.queryByText('Recent Logs')).not.toBeInTheDocument()
    expect(screen.getByText('PR #42 opened')).toBeInTheDocument()
    expect(reqSection).toHaveTextContent('POST /github?source=ci')
    expect(reqSection).toHaveTextContent('x-github-event')
    expect(reqSection).toHaveTextContent('"number": 42')

    const resSection = screen.getByTestId('webhook-log-response')
    expect(resSection).toHaveTextContent('HTTP 202')
    expect(resSection).toHaveTextContent('x-handler')
    expect(resSection).toHaveTextContent('"routed": 1')
    expect(screen.getByRole('button', { name: 'sess_123' })).toBeInTheDocument()
    expect(screen.getByText('verified signature')).toBeInTheDocument()
  })

  it('loads older delivery pages via infinite scroll', async () => {
    const firstItem = {
      deliveryId: 'dlv_page_1',
      webhookId: 'wh-1',
      hookId: 'whk_abc123',
      method: 'POST',
      status: 'ok' as const,
      httpStatus: 200,
      durationMs: 10,
      receivedAt: '2026-12-19T02:00:00.000Z',
    }
    const secondItem = {
      deliveryId: 'dlv_page_2',
      webhookId: 'wh-1',
      hookId: 'whk_abc123',
      method: 'POST',
      status: 'error' as const,
      httpStatus: 500,
      durationMs: 22,
      receivedAt: '2026-12-19T01:00:00.000Z',
    }
    const listWebhookDeliveries = vi.fn(async (_id: string, opts?: { cursor?: string }) => (
      opts?.cursor
        ? { items: [secondItem], nextCursor: null, hasMore: false }
        : { items: [firstItem], nextCursor: '2026-12-19T02:00:00.000Z|dlv_page_1', hasMore: true }
    ))
    ;(window as unknown as { app: Record<string, unknown> }).app.listWebhookDeliveries = listWebhookDeliveries
    getWebhook.mockResolvedValue({ ...mockDetail, recentDeliveries: [firstItem] })

    render(<WebhooksDockPanel initialWebhookId="wh-1" />)
    await screen.findByTestId('webhooks-detail-pane')
    const logsTab = screen.getByRole('tab', { name: 'Logs' })
    fireEvent.mouseDown(logsTab)
    fireEvent.click(logsTab)

    expect(await screen.findByRole('button', { name: /ok.*200.*10ms/i })).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: /error.*500.*22ms/i })).toBeInTheDocument()
    expect(listWebhookDeliveries).toHaveBeenCalledWith('wh-1', { limit: 30 })
    expect(listWebhookDeliveries).toHaveBeenCalledWith('wh-1', { limit: 30, cursor: '2026-12-19T02:00:00.000Z|dlv_page_1' })
  })

  it('routes list, detail, and secret status to the active remote environment without local open-folder', async () => {
    const prevFolder = useAppStore.getState().currentFolder
    const prevEnv = (window as unknown as { environment?: unknown }).environment
    const callWebhook = vi.fn(async (_conn: string, method: string) => {
      if (method === 'webhook.list') return { webhooks: [mockWebhook], relayConnected: true }
      if (method === 'webhook.get') {
        return {
          ...mockDetail,
          secrets: {},
          secretStatus: { GITHUB_SECRET: 'configured' as const },
        }
      }
      if (method === 'webhook.listDeliveries') return { items: [], nextCursor: null, hasMore: false }
      return {}
    })
    const callAutomation = vi.fn(async () => ({ automations: [mockAutomation] }))
    const listProjects = vi.fn(async () => [{ projectId: 'proj-1', path: '/srv/repo', name: 'repo' }])
    ;(window as unknown as { environment: Record<string, unknown> }).environment = {
      callWebhook,
      callAutomation,
      listProjects,
    }
    useAppStore.setState({ currentFolder: remoteProjectKey('conn-1', '/srv/repo') })
    try {
      const view = render(<WebhooksDockPanel initialWebhookId="wh-1" />)
      await screen.findByTestId('webhooks-detail-pane')
      expect(callWebhook).toHaveBeenCalledWith('conn-1', 'webhook.list', {})
      expect(callWebhook).toHaveBeenCalledWith('conn-1', 'webhook.get', { webhookId: 'wh-1' })
      expect(callAutomation).toHaveBeenCalledWith('conn-1', 'automation.list', { projectId: 'proj-1' })
      expect(screen.queryByRole('button', { name: 'Open folder' })).not.toBeInTheDocument()
      expect(listWebhooks).not.toHaveBeenCalled()
      view.unmount()
    } finally {
      useAppStore.setState({ currentFolder: prevFolder })
      ;(window as unknown as { environment?: unknown }).environment = prevEnv
    }
  })

  it('adds a cross-device automation target with its environmentId and shows the device badge', async () => {
    const prevEnvs = useMultiHostSidebarStore.getState().environments
    const prevEnv = (window as unknown as { environment?: unknown }).environment
    const remoteAuto: Automation = {
      ...mockAutomation,
      id: 'auto-gpu',
      name: 'GPU Triage',
      projectPath: 'remote:conn-gpu:/srv/gpu-repo',
    }
    const callAutomation = vi.fn(async () => ({ automations: [remoteAuto] }))
    const listProjects = vi.fn(async () => [{ projectId: 'proj-gpu', path: '/srv/gpu-repo', name: 'gpu-repo' }])
    ;(window as unknown as { environment: Record<string, unknown> }).environment = {
      callAutomation,
      listProjects,
    }
    useMultiHostSidebarStore.setState({
      environments: [
        {
          environmentId: 'env-local',
          connectionId: 'local',
          label: 'My Mac',
          kind: 'local',
          connection: 'connected',
          projectsStatus: 'ready',
          projectsError: null,
          checkouts: [],
        },
        {
          environmentId: 'env-gpu',
          connectionId: 'conn-gpu',
          label: 'GPU Server',
          kind: 'cli-node',
          connection: 'connected',
          projectsStatus: 'ready',
          projectsError: null,
          checkouts: [],
        },
      ],
    })
    try {
      const view = render(<WebhooksDockPanel initialWebhookId="wh-1" />)
      await screen.findByTestId('webhooks-detail-pane')

      fireEvent.click(screen.getByRole('button', { name: 'Add automation' }))
      const remoteOption = await screen.findByRole('button', { name: /GPU Triage/ })
      expect(remoteOption).toHaveTextContent('GPU Server')
      fireEvent.click(remoteOption)

      fireEvent.click(screen.getByRole('button', { name: 'Save' }))
      await waitFor(() => {
        expect(updateWebhook).toHaveBeenCalledWith(
          'wh-1',
          expect.objectContaining({
            targets: expect.arrayContaining([
              expect.objectContaining({
                automationId: 'auto-gpu',
                environmentId: 'env-gpu',
                concurrency: 'skip',
              }),
            ]),
          }),
        )
      })
      view.unmount()
    } finally {
      useMultiHostSidebarStore.setState({ environments: prevEnvs })
      ;(window as unknown as { environment?: unknown }).environment = prevEnv
    }
  })
})

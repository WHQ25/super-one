import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  deleteWebhookSessionBindingsForSession,
  deleteWebhookSessionBindingsForSessions,
  getWebhook,
  getWebhookSecrets,
} from '../db/db-webhooks'
import { notifySessionsDeleted, notifySessionSettled } from '../session/session-list-watch'
import { DesktopWebhookService } from './webhook-service'

vi.mock('../logger', () => ({
  default: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

vi.mock('../db/db-automations', () => ({
  getAutomation: vi.fn(),
}))

vi.mock('../db/db-webhooks', () => ({
  bindWebhookSession: vi.fn(),
  deleteWebhookSessionBindingsForSession: vi.fn(() => 0),
  deleteWebhookSessionBindingsForSessions: vi.fn(() => 0),
  findWebhookByHookId: vi.fn(),
  getWebhook: vi.fn(),
  getWebhookSecrets: vi.fn(),
  getWebhookSessionBinding: vi.fn(),
  isWebhookSessionActive: vi.fn(() => true),
  listEnabledWebhookHookIds: vi.fn(() => []),
  listWebhookDeliveries: vi.fn(() => []),
  listWebhookSecretNames: vi.fn(() => []),
  listWebhookSessionBindings: vi.fn(() => []),
  listWebhooks: vi.fn(() => []),
  unbindWebhookSession: vi.fn(() => false),
}))

const originalFetch = globalThis.fetch
const services: DesktopWebhookService[] = []

function makeService(ctx: { relayUrl: string; channelKeyHex: string; connected: boolean } | null) {
  const service = new DesktopWebhookService({
    getRelayContext: () => ctx,
    triggerAutomation: vi.fn(async () => ({ status: 'started' as const })),
  })
  services.push(service)
  return service
}

afterEach(() => {
  while (services.length > 0) services.pop()?.dispose()
  globalThis.fetch = originalFetch
  vi.restoreAllMocks()
})

describe('WebhookService.resolveWebhookUrl', () => {
  it('returns remote_unconfigured when relay context is absent', async () => {
    const service = makeService(null)
    await expect(service.resolveWebhookUrl('whk_test_1')).resolves.toEqual({
      webhookUrl: null,
      webhookUrlStatus: 'remote_unconfigured',
    })
  })

  it('returns relay_unconfigured on HTTP 503', async () => {
    globalThis.fetch = vi.fn(async () => new Response('Webhook routing secret not configured', { status: 503 })) as typeof fetch
    const service = makeService({ relayUrl: 'wss://relay.example.com', channelKeyHex: '00'.repeat(32), connected: true })
    await expect(service.resolveWebhookUrl('whk_test_1')).resolves.toEqual({
      webhookUrl: null,
      webhookUrlStatus: 'relay_unconfigured',
      webhookUrlError: 'Webhook routing secret not configured',
    })
  })

  it('returns relay_unsupported on HTTP 404', async () => {
    globalThis.fetch = vi.fn(async () => new Response('Not found', { status: 404 })) as typeof fetch
    const service = makeService({ relayUrl: 'wss://relay.example.com', channelKeyHex: '00'.repeat(32), connected: true })
    await expect(service.resolveWebhookUrl('whk_test_1')).resolves.toEqual({
      webhookUrl: null,
      webhookUrlStatus: 'relay_unsupported',
      webhookUrlError: 'Not found',
    })
  })

  it('returns relay_offline when disconnected and fetch throws', async () => {
    globalThis.fetch = vi.fn(async () => {
      throw new Error('connect ECONNREFUSED')
    }) as typeof fetch
    const service = makeService({ relayUrl: 'ws://127.0.0.1:8787', channelKeyHex: '00'.repeat(32), connected: false })
    await expect(service.resolveWebhookUrl('whk_test_1')).resolves.toEqual({
      webhookUrl: null,
      webhookUrlStatus: 'relay_offline',
      webhookUrlError: 'connect ECONNREFUSED',
    })
  })

  it('caches and returns ready url when relay mints a token', async () => {
    const fetchMock = vi.fn(async () => Response.json({ ok: true, tokens: { whk_test_1: 'whk_sealed_1' } }))
    globalThis.fetch = fetchMock as typeof fetch
    const service = makeService({ relayUrl: 'wss://relay.example.com', channelKeyHex: '00'.repeat(32), connected: true })
    await expect(service.resolveWebhookUrl('whk_test_1')).resolves.toEqual({
      webhookUrl: 'https://relay.example.com/hooks/whk_sealed_1',
      webhookUrlStatus: 'ready',
    })
    await expect(service.resolveWebhookUrl('whk_test_1')).resolves.toEqual({
      webhookUrl: 'https://relay.example.com/hooks/whk_sealed_1',
      webhookUrlStatus: 'ready',
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('WebhookService dry runs', () => {
  it('only supplies stored secrets to the deployed verifier and handler together', async () => {
    const script = 'export default () => ({status:200})'
    const verifierScript = 'export default (req, ctx) => ctx.hasSecret("TOKEN")'
    vi.mocked(getWebhook).mockReturnValue({
      id: 'wh', hookId: 'hook', name: 'test', enabled: true, methods: ['POST'],
      script, verifier: { preset: 'custom' }, verifierScript,
      secretNames: ['TOKEN'], targets: [], timeoutMs: 1000, cooldownSeconds: 0, createdAt: '', updatedAt: '',
    })
    vi.mocked(getWebhookSecrets).mockReturnValue({ TOKEN: 'fixture' })
    const service = makeService(null)
    const input = { webhookId: 'wh', script, verifierScript }
    expect((await service.testWebhook(input)).ok).toBe(true)
    const draft = { ...input, verifierScript: verifierScript + ';' }
    expect((await service.testWebhook(draft)).ok).toBe(false)
    expect((await service.testWebhook({ ...input, script: script + ';' })).ok).toBe(false)
    expect((await service.testWebhook({ ...draft, testSecrets: { TOKEN: 'test' } })).ok).toBe(true)
    expect(getWebhookSecrets).toHaveBeenCalledTimes(1)
    service.dispose()
  })
})

describe('WebhookService session binding lifecycle', () => {
  it('deletes session bindings when sessions are deleted or settled and unsubscribes on dispose', () => {
    vi.mocked(deleteWebhookSessionBindingsForSession).mockClear()
    vi.mocked(deleteWebhookSessionBindingsForSessions).mockClear()
    const service = makeService(null)

    notifySessionsDeleted(['s_deleted'])
    notifySessionSettled('s_settled')
    expect(deleteWebhookSessionBindingsForSessions).toHaveBeenCalledTimes(1)
    expect(deleteWebhookSessionBindingsForSessions).toHaveBeenCalledWith(['s_deleted'])
    expect(deleteWebhookSessionBindingsForSession).toHaveBeenCalledTimes(1)
    expect(deleteWebhookSessionBindingsForSession).toHaveBeenCalledWith('s_settled')

    service.dispose()
    notifySessionsDeleted(['s_after'])
    notifySessionSettled('s_after')
    expect(deleteWebhookSessionBindingsForSessions).toHaveBeenCalledTimes(1)
    expect(deleteWebhookSessionBindingsForSession).toHaveBeenCalledTimes(1)
  })
})

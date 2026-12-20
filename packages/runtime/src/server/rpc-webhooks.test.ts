import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { authorizeMeshCall, OPERATION_SCOPES } from '@superone/shared/environment'
import { NodeWebhookService } from '../webhooks/node-service'
import { WebhookSecretStore } from '../webhooks/secret-store'
import { createWebhookStore } from '../webhooks/store'
import type { AuthenticatedClient } from './auth-service'
import { dispatchWebhookRpc } from './rpc-webhooks'

function makeClient(scopes: string[]): AuthenticatedClient {
  return {
    clientSessionId: 'c_1',
    deviceId: 'd_1',
    label: 'test',
    scopes,
  } as unknown as AuthenticatedClient
}

describe('webhook.* RPC handlers', () => {
  let db: Database.Database
  let dir: string

  beforeEach(() => {
    db = new Database(':memory:')
    dir = mkdtempSync(join(tmpdir(), 'rpc-webhooks-'))
  })

  afterEach(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('enforces scopes, manages CRUD/secrets without leaking plaintext on get, and exposes bindings', async () => {
    const secrets = new WebhookSecretStore(() => join(dir, 'secrets.json'), {
      isAvailable: () => true,
      encrypt: (v) => `enc:v1:${Buffer.from(v, 'utf8').toString('base64')}`,
      decrypt: (v) => Buffer.from(v.slice('enc:v1:'.length), 'base64').toString('utf8'),
    })
    const webhooks = createWebhookStore(db, {
      resolveProjectPath: () => dir,
      webhooksDir: join(dir, 'webhooks'),
      onDeleteSecret: (id, name) => secrets.delete(id, name),
      onDeleteAllSecrets: (id) => secrets.deleteAllForWebhook(id),
    })
    const webhookService = new NodeWebhookService({
      store: webhooks,
      secrets,
      automations: { get: () => undefined },
      triggerAutomation: async () => ({ status: 'started' }),
      sessionSender: { send: async () => ({ status: 'started' }), dispose: () => {} },
      isSessionActive: () => true,
      log: { info: () => {}, warn: () => {} },
    })

    const readClient = makeClient([...OPERATION_SCOPES.readSession])
    const opClient = makeClient([...OPERATION_SCOPES.readSession, ...OPERATION_SCOPES.operateSession])
    const ctx = (client: AuthenticatedClient) => ({ client, webhooks, webhookSecrets: secrets, webhookService })

    const denied = await dispatchWebhookRpc('webhook.create', { scaffoldName: 'Test' }, ctx(readClient))
    expect(denied && 'error' in denied && denied.error?.code).toBe('forbidden')

    const outside = await dispatchWebhookRpc('webhook.create', { directory: '/tmp/outside-webhook', script: 'export default () => 200' }, ctx(opClient))
    expect(outside && 'error' in outside && outside.error?.code).toBe('invalid_argument')

    const created = await dispatchWebhookRpc('webhook.create', { scaffoldName: 'GitHub Hook' }, ctx(opClient))
    expect(created && 'result' in created).toBe(true)
    const id = (created as { result: { webhook: { id: string } } }).result.webhook.id

    const setRes = await dispatchWebhookRpc('webhook.setSecret', { id, name: 'GITHUB_SECRET', value: 'super-secret' }, ctx(opClient))
    expect(setRes && 'result' in setRes).toBe(true)
    expect((setRes as { result: Record<string, unknown> }).result).not.toHaveProperty('value')

    const detail = await dispatchWebhookRpc('webhook.get', { id }, ctx(readClient))
    expect(detail && 'result' in detail).toBe(true)
    const d = (detail as { result: Record<string, unknown> }).result
    expect(d.secretStatus).toEqual({ GITHUB_SECRET: 'configured' })
    expect(d).not.toHaveProperty('secrets')

    webhooks.bindSession(id, 'org/repo#42', 's_42')
    const bindings = await dispatchWebhookRpc('webhook.listBindings', { id, prefix: 'org/repo#' }, ctx(readClient))
    expect((bindings as { result: { bindings: Array<{ key: string }> } }).result.bindings.map((b) => b.key)).toEqual(['org/repo#42'])

    const unbound = await dispatchWebhookRpc('webhook.unbindSession', { id, key: 'org/repo#42' }, ctx(opClient))
    expect((unbound as { result: { removed: boolean } }).result.removed).toBe(true)

    const del = await dispatchWebhookRpc('webhook.delete', { id }, ctx(opClient))
    expect(del && 'result' in del).toBe(true)

    webhookService.dispose()
  })

  it('blocks narrowed agent mesh grants from cross-harness webhook dispatch and management', () => {
    const codexOnly = [{ capability: 'agent', scope: { harness: ['codex'] } }]
    const lookup = (sid: string) => (sid === 's_codex' ? 'codex' : 'claude')

    expect(authorizeMeshCall({ method: 'webhook.sendToSession', payload: { sessionId: 's_claude' }, grants: codexOnly, lookupHarness: lookup }).ok).toBe(false)
    expect(authorizeMeshCall({ method: 'webhook.sendToSession', payload: { sessionId: 's_codex' }, grants: codexOnly, lookupHarness: lookup }).ok).toBe(true)
    expect(authorizeMeshCall({ method: 'webhook.isSessionActive', payload: { sessionId: 's_claude' }, grants: codexOnly, lookupHarness: lookup }).ok).toBe(false)
    expect(authorizeMeshCall({ method: 'webhook.create', payload: {}, grants: codexOnly }).ok).toBe(false)
    expect(authorizeMeshCall({ method: 'webhook.test', payload: {}, grants: codexOnly }).ok).toBe(false)
    expect(authorizeMeshCall({ method: 'automation.triggerFromWebhook', payload: {}, grants: codexOnly }).ok).toBe(false)
  })
})

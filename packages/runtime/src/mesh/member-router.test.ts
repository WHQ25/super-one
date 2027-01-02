import { describe, expect, it, vi } from 'vitest'
import { ALL_AUTH_SCOPES, DATABASE_SCHEMA_GENERATION, PROTOCOL_GENERATION } from '@superone/shared/environment'
import type { AuthenticatedClient } from '../server/auth-service'
import { createConnectionRpc } from '../server/connection-rpc'
import type { RpcContext } from '../server/rpc-context'
import { ConnectionDelivery, deliveryPolicy } from '../stream'
import { createMemberRpcRouter, type MemberLink } from './member-router'

const client: AuthenticatedClient = { clientSessionId: 'paired-1', scopes: [...ALL_AUTH_SCOPES], devicePublicKeyFingerprint: 'device', devicePublicKeyPem: 'pem' }

describe('member router on a host with no link', () => {
  it('answers every envelope for another environment as not this host, before any other check', async () => {
    const resolve = vi.fn((): MemberLink => { throw new Error('no link') })
    const route = createMemberRpcRouter(resolve, { knows: () => false }).open(client)
    const ctx = {} as RpcContext
    // A read, a mutation with no idempotency key, a method the router keeps on the entry, and a fenced call.
    for (const [method, payload] of [
      ['session.list', {}],
      ['session.create', { harnessId: 'codex' }],
      ['client.markSeen', { sessionId: 's' }],
      ['session.send', { sessionId: 's', text: 'hi' }],
      ['topic.unsubscribe', { subscriptionId: 'sub' }],
    ] as const) {
      expect(await route.dispatch('env-other', method, payload, ctx)).toEqual({
        error: { code: 'environment_mismatch', message: 'environmentId does not match this node' },
      })
    }
    expect(resolve).not.toHaveBeenCalled()
  })

  it('keeps the connection answering environment_mismatch as it did with no router', async () => {
    const replies: Array<{ type?: string; requestId?: string; error?: { code?: string } }> = []
    const router = createMemberRpcRouter(() => { throw new Error('no link') }, { knows: () => false })
    const route = router.open(client)
    const rpc = createConnectionRpc<RpcContext>({
      identity: { environmentId: 'env-node', aliases: [] },
      client,
      wire: {
        reply: (message) => { replies.push(message as never) },
        push() {},
        startFraming() {},
        tunnel() {},
        read: () => undefined,
        flow: { congested: () => false, onDrain: () => () => {}, budgetBytes: 1024 },
        close() {},
      },
      route: 'lan',
      surface: 'desktop',
      context: {} as never,
      dispatch: async () => ({ result: { local: true } }),
      routeRpc: route.dispatch,
      isRevoked: () => false,
      close() {},
    })
    await rpc(() => ({ type: 'handshake', requestId: 'h', payload: { protocol: { ...PROTOCOL_GENERATION }, databaseSchema: { ...DATABASE_SCHEMA_GENERATION } } }))
    await rpc(() => ({ type: 'rpc', requestId: 'r1', protocolVersion: PROTOCOL_GENERATION.current, environmentId: 'env-other', method: 'session.list', payload: {} }))
    await rpc(() => ({ type: 'rpc', requestId: 'r2', protocolVersion: PROTOCOL_GENERATION.current, environmentId: 'env-node', method: 'session.list', payload: {} }))
    expect(replies.find((reply) => reply.requestId === 'r1')).toMatchObject({ type: 'rpc_error', error: { code: 'environment_mismatch' } })
    expect(replies.find((reply) => reply.requestId === 'r2')).toMatchObject({ type: 'rpc_result' })
    rpc.dispose()
    router.close()
  })
})

describe('member router relaying transcript windows', () => {
  it('keeps one window at the source per session a desktop shows, and one for a phone', async () => {
    const holders: Record<string, string[]> = {}
    const rpc = vi.fn(async (_method: string, p: { sessionId: string; holder: string }) => {
      (holders[p.sessionId] ??= []).push(p.holder)
      return { sessionId: p.sessionId, schema: 1, messages: [], older: null, newer: null, total: 0, cursor: { sequence: '1', version: 1, epoch: 'e' } }
    })
    const link = { environmentId: 'env-node', client: { rpc, subscribeDetail: vi.fn(), unsubscribeDetail: vi.fn() }, follow: vi.fn() } as unknown as MemberLink
    const open = () => createMemberRpcRouter(() => link, { pairedClients: true }).open(client)
    const ctx = { streams: { delivery: new ConnectionDelivery(deliveryPolicy('lan', 'desktop')) } } as unknown as RpcContext
    const desktop = open()
    for (const sessionId of ['a', 'b', 'a']) {
      expect((await desktop.dispatch('env-node', 'session.transcriptWindow', { sessionId, holder: `desktop:${sessionId}` }, ctx)).error).toBeUndefined()
    }
    expect(holders.a![0]).toBe(holders.a![1])
    expect(holders.a![0]).not.toBe(holders.b![0])
    // Never the holder the host in between uses for its own window on the same connection.
    expect(holders.a![0]).not.toBe('desktop:a')
    const phone = open()
    await phone.dispatch('env-node', 'session.transcriptWindow', { sessionId: 'c' }, ctx)
    expect(holders.c).toEqual(['paired-1'])
  })
})

describe('member router creating a session from a draft this host keeps', () => {
  const link = (rpc: MemberLink['client']['rpc']): MemberLink => ({
    environmentId: 'env-node',
    client: { rpc, subscribeDetail: vi.fn(), unsubscribeDetail: vi.fn() },
    follow: vi.fn(),
  } as unknown as MemberLink)
  const create = { projectId: 'p', sessionId: 's', harnessId: 'codex', draftId: 'draft-1', draftLeaseId: 'lease-1' }
  const ctx = { idempotencyKey: 'k' } as RpcContext

  it('checks the lease here and sends the create on without the draft fields', async () => {
    const rpc = vi.fn(async () => ({ sessionId: 's' }))
    const assertControl = vi.fn()
    const route = createMemberRpcRouter(() => link(rpc as never), { pairedClients: true, drafts: { assertControl } }).open(client)

    expect(await route.dispatch('env-node', 'session.create', create, ctx)).toEqual({ result: { sessionId: 's' } })
    expect(assertControl).toHaveBeenCalledWith('draft-1', 'paired-1', 'lease-1')
    expect(rpc).toHaveBeenCalledWith('session.create', { projectId: 'p', sessionId: 's', harnessId: 'codex' }, 'env-node', expect.any(String), undefined, undefined)
  })

  it('refuses the create when this host no longer holds the lease for the caller', async () => {
    const rpc = vi.fn()
    const assertControl = vi.fn(() => { throw Object.assign(new Error('Draft control was released. Open the draft again.'), { code: 'failed_precondition' }) })
    const route = createMemberRpcRouter(() => link(rpc as never), { pairedClients: true, drafts: { assertControl } }).open(client)

    expect(await route.dispatch('env-node', 'session.create', create, ctx)).toEqual({
      error: { code: 'failed_precondition', message: 'Draft control was released. Open the draft again.' },
    })
    expect(rpc).not.toHaveBeenCalled()
  })

  it('sends a create with no draft on unchanged', async () => {
    const rpc = vi.fn(async () => ({ sessionId: 's' }))
    const route = createMemberRpcRouter(() => link(rpc as never), { pairedClients: true }).open(client)
    const plain = { projectId: 'p', sessionId: 's', harnessId: 'codex' }

    expect(await route.dispatch('env-node', 'session.create', plain, ctx)).toEqual({ result: { sessionId: 's' } })
    expect(rpc).toHaveBeenCalledWith('session.create', plain, 'env-node', expect.any(String), undefined, undefined)
  })
})

describe('member router and the control lease of a session write', () => {
  const ctx = { idempotencyKey: 'k' } as RpcContext
  const open = () => {
    const rpc = vi.fn(async () => ({ ok: true }))
    const link = { environmentId: 'env-node', client: { rpc, subscribeDetail: vi.fn(), unsubscribeDetail: vi.fn() }, follow: vi.fn() } as unknown as MemberLink
    return { rpc, route: createMemberRpcRouter(() => link, { pairedClients: true }).open(client) }
  }

  it.each([
    ['session.setUiFlags', { sessionId: 's', isSettled: true }],
    ['session.rename', { sessionId: 's', title: 'New', source: 'user' }],
    ['session.setTags', { sessionId: 's', set: ['review'] }],
    ['session.cleanup', { action: 'settle', sessionIds: ['s'], sourceSessionId: 'source' }],
    ['session.appendBotNotice', { sessionId: 's', notes: [] }],
    ['session.requestConfigConfirm', { sessionId: 's', message: 'Apply?' }],
    ['session.requestAgentsConfirm', { sessionId: 's' }],
  ])('sends %s on without one, as the session host takes it', async (method, payload) => {
    const { rpc, route } = open()
    expect(await route.dispatch('env-node', method, payload, ctx)).toEqual({ result: { ok: true } })
    expect(rpc).toHaveBeenCalledWith(method, payload, 'env-node', expect.any(String), undefined, undefined)
  })

  it.each(['session.send', 'session.close', 'session.remove', 'session.patchSettings', 'session.interrupt'])('refuses %s without one', async (method) => {
    const { rpc, route } = open()
    expect((await route.dispatch('env-node', method, { sessionId: 's' }, ctx)).error?.code).toBe('lease_required')
    expect(rpc).not.toHaveBeenCalled()
  })
})

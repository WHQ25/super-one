import { describe, expect, it, vi } from 'vitest'
import { ALL_AUTH_SCOPES, DATABASE_SCHEMA_GENERATION, PROTOCOL_GENERATION } from '@superone/shared/environment'
import type { AuthenticatedClient } from '../server/auth-service'
import { createConnectionRpc } from '../server/connection-rpc'
import type { RpcContext } from '../server/rpc-context'
import { createMemberRpcRouter, type MemberLink } from './member-router'

const client: AuthenticatedClient = { clientSessionId: 'paired-1', scopes: [...ALL_AUTH_SCOPES], devicePublicKeyFingerprint: 'device', devicePublicKeyPem: 'pem' }

describe('member router on a host with no link', () => {
  it('answers every envelope for another environment as not this host, before any other check', async () => {
    const resolve = vi.fn((): MemberLink => { throw new Error('no link') })
    const route = createMemberRpcRouter(resolve, undefined, () => false).open(client)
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
    const router = createMemberRpcRouter(() => { throw new Error('no link') }, undefined, () => false)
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

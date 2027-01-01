import { expect, it, vi } from 'vitest'
import type { MeshMemberConnection } from '@superone/runtime/mesh/member-client'
import type { ClientStreamMessage } from '@superone/shared/environment'
import type { RpcStreamHandlers } from '@superone/shared/environment/rpc-connection'
import { MeshEnvironmentClient } from './mesh-environment-client'
import { RemoteEnvironmentGateway } from './remote-environment-gateway'
import { RemoteSessionFeed } from './remote-session-feed'

const fail = (code: string) => Object.assign(new Error(code), { code, rpcError: true })

/** A forwarding member's link: `rpc` answers each call, `revoke` ends one subscription and keeps the link. */
function forwarded(rpc: (method: string, subscriptionId: string) => unknown) {
  const open = new Map<string, RpcStreamHandlers>()
  const pushes = new Set<(event: ClientStreamMessage['event']) => void>()
  const connection = {
    memberKey: 'mac', environmentId: 'env-mac', relayLegs: 0, closed: false,
    rpc: async (method: string, payload: { subscriptionId?: string } = {}) => rpc(method, payload.subscriptionId ?? ''),
    streams: {
      openStream: (id: string, handlers: RpcStreamHandlers) => { open.set(id, handlers) },
      closeStream: (id: string) => open.delete(id),
      hasStream: (id: string) => open.has(id),
    },
    onPush: (listener: (event: ClientStreamMessage['event']) => void) => { pushes.add(listener); return () => { pushes.delete(listener) } },
  } as unknown as MeshMemberConnection
  const gateway = new RemoteEnvironmentGateway(new MeshEnvironmentClient(connection, { memberKey: 'node', environmentId: 'env-node' }))
  const feed = new RemoteSessionFeed({
    head: async () => '0',
    subscribe: (afterSequence, signal, handlers) => gateway.subscribeEvents({
      environmentId: 'env-node', afterSequence, signal, topics: handlers.interest.current(), ...handlers,
    }),
  }, 'env-node')
  return { feed, pushes, revoke: (subscriptionId: string) => { for (const push of [...pushes]) push({ type: 'grant_revoked', reason: 'grant revoked', subscriptionId }) } }
}

it('subscribes again when the forwarding member ends the subscription, also while a topic update is in flight', async () => {
  const subscribed: string[] = []
  const link = forwarded((method, id) => {
    if (method === 'topic.subscribe') subscribed.push(id)
    if (method === 'topic.update' && id === subscribed[0]) {
      link.revoke(id)
      throw fail('not_found')
    }
    return {}
  })
  const notice = vi.fn()
  await link.feed.observe({ notice })
  await vi.waitFor(() => expect(subscribed).toHaveLength(2))
  expect(link.feed.hasFailed()).toBe(false)
  // Only the open subscription still listens.
  expect(link.pushes.size).toBe(1)
  link.feed.close()
})

it('keeps trying while the forwarding member has no link to the node, and stops once the grant is gone', async () => {
  const answers = ['unavailable', null, 'forbidden']
  const ids: string[] = []
  const link = forwarded((method, id) => {
    if (method !== 'topic.subscribe') return {}
    ids.push(id)
    const code = answers.shift()
    if (code) throw fail(code)
    return {}
  })
  await link.feed.observe({})
  await vi.waitFor(() => expect(ids).toHaveLength(2), { timeout: 3000 })
  expect(link.feed.hasFailed()).toBe(false)
  link.revoke(ids[1]!)
  await vi.waitFor(() => expect(link.feed.hasFailed()).toBe(true))
  expect(ids).toHaveLength(3)
})

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { ExecutionEnvironmentDescriptor } from '@superone/shared/environment'
import { startNodeRuntime, type NodeRuntime } from '../runtime'
import { connectAuthedRpc } from '../test/ws-rpc'

const homes: string[] = []
let node: NodeRuntime | undefined

afterEach(async () => {
  await node?.stop()
  node = undefined
  for (const path of homes.splice(0)) rmSync(path, { recursive: true, force: true })
})

it('lists a session\'s unread mail without reading it for the agent, and announces each change', async () => {
  const home = mkdtempSync(join(tmpdir(), 'mailbox-node-'))
  homes.push(home)
  node = await startNodeRuntime({
    nodeHome: home, bindHost: '127.0.0.1', bindPort: 0, simulatedHarness: true,
    turnRunner: async () => ({ finalText: 'ok' }),
  })
  const client = await connectAuthedRpc(node)
  const descriptor = await client.rpc('environment.descriptor') as ExecutionEnvironmentDescriptor
  expect(descriptor.capabilities.methods).toContain('session.collaborationMailbox.list')

  const { projectId } = await client.rpc('project.open', { path: home }) as { projectId: string }
  const create = (title: string) => client.rpc('session.create', { projectId, harnessId: 'codex', title }) as Promise<{ sessionId: string }>
  const { sessionId: initiator } = await create('Initiator')
  const { sessionId: peer } = await create('Peer')
  const frames: Array<{ events?: Array<{ type: string; sessionId?: string }> }> = []
  client.onMessage(frame => { if (frame.type === 'topic') frames.push(frame.frame as never) })
  await client.rpc('topic.subscribe', { subscriptionId: 'list', topics: [{ kind: 'sessionList', environmentId: client.environmentId }],
    afterSequence: '0', versions: {} })
  const changed = () => frames.flatMap(frame => frame.events ?? [])
    .filter(event => event.type === 'collaboration_mailbox_changed').map(event => event.sessionId)

  const request = await node.collaboration.request({
    parentSessionId: initiator,
    launches: [{ mode: 'link', sessionId: peer, summary: 'Review' }],
  })
  if (request.status !== 'approved') throw new Error('expected approved')
  await node.collaboration.start({ callerSessionId: initiator, launchId: request.launches[0].launchId, task: 'Please review the API.' })
  await expect.poll(changed).toContain(peer)

  const list = () => client.rpc('session.collaborationMailbox.list', { sessionId: peer })
  const unread = [expect.objectContaining({ fromSessionId: initiator, fromTitle: 'Initiator', content: 'Please review the API.' })]
  expect(await list()).toEqual(unread)
  expect(await list()).toEqual(unread)

  frames.length = 0
  expect(node.collaboration.retrieve({ sessionId: peer }).messages.map(message => message.content)).toEqual(['Please review the API.'])
  expect(await list()).toEqual([])
  await expect.poll(changed).toContain(peer)
  client.close()
})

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

it('says it takes a bot\'s pause, and stops the bot\'s running work session when a paired client sends one', async () => {
  const home = mkdtempSync(join(tmpdir(), 'bot-pause-node-'))
  homes.push(home)
  node = await startNodeRuntime({
    nodeHome: home, bindHost: '127.0.0.1', bindPort: 0, simulatedHarness: true,
    // A run that ends only when it is stopped.
    turnRunner: async ({ signal }) => {
      await new Promise<void>((resolve) => signal?.addEventListener('abort', () => resolve(), { once: true }))
      throw new Error('aborted')
    },
  })
  const client = await connectAuthedRpc(node)
  const descriptor = await client.rpc('environment.descriptor') as ExecutionEnvironmentDescriptor
  // What the desktop reads before it sends a pause, or offers a seat its room tools.
  expect(descriptor.capabilities.botPause).toBe(true)
  expect(descriptor.capabilities.botRoomTools).toBe(true)

  const { projectId } = await client.rpc('project.open', { path: home }) as { projectId: string }
  const work = node.sessions.create({ projectId, harnessId: 'codex', botOwner: { botId: 'bot-1', role: 'work' } })
  void node.sessions.sendWithoutLease({ sessionId: work.sessionId, text: 'Build it', source: 'task-notification' }).catch(() => {})
  for (let i = 0; i < 200 && node.sessions.get(work.sessionId)?.status !== 'streaming'; i++) await new Promise((resolve) => setTimeout(resolve, 10))
  expect(node.sessions.get(work.sessionId)?.status).toBe('streaming')

  await expect(client.rpc('bot.setPaused', { botId: 'bot-1' })).rejects.toThrow()
  expect(node.sessions.get(work.sessionId)?.status).toBe('streaming')
  expect(await client.rpc('bot.setPaused', { botId: 'bot-1', paused: true })).toEqual({ stoppedWorkSessions: 1 })
  expect(node.sessions.get(work.sessionId)?.status).toBe('interrupted')
  // The state was already that: nothing more is done.
  expect(await client.rpc('bot.setPaused', { botId: 'bot-1', paused: true })).toEqual({ stoppedWorkSessions: 0 })
  expect(await client.rpc('bot.setPaused', { botId: 'bot-1', paused: false })).toEqual({ stoppedWorkSessions: 0 })
  client.close()
})

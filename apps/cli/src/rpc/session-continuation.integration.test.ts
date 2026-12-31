/**
 * session.create `continuesFrom` — a new session continuing an old one
 * (docs/features/session-continuation.md).
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { startNodeRuntime, type NodeRuntime } from '../runtime'
import { connectAuthedRpc } from '../test/ws-rpc'

const dirs: string[] = []
const runtimes: NodeRuntime[] = []

afterEach(async () => {
  while (runtimes.length) await runtimes.pop()?.stop().catch(() => {})
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

async function boot(nodeHome?: string, projectDir?: string) {
  const home = nodeHome ?? mkdtempSync(join(tmpdir(), 'continue-node-'))
  const proj = projectDir ?? mkdtempSync(join(tmpdir(), 'continue-project-'))
  if (!nodeHome) dirs.push(home)
  if (!projectDir) dirs.push(proj)
  const rt = await startNodeRuntime({ nodeHome: home, bindHost: '127.0.0.1', bindPort: 0, simulatedHarness: true })
  runtimes.push(rt)
  const client = await connectAuthedRpc(rt)
  const { projectId } = await client.rpc('project.open', { path: proj, name: 'p' }) as { projectId: string }
  const create = (extra: Record<string, unknown> = {}) =>
    client.rpc('session.create', { projectId, harnessId: 'claude', ...extra }, crypto.randomUUID()) as Promise<{ sessionId: string }>
  return { rt, client, projectId, home, proj, create }
}

describe('session.create continuesFrom', () => {
  it('records the continuation once, exposes continuedFrom/continuedIn, survives restart, and settles predecessor on first reply', async () => {
    const { rt, client, projectId, home, proj, create } = await boot()
    const old = await create()

    const next = await create({ continuesFrom: old.sessionId })

    expect(rt.collaboration.successorOf(old.sessionId)).toBe(next.sessionId)
    await expect(create({ continuesFrom: old.sessionId })).rejects.toMatchObject({ code: 'failed_precondition' })
    await expect(create({ continuesFrom: 'missing' })).rejects.toMatchObject({ code: 'not_found' })

    const listBefore = await client.rpc('session.list', { projectId, limit: 20, offset: 0 }) as Array<{ sessionId: string; continuedFrom?: string }>
    expect(listBefore.find((row) => row.sessionId === next.sessionId)?.continuedFrom).toBe(old.sessionId)

    const loadedOld = await client.rpc('session.load', { sessionId: old.sessionId }) as { state: { continuedIn?: string } }
    const loadedNext = await client.rpc('session.load', { sessionId: next.sessionId }) as { state: { continuedFrom?: string } }
    expect(loadedOld.state.continuedIn).toBe(next.sessionId)
    expect(loadedNext.state.continuedFrom).toBe(old.sessionId)

    const lease = await client.rpc('session.acquireControl', { sessionId: next.sessionId, ttlMs: 30_000 }) as { leaseId: string; generation: number }
    await client.rpc('session.send', {
      sessionId: next.sessionId,
      text: 'continue',
      leaseId: lease.leaseId,
      generation: lease.generation,
      clientMessageId: crypto.randomUUID(),
    })

    const deadline = Date.now() + 5_000
    while (!rt.sessions.get(old.sessionId)?.isSettled && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    expect(rt.sessions.get(old.sessionId)?.isSettled).toBe(true)

    await rt.stop()
    runtimes.pop()
    const restarted = await boot(home, proj)
    const listAfter = await restarted.client.rpc('session.list', { projectId: restarted.projectId, limit: 20, offset: 0 }) as Array<{ sessionId: string; continuedFrom?: string }>
    expect(listAfter.find((row) => row.sessionId === next.sessionId)?.continuedFrom).toBe(old.sessionId)
    const loadedOldAfter = await restarted.client.rpc('session.load', { sessionId: old.sessionId }) as { state: { continuedIn?: string } }
    const loadedNextAfter = await restarted.client.rpc('session.load', { sessionId: next.sessionId }) as { state: { continuedFrom?: string } }
    expect(loadedOldAfter.state.continuedIn).toBe(next.sessionId)
    expect(loadedNextAfter.state.continuedFrom).toBe(old.sessionId)
  })

  it('leaves a predecessor unsettled when the person takes it back before the successor replies', async () => {
    const { rt, client, create } = await boot()
    const old = await create()
    const next = await create({ continuesFrom: old.sessionId })
    await client.rpc('session.setUiFlags', { sessionId: old.sessionId, isSettled: false })

    const lease = await client.rpc('session.acquireControl', { sessionId: next.sessionId, ttlMs: 30_000 }) as { leaseId: string; generation: number }
    await client.rpc('session.send', {
      sessionId: next.sessionId,
      text: 'continue',
      leaseId: lease.leaseId,
      generation: lease.generation,
      clientMessageId: crypto.randomUUID(),
    })

    const deadline = Date.now() + 5_000
    while (rt.sessions.get(next.sessionId)?.status === 'streaming' && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    expect(rt.sessions.get(old.sessionId)?.isSettled).toBeFalsy()
  })
})

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HOST_ACTION_TOOL_GROUPS } from '@superone/shared/environment'
import { afterEach, describe, expect, it } from 'vitest'
import { startNodeRuntime, type NodeRuntime } from '../runtime'
import { connectAuthedRpc } from '../test/ws-rpc'

const dirs: string[] = []
const runtimes: NodeRuntime[] = []

afterEach(async () => {
  while (runtimes.length) {
    const rt = runtimes.pop()
    if (rt) await rt.stop()
  }
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

async function freePortRuntime(): Promise<NodeRuntime> {
  const nodeHome = mkdtempSync(join(tmpdir(), 'superone-int-'))
  dirs.push(nodeHome)
  const runtime = await startNodeRuntime({
    nodeHome,
    bindHost: '127.0.0.1',
    // Ephemeral port: the OS picks a free one and the handle's `url` carries
    // it back, so parallel test files cannot collide.
    bindPort: 0,
    label: 'test-node', simulatedHarness: true })
  runtimes.push(runtime)
  return runtime
}

describe('node server integration', () => {
  it('serves health, pairs, and runs descriptor + terminal RPC over WebSocket', async () => {
    const runtime = await freePortRuntime()
    const baseUrl = runtime.server.url

    const health = await fetch(`${baseUrl}/health`)
    expect(health.status).toBe(200)
    const healthBody = (await health.json()) as { ok: boolean; environmentId: string }
    expect(healthBody.ok).toBe(true)
    expect(healthBody.environmentId).toBe(runtime.identity.environmentId)

    const client = await connectAuthedRpc(runtime)
    // A plain socket is JSON text: the node compresses it for any client that offers to.
    expect(client.socket.extensions).toContain('permessage-deflate')
    const descriptor = (await client.rpc('environment.descriptor')) as {
      environmentId: string
      capabilities: { methods: string[] }
      nodePublicKeyFingerprint: string
    }
    expect(descriptor.environmentId).toBe(runtime.identity.environmentId)
    expect(descriptor.capabilities.methods).toContain('terminal.create')
    expect(descriptor.capabilities.methods).toContain('session.get')
    expect(descriptor.nodePublicKeyFingerprint).toBe(runtime.identity.publicKeyFingerprint)

    const healthRpc = (await client.rpc('environment.health')) as { ok: boolean }
    expect(healthRpc.ok).toBe(true)

    const created = (await client.rpc('terminal.create', {
      cwd: runtime.config.nodeHome,
      title: 't1',
    })) as { terminalId: string }
    expect(created.terminalId).toBeTruthy()

    const lease = (await client.rpc('terminal.acquireControl', {
      terminalId: created.terminalId,
      ttlMs: 60_000,
    })) as { leaseId: string; generation: string }

    const attached = (await client.rpc('terminal.attach', { terminalId: created.terminalId })) as {
      snapshot: string
      sequence: string
    }
    expect(attached.sequence).toBeDefined()

    await client.rpc('terminal.write', {
      terminalId: created.terminalId,
      data: 'pwd\r',
      leaseId: lease.leaseId,
      generation: lease.generation,
    })
    type TerminalRead = {
      data: string
      sequence: string
      status: 'running' | 'exited'
    }
    let read: TerminalRead | null = null
    for (let attempt = 0; attempt < 240; attempt += 1) {
      read = (await client.rpc('terminal.read', {
        terminalId: created.terminalId,
        afterSequence: attached.sequence,
      })) as TerminalRead
      if (read?.data.includes(runtime.config.nodeHome)) break
      await new Promise((r) => setTimeout(r, 50))
    }
    expect(read?.data).toContain(runtime.config.nodeHome)
    expect(read?.status).toBe('running')

    const attached2 = (await client.rpc('terminal.attach', { terminalId: created.terminalId })) as {
      snapshot: string
    }
    expect(attached2.snapshot).toContain(runtime.config.nodeHome)

    await client.rpc('terminal.kill', {
      terminalId: created.terminalId,
      leaseId: lease.leaseId,
      generation: lease.generation,
    })
    client.close()
  }, 30_000)

  it('ends the leases of a revoked or suspended client so another can take control at once', async () => {
    const runtime = await freePortRuntime()
    const other = await connectAuthedRpc(runtime, 'other')
    const { terminalId } = (await other.rpc('terminal.create', { cwd: runtime.config.nodeHome })) as { terminalId: string }
    const resource = { environmentId: runtime.identity.environmentId, terminalId }

    for (const cut of [
      (id: string) => runtime.auth.revokeClientSession(id),
      (id: string) => runtime.auth.setClientSessionSuspended(id, true),
    ]) {
      const holder = await connectAuthedRpc(runtime, 'holder')
      await holder.rpc('terminal.acquireControl', { terminalId, ttlMs: 60_000 })
      await expect(other.rpc('terminal.acquireControl', { terminalId, ttlMs: 60_000 })).rejects.toBeTruthy()

      expect(cut(holder.clientSessionId)).toBe(true)

      expect(runtime.leases.get(resource)).toBeNull()
      const taken = (await other.rpc('terminal.acquireControl', { terminalId, ttlMs: 60_000 })) as { leaseId: string; generation: string }
      await other.rpc('terminal.releaseControl', { terminalId, ...taken })
      holder.close()
    }
    await other.rpc('terminal.kill', { terminalId, ...(await other.rpc('terminal.acquireControl', { terminalId, ttlMs: 60_000 }) as object) })
    other.close()
  }, 30_000)

  it('queues a desktop tool for a paired controller that is away until it reconnects', async () => {
    const runtime = await freePortRuntime()
    const desk = await connectAuthedRpc(runtime, 'desk')
    const session = runtime.sessions.create({ projectId: 'p1', harnessId: 'codex', controllerClientSessionId: desk.clientSessionId })
    desk.close()
    for (let attempt = 0; attempt < 100 && runtime.server.connectedClients().length > 0; attempt += 1) {
      await new Promise((r) => setTimeout(r, 20))
    }
    expect(runtime.server.connectedClients()).toEqual([])

    let settled: unknown = null
    const request = runtime.sessions.requestHostAction({
      sessionId: session.sessionId,
      toolName: 'browser_snapshot',
      toolGroup: HOST_ACTION_TOOL_GROUPS.browserRead,
      args: {},
      deadlineMs: 60_000,
    }).then((result) => { settled = result }, (err: unknown) => { settled = err })
    await new Promise((r) => setTimeout(r, 50))
    expect(settled).toBeNull()
    const snap = await runtime.sessions.pollHostActions({ controllerClientSessionId: desk.clientSessionId })
    expect((snap.outstanding ?? []).map((row) => [row.sessionId, row.state])).toEqual([[session.sessionId, 'pending']])
    await runtime.stop()
    runtimes.splice(runtimes.indexOf(runtime), 1)
    await request
  }, 30_000)

  it('names the client driving a session to every other reader', async () => {
    const runtime = await freePortRuntime()
    const project = mkdtempSync(join(tmpdir(), 'superone-holder-'))
    dirs.push(project)
    const holder = await connectAuthedRpc(runtime, 'Studio Mac')
    const other = await connectAuthedRpc(runtime, 'other')
    try {
      const { projectId } = await holder.rpc('project.open', { path: project }) as { projectId: string }
      const { sessionId } = await holder.rpc('session.create', { projectId, harnessId: 'claude' }) as { sessionId: string }
      await holder.rpc('session.acquireControl', { sessionId, ttlMs: 60_000 })

      expect(await other.rpc('session.get', { sessionId })).toMatchObject({ controlHolder: { kind: 'controller', label: 'Studio Mac' } })
      expect(await holder.rpc('session.get', { sessionId })).not.toHaveProperty('controlHolder')
    } finally {
      holder.close()
      other.close()
    }
  }, 30_000)

  it('rejects websocket upgrade without a valid ticket', async () => {
    const runtime = await freePortRuntime()
    const wsUrl = runtime.server.url.replace(/^http/, 'ws') + '/ws'
    const { default: WS } = await import('ws')
    await expect(
      new Promise<void>((resolve, reject) => {
        const ws = new WS(wsUrl, {
          headers: { 'x-superone-ws-ticket': 'bogus.ticket' },
        })
        ws.once('open', () => {
          ws.close()
          resolve()
        })
        ws.once('error', (err: Error) => reject(err))
        ws.once('unexpected-response', () => reject(new Error('unauthorized')))
      }),
    ).rejects.toBeTruthy()
  }, 15_000)
})

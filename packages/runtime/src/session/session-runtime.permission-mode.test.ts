/**
 * A reader opening a session learns its permission mode from the state it
 * loads, even when no event since creation named that mode.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { SessionRuntime, type LeaseGuard, type NodeSessionRecord, type SessionStore, type TurnRunner } from './session-runtime'
import { openNodeDatabase } from '../db'
import { EventLog } from './event-log'
import { sessionReadModel } from './read-model'

const client = { clientSessionId: 'c1' }
const lease = { leaseId: 'l1', generation: 'g1' }
const runtimes: SessionRuntime[] = []
afterEach(async () => { for (const runtime of runtimes.splice(0)) await runtime.dispose() })

function setup(runner: TurnRunner = async () => ({ finalText: '', providerResume: null })) {
  const rows = new Map<string, NodeSessionRecord>()
  const store: SessionStore = {
    loadAll: () => [...rows.values()].map((s) => structuredClone(s)),
    save: (s) => { rows.set(s.sessionId, structuredClone(s)) },
    delete: (id) => { rows.delete(id) },
  }
  const leases: LeaseGuard = { assertValid: () => {} }
  const db = openNodeDatabase(':memory:')
  const events = new EventLog(db, 'env-mode')
  const runtime = new SessionRuntime(store, events, leases, 'env-mode', runner, { readModel: sessionReadModel(db, events) })
  runtimes.push(runtime)
  const readWindow = (sessionId: string) =>
    runtime.readTranscriptWindow({ sessionId, includeState: true, read: (view) => view.state })
  return { runtime, rows, readWindow }
}

async function waitIdle(runtime: SessionRuntime, sessionId: string) {
  for (let i = 0; i < 200; i++) {
    if (runtime.get(sessionId)?.status !== 'streaming') return
    await new Promise((r) => setTimeout(r, 10))
  }
  throw new Error('never idle')
}

describe('SessionRuntime: permission mode in a loaded state', () => {
  it('reads the mode a session was created with, which no event names', async () => {
    const { runtime, readWindow } = setup()
    const { sessionId } = runtime.create({ projectId: 'p', harnessId: 'claude', permissionMode: 'auto' })
    expect(runtime.load({ sessionId }).state.permissionMode).toBe('auto')
    expect((await readWindow(sessionId)).permissionMode).toBe('auto')
  })

  it('reads a Codex session\'s permission preset', () => {
    const { runtime } = setup()
    const { sessionId } = runtime.create({ projectId: 'p', harnessId: 'codex', permissionPreset: 'full-access' })
    expect(runtime.load({ sessionId }).state.selectedCodexPermissionPreset).toBe('full-access')
  })

  it('takes the mode the provider reports it settled on, for readers and the next turn', async () => {
    const { runtime, rows } = setup(async ({ onAgentEvent }) => {
      onAgentEvent?.({ type: 'agent_setting_change', patch: { permissionMode: 'default' } })
      return { finalText: '', providerResume: null }
    })
    const { sessionId } = runtime.create({ projectId: 'p', harnessId: 'claude', permissionMode: 'bypassPermissions' })
    await runtime.send({ sessionId, text: 'hi', clientMessageId: 'u1', client, ...lease })
    await waitIdle(runtime, sessionId)

    expect(runtime.load({ sessionId }).state.permissionMode).toBe('default')
    expect(rows.get(sessionId)?.permissionMode).toBe('default')
  })

  it('reads a mode a client set after creation', () => {
    const { runtime } = setup()
    const { sessionId } = runtime.create({ projectId: 'p', harnessId: 'claude', permissionMode: 'auto' })
    runtime.patchSettings(sessionId, { permissionMode: 'plan' })
    expect(runtime.load({ sessionId }).state.permissionMode).toBe('plan')
  })
})

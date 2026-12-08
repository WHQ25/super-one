import { describe, expect, it } from 'vitest'
import type { AgentEvent } from '@superone/shared/agent-types'
import { openNodeDatabase } from '../db/database'
import { ControlLeaseService } from '../lease/control-lease'
import { EventLog } from './event-log'
import { createSqliteSessionStore } from './sqlite-session-store'
import { SessionRuntime } from './session-runtime'

const ENV = 'env-holder'
const LABELS: Record<string, string> = { 'client-a': 'Studio Mac' }

function open() {
  const db = openNodeDatabase(':memory:')
  const leases = new ControlLeaseService(db)
  const runtime = new SessionRuntime(createSqliteSessionStore(db), new EventLog(db, ENV), leases, ENV,
    async () => ({ finalText: 'ok' }),
    { runtimeReaperIntervalMs: 0, controllerLabel: (id) => LABELS[id] ?? null })
  leases.onChange((resource, lease) => {
    if ('sessionId' in resource) runtime.publishControlHolder(resource.sessionId, lease)
  })
  return { runtime, leases }
}

/** The `session_control_holder` payloads `reader` sees, oldest first. */
function holderPayloads(runtime: SessionRuntime, reader: string) {
  return runtime.listEventsAfter('0', { clientSessionId: reader })
    .map((envelope) => envelope.payload as { event?: AgentEvent })
    .filter((payload) => payload.event?.type === 'session_control_holder')
}

describe('SessionRuntime control holder', () => {
  it('names the holder to other readers, hides it from itself, and clears it on release', () => {
    const { runtime, leases } = open()
    const { sessionId } = runtime.create({ projectId: 'p', harnessId: 'claude' })
    const resource = { environmentId: ENV, sessionId }
    const lease = leases.acquire({ resource, holderClientId: 'client-a' })
    // Re-acquiring the same lease records nothing new.
    leases.acquire({ resource, holderClientId: 'client-a' })

    expect(holderPayloads(runtime, 'client-b')).toEqual([{ event: { type: 'session_control_holder', holder: { kind: 'controller', label: 'Studio Mac' } } }])
    expect(holderPayloads(runtime, 'client-a')).toEqual([{ event: { type: 'session_control_holder', holder: null } }])
    expect(runtime.controlHolderFor(sessionId, 'client-b')).toEqual({ kind: 'controller', label: 'Studio Mac' })
    expect(runtime.controlHolderFor(sessionId, 'client-a')).toBeNull()

    leases.release(lease.leaseId, lease.generation, 'client-a')
    expect(holderPayloads(runtime, 'client-b').at(-1)).toEqual({ event: { type: 'session_control_holder', holder: null } })
    expect(holderPayloads(runtime, 'client-b')).toHaveLength(2)
    expect(runtime.controlHolderFor(sessionId, 'client-b')).toBeNull()
  })

  it('records nothing for a session it does not run', () => {
    const { runtime, leases } = open()
    leases.acquire({ resource: { environmentId: ENV, sessionId: 'missing' }, holderClientId: 'client-a' })
    expect(holderPayloads(runtime, 'client-b')).toEqual([])
  })
})

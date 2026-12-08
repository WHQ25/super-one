import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  inMesh: true,
  members: [] as Array<{ environmentId: string; key: string; name: string }>,
  /** What this desktop grants each member key. */
  grants: new Map<string, Array<{ capability: string; scope: Record<string, unknown> | null }>>(),
  /** Each other member's report: what it offers, and what it grants this desktop. */
  reports: [] as Array<{ id: string; key: string; offers: string[]; grantsCaller: string[] }>,
}))

vi.mock('../logger', () => ({ default: { warn: vi.fn() } }))
vi.mock('../node-host/mesh-domain-ref', () => ({
  meshActiveDomain: () => (state.inMesh ? { nodeHome: '/home', memberFingerprint: 'desk-key' } : null),
}))
vi.mock('@superone/runtime/mesh/store', () => ({
  meshStatus: () => ({ inMesh: state.inMesh, members: state.members }),
}))
vi.mock('@superone/runtime/mesh/local-limits', () => ({
  effectiveCapabilityGrants: (_home: string, key: string) => state.grants.get(key) ?? [],
}))
vi.mock('@superone/runtime/mesh/peer-links', () => ({
  meshTargetMembers: () => state.reports,
}))

import { checkNodeAgentLaunch } from './collaboration-mesh-check'

beforeEach(() => {
  state.inMesh = true
  state.members = [
    { environmentId: 'env-a', key: 'key-a', name: 'Node A' },
    { environmentId: 'env-b', key: 'key-b', name: 'Node B' },
  ]
  state.grants = new Map([['key-a', [{ capability: 'agent', scope: null }]]])
  state.reports = [
    { id: 'env-a', key: 'key-a', offers: ['agent'], grantsCaller: [] },
    { id: 'env-b', key: 'key-b', offers: ['agent', 'terminal'], grantsCaller: ['agent'] },
  ]
})

describe('a node session launching through this desktop', () => {
  it('is allowed when the caller is a member granted Agent here and the target offers and grants Agent', () => {
    expect(checkNodeAgentLaunch('env-a', ['env-b'])).toEqual({ ok: true })
    // The caller's own node needs no report: this desktop already controls it.
    expect(checkNodeAgentLaunch('env-a', ['env-a'])).toEqual({ ok: true })
  })

  it('is refused outside a mesh', () => {
    state.inMesh = false
    expect(checkNodeAgentLaunch('env-a', ['env-b'])).toMatchObject({ ok: false, message: expect.stringMatching(/experimental mesh/) })
  })

  it('is refused for a caller that is not a roster member', () => {
    expect(checkNodeAgentLaunch('env-x', ['env-b'])).toMatchObject({ ok: false, message: expect.stringMatching(/member of this desktop's mesh/) })
    expect(checkNodeAgentLaunch(null, ['env-b']).ok).toBe(false)
  })

  it('is refused when this desktop has not granted the caller Agent', () => {
    state.grants = new Map([['key-a', [{ capability: 'terminal', scope: null }]]])
    expect(checkNodeAgentLaunch('env-a', ['env-b'])).toMatchObject({ ok: false, message: expect.stringMatching(/not granted Node A Agent/) })
    state.grants = new Map([['key-a', [{ capability: '*', scope: null }]]])
    expect(checkNodeAgentLaunch('env-a', ['env-b']).ok).toBe(true)
  })

  it('admits only the harnesses an Agent grant narrowed to some covers', () => {
    state.grants = new Map([['key-a', [{ capability: 'agent', scope: { harness: ['claude', 'codex'] } }]]])
    expect(checkNodeAgentLaunch('env-a', [], ['claude', 'codex'])).toEqual({ ok: true })
    expect(checkNodeAgentLaunch('env-a', ['env-b'], ['claude', 'cursor']))
      .toMatchObject({ ok: false, message: expect.stringMatching(/not granted Node A Agent for cursor/) })
    // A whole grant, here `*`, admits every harness.
    state.grants = new Map([['key-a', [{ capability: '*', scope: null }]]])
    expect(checkNodeAgentLaunch('env-a', [], ['cursor']).ok).toBe(true)
  })

  it('is refused when the target\'s report lacks Agent, offered or granted', () => {
    state.reports[1] = { id: 'env-b', key: 'key-b', offers: ['terminal'], grantsCaller: ['agent'] }
    expect(checkNodeAgentLaunch('env-a', ['env-b'])).toMatchObject({ ok: false, message: expect.stringMatching(/env-b does not offer agent/) })
    state.reports[1] = { id: 'env-b', key: 'key-b', offers: ['agent'], grantsCaller: [] }
    expect(checkNodeAgentLaunch('env-a', ['env-b']).ok).toBe(false)
    // A target with no report at all is not a member this desktop may use.
    expect(checkNodeAgentLaunch('env-a', ['env-unknown']).ok).toBe(false)
  })

  it('fails closed when the check itself throws', () => {
    state.grants = null as never
    expect(checkNodeAgentLaunch('env-a', ['env-b'])).toEqual({ ok: false, message: 'The mesh grant check failed.' })
  })
})

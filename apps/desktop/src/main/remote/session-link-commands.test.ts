import { describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ list: vi.fn(), metadata: vi.fn(), target: vi.fn(), members: vi.fn() }))
vi.mock('@superone/runtime/mesh/store', () => ({ findMeshMembers: mocks.members }))
vi.mock('../environment/environment-host', () => ({ getEnvironmentHost: () => ({ listEnvironments: mocks.list }) }))
vi.mock('../environment/session-links', () => ({ sessionLinkMetadata: mocks.metadata, resolveSessionLinkTarget: mocks.target }))
import { readPhoneEnvironments, readPhoneSessionLinkMetadata, readPhoneSessionLinkTarget } from './session-link-commands'

describe('native phone session links', () => {
  it('returns authenticated descriptors and aliases for environment selection', async () => {
    const environments = [{ environmentId: 'env', environmentAliases: ['old'], kind: 'local', capabilities: { methods: ['session.load'] } }]
    mocks.list.mockResolvedValue(environments)
    expect(await readPhoneEnvironments()).toEqual({ environmentId: 'env', environments })
    expect(mocks.list).toHaveBeenCalledWith({ includeDescriptors: true })
  })
  it('lists for a phone in one mesh only what that mesh has and what is paired outside every mesh', async () => {
    const environments = [
      { environmentId: 'desk', kind: 'local' },
      { environmentId: 'here', kind: 'remote', meshOnly: true },
      { environmentId: 'both', kind: 'remote' },
      { environmentId: 'renamed', environmentAliases: ['here-old'], kind: 'remote', meshOnly: true },
      { environmentId: 'other-mesh', kind: 'remote', meshOnly: true },
      { environmentId: 'other-mesh-paired', kind: 'remote' },
      { environmentId: 'left-mesh', kind: 'remote', meshOnly: true },
      { environmentId: 'paired-only', kind: 'remote' },
    ]
    mocks.list.mockResolvedValue(environments)
    const member = (home: string, environmentId: string) => ({ home, member: { environmentId } })
    mocks.members.mockReturnValue([
      member('/a', 'desk'), member('/a', 'here'), member('/a', 'both'), member('/a', 'here-old'),
      member('/b', 'desk'), member('/b', 'both'), member('/b', 'other-mesh'), member('/b', 'other-mesh-paired'),
    ])
    const ids = async (home?: string) => (await readPhoneEnvironments(home)).environments.map(item => item.environmentId)
    expect(await ids('/a')).toEqual(['desk', 'here', 'both', 'renamed', 'paired-only'])
    expect(await ids('/b')).toEqual(['desk', 'both', 'other-mesh', 'other-mesh-paired', 'paired-only'])
    expect(await ids()).toHaveLength(environments.length)
  })
  it.each([null, {}, [], { environmentId: 'env' }, { environmentId: 'env', sessionId: '../s' }, { environmentId: 1, sessionId: 's' }])('rejects malformed references before environment access: %j', async ref => {
    mocks.target.mockClear()
    await expect(readPhoneSessionLinkTarget(ref)).rejects.toMatchObject({ code: 'invalid_argument' })
    expect(mocks.target).not.toHaveBeenCalled()
  })
  it('validates the complete metadata batch before calling its projection', async () => {
    mocks.metadata.mockClear()
    await expect(readPhoneSessionLinkMetadata([{ environmentId: 'env', sessionId: 's' }, null])).rejects.toMatchObject({ code: 'invalid_argument' })
    await expect(readPhoneSessionLinkMetadata(Array(51).fill({ environmentId: 'env', sessionId: 's' }))).rejects.toMatchObject({ code: 'invalid_argument' })
    expect(mocks.metadata).not.toHaveBeenCalled()
    mocks.metadata.mockResolvedValue([])
    expect(await readPhoneSessionLinkMetadata([{ environmentId: 'env', sessionId: 's', unrelated: 'discarded' }])).toEqual({ metadata: [] })
    expect(mocks.metadata).toHaveBeenCalledWith([{ environmentId: 'env', sessionId: 's' }])
  })
})

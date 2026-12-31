import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { decode } from '@toon-format/toon'
import { createEnvironmentArchiveTools, environmentRow, setOtherMachinesPolicy } from './environment-archive-tools'
import type { EnvironmentListItem } from '@superone/shared/environment'
import { setActiveMeshDomain } from '../node-host/mesh-domain-ref'

const mocks = vi.hoisted(() => ({ list: vi.fn(), connect: vi.fn(), archive: vi.fn(), owner: vi.fn(), liveStatus: vi.fn(), localContext: vi.fn(), usage: vi.fn(), localUsage: vi.fn() }))
vi.mock('./artifact-registry', () => ({ currentCallOwner: mocks.owner }))
vi.mock('../environment/environment-host', () => ({ getEnvironmentHost: () => ({ listEnvironments: mocks.list, connect: mocks.connect, getGateway: () => ({ sessions: { archive: mocks.archive }, getLiveStatus: mocks.liveStatus, getUsage: mocks.usage }) }) }))
vi.mock('../agent/subscription-usage', () => ({ readLocalSubscriptionUsage: mocks.localUsage }))
vi.mock('../environment/local-node-context', () => ({ readLocalNodeContext: mocks.localContext }))
const local = vi.fn(() => ({ content: [{ type: 'text' as const, text: JSON.stringify({ hits: [{ sessionId: 'same', title: 'Local' }] }) }] }))
beforeEach(() => {
  vi.clearAllMocks()
  mocks.owner.mockReturnValue(undefined)
  mocks.list.mockResolvedValue([{ connectionId: 'local', environmentId: 'desktop', kind: 'local', label: 'Desktop', state: 'connected' }, { connectionId: 'connection', environmentId: 'node', kind: 'remote', label: 'Node', state: 'connected', capabilities: { methods: ['session.archive'] } }])
  mocks.connect.mockResolvedValue({ environmentId: 'node', capabilities: { methods: ['session.archive'] } })
  mocks.archive.mockResolvedValue({ content: [{ type: 'text', text: 'remote result' }] })
  mocks.liveStatus.mockRejectedValue(new Error('unsupported method on this environment: environment.status'))
  mocks.localContext.mockResolvedValue({ machine: { os: 'macOS 26.0', cpuModel: 'Apple M3 Max', cpuCores: 16, memoryBytes: 64 * 2 ** 30, gpus: ['Apple M3 Max'] }, live: { freeMemoryBytes: 8 * 2 ** 30 } })
})
describe('environment archive tools', () => {
  afterEach(() => { vi.unstubAllEnvs() })
  it('adds mesh members, offers, and caller grants when the environment lists them', () => {
    const members = [{ environmentId: 'env-phone', name: 'Phone', kind: 'phone', key: 'phone-key', offered: ['browser', 'terminal'], callerGrants: ['browser'] }]
    const row = environmentRow({
      connectionId: 'local',
      environmentId: 'desktop',
      label: 'Desktop',
      kind: 'local',
      state: 'connected',
      endpointProfiles: [],
      meshMembers: members,
    } as EnvironmentListItem, true, true)
    expect(row).toHaveProperty('members', members)
    expect(environmentRow({
      connectionId: 'local',
      environmentId: 'desktop',
      label: 'Desktop',
      kind: 'local',
      state: 'connected',
      endpointProfiles: [],
    } as EnvironmentListItem, true, true)).not.toHaveProperty('members')
    expect(environmentRow({
      connectionId: 'local',
      environmentId: 'desktop',
      label: 'Desktop',
      kind: 'local',
      state: 'connected',
      endpointProfiles: [],
      meshMembers: members,
    } as EnvironmentListItem, true)).toEqual({ environmentId: 'desktop', label: 'Desktop', isLocal: true, state: 'connected', searchable: true })
  })

  it('uses the Host Action caller as localhost, rather than the desktop executor', async () => {
    mocks.owner.mockReturnValue('connection')
    const tools = createEnvironmentArchiveTools('remote-session')
    await tools.archiveRead('session_search', { query: 'why' }, local)
    expect(local).not.toHaveBeenCalled()
    expect(mocks.archive).toHaveBeenCalledWith({ tool: 'session_search', args: { query: 'why', environmentId: 'localhost' }, sourceSessionId: 'remote-session' })
    const list = decode((await tools.environmentGetInfo()).content[0].text) as { environments: Array<{ environmentId: string; isLocal: boolean }> }
    expect(list.environments.find(item => item.environmentId === 'node')?.isLocal).toBe(true)
    expect(list.environments.find(item => item.environmentId === 'desktop')?.isLocal).toBe(false)
  })
  it('does not repeat the local selector in hits or connect during discovery', async () => {
    const tools = createEnvironmentArchiveTools('local-session')
    const value = decode((await tools.archiveRead('session_search', { query: 'why' }, local)).content[0].text) as { environmentId: string; hits: Array<Record<string, unknown>> }
    expect(value.environmentId).toBe('localhost'); expect(value.hits[0]).not.toHaveProperty('environmentId')
    expect(mocks.list).toHaveBeenLastCalledWith({ includeDescriptors: false })
    await tools.environmentGetInfo({ include: [] })
    expect(mocks.list).toHaveBeenLastCalledWith({ includeDescriptors: false })
    await tools.environmentGetInfo()
    expect(mocks.list).toHaveBeenLastCalledWith({ includeDescriptors: true })
    expect(mocks.connect).not.toHaveBeenCalled()
  })
  it('never falls back to a local archive after an identity failure', async () => {
    mocks.connect.mockResolvedValue({ environmentId: 'changed', capabilities: { methods: ['session.archive'] } })
    const result = await createEnvironmentArchiveTools('local').archiveRead('session_search', { environmentId: 'node', query: 'why', allProjects: true }, local)
    expect(result.isError).toBe(true); expect(local).not.toHaveBeenCalled(); expect(mocks.archive).not.toHaveBeenCalled()
  })
  it('requires a project scope when a remote caller targets the desktop', async () => {
    mocks.owner.mockReturnValue('connection')
    expect((await createEnvironmentArchiveTools('remote').archiveRead('session_search', { environmentId: 'desktop', query: 'why' }, local)).isError).toBe(true)
    expect(local).not.toHaveBeenCalled()
  })
  it('does not identify a colliding local ID as the foreign caller itself', async () => {
    mocks.owner.mockReturnValue('connection')
    const handler = () => ({ content: [{ type: 'text' as const, text: JSON.stringify({ sessions: [{ id: 'same', isSelf: true }] }) }] })
    const value = decode((await createEnvironmentArchiveTools('same').archiveRead('session_list', { environmentId: 'desktop', allProjects: true }, handler)).content[0].text) as { sessions: Array<{ isSelf: boolean }> }
    expect(value.sessions[0].isSelf).toBe(false)
  })
  it('lists hardware and free memory as flat rows, null where a node cannot say', async () => {
    mocks.list.mockResolvedValue([
      { connectionId: 'local', environmentId: 'desktop', kind: 'local', label: 'Desktop', state: 'connected', platform: { os: 'darwin', arch: 'arm64' } },
      { connectionId: 'old', environmentId: 'old', kind: 'remote', label: 'Old node', state: 'connected', platform: { os: 'linux', arch: 'x64' }, capabilities: { harnessIds: ['codex'] } },
      { connectionId: 'gpu', environmentId: 'gpu', kind: 'remote', label: 'GPU box', state: 'connected', platform: { os: 'linux', arch: 'x64' }, capabilities: { harnessIds: [] }, machine: { os: 'Ubuntu 24.04 LTS', cpuCores: 32, memoryBytes: 128 * 2 ** 30, gpus: ['NVIDIA GA102 [GeForce RTX 3090]'] } },
      { connectionId: 'off', environmentId: 'off', kind: 'remote', label: 'Offline', state: 'disconnected' },
    ])
    mocks.liveStatus.mockImplementation(async () => ({ freeMemoryBytes: 100 * 2 ** 30 }))
    mocks.liveStatus.mockRejectedValueOnce(new Error('unsupported'))
    const text = (await createEnvironmentArchiveTools('local-session').environmentGetInfo()).content[0].text
    expect(text).toMatch(/^environments\[4\]\{/)
    const rows = (decode(text) as { environments: Array<Record<string, unknown>> }).environments
    expect(rows[0]).toEqual({ environmentId: 'desktop', label: 'Desktop', isLocal: true, state: 'connected', searchable: true, os: 'macOS 26.0', arch: 'arm64', cpu: 'Apple M3 Max, 16 cores', gpus: 'Apple M3 Max', memoryGb: 64, freeMemoryGb: 8 })
    expect(rows[1]).toMatchObject({ environmentId: 'old', os: 'linux', cpu: null, memoryGb: null, freeMemoryGb: null })
    expect(rows[2]).toMatchObject({ environmentId: 'gpu', os: 'Ubuntu 24.04 LTS', cpu: '32 cores', gpus: 'NVIDIA GA102 [GeForce RTX 3090]', memoryGb: 128, freeMemoryGb: 100 })
    expect(rows[3]).toMatchObject({ environmentId: 'off', state: 'disconnected', os: null, freeMemoryGb: null })
    expect(mocks.liveStatus).toHaveBeenCalledTimes(2)
  })

  it('adds a usage table with one row per quota window, keeping a row for each failure', async () => {
    mocks.localUsage.mockResolvedValue([
      { harness: 'claude', account: 'me@example.com', apiProviderId: 'claude-account:cli', planType: 'Max 5x', windows: [{ label: '5h', usedPercent: 27.04, resetsAt: 1_800_000_000 }, { label: 'Weekly', usedPercent: 84, resetsAt: null }] },
      { harness: 'grok', account: null, planType: null, windows: [], error: 'Grok login expired.' },
    ])
    mocks.usage.mockRejectedValue(new Error('unsupported method on this environment: environment.usage'))
    const value = decode((await createEnvironmentArchiveTools('local-session').environmentGetInfo({ include: ['usage'] })).content[0].text) as { environments: unknown[]; usage: Array<Record<string, unknown>> }
    expect(value.environments).toHaveLength(2)
    expect(value.usage).toEqual([
      { environmentId: 'desktop', harness: 'claude', account: 'me@example.com', apiProviderId: 'claude-account:cli', plan: 'Max 5x', window: '5h', usedPercent: 27, resetsAt: '2027-01-15T08:00:00.000Z', error: null },
      { environmentId: 'desktop', harness: 'claude', account: 'me@example.com', apiProviderId: 'claude-account:cli', plan: 'Max 5x', window: 'Weekly', usedPercent: 84, resetsAt: null, error: null },
      { environmentId: 'desktop', harness: 'grok', account: null, apiProviderId: null, plan: null, window: null, usedPercent: null, resetsAt: null, error: 'Grok login expired.' },
      { environmentId: 'node', harness: null, account: null, apiProviderId: null, plan: null, window: null, usedPercent: null, resetsAt: null, error: 'unsupported method on this environment: environment.usage' },
    ])
    expect(mocks.localContext).not.toHaveBeenCalled()
  })

  it('reads only the named environments, and only their identity when include is empty', async () => {
    const tools = createEnvironmentArchiveTools('local-session')
    const one = decode((await tools.environmentGetInfo({ environmentIds: ['node'], include: [] })).content[0].text) as { environments: Array<Record<string, unknown>> }
    expect(one.environments).toEqual([{ environmentId: 'node', label: 'Node', isLocal: false, state: 'connected', searchable: true }])
    expect(mocks.localContext).not.toHaveBeenCalled()
    expect(mocks.liveStatus).not.toHaveBeenCalled()

    // Browser and computer use are offered only with a display; pin one so a headless CI host matches a desktop.
    vi.stubEnv('DISPLAY', ':0')
    setActiveMeshDomain({ nodeHome: '/unused', memberFingerprint: 'self', experimentalMeshEnabled: () => true, inMesh: () => true })
    try {
      const both = decode((await tools.environmentGetInfo({ include: [] })).content[0].text) as { environments: Array<Record<string, unknown>> }
      expect(both.environments[0]).toEqual({ environmentId: 'desktop', label: 'Desktop', isLocal: true, state: 'connected', searchable: true, offered: 'agent,browser,computer,access', members: '' })
      expect(both.environments[1]).toEqual({ environmentId: 'node', label: 'Node', isLocal: false, state: 'connected', searchable: true, offered: '', members: '' })
    } finally {
      setActiveMeshDomain(null)
    }
    const missing = await tools.environmentGetInfo({ environmentIds: ['nope'] })
    expect(missing.isError).toBe(true)
    expect(missing.content[0].text).toMatch(/Unknown environment: nope/)
    const missingRead = await tools.archiveRead('session_read', { environmentId: 'nope', sessionId: 's1' }, local)
    expect(missingRead.isError).toBe(true)
    expect(missingRead.content[0].text).toContain('environment_get_info')
    expect(missingRead.content[0].text).not.toContain('environment_list')
  })

  it('lists what this desktop offers its members on its own row', async () => {
    const tools = createEnvironmentArchiveTools('local-session')
    setActiveMeshDomain({
      nodeHome: '/unused', memberFingerprint: 'self', experimentalMeshEnabled: () => true, inMesh: () => true,
      offered: () => ['agent', 'device', 'access'],
    })
    try {
      const info = decode((await tools.environmentGetInfo({ environmentIds: ['desktop'], include: [] })).content[0].text) as { environments: Array<Record<string, unknown>> }
      expect(info.environments[0]).toMatchObject({ environmentId: 'desktop', isLocal: true, offered: 'agent,device,access' })
    } finally {
      setActiveMeshDomain(null)
    }
  })
})

describe('a caller on a node that is held to its own machine', () => {
  const REFUSAL = 'Reader reads the sessions of the computer it runs on.'
  const policy = vi.fn(async ({ sessionId }: { sessionId: string; connectionId: string }) => (sessionId === 'bot-session' ? REFUSAL : null))
  const allProjects = { query: 'why', allProjects: true }

  beforeEach(() => {
    policy.mockClear()
    setOtherMachinesPolicy(policy)
    mocks.list.mockResolvedValue([
      { connectionId: 'local', environmentId: 'desktop', kind: 'local', label: 'Desktop', state: 'connected' },
      { connectionId: 'connection', environmentId: 'node', kind: 'remote', label: 'Node', state: 'connected', capabilities: { methods: ['session.archive'] } },
      { connectionId: 'other-connection', environmentId: 'studio', kind: 'remote', label: 'Studio', state: 'connected', capabilities: { methods: ['session.archive'] } },
    ])
  })
  afterEach(() => setOtherMachinesPolicy(null))

  it('reads its own machine without being asked about, and is refused every other', async () => {
    mocks.owner.mockReturnValue('connection')
    const tools = createEnvironmentArchiveTools('bot-session')
    // Its own, by default and by its id.
    expect((await tools.archiveRead('session_search', { query: 'why' }, local)).isError).toBeUndefined()
    expect((await tools.archiveRead('session_list', { environmentId: 'node' }, local)).isError).toBeUndefined()
    expect(policy).not.toHaveBeenCalled()
    expect(mocks.archive).toHaveBeenCalledTimes(2)

    // The user's desktop and another of the user's machines: nothing is read on either.
    for (const environmentId of ['desktop', 'studio']) {
      for (const tool of ['session_search', 'session_list', 'session_read', 'project_list', 'session_tag_list'] as const) {
        const refused = await tools.archiveRead(tool, { ...allProjects, environmentId }, local)
        expect(refused.isError, `${tool} ${environmentId}`).toBe(true)
        expect(refused.content[0].text).toContain(REFUSAL)
      }
    }
    expect(local).not.toHaveBeenCalled()
    // Only its own node was ever connected to.
    expect(mocks.connect.mock.calls.map(([connectionId]) => connectionId)).toEqual(['connection', 'connection'])
    expect(mocks.archive).toHaveBeenCalledTimes(2)
    expect(policy).toHaveBeenLastCalledWith({ sessionId: 'bot-session', connectionId: 'connection' })
  })

  it('knows a machine by any of its names', async () => {
    mocks.owner.mockReturnValue('connection')
    mocks.list.mockResolvedValue([
      { connectionId: 'local', environmentId: 'desktop', environmentAliases: ['desktop-before-reinstall'], kind: 'local', label: 'Desktop', state: 'connected' },
      { connectionId: 'connection', environmentId: 'node', environmentAliases: ['node-before-reinstall'], kind: 'remote', label: 'Node', state: 'connected', capabilities: { methods: ['session.archive'] } },
    ])
    const tools = createEnvironmentArchiveTools('bot-session')
    const refused = await tools.archiveRead('session_list', { environmentId: 'desktop-before-reinstall', allProjects: true }, local)
    expect(refused.content[0].text).toContain(REFUSAL)
    expect(local).not.toHaveBeenCalled()
    // Its own machine under an older name is still its own: the node decides what that name reads.
    await tools.archiveRead('session_list', { environmentId: 'node-before-reinstall' }, local)
    expect(policy).toHaveBeenCalledTimes(1)
  })

  it('is told about its own machine alone', async () => {
    mocks.owner.mockReturnValue('connection')
    const tools = createEnvironmentArchiveTools('bot-session')
    const listed = decode((await tools.environmentGetInfo({ include: [] })).content[0].text) as { environments: Array<{ environmentId: string; isLocal: boolean }> }
    expect(listed.environments).toEqual([expect.objectContaining({ environmentId: 'node', isLocal: true })])
    expect((await tools.environmentGetInfo({ include: [], environmentIds: ['node'] })).isError).toBeUndefined()
    const refused = await tools.environmentGetInfo({ include: ['usage'], environmentIds: ['node', 'desktop'] })
    expect(refused.isError).toBe(true)
    expect(refused.content[0].text).toContain(REFUSAL)
    // No other machine's accounts were read on the way.
    expect(mocks.localUsage).not.toHaveBeenCalled()
  })

  it('leaves a caller that is let, the user\'s own session on a node and a session on this desktop as they were', async () => {
    mocks.owner.mockReturnValue('connection')
    const users = createEnvironmentArchiveTools('users-remote-session')
    expect((await users.archiveRead('session_search', { ...allProjects, environmentId: 'desktop' }, local)).isError).toBeUndefined()
    expect(local).toHaveBeenCalledTimes(1)
    expect((decode((await users.environmentGetInfo({ include: [] })).content[0].text) as { environments: unknown[] }).environments).toHaveLength(3)

    policy.mockClear()
    mocks.owner.mockReturnValue(undefined)
    const here = createEnvironmentArchiveTools('bot-session')
    expect((await here.archiveRead('session_search', { ...allProjects, environmentId: 'node' }, local)).isError).toBeUndefined()
    expect((decode((await here.environmentGetInfo({ include: [] })).content[0].text) as { environments: unknown[] }).environments).toHaveLength(3)
    expect(policy).not.toHaveBeenCalled()
  })
})

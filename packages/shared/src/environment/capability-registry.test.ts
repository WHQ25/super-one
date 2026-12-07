import { describe, expect, it } from 'vitest'
import { HOST_ACTION_SUPERONE_TOOL_DESCRIPTORS } from './host-action-superone-descriptors'
import {
  CAPABILITIES,
  CAPABILITY_IDS,
  authorizeMeshCall,
  builtinToolClass,
  capabilityIsNarrowed,
  capabilitiesInEverything,
  capabilityOfTool,
  chainServesCall,
  deriveOffered,
  grantCoversCapabilityScope,
  harnessForMeshCall,
  methodCases,
  narrowedRouteMode,
} from './capability-registry'

const FULL_TRUST = new Set([
  'agent', 'computer', 'access',
])

describe('capability registry', () => {
  it('classifies every catalog capability and keeps access out of everything', () => {
    expect(CAPABILITIES.map((row) => row.id)).toEqual([...CAPABILITY_IDS])
    for (const row of CAPABILITIES) {
      expect(row.reason.length).toBeGreaterThan(20)
      expect(row.fullTrust).toBe(FULL_TRUST.has(row.id))
    }
    expect(capabilitiesInEverything()).not.toContain('access')
    expect(CAPABILITIES.find((row) => row.id === 'ai.provider')?.reason).toContain('AI provider')
  })

  it('gives every method of a scoped capability one scope mode', () => {
    const scoped = new Set(CAPABILITIES.filter((row) => row.scopes.length > 0).map((row) => row.id))
    const seen = new Set<string>()
    for (const method of ['session.list', 'session.create', 'session.cleanup', 'topic.subscribe', 'device.snapshot']) {
      for (const row of methodCases(method)) {
        seen.add(row.method)
        if (!scoped.has(row.capability)) continue
        expect(['input', 'filter', 'unavailable']).toContain(row.scopeMode)
      }
    }
    expect(methodCases('topic.subscribe').map((row) => row.when).sort()).toEqual(
      ['drafts', 'environment', 'projects', 'session', 'sessionList', 'terminal', 'terminalList'],
    )
    expect(methodCases('mcpApps.request').map((row) => row.legacyScope).sort()).toEqual(
      ['session:operate', 'session:read', 'workspace:write'],
    )
    expect(seen.size).toBeGreaterThan(0)
  })

  it('judges a session create with no harness by the claude default', () => {
    expect(harnessForMeshCall('session.create', {}, () => null)).toBe('claude')
    const narrowed = authorizeMeshCall({
      method: 'session.create',
      payload: {},
      grants: [{ capability: 'agent', scope: { harness: 'codex' } }],
    })
    expect(narrowed).toMatchObject({ ok: false, reason: 'not_granted' })
    const codex = authorizeMeshCall({
      method: 'session.create',
      payload: { harnessId: 'codex' },
      grants: [{ capability: 'agent', scope: { harness: 'codex' } }],
    })
    expect(codex.ok).toBe(true)
  })

  it('allows workspace and terminal topics under an agent grant and filters a narrowed session list', () => {
    const terminal = authorizeMeshCall({
      method: 'topic.subscribe',
      payload: { topics: [{ kind: 'terminal', environmentId: 'env', terminalId: 't' }] },
      grants: [{ capability: 'agent' }],
    })
    expect(terminal).toMatchObject({ ok: true, capability: 'agent' })
    const list = authorizeMeshCall({
      method: 'session.list',
      grants: [{ capability: 'agent', scope: { harness: 'codex' } }],
    })
    expect(list).toMatchObject({ ok: true, filterHarnesses: ['codex'] })
    const harnessOf = (sessionId: string) => sessionId === 'claude-1' ? 'claude' : sessionId === 'codex-1' ? 'codex' : null
    const claudeTopic = authorizeMeshCall({
      method: 'topic.subscribe',
      payload: { topics: [{ kind: 'session', environmentId: 'env', sessionId: 'claude-1' }] },
      grants: [{ capability: 'agent', scope: { harness: ['codex'] } }],
      lookupHarness: harnessOf,
    })
    expect(claudeTopic).toMatchObject({ ok: false, reason: 'not_granted' })
    const codexTopic = authorizeMeshCall({
      method: 'topic.subscribe',
      payload: { topics: [{ kind: 'session', environmentId: 'env', sessionId: 'codex-1' }] },
      grants: [{ capability: 'agent', scope: { harness: ['codex'] } }],
      lookupHarness: harnessOf,
    })
    expect(codexTopic.ok).toBe(true)
    const mixed = authorizeMeshCall({
      method: 'topic.subscribe',
      payload: { topics: [{ kind: 'projects', environmentId: 'env' }, { kind: 'sessionList', environmentId: 'env' }] },
      grants: [{ capability: 'agent', scope: { harness: ['codex'] } }],
    })
    expect(mixed).toMatchObject({ ok: true, filterHarnesses: ['codex'] })
    const cleanup = authorizeMeshCall({
      method: 'session.cleanup',
      grants: [{ capability: 'agent', scope: { harness: 'codex' } }],
    })
    expect(cleanup).toMatchObject({ ok: false, reason: 'unavailable' })
    const options = authorizeMeshCall({
      method: 'harness.options',
      grants: [{ capability: 'agent', scope: { harness: ['codex'] } }],
    })
    expect(options).toMatchObject({ ok: true, capability: 'agent', filterHarnesses: ['codex'] })
    const projectResources = authorizeMeshCall({
      method: 'harness.projectResources',
      grants: [{ capability: 'agent' }],
    })
    expect(projectResources).toMatchObject({ ok: true, capability: 'agent' })
  })

  it('lets everything cover every capability except access', () => {
    const granted = authorizeMeshCall({
      method: 'terminal.list',
      grants: [{ capability: '*' }],
    })
    expect(granted.ok).toBe(true)
    const access = authorizeMeshCall({
      method: 'access.listGrants',
      grants: [{ capability: '*' }],
    })
    expect(access).toMatchObject({ ok: false, reason: 'not_granted' })
    const named = authorizeMeshCall({
      method: 'access.setGrants',
      grants: [{ capability: 'access' }],
    })
    expect(named.ok).toBe(true)
  })

  it('classifies every host-action tool into one class and one capability', () => {
    for (const tool of HOST_ACTION_SUPERONE_TOOL_DESCRIPTORS) {
      expect(builtinToolClass(tool.name), tool.name).not.toBeNull()
      expect(capabilityOfTool(tool.name), tool.name).not.toBeNull()
    }
    expect(builtinToolClass('browser_memory_read')).toBe('host-store')
    expect(builtinToolClass('browser_memory_write')).toBe('host-store')
    expect(builtinToolClass('browser_snapshot')).toBe('desktop-resource')
    expect(builtinToolClass('config_read')).toBe(builtinToolClass('config_apply'))
    expect(builtinToolClass('read_manual')).toBe('static')
    expect(builtinToolClass('layout_act')).toBe('desktop-specific')
  })

  it('derives offered capabilities from served methods and probes', () => {
    const headless = deriveOffered({
      methods: ['session.list', 'environment.descriptor', 'speech.transcribe'],
      probes: { display: false, xcode: false, adb: false, speechModels: [] },
    })
    expect(headless.find((row) => row.id === 'agent')).toMatchObject({ state: 'available' })
    expect(headless.find((row) => row.id === 'browser')).toMatchObject({ state: 'unavailable', reason: 'no display' })
    expect(headless.find((row) => row.id === 'device')).toMatchObject({ state: 'unavailable', reason: 'no device runtime' })
    expect(headless.find((row) => row.id === 'ai.provider')).toMatchObject({ state: 'unavailable', reason: 'no ai provider' })
    const providerOnly = deriveOffered({
      methods: ['media.listProviders'],
      probes: { display: false, xcode: false, adb: false, speechModels: [], aiProviders: ['openai'] },
    })
    expect(providerOnly.find((row) => row.id === 'ai.provider')).toMatchObject({
      state: 'available',
      attributes: { providers: ['openai'] },
    })
    const desktop = deriveOffered({
      methods: [],
      inProcess: true,
      probes: { display: true, xcode: true, adb: false, speechModels: ['whisper'] },
    })
    expect(desktop.find((row) => row.id === 'browser')).toMatchObject({ state: 'available' })
    expect(desktop.find((row) => row.id === 'ai.provider')?.attributes).toEqual({ models: ['whisper'] })
    const disabled = deriveOffered({
      methods: ['session.list'],
      disabled: ['agent'],
      probes: { display: true, xcode: false, adb: false, speechModels: [] },
    })
    expect(disabled.find((row) => row.id === 'agent')).toMatchObject({ state: 'unavailable', reason: 'disabled' })
  })

  it('admits nothing through a grant whose scope has an unregistered key', () => {
    const unregistered = [{ capability: 'agent', scope: { harness: 'codex', project: 'a' } }]
    expect(authorizeMeshCall({ method: 'session.create', payload: { harnessId: 'codex' }, grants: unregistered }))
      .toMatchObject({ ok: false, reason: 'not_granted' })
    expect(authorizeMeshCall({ method: 'session.list', payload: {}, grants: unregistered }))
      .toMatchObject({ ok: false, reason: 'not_granted' })
    expect(authorizeMeshCall({ method: 'session.list', payload: {}, grants: [{ capability: '*', scope: { project: 'a' } }] }))
      .toMatchObject({ ok: false, reason: 'not_granted' })
    expect(grantCoversCapabilityScope(unregistered[0]!, 'agent', 'codex')).toBe(false)
  })

  it('serves on a presented chain only what reads', () => {
    for (const [method, payload] of [
      ['session.list', {}], ['session.get', { sessionId: 's' }], ['session.events', {}], ['session.messages.list', { sessionId: 's' }],
      ['topic.subscribe', { topics: [{ kind: 'session', sessionId: 's' }, { kind: 'sessionList' }, { kind: 'projects' }] }],
      ['topic.unsubscribe', { subscriptionId: 'sub' }], ['session.unsubscribeDetail', {}],
      ['project.list', {}], ['files.read', {}], ['git.status', {}], ['speech.transcribe', {}], ['settings.get', {}],
      ['session.modUi', { op: 'get' }], ['mcpApps.request', { request: { operation: 'load' } }],
    ] as const) {
      expect(chainServesCall(method, payload), method).toBe(true)
    }
    for (const [method, payload] of [
      // Changes state, takes control, or runs something.
      ['session.send', { sessionId: 's' }], ['session.create', {}], ['session.acquireControl', { sessionId: 's' }],
      ['terminal.create', {}], ['terminal.write', {}], ['files.upload', {}], ['workspace.writeFile', {}], ['git.fetch', {}],
      ['access.setGrants', {}], ['access.listGrants', {}], ['settings.patch', {}], ['client.markSeen', {}],
      ['mcpApps.request', { request: { operation: 'writeResource' } }],
      // Reads by their scope that still open a connection on the host.
      ['session.connection.reconnect', { sessionId: 's' }], ['harness.connect', {}],
      // A terminal's own stream, with the topics a chain may follow or without.
      ['topic.subscribe', { topics: [{ kind: 'sessionList' }, { kind: 'terminal' }] }],
      // Bound to a client or a session by their own rules, and exchanges between members.
      ['session.hostActionsPoll', {}], ['invocation.raiseInteraction', {}], ['invocation.wake', { capability: 'browser' }],
      ['artifact.get', { sessionId: 's' }], ['artifact.put', { sessionId: 's' }],
      ['mesh.offers', {}], ['mesh.vouch', {}], ['mesh.chain', {}], ['mesh.withdraw', {}], ['environment.descriptor', {}],
      ['no.such.method', {}],
    ] as const) {
      expect(chainServesCall(method, payload), method).toBe(false)
    }
    // The exchanges themselves need no grant.
    for (const method of ['mesh.vouch', 'mesh.chain', 'mesh.withdraw']) expect(authorizeMeshCall({ method, grants: [] })).toMatchObject({ ok: true })
  })

  it('tells a host that passes a narrowed agent grant on what to do with each call', () => {
    const codex = [{ capability: 'agent', scope: { harness: 'codex' } }]
    expect(capabilityIsNarrowed(codex, 'agent')).toBe(true)
    expect(capabilityIsNarrowed([...codex, { capability: '*' }], 'agent')).toBe(false)
    expect(capabilityIsNarrowed([{ capability: '*', scope: { harness: 'codex' } }], 'agent')).toBe(true)
    expect(capabilityIsNarrowed([{ capability: '*', scope: { harness: 'codex' } }], 'access')).toBe(false)
    expect(capabilityIsNarrowed([], 'agent')).toBe(false)

    // Decided before the call is sent, by the session's harness.
    for (const method of ['session.get', 'session.send', 'session.create', 'session.load', 'session.messages.list']) {
      expect(narrowedRouteMode(method, { sessionId: 's' })).toBe('input')
    }
    expect(narrowedRouteMode('topic.subscribe', { topics: [{ kind: 'session', sessionId: 's' }] })).toBe('input')
    expect(narrowedRouteMode('session.archive', { tool: 'session_read', args: { sessionId: 's' } })).toBe('input')
    // Plain session rows: cut to the allowed harnesses.
    for (const method of ['session.list', 'session.listPinned', 'session.searchTitle']) expect(narrowedRouteMode(method, {})).toBe('rows')
    // Not about sessions.
    for (const method of ['project.list', 'files.read', 'git.status', 'terminal.write', 'workspace.tree', 'environment.descriptor']) {
      expect(narrowedRouteMode(method, {})).toBe('pass')
    }
    // Feeds, snapshots, paged or counted lists and anything else only the provider can filter.
    for (const [method, payload] of [
      ['session.events', {}], ['session.snapshot', {}], ['session.listSettled', {}], ['session.activity', {}],
      ['session.linkMetadata', {}], ['session.linkResolve', {}],
      ['sessionList.page', {}], ['sessionList.pinned', {}], ['sessionList.settled', {}], ['sessionList.search', {}],
      ['sessionList.find', {}], ['sessionList.scheduledSends', {}],
      ['session.cleanup', {}], ['draft.list', {}], ['collaboration.listProfiles', {}],
      ['session.archive', { tool: 'project_list' }], ['session.archive', { tool: 'search' }],
      ['topic.subscribe', { topics: [{ kind: 'sessionList' }] }],
      ['topic.subscribe', { topics: [{ kind: 'session', sessionId: '*' }] }],
      ['topic.subscribe', { topics: [{ kind: 'session', sessionId: 's' }, { kind: 'projects' }] }],
      ['mcpApps.request', { operation: 'load' }], ['automation.list', {}], ['harness.options', {}],
      ['environment.list', {}], ['environment.mentionTargets', {}],
      ['session.hostActionsPoll', {}], ['access.listGrants', {}], ['speech.transcribe', {}], ['no.such.method', {}],
    ] as const) {
      expect(narrowedRouteMode(method, payload), method).toBe('refuse')
    }
  })

  it('requires a matching capability in grantCoversCapabilityScope', () => {
    expect(grantCoversCapabilityScope({ capability: 'browser', scope: null }, 'agent', 'claude')).toBe(false)
    expect(grantCoversCapabilityScope({ capability: '*', scope: null }, 'agent', 'claude')).toBe(true)
    expect(grantCoversCapabilityScope({ capability: '*', scope: null }, 'access', '')).toBe(false)
    expect(grantCoversCapabilityScope({ capability: 'agent', scope: { harness: ['codex'] } }, 'agent', 'claude')).toBe(false)
    expect(grantCoversCapabilityScope({ capability: 'agent', scope: { harness: ['codex'] } }, 'agent', 'codex')).toBe(true)
  })
})

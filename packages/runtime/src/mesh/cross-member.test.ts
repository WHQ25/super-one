import { createHash, generateKeyPairSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { resources } from '@superone/shared/i18n'
import { chainScope, type MeshDelegation, type RosterMember } from '@superone/shared/mesh/roster'
import { groupWorkspace } from '@superone/shared/mesh/devices-view'
import { SESSION_LIST_OPERATION_METHODS, SESSION_OPERATION_METHODS } from '@superone/shared/environment/session-operations'
import { dispatchRpc, SHARED_RPC_METHODS } from '../server/rpc-dispatch'
import type { RpcContext } from '../server/rpc-context'
import { admitForwardedUse, createForwardConsumer, createMeshForwarder } from './forward'
import { createNodePhoneEntry } from './phone-entry-methods'
import { createPhoneEntry } from './phone-link'
import { intersectScopes, scopeCoversCall } from '@superone/shared/environment/capability-scope'
import { createPassOnFabric, delegationAllowed } from './pass-on'
import { nodeMeshVerifier, rawPublicKeyFromPem, signMeshRecord } from './sign'
import { dictationProviderChoices, UNSERVED_AI_METHODS } from './speech'

const verifier = nodeMeshVerifier()
const meshId = 'mesh-cross'

interface Key {
  pem: string
  hex: string
  fingerprint: string
}

function key(): Key {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  const pub = publicKey.export({ type: 'spki', format: 'pem' }).toString()
  const raw = rawPublicKeyFromPem(pub)
  return { pem, hex: Buffer.from(raw).toString('hex'), fingerprint: createHash('sha256').update(raw).digest('hex') }
}

function member(row: Key, name: string, kind: string): RosterMember {
  return {
    key: row.fingerprint,
    publicKey: row.hex,
    environmentId: `env-${name}`,
    name,
    kind,
    admin: false,
    owner: false,
    epoch: 1,
    routes: [],
    entryId: `entry-${name}`,
  }
}

function delegation(from: Key, to: string, capability: string, scope: Record<string, unknown> | null): MeshDelegation {
  return signMeshRecord(from.pem, {
    typ: 'delegation',
    meshId,
    issuer: from.fingerprint,
    issuedAt: 4,
    from: from.fingerprint,
    to,
    capability,
    scope,
  })
}

function host(grants: Array<{ capability: string; scope?: Record<string, unknown> | null }>, transcribe?: (audio: Uint8Array) => string): RpcContext {
  const port = {}
  return {
    client: {
      clientSessionId: 'mesh-cross',
      scopes: ['environment:read', 'session:read'],
      devicePublicKeyFingerprint: 'fp',
      devicePublicKeyPem: 'pem',
      mesh: true,
      meshFingerprint: 'member',
    },
    identity: { environmentId: 'env-1', label: 'node', publicKeyFingerprint: 'fp' },
    idempotency: { payloadHash: () => 'h', runExclusive: (...args: unknown[]) => (args[4] as () => unknown)() },
    leases: {},
    settingsConfigPath: '/missing/config.json',
    hooks: {
      isCodexBinaryOverrideRunnable: () => false,
      isClaudeBinaryOverrideRunnable: () => false,
      resolveReleaseVersion: () => '1.0.0',
      experimentalMeshEnabled: () => true,
      transcribe,
    },
    capabilities: { coldSessionResume: false, turnReattach: false, hostActionV1: false },
    startedAt: 0,
    projects: port,
    sessions: {
      servedOperations: new Set([...SESSION_OPERATION_METHODS, ...SESSION_LIST_OPERATION_METHODS]),
      requestCleanupConfirm: () => undefined,
      forkOnHost: () => undefined,
      get: () => null,
    },
    terminals: port,
    harnesses: port,
    providers: port,
    workspaceFs: { atRoot: () => null },
    workspaceWatch: port,
    workspaceTailWatch: port,
    workspaceGit: port,
    collaboration: port,
    drafts: port,
    artifacts: port,
    mcpApps: port,
    mesh: { grantsFor: () => grants, nodeHome: '/missing' },
    streams: { open: () => undefined, close: () => undefined, get: () => ({ setTopics: () => undefined, close: () => undefined }), push: () => undefined },
  } as unknown as RpcContext
}

describe('cross-member mesh', () => {
  it('carries sealed frames both ways and cannot decrypt or inject', () => {
    const tunnel = createMeshForwarder({ byteBudget: 8, cursor: 3 })
    const consumer = createForwardConsumer(tunnel.cursor)
    const outbound = new Uint8Array([1, 2, 3, 4])
    const inbound = new Uint8Array([5, 6, 7, 8])
    const toTarget = tunnel.carry('consumer', outbound)
    const toConsumer = tunnel.carry('target', inbound)
    expect(toTarget.ok && toConsumer.ok).toBe(true)
    if (toTarget.ok && toConsumer.ok) {
      expect(toTarget.frame).toEqual(outbound)
      expect(toConsumer.frame).toEqual(inbound)
      toTarget.frame[0] = 9
    }
    expect(tunnel.carry('consumer', outbound).ok).toBe(false)
    expect(tunnel.bytesCarried).toBe(8)
    expect(tunnel.holdsKeys).toBe(false)
    expect(tunnel.holdsLease).toBe(false)
    expect(tunnel.keys).toBeNull()
    expect(tunnel.decrypt(outbound)).toEqual({ ok: false, reason: 'forwarder holds no keys' })
    expect(tunnel.inject(outbound)).toEqual({ ok: false, reason: 'forwarder holds no lease' })
    expect(tunnel.bytesCarried).toBe(8)
    const change = tunnel.close()
    expect(change).toEqual({ kind: 'route_change', cursor: 3 })
    consumer.onRouteChange(change)
    expect(consumer.cursor).toBe(3)
    expect(admitForwardedUse({ consumerGrantOnTarget: false })).toEqual({ ok: false, reason: 'not_granted' })
    expect(admitForwardedUse({ consumerGrantOnTarget: true })).toEqual({ ok: true })
  })

  it('keeps one phone entry and does not reuse a cache across entries', () => {
    const phone = createPhoneEntry([
      { id: 'desktop-a', kind: 'desktop', reachable: true },
      { id: 'desktop-b', kind: 'desktop', reachable: true },
      { id: 'node-c', kind: 'node', reachable: true },
    ])
    expect(phone.usesForwarding).toBe(false)
    phone.connect('desktop-a')
    phone.openFeed('env-1', 'session-1')
    phone.put('env-1', 'session-1', { title: 'on A' })
    phone.put('env-2', 'session-1', { title: 'other environment' })
    expect(phone.get('env-1', 'session-1')).toEqual({ title: 'on A' })
    expect(phone.get('env-2', 'session-1')).toEqual({ title: 'other environment' })
    const down = phone.markUnreachable('desktop-a')
    expect(down.switched).toBe(false)
    expect(down.entryId).toBe('desktop-a')
    expect(down.offers).toEqual(['desktop-b'])
    phone.connect('desktop-b')
    expect(phone.current).toBe('desktop-b')
    expect(phone.get('env-1', 'session-1')).toBeUndefined()
    expect(phone.feeds().filter((feed) => feed.entryId === 'desktop-a').every((feed) => feed.disposed)).toBe(true)
    phone.put('env-1', 'session-1', { title: 'on B' })
    expect(phone.get('env-1', 'session-1')).toEqual({ title: 'on B' })
  })

  it('passes a capability on only as far as the signed chain allows', async () => {
    const provider = key()
    const middle = key()
    const desktop = key()
    const phone = key()
    const other = key()
    const roster = [member(provider, 'D', 'node'), member(middle, 'B', 'node'), member(desktop, 'A', 'desktop'), member(phone, 'P', 'phone'), member(other, 'O', 'desktop')]
    const sessions = [
      { id: 'codex-1', title: 'Codex', harness: 'codex' },
      { id: 'claude-1', title: 'Claude', harness: 'claude' },
    ]
    const marks: Array<{ host: string; directCaller: string; reported: string[] }> = []
    let heard = 0
    const fabric = createPassOnFabric({
      verifier,
      roster,
      sessions: () => sessions,
      events: () => sessions.map((row) => ({ id: row.id, harness: row.harness })),
      sessionHost: () => provider.fingerprint,
      transcribe: () => {
        heard += 1
        return 'heard on the provider'
      },
      onMarkSeen: (input) => marks.push({ host: input.host, directCaller: input.directCaller, reported: input.reported }),
    })
    fabric.provide(provider.fingerprint, 'agent')
    fabric.provide(provider.fingerprint, 'ai.provider')
    fabric.grant({ member: middle.fingerprint, origin: provider.fingerprint, capability: 'agent', scope: { harness: ['codex', 'claude'] }, writtenBy: provider.fingerprint })
    fabric.grant({ member: desktop.fingerprint, origin: provider.fingerprint, capability: 'agent', scope: { harness: ['codex', 'claude'] }, writtenBy: middle.fingerprint })
    fabric.grant({ member: desktop.fingerprint, origin: middle.fingerprint, capability: 'agent', scope: { harness: ['codex', 'claude'] }, writtenBy: middle.fingerprint })
    fabric.grant({ member: phone.fingerprint, origin: provider.fingerprint, capability: 'agent', scope: null, writtenBy: desktop.fingerprint })
    fabric.grant({ member: phone.fingerprint, origin: provider.fingerprint, capability: 'ai.provider', scope: null, writtenBy: desktop.fingerprint })

    const wide = delegation(provider, middle.fingerprint, 'agent', { harness: ['codex', 'claude'] })
    const narrow = delegation(middle, desktop.fingerprint, 'agent', { harness: ['codex'] })
    const accepted = fabric.acceptOffer(desktop.fingerprint, [wide, narrow])
    expect(accepted.ok).toBe(true)
    if (accepted.ok) {
      expect(scopeCoversCall('agent', accepted.scope, { harness: 'codex' })).toBe(true)
      expect(scopeCoversCall('agent', accepted.scope, { harness: 'claude' })).toBe(false)
    }
    expect(scopeCoversCall('agent', intersectScopes('agent', { harness: ['codex', 'claude'] }, { harness: 'codex' }), { harness: 'claude' })).toBe(false)
    expect(chainScope([wide, narrow]) && scopeCoversCall('agent', chainScope([wide, narrow]), { harness: 'codex' })).toBe(true)

    const forged = { ...wide, sig: `${wide.sig.slice(0, 8)}${wide.sig[8] === 'A' ? 'B' : 'A'}${wide.sig.slice(9)}` }
    expect(fabric.acceptOffer(desktop.fingerprint, [forged, narrow]).ok).toBe(false)
    expect(fabric.acceptOffer(middle.fingerprint, [narrow]).ok).toBe(false)

    const listed = await fabric.call({
      on: desktop.fingerprint,
      caller: phone.fingerprint,
      capability: 'agent',
      method: 'session.list',
    })
    expect(listed.ok).toBe(true)
    if (listed.ok) {
      const rows = listed.result.sessions as Array<{ id: string }>
      expect(rows.map((row) => row.id)).toEqual(['codex-1'])
    }
    expect(fabric.activityFor(provider.fingerprint).at(-1)).toMatchObject({
      directCaller: middle.fingerprint,
      reported: [phone.fingerprint, desktop.fingerprint],
    })

    const longWide = delegation(provider, middle.fingerprint, 'agent', { harness: ['codex', 'claude'] })
    const longNext = delegation(middle, desktop.fingerprint, 'agent', { harness: ['codex', 'claude'] })
    fabric.acceptOffer(desktop.fingerprint, [delegation(provider, desktop.fingerprint, 'agent', { harness: ['codex'] })])
    fabric.acceptOffer(desktop.fingerprint, [longWide, longNext])
    expect(scopeCoversCall('agent', fabric.onwardScope(desktop.fingerprint, 'agent'), { harness: 'codex' })).toBe(true)
    expect(scopeCoversCall('agent', fabric.onwardScope(desktop.fingerprint, 'agent'), { harness: 'claude' })).toBe(true)
    const claude = await fabric.call({
      on: desktop.fingerprint,
      caller: phone.fingerprint,
      capability: 'agent',
      method: 'session.list',
      needed: { harness: 'claude' },
    })
    expect(claude.ok).toBe(true)
    if (claude.ok) expect(claude.path).toEqual([provider.fingerprint, middle.fingerprint, desktop.fingerprint])
    expect(fabric.activityFor(provider.fingerprint).at(-1)).toMatchObject({
      directCaller: middle.fingerprint,
      reported: [phone.fingerprint, desktop.fingerprint],
    })

    const seen = await fabric.call({
      on: desktop.fingerprint,
      caller: phone.fingerprint,
      capability: 'agent',
      method: 'client.markSeen',
      payload: { sessionId: 'codex-1' },
      needed: { harness: 'codex' },
    })
    expect(seen.ok).toBe(true)
    expect(marks.at(-1)?.host).toBe(provider.fingerprint)
    expect(marks.at(-1)?.directCaller).not.toBe(phone.fingerprint)

    fabric.noteWindow(middle.fingerprint, 'codex-1', 12)
    fabric.openDetail(middle.fingerprint, 'codex-1')
    fabric.reconnect(middle.fingerprint)
    expect(fabric.window(middle.fingerprint, 'codex-1')).toEqual({ cursor: 12 })
    expect(fabric.detail(middle.fingerprint, 'codex-1')).toEqual({ open: true })

    fabric.revoke({ member: middle.fingerprint, origin: provider.fingerprint, capability: 'agent' })
    expect(fabric.offers(desktop.fingerprint).every((offer) => !offer.path.includes(middle.fingerprint))).toBe(true)
    const cut = await fabric.call({
      on: desktop.fingerprint,
      caller: phone.fingerprint,
      capability: 'agent',
      method: 'session.list',
      needed: { harness: 'claude' },
    })
    expect(cut.ok).toBe(false)
    if (!cut.ok) expect(cut.reason).toBe('not_granted')

    fabric.removeMember(other.fingerprint)
    const named = await fabric.call({
      on: provider.fingerprint,
      caller: desktop.fingerprint,
      capability: 'agent',
      method: 'session.send',
      payload: { text: 'hi' },
      reported: [other.fingerprint],
    })
    expect(named.ok).toBe(false)
    if (!named.ok) expect(named.reason).toBe('removed_member')

    const loop = [delegation(desktop, middle.fingerprint, 'agent', null), delegation(middle, desktop.fingerprint, 'agent', null)]
    expect(fabric.acceptOffer(desktop.fingerprint, loop)).toMatchObject({ ok: false, reason: 'loop' })
    const peers = createPassOnFabric({ verifier, roster })
    peers.grant({ member: middle.fingerprint, origin: desktop.fingerprint, capability: '*', scope: null, writtenBy: desktop.fingerprint })
    peers.grant({ member: desktop.fingerprint, origin: middle.fingerprint, capability: '*', scope: null, writtenBy: middle.fingerprint })
    expect(peers.acceptOffer(desktop.fingerprint, loop)).toMatchObject({ ok: false, reason: 'loop' })
    expect(peers.offers(desktop.fingerprint)).toEqual([])
    expect(peers.offers(middle.fingerprint)).toEqual([])
    const mutual = await peers.call({ on: desktop.fingerprint, caller: middle.fingerprint, capability: 'agent', method: 'session.list' })
    expect(mutual.ok).toBe(false)
    if (!mutual.ok) expect(mutual.reason).toBe('no_provider')

    expect(delegationAllowed(['*'], 'access')).toBe(false)
    expect(delegationAllowed(['access'], 'access')).toBe(true)
    const accessChain = [delegation(desktop, phone.fingerprint, 'access', null)]
    expect(fabric.acceptOffer(phone.fingerprint, accessChain)).toMatchObject({ ok: false, reason: 'access_not_passed' })
    fabric.grant({ member: desktop.fingerprint, origin: provider.fingerprint, capability: 'ai.provider', scope: null, writtenBy: provider.fingerprint })
    expect(fabric.acceptOffer(desktop.fingerprint, [delegation(provider, desktop.fingerprint, 'ai.provider', null)]).ok).toBe(true)
    const passed = await fabric.call({
      on: desktop.fingerprint,
      caller: phone.fingerprint,
      capability: 'ai.provider',
      method: 'speech.transcribe',
      payload: { audioBase64: Buffer.from('audio').toString('base64') },
    })
    expect(passed.ok).toBe(true)
    if (passed.ok) expect(passed.result).toMatchObject({ text: 'heard on the provider' })
    expect(heard).toBe(1)
    const refused = await fabric.call({
      on: desktop.fingerprint,
      caller: other.fingerprint,
      capability: 'ai.provider',
      method: 'speech.transcribe',
      payload: { audioBase64: Buffer.from('audio').toString('base64') },
    })
    expect(refused.ok).toBe(false)
    expect(heard).toBe(1)
  })

  it('serves the node phone entry without a desktop, and hides the rest', async () => {
    const uploads: Uint8Array[] = []
    const sent: string[] = []
    const entry = createNodePhoneEntry({
      sessions: [{ id: 's1', title: 'Notes', harness: 'codex', state: { status: 'idle', messages: [], custom: 'keep' } }],
      send: ({ text }) => {
        sent.push(text)
        return { ok: true }
      },
      upload: ({ bytes }) => {
        uploads.push(bytes)
        return { uploadId: 'up-1' }
      },
    })
    const restored = await entry.dispatch('session.restore', {})
    const listed = await entry.dispatch('session.list', {})
    expect(restored.result).toMatchObject({ projection: 'phone', sessions: [{ id: 's1', state: { custom: 'keep' }, projection: 'phone' }] })
    expect(listed.result).toMatchObject({ projection: 'phone' })
    const state = (restored.result as { sessions: Array<{ state: Record<string, unknown> }> }).sessions[0]!.state
    expect(state.status).toBeUndefined()
    expect(state.messages).toBeUndefined()
    const sentResult = await entry.dispatch('session.send', { sessionId: 's1', text: 'hello' })
    expect(sentResult.result).toMatchObject({ ok: true, projection: 'phone' })
    expect(sent).toEqual(['hello'])
    const uploaded = await entry.dispatch('session.attachment', { sessionId: 's1', name: 'note.txt', bytes: new Uint8Array([7, 8]) })
    expect(uploaded.result).toMatchObject({ uploadId: 'up-1', projection: 'phone', bytes: 2 })
    expect(uploads[0]).toEqual(new Uint8Array([7, 8]))
    expect(entry.entryPoints()).not.toContain('composer.open')
    expect(entry.entryPoints()).not.toContain('client.pairNode')
    const hidden = await entry.dispatch('composer.open', {})
    expect(hidden.error).toMatchObject({ code: 'not_found', details: { unsupported: true, method: 'composer.open' } })
  })

  it('transcribes for a granted member and does not serve the other AI methods', async () => {
    const audio = { audioBase64: Buffer.from('clip').toString('base64') }
    const granted = await dispatchRpc('speech.transcribe', audio, host([{ capability: 'ai.provider', scope: null }], () => 'from the model'))
    expect(granted.result).toEqual({ text: 'from the model' })
    const denied = await dispatchRpc('speech.transcribe', audio, host([] , () => 'should not run'))
    expect(denied.error).toMatchObject({ code: 'forbidden', message: 'not granted: ai.provider' })
    const missing = await dispatchRpc('speech.transcribe', audio, host([{ capability: 'ai.provider', scope: null }]))
    expect(missing.error).toMatchObject({ code: 'unavailable', message: 'no speech model' })
    for (const method of UNSERVED_AI_METHODS) {
      expect(SHARED_RPC_METHODS.has(method)).toBe(false)
      const result = await dispatchRpc(method, {}, host([{ capability: '*', scope: null }]))
      expect(result.error?.code).toBe('not_found')
    }
    const choices = dictationProviderChoices({
      local: { name: 'This Device', available: true },
      members: [{ id: 'studio', name: 'Studio', offers: true, granted: true }],
    })
    expect(choices.map((choice) => choice.available)).toEqual([true, true])
    const removed = dictationProviderChoices({
      local: { name: 'This Device', available: true },
      members: [{ id: 'studio', name: 'Studio', offers: true, granted: false }],
    })
    expect(removed[1]).toMatchObject({ available: false, reason: 'grant removed' })
  })

  it('groups a workspace by repository and names a device only when it is offline', () => {
    const groups = groupWorkspace([
      { id: 's1', title: 'Roster', repoIdentity: 'git@github.com:superone/app.git', projectName: 'app', deviceId: 'desk', deviceName: 'Studio', deviceOnline: true },
      { id: 's2', title: 'Notes', repoIdentity: 'git@github.com:superone/app.git', projectName: 'app', deviceId: 'laptop', deviceName: 'Laptop', deviceOnline: false },
    ], 'project')
    expect(groups).toHaveLength(1)
    expect(groups[0]).toMatchObject({ title: 'app', deviceState: 'mixed' })
    expect(groups[0]!.rows[0]).toEqual({ id: 's1', title: 'Roster' })
    expect(groups[0]!.rows[1]).toEqual({ id: 's2', title: 'Notes', deviceName: 'Laptop' })
    const enKeys = JSON.stringify(Object.keys(resources.en.translation.meshDevices))
    const zhKeys = JSON.stringify(Object.keys(resources.zh.translation.meshDevices))
    expect(zhKeys).toBe(enKeys)
    expect(resources.en.translation.meshDevices.dictation.unavailable).toBe('Unavailable')
    expect(resources.zh.translation.meshDevices.title.length).toBeGreaterThan(0)
  })
})

import * as modelCatalog from './harness-model-catalog'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SESSION_DURABLE_EVENT } from '@superone/shared/environment'
import { SESSION_AGENT_LAUNCHES_FIELD } from '@superone/shared/agent-types'
import { openNodeDatabase } from '../db/database'
import { EventLog } from './event-log'
import { ControlLeaseService } from './control-lease'
import { SessionRuntime } from './session-runtime'
import { HarnessManager } from './harness-manager'
import { ProviderStore } from '../provider/provider-store'
import { ProjectRegistry } from '../workspace/project-registry'
import { WorkspaceGitService } from '@superone/runtime/workspace/git-service'
import { normalizeNodeAgentSettings } from '@superone/runtime/settings'
import { createSessionProviderStore, type TurnRunner } from '@superone/runtime/session'
import { CollaborationService } from './collaboration'
import { forwardExternalMailboxCollab, nodeMailboxHost } from './collab-mailbox-forward'
import type { HostActionRequestFn, NodeCollabToolHandlers } from './host-action-mcp-core'
import { createSqliteSessionStore } from '@superone/runtime/session'
import type { NodeDatabase } from '../db/database'

function grantIdFor(db: NodeDatabase, launchId: string): string {
  const row = db
    .prepare(`SELECT credential_hash FROM session_collaboration_grants WHERE json_extract(config_json, '$.launchId') = ?`)
    .get(launchId) as { credential_hash: string }
  return row.credential_hash
}

const dirs: string[] = []
const collaborations: CollaborationService[] = []

afterEach(() => {
  for (const collab of collaborations.splice(0)) collab.dispose()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function bootCollab(opts?: { simulateReady?: boolean; turnRunner?: TurnRunner; defaultLaunchPreapprovalEnabled?: () => boolean; agentSettings?: () => ReturnType<typeof normalizeNodeAgentSettings> }) {
  const nodeHome = mkdtempSync(join(tmpdir(), 'collab-unit-'))
  dirs.push(nodeHome)
  const db = openNodeDatabase(join(nodeHome, 'state.sqlite'))
  const environmentId = 'env-test'
  const events = new EventLog(db, environmentId)
  const leases = new ControlLeaseService(db)
  const sessions = new SessionRuntime(db, events, leases, environmentId, opts?.turnRunner ?? (async ({ onDelta }) => {
    onDelta('ok')
    return { finalText: 'ok' }
  }))
  const harnesses = new HarnessManager(db)
  // listProfiles only offers agents this node can actually launch (same gate as
  // session.create). Without this the catalog is all-disabled and there are no
  // agents to collaborate with.
  if (opts?.simulateReady !== false) harnesses.enableSimulatedOverlay()
  const providers = new ProviderStore(db, join(nodeHome, 'secrets', 'provider.key'))
  const projects = new ProjectRegistry(db)
  const workspaceGit = new WorkspaceGitService(projects)
  const sessionProviders = createSessionProviderStore(db)
  const deps = {
    db,
    events,
    environmentId,
    sessions,
    harnesses,
    providers,
    projects,
    workspaceGit,
    sessionProviders,
    defaultLaunchPreapprovalEnabled: opts?.defaultLaunchPreapprovalEnabled ?? (() => true),
    ...(opts?.agentSettings ? { agentSettings: opts.agentSettings } : {}),
  }
  const collab = new CollaborationService(deps)
  collaborations.push(collab)
  return { db, sessions, collab, projects, providers, nodeHome, sessionProviders, harnesses, events, deps, leases }
}

describe('collaboration grants + mailbox', () => {
  it('discovers live harness catalogs for cold list-agents calls and reuses them', async () => {
    const { collab } = bootCollab()
    const probe = vi.spyOn(modelCatalog, 'listNodeLiveHarnessModels').mockImplementation(async ({ harness }) => {
      if (harness === 'acp') return [{ id: 'grok-full', name: 'Full', description: '', isDefault: true }]
      if (harness === 'claude') return [{
        id: 'opus', name: 'Opus 5.5', description: 'For complex work', supportsFastMode: true, isDefault: true,
        supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
      }]
      return []
    })
    const calls = (harness: string) => probe.mock.calls.filter((call) => call[0]?.harness === harness).length
    try {
      const profiles = await collab.discoverProfiles()
      const grok = profiles.find(profile => profile.harnessId === 'acp-grok')
      const claude = profiles.find(profile => profile.id === 'claude-base')
      const codex = profiles.find(profile => profile.id === 'codex-base')
      expect(grok?.models).toEqual([expect.objectContaining({ id: 'grok-full', name: 'Full' })])
      expect(grok?.defaultConfig.model).toBe('grok-full')
      expect(collab.listProfiles().find(profile => profile.id === grok?.id)?.models).toEqual(grok?.models)
      expect(claude?.models).toEqual([expect.objectContaining({
        id: 'opus', name: 'Opus 5.5', description: 'For complex work', supportsFastMode: true,
      })])
      expect(claude?.defaultConfig.model).toBe('opus')
      expect(claude?.models.map((model) => model.id)).not.toContain('claude-opus-5-5')
      expect(codex?.models.map((model) => model.id)).toContain('gpt-5.2')
      await collab.discoverProfiles()
      expect(calls('acp')).toBe(1)
      expect(calls('claude')).toBe(1)
      expect(calls('codex')).toBe(1)
      expect(probe.mock.calls.find((call) => call[0]?.harness === 'claude')?.[0]?.force).toBe(false)
      await collab.discoverProfiles(true)
      expect(calls('acp')).toBe(2)
      expect(calls('claude')).toBe(2)
      expect(calls('codex')).toBe(2)
      expect(probe.mock.calls.filter((call) => call[0]?.harness === 'claude').at(-1)?.[0]?.force).toBe(true)
    } finally { probe.mockRestore() }
  })

  it('lists the node Claude sandbox default and does not copy it onto Codex', () => {
    const { collab } = bootCollab({
      agentSettings: () => normalizeNodeAgentSettings({ claude: { sandboxMode: 'auto' } }),
    })
    expect(collab.listProfiles().find((profile) => profile.id === 'claude-base')?.defaultConfig.sandboxMode).toBe('auto')
    expect(collab.listProfiles().find((profile) => profile.id === 'codex-base')?.defaultConfig).not.toHaveProperty('sandboxMode')
  })

  it('requires user confirmation for defaults while default launch pre-approval is off', async () => {
    const { collab, sessions, projects, nodeHome } = bootCollab({ defaultLaunchPreapprovalEnabled: () => false })
    const parent = sessions.create({ projectId: projects.open(nodeHome).projectId, harnessId: 'claude', title: 'Parent' })
    const confirm = vi.spyOn(sessions, 'requestAgentsConfirm').mockResolvedValue({ action: 'decline' })
    const result = await collab.request({ parentSessionId: parent.sessionId, requireUserConfirm: true,
      launches: [{ agentId: 'claude-base', title: 'Worker - Implementer', summary: 'Build it' }] })
    expect(result.status).toBe('rejected')
    expect(confirm).toHaveBeenCalledOnce()
    expect(collab.listProfiles().find((profile) => profile.id === 'claude-base')?.followsDefaults).toBeUndefined()
  })

  it.each([false, true])('revokes a pending default launch grant when pre-approval is turned off, including form edits: %s', async (withFormEdits) => {
    let enabled = true
    const { collab, sessions, projects, nodeHome } = bootCollab({ defaultLaunchPreapprovalEnabled: () => enabled })
    const parent = sessions.create({ projectId: projects.open(nodeHome).projectId, harnessId: 'claude', title: 'Parent' })
    const result = await collab.request({ parentSessionId: parent.sessionId, requireUserConfirm: true,
      launches: [{ agentId: 'claude-base', title: 'Worker - Implementer', summary: 'Build it' }] })
    if (result.status !== 'approved') throw new Error('Expected approved')
    enabled = false
    await expect(collab.start({ callerSessionId: parent.sessionId, launchId: result.launches[0].launchId, task: 'Build it', ...(withFormEdits ? { formAnswers: { [SESSION_AGENT_LAUNCHES_FIELD]: JSON.stringify([{ config: { model: 'changed' } }]) } } : {}) })).rejects.toThrow(/pre-approval is turned off/)
  })

  it('uses a dynamic default Profile without MCP confirmation and refreshes the account at start', async () => {
    const { collab, sessions, projects, providers, nodeHome } = bootCollab()
    const parent = sessions.create({ projectId: projects.open(nodeHome).projectId, harnessId: 'claude', title: 'Parent' })
    const confirm = vi.spyOn(sessions, 'requestAgentsConfirm').mockResolvedValue({ action: 'decline' })
    const result = await collab.request({ parentSessionId: parent.sessionId, requireUserConfirm: true,
      launches: [{ agentId: 'claude-base', title: 'Worker - Implementer', summary: 'Build it' }] })
    expect(result.status).toBe('approved')
    expect(confirm).not.toHaveBeenCalled()
    expect(collab.listProfiles().find((profile) => profile.id === 'claude-base')?.followsDefaults).toBe(true)
    const credential = providers.createCredential({ platformId: 'anthropic', planId: 'api', name: 'New default', secret: 'sk-test' })
    providers.setBinding({ consumer: 'chat:claude', credentialId: credential.id })
    if (result.status !== 'approved') throw new Error('Expected approved')
    const started = await collab.start({ callerSessionId: parent.sessionId, launchId: result.launches[0].launchId, task: 'Build it' })
    expect(sessions.get(started.sessionId)?.apiProviderId).toBe(credential.id)
  })

  it('keeps default Profile overrides on the MCP confirmation path, including discarded unsafe fields', async () => {
    const { collab, sessions, projects, nodeHome } = bootCollab()
    const parent = sessions.create({ projectId: projects.open(nodeHome).projectId, harnessId: 'claude', title: 'Parent' })
    const confirm = vi.spyOn(sessions, 'requestAgentsConfirm').mockResolvedValue({ action: 'decline' })
    const result = await collab.request({ parentSessionId: parent.sessionId, requireUserConfirm: true,
      launches: [{ agentId: 'claude-base', title: 'Worker - Implementer', summary: 'Build it', config: { permissionMode: 'bypassPermissions' } }] })
    expect(result.status).toBe('rejected')
    expect(confirm).toHaveBeenCalledOnce()
  })

  it('does not persist a default Profile grant after cancellation', async () => {
    const { collab, sessions, projects, nodeHome, db } = bootCollab()
    const parent = sessions.create({ projectId: projects.open(nodeHome).projectId, harnessId: 'claude', title: 'Parent' })
    const controller = new AbortController()
    controller.abort()
    expect(await collab.request({ parentSessionId: parent.sessionId, requireUserConfirm: true, signal: controller.signal,
      launches: [{ agentId: 'claude-base', title: 'Worker - Implementer', summary: 'Build it' }] })).toEqual({ status: 'cancelled' })
    expect(db.prepare('SELECT COUNT(*) AS count FROM session_collaboration_grants').get()).toEqual({ count: 0 })
  })

  it('listProfiles returns session_providers base profiles when catalog is empty', () => {
    const { collab } = bootCollab()
    // openNodeDatabase seeds claude-base / codex-base / … via session_providers.
    const profiles = collab.listProfiles()
    expect(profiles.length).toBeGreaterThan(0)
    expect(profiles.some((p) => p.id === 'claude-base')).toBe(true)
  })

  // Desktop parity: the @codex popup is built from these ids, so a gap here is
  // an agent the user can name on desktop but not on a node.
  it('covers every harness the node can launch, cursor and dsh included', () => {
    const { collab } = bootCollab()
    const ids = collab.listProfiles().map((p) => p.id)
    expect(ids).toEqual(
      expect.arrayContaining(['claude-base', 'codex-base', 'opencode-base', 'cursor-base', 'dsh-base']),
    )
  })

  it('omits a harness this node cannot launch, matching session.create', () => {
    const { collab, harnesses } = bootCollab({ simulateReady: false })
    expect(collab.listProfiles()).toEqual([])
    harnesses.update('codex', { enabled: true, state: 'ready' })
    expect(collab.listProfiles().map((p) => p.id)).toEqual(['codex-base'])
  })

  it('names the ACP row after the agent behind it, not the protocol', () => {
    const { collab } = bootCollab()
    const acp = collab.listProfiles().find((p) => p.id === 'acp-grok')
    expect(acp).toMatchObject({
      harnessId: 'acp-grok',
      acpAgentId: 'grok-build',
      brandKey: 'acp-grok',
      name: 'Grok',
    })
  })

  // The bare `claude` alias row used to be listed next to `claude-base`, which
  // duplicated every agent in the @-mention popup. It is still ACCEPTED as an
  // agentId (see the grants test below, which launches with agentId 'claude').
  it('lists one row per agent, not a duplicate under the bare harness id', () => {
    const { collab } = bootCollab()
    expect(collab.listProfiles().filter((p) => p.harnessId === 'claude').map((p) => p.id))
      .toEqual(['claude-base'])
  })

  it('listProfiles exposes third-party API providers for claude and codex', () => {
    const { collab, providers } = bootCollab()
    const openai = providers.createCredential({
      platformId: 'openai',
      planId: 'api',
      name: 'work-key',
      secret: 'sk-test-openai-abcdef',
    })
    const anthropic = providers.createCredential({
      platformId: 'anthropic',
      planId: 'api',
      name: 'claude-key',
      secret: 'sk-ant-test-abcdef',
    })

    const profiles = collab.listProfiles()
    const claude = profiles.find((p) => p.harnessId === 'claude')
    const codex = profiles.find((p) => p.harnessId === 'codex')
    expect(claude).toBeTruthy()
    expect(codex).toBeTruthy()

    expect(claude!.apiProviders.some((p) => p.id === anthropic.id)).toBe(true)
    expect(claude!.apiProviders.find((p) => p.id === anthropic.id)).toMatchObject({
      name: expect.any(String),
      keyName: 'claude-key',
    })
    // OpenAI keys serve codex (and often claude via proxy) — at least codex must list them.
    expect(codex!.apiProviders.some((p) => p.id === openai.id)).toBe(true)
    expect(codex!.apiProviders.find((p) => p.id === openai.id)).toMatchObject({
      keyName: 'work-key',
      brand: 'openai',
    })
  })

  it('keeps the model and effort defaults of a custom provider row', () => {
    const { collab, sessionProviders } = bootCollab()
    const legacy = sessionProviders.create({ harnessId: 'claude', name: 'Legacy', config: { model: 'claude-sonnet-5-5', effort: 'low' } })
    expect(collab.listProfiles().find((p) => p.id === legacy.id)?.defaultConfig).toEqual({ model: 'claude-sonnet-5-5', effort: 'low' })
  })

  it('rejects an explicit launch effort the chosen model cannot carry', async () => {
    const { collab, sessions, projects, deps } = bootCollab()
    Object.assign(deps, { liveHarnessModels: { claude: [{ id: 'claude-sonnet-5-5', name: 'Sonnet 5.5', description: '', supportedEffortLevels: ['low', 'high'] }] } })
    const projectDir = mkdtempSync(join(tmpdir(), 'collab-effort-'))
    dirs.push(projectDir)
    const parent = sessions.create({ projectId: projects.open(projectDir).projectId, harnessId: 'claude', title: 'parent' })
    await expect(collab.request({
      parentSessionId: parent.sessionId,
      launches: [{ agentId: 'claude-base', title: 'Rex - Reviewer', summary: 'Review.', config: { model: 'claude-sonnet-5-5', effort: 'ultra' } }],
    })).rejects.toThrow(/config\.effort "ultra" is not supported by Claude model "claude-sonnet-5-5"/)
  })

  it('request creates durable grants; start is idempotent; send/retrieve advance cursor', async () => {
    const { collab, sessions, projects, db } = bootCollab()
    const projectDir = mkdtempSync(join(tmpdir(), 'collab-proj-'))
    dirs.push(projectDir)
    writeFileSync(join(projectDir, 'f'), '1')
    const project = projects.open(projectDir)
    const parent = sessions.create({
      projectId: project.projectId,
      harnessId: 'claude',
      title: 'parent',
    })

    const req = await collab.request({
      parentSessionId: parent.sessionId,
      launches: [
        {
          agentId: 'claude',
          title: 'Worker - Implementer',
          summary: 'Do the work.',
          config: { cwd: projectDir },
        },
      ],
    })
    expect(req.status).toBe('approved')
    if (req.status !== 'approved') throw new Error('expected approved')
    const { launchId } = req.launches[0]
    expect(req.next).toMatch(/session_collab_start/)
    const grantId = grantIdFor(db, launchId)
    const taskOf = () => (db
      .prepare(`SELECT task, child_session_id, credential_secret FROM session_collaboration_grants WHERE credential_hash = ?`)
      .get(grantId) as { task: string; child_session_id: string | null; credential_secret: string | null })
    // The brief arrives at start, not at request; no secret is stored.
    expect(taskOf()).toEqual({ task: '', child_session_id: null, credential_secret: null })

    await expect(collab.start({ callerSessionId: parent.sessionId, launchId }))
      .rejects.toThrow(/requires a non-empty task/)
    const started = await collab.start({ callerSessionId: parent.sessionId, launchId, task: 'Do the work' })
    expect(started.reused).toBe(false)
    expect(started.sessionId).toBeTruthy()
    expect(taskOf().task).toBe('Do the work')
    expect(sessions.getSystemPromptAppend(started.sessionId)).toContain(parent.sessionId)
    expect(sessions.get(started.sessionId)?.parentSessionId).toBe(parent.sessionId)
    const roots = sessions.list(project.projectId, { rootsOnly: true })
    expect(roots.some((row) => row.sessionId === started.sessionId)).toBe(false)
    expect(roots.find((row) => row.sessionId === parent.sessionId)?.childCount).toBe(1)
    // The brief reads as a task from the parent session, as on the desktop.
    expect(sessions.listMessages({ sessionId: started.sessionId }).messages[0]).toMatchObject({
      role: 'user',
      metadata: { source: 'collaboration', collaboration: { kind: 'initial_task', fromSessionTitle: 'parent' } },
    })

    // launchIds are scoped to the requesting session.
    await expect(collab.start({ callerSessionId: started.sessionId, launchId, task: 'x' }))
      .rejects.toThrow(/No approved launch/)
    const again = await collab.start({ callerSessionId: parent.sessionId, launchId, task: 'Different brief' })
    expect(again.reused).toBe(true)
    expect(again.sessionId).toBe(started.sessionId)
    expect(taskOf().task).toBe('Do the work')

    // launch.config must not elevate permissionMode via request spread
    const escalated = await collab.request({
      parentSessionId: parent.sessionId,
      launches: [
        {
          agentId: 'claude',
          title: 'E - R',
          summary: 'Summary.',
          config: {
            cwd: projectDir,
            permissionMode: 'bypassPermissions',
            sandboxMode: 'off',
          },
        },
      ],
    })
    if (escalated.status !== 'approved') throw new Error('expected approved')
    const escalatedStarted = await collab.start({
      callerSessionId: parent.sessionId,
      launchId: escalated.launches[0].launchId,
      task: 'escalate',
    })
    const child = sessions.get(escalatedStarted.sessionId)
    expect(child?.permissionMode === 'bypassPermissions').toBe(false)
    expect(escalatedStarted.config.permissionMode).toBe('default')
    expect(escalatedStarted.config.sandboxMode).toBe('off')

    const sent = collab.send({
      sessionId: parent.sessionId,
      to: started.sessionId,
      content: 'hello child',
      clientMessageId: 'c1',
    })
    expect(sent.reused).toBe(false)
    expect(sent.to).toMatchObject({ sessionId: started.sessionId, relation: 'child' })
    expect(sent.sequence).toBe(1)

    const sentDup = collab.send({
      sessionId: parent.sessionId,
      to: started.sessionId,
      content: 'hello child',
      clientMessageId: 'c1',
    })
    expect(sentDup.reused).toBe(true)
    expect(sentDup.messageId).toBe(sent.messageId)
    expect(db.prepare('SELECT state, attempts FROM collaboration_wakes WHERE notification_id = ?')
      .get(`collab-message:${sent.messageId}`)).toMatchObject({ state: 'queued', attempts: 0 })
    expect(db.prepare('SELECT notification_id FROM collaboration_wakes WHERE notification_id = ?')
      .all(`collab-message:${sent.messageId}`)).toHaveLength(1)

    const retrieved = collab.retrieve({
      sessionId: started.sessionId,
      max: 5,
    })
    expect(retrieved.status).toBe('messages')
    expect(retrieved.messages).toHaveLength(1)
    expect(retrieved.messages[0].content).toBe('hello child')
    expect(retrieved.messages[0].from).toMatchObject({ sessionId: parent.sessionId, relation: 'parent' })

    const empty = collab.retrieve({ sessionId: started.sessionId })
    expect(empty.status).toBe('empty')
    expect(empty.peers).toEqual([expect.objectContaining({ sessionId: parent.sessionId, relation: 'parent' })])

    // Cursor row persisted.
    const cursor = db
      .prepare(
        `SELECT last_sequence FROM session_collaboration_cursors
         WHERE credential_hash = ? AND session_id = ?`,
      )
      .get(grantId, started.sessionId) as { last_sequence: number }
    expect(cursor.last_sequence).toBe(1)
  })

  it('withdraws queued wakes for mail one retrieve already read', async () => {
    const releases: Array<() => void> = []
    const { collab, sessions, projects, db } = bootCollab({
      turnRunner: ({ onInputAccepted }) => new Promise((resolve) => {
        onInputAccepted?.()
        releases.push(() => resolve({ finalText: 'ok' }))
      }),
    })
    const projectDir = mkdtempSync(join(tmpdir(), 'collab-wake-'))
    dirs.push(projectDir)
    writeFileSync(join(projectDir, 'f'), '1')
    const project = projects.open(projectDir)
    const parent = sessions.create({ projectId: project.projectId, harnessId: 'claude', title: 'parent' })
    const requested = await collab.request({
      parentSessionId: parent.sessionId,
      launches: [{ agentId: 'claude', title: 'Worker - Implementer', summary: 'Do the work.', config: { cwd: projectDir } }],
    })
    if (requested.status !== 'approved') throw new Error('expected approved')
    const starting = collab.start({ callerSessionId: parent.sessionId, launchId: requested.launches[0].launchId, task: 'Do the work' })
    const childId = await vi.waitFor(async () => {
      const child = sessions.list(project.projectId).find((row) => row.sessionId !== parent.sessionId)
      if (!child || sessions.get(child.sessionId)?.status !== 'streaming') throw new Error('child not streaming')
      return child.sessionId
    })
    const wakeState = (messageId: string) => (db.prepare(
      'SELECT state FROM collaboration_wakes WHERE session_id = ? AND notification_id = ?',
    ).get(childId, `collab-message:${messageId}`) as { state: string }).state

    const ids = ['one', 'two', 'three'].map((content) => collab.send({
      sessionId: parent.sessionId, to: childId, content,
    }).messageId)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(ids.map(wakeState)).toEqual(['queued', 'queued', 'queued'])

    const read = collab.retrieve({ sessionId: childId })
    expect(read.messages.map((message) => message.messageId)).toEqual(ids)
    expect(ids.map(wakeState)).toEqual(['cancelled', 'cancelled', 'cancelled'])

    const later = collab.send({ sessionId: parent.sessionId, to: childId, content: 'later' }).messageId
    expect(wakeState(later)).toBe('queued')
    releases[0]!()
    await starting
    await vi.waitFor(() => expect(wakeState(later)).toBe('admitted'))
    expect(ids.map(wakeState)).toEqual(['cancelled', 'cancelled', 'cancelled'])
    await vi.waitFor(() => expect(releases.length).toBe(2))
    releases[1]!()
  })

  it('nests a Codex spawn under its parent and keeps a handoff at the root', async () => {
    const { collab, sessions, projects } = bootCollab()
    const projectDir = mkdtempSync(join(tmpdir(), 'collab-codex-'))
    dirs.push(projectDir)
    writeFileSync(join(projectDir, 'f'), '1')
    const project = projects.open(projectDir)
    const parent = sessions.create({ projectId: project.projectId, harnessId: 'codex', title: 'parent' })
    const requested = await collab.request({
      parentSessionId: parent.sessionId,
      launches: [{
        agentId: 'codex-base',
        title: 'Worker - Implementer',
        summary: 'Do the work.',
        config: { cwd: projectDir, permissionMode: 'bypassPermissions' },
      }],
    })
    if (requested.status !== 'approved') throw new Error('expected approved')
    const started = await collab.start({
      callerSessionId: parent.sessionId,
      launchId: requested.launches[0].launchId,
      task: 'Do the work',
    })
    const child = sessions.get(started.sessionId)
    expect(child?.harnessId).toBe('codex')
    expect(child?.parentSessionId).toBe(parent.sessionId)
    // A requested bypass is stripped, so the child keeps the safe preset rather than full access.
    expect(child?.permissionPreset).toBe('default')
    expect(child?.permissionMode).not.toBe('bypassPermissions')

    const handoff = await collab.request({
      parentSessionId: parent.sessionId,
      launches: [{ mode: 'handoff', agentId: 'codex-base', title: 'Handoff - Implementer', summary: 'Take it.', config: { cwd: projectDir } }],
    })
    if (handoff.status !== 'approved') throw new Error('expected approved')
    const handed = await collab.start({
      callerSessionId: parent.sessionId,
      launchId: handoff.launches[0].launchId,
      task: 'Take it',
    })
    expect(sessions.get(handed.sessionId)?.parentSessionId).toBeUndefined()
    const roots = sessions.list(project.projectId, { rootsOnly: true }).map((row) => row.sessionId)
    expect(roots).toContain(parent.sessionId)
    expect(roots).toContain(handed.sessionId)
    expect(roots).not.toContain(started.sessionId)
  })

  it('keeps new mail queued after a native turn error and resumes only on confirmed completion', async () => {
    const { collab, sessions, projects, db, events, nodeHome } = bootCollab()
    const project = projects.open(nodeHome)
    const parent = sessions.create({ projectId: project.projectId, harnessId: 'claude', title: 'parent' })
    const peer = sessions.create({ projectId: project.projectId, harnessId: 'claude', title: 'peer' })
    const request = await collab.request({ parentSessionId: parent.sessionId,
      launches: [{ mode: 'link', sessionId: peer.sessionId, summary: 'Sync' }] })
    if (request.status !== 'approved') throw new Error('expected approval')
    await collab.start({ callerSessionId: parent.sessionId, launchId: request.launches[0].launchId })
    await vi.waitFor(() => expect(db.prepare("SELECT state FROM collaboration_wakes WHERE notification_id LIKE 'collab-link:%'").get())
      .toMatchObject({ state: 'admitted' }))
    events.appendSession({ sessionId: peer.sessionId, eventType: SESSION_DURABLE_EVENT.turnError, payload: { message: 'unavailable' } })
    const sent = collab.send({ sessionId: parent.sessionId, to: peer.sessionId, content: 'pending update' })
    const state = () => db.prepare('SELECT state, attempts FROM collaboration_wakes WHERE notification_id = ?').get(`collab-message:${sent.messageId}`)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(state()).toMatchObject({ state: 'queued', attempts: 0 })
    events.appendSession({ sessionId: peer.sessionId, eventType: SESSION_DURABLE_EVENT.statusChanged, payload: { status: 'idle' } })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(state()).toMatchObject({ state: 'queued', attempts: 0 })
    events.appendSession({ sessionId: peer.sessionId, eventType: SESSION_DURABLE_EVENT.turnCompleted, payload: { status: 'idle' } })
    await vi.waitFor(() => expect(state()).toMatchObject({ state: 'admitted', attempts: 1 }))
  })

  it.each([false, true])('tracks CLI input acceptance before a harness failure (accepted=%s)', async (accepted) => {
    let input!: Parameters<TurnRunner>[0]
    let fail!: (error: Error) => void
    const { collab, sessions, projects, nodeHome, db, events } = bootCollab({
      turnRunner: async (args) => { input = args; return new Promise((_resolve, reject) => { fail = reject }) },
    })
    const project = projects.open(nodeHome)
    const parent = sessions.create({ projectId: project.projectId, harnessId: 'claude' })
    const child = sessions.create({ projectId: project.projectId, harnessId: 'claude' })
    const request = await collab.request({ parentSessionId: parent.sessionId,
      launches: [{ mode: 'link', sessionId: child.sessionId, summary: 'Sync' }] })
    if (request.status !== 'approved') throw new Error('expected approval')
    await collab.start({ callerSessionId: parent.sessionId, launchId: request.launches[0].launchId })
    await vi.waitFor(() => expect(input).toBeDefined())
    const row = () => db.prepare('SELECT state, last_error FROM collaboration_wakes').get()
    expect(row()).not.toMatchObject({ state: 'admitted' })
    if (accepted) {
      events.appendSession({ sessionId: child.sessionId, eventType: SESSION_DURABLE_EVENT.turnInterrupted,
        payload: { reason: 'client_interrupt' } })
      expect(() => input.onInputAccepted?.()).not.toThrow()
      expect(row()).toMatchObject({ state: 'admitted' })
    }
    fail(new Error('harness spawn failed'))
    await vi.waitFor(() => expect(sessions.get(child.sessionId)?.status).toBe('error'))
    await vi.waitFor(() => expect(row()).toMatchObject(accepted
      ? { state: 'admitted', last_error: null } : { state: 'queued', last_error: 'harness spawn failed' }))
    expect(sessions.get(child.sessionId)?.transcript).toHaveLength(0)
  })

  it.each(['node_restart', 'client_interrupt'] as const)('restores notification admission according to persisted %s provenance', async (reason) => {
    const first = bootCollab({ turnRunner: async ({ signal, onInputAccepted }) => new Promise((resolve) => {
      onInputAccepted?.()
      signal.addEventListener('abort', () => resolve({ finalText: '' }), { once: true })
    }) })
    const { db, sessions, projects, collab, nodeHome, deps } = first
    const project = projects.open(nodeHome)
    const parent = sessions.create({ projectId: project.projectId, harnessId: 'claude', title: 'parent' })
    const child = sessions.create({ projectId: project.projectId, harnessId: 'claude', title: 'child' })
    const request = await collab.request({ parentSessionId: parent.sessionId,
      launches: [{ mode: 'link', sessionId: child.sessionId, summary: 'Sync' }] })
    if (request.status !== 'approved') throw new Error('expected approval')
    await collab.start({ callerSessionId: parent.sessionId, launchId: request.launches[0].launchId })
    await vi.waitFor(() => expect(db.prepare("SELECT state FROM collaboration_wakes WHERE notification_id LIKE 'collab-link:%'").get())
      .toMatchObject({ state: 'admitted' }))
    expect(sessions.get(child.sessionId)?.status).toBe('streaming')
    collab.dispose()
    if (reason === 'client_interrupt') {
      // Stop while collaboration is offline, so startup must use the durable
      // reason rather than a pause observed by a running service.
      const lease = first.leases.acquire({ resource: { environmentId: deps.environmentId, sessionId: child.sessionId },
        holderClientId: 'client', ttlMs: 30_000 })
      sessions.interrupt(child.sessionId, { clientSessionId: 'client' }, lease.leaseId, lease.generation)
      await vi.waitFor(() => expect(db.prepare(`SELECT payload_json FROM environment_events
        WHERE aggregate_id = ? AND event_type = ? ORDER BY sequence DESC LIMIT 1`)
        .get(child.sessionId, SESSION_DURABLE_EVENT.turnInterrupted)).toMatchObject({ payload_json: expect.stringContaining('client_interrupt') }))
    }
    const events = new EventLog(db, deps.environmentId)
    const restartedSessions = new SessionRuntime(db, events, new ControlLeaseService(db), deps.environmentId,
      async ({ onDelta }) => { onDelta('resumed'); return { finalText: 'resumed' } })
    expect(restartedSessions.get(child.sessionId)?.status).toBe('interrupted')
    const restarted = new CollaborationService({ ...deps, events, sessions: restartedSessions })
    collaborations.push(restarted)
    const sent = restarted.send({ sessionId: parent.sessionId, to: child.sessionId, content: 'continue with this new input' })
    const row = () => db.prepare('SELECT state, attempts FROM collaboration_wakes WHERE notification_id = ?')
      .get(`collab-message:${sent.messageId}`)
    if (reason === 'node_restart') await vi.waitFor(() => expect(row()).toMatchObject({ state: 'admitted' }))
    else {
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(row()).toMatchObject({ state: 'queued', attempts: 0 })
    }
  })

  it('rejects send to a session that is not a collaboration peer', async () => {
    const { collab, sessions, projects } = bootCollab()
    const projectDir = mkdtempSync(join(tmpdir(), 'collab-proj2-'))
    dirs.push(projectDir)
    writeFileSync(join(projectDir, 'f'), '1')
    const project = projects.open(projectDir)
    const parent = sessions.create({ projectId: project.projectId, harnessId: 'claude' })
    const stranger = sessions.create({ projectId: project.projectId, harnessId: 'claude' })
    const req = await collab.request({
      parentSessionId: parent.sessionId,
      launches: [
        {
          agentId: 'claude',
          title: 'A - R',
          summary: 'Summary.',
          config: { cwd: projectDir },
        },
      ],
    })
    if (req.status !== 'approved') throw new Error('expected approved')
    const child = await collab.start({ callerSessionId: parent.sessionId, launchId: req.launches[0].launchId, task: 't' })
    expect(() =>
      collab.send({
        sessionId: stranger.sessionId,
        to: child.sessionId,
        content: 'nope',
      }),
    ).toThrow(/not one of your collaboration peers/)
    expect(() => collab.retrieve({ sessionId: stranger.sessionId, from: [parent.sessionId] }))
      .toThrow(/Not your collaboration peers/)
  })

  it('link mode binds an existing peer without system-prompt injection', async () => {
    const { collab, sessions, projects, db } = bootCollab()
    const projectDir = mkdtempSync(join(tmpdir(), 'collab-link-'))
    dirs.push(projectDir)
    writeFileSync(join(projectDir, 'f'), '1')
    const project = projects.open(projectDir)
    const parent = sessions.create({
      projectId: project.projectId,
      harnessId: 'claude',
      title: 'initiator',
    })
    const peer = sessions.create({
      projectId: project.projectId,
      harnessId: 'claude',
      title: 'existing peer',
    })

    const req = await collab.request({
      parentSessionId: parent.sessionId,
      launches: [
        {
          mode: 'link',
          sessionId: peer.sessionId,
          summary: 'Sync with existing peer',
        },
      ],
    })
    expect(req.status).toBe('approved')
    if (req.status !== 'approved') throw new Error('expected approved')
    const grant = req.launches[0]
    expect(grant.mode).toBe('link')
    expect(grant.sessionId).toBe(peer.sessionId)

    // Peer is already bound at approve; no system prompt yet or after start.
    expect(sessions.getSystemPromptAppend(peer.sessionId)).toBeUndefined()

    expect(() =>
      collab.send({
        sessionId: parent.sessionId,
        to: peer.sessionId,
        content: 'too early',
      }),
    ).toThrow(/not one of your collaboration peers/i)

    const linked = await collab.start({
      callerSessionId: parent.sessionId,
      launchId: grant.launchId,
      task: 'Please confirm the API shape.',
    })
    expect(linked.status).toBe('linked')
    expect(linked.mode).toBe('link')
    expect(linked.sessionId).toBe(peer.sessionId)
    expect(sessions.getSystemPromptAppend(peer.sessionId)).toBeUndefined()

    collab.rehydrateSystemPrompts()
    expect(sessions.getSystemPromptAppend(peer.sessionId)).toBeUndefined()

    const row = db
      .prepare(`SELECT kind, started_at FROM session_collaboration_grants WHERE credential_hash = ?`)
      .get(grantIdFor(db, grant.launchId)) as { kind: string; started_at: string | null }
    expect(row.kind).toBe('link')
    expect(row.started_at).toBeTruthy()

    const sent = collab.send({
      sessionId: parent.sessionId,
      to: peer.sessionId,
      content: 'hello peer',
    })
    expect(sent.status).toBe('sent')

    const retrieved = collab.retrieve({ sessionId: peer.sessionId })
    expect(retrieved.peers).toEqual([expect.objectContaining({ sessionId: parent.sessionId, relation: 'link' })])
    expect(retrieved.status).toBe('messages')
    expect(retrieved.messages.map((m) => m.content)).toEqual(['Please confirm the API shape.', 'hello peer'])
  })

  /**
   * Remote-node parity for handoff. Without it a remote session's handoff would
   * silently fall back to spawn — a nested child with a mailbox.
   */
  it('handoff creates a sibling session with no collaboration prompt, no endpoint row, no mailbox', async () => {
    const { collab, sessions, projects, db } = bootCollab()
    const projectDir = mkdtempSync(join(tmpdir(), 'collab-handoff-'))
    dirs.push(projectDir)
    writeFileSync(join(projectDir, 'f'), '1')
    const project = projects.open(projectDir)
    const parent = sessions.create({
      projectId: project.projectId,
      harnessId: 'claude',
      title: 'Migration phase 1',
    })

    const req = await collab.request({
      parentSessionId: parent.sessionId,
      launches: [
        {
          mode: 'handoff',
          agentId: 'claude',
          title: 'Dana - Implementer',
          summary: 'Summary.',
          config: { cwd: projectDir },
        },
      ],
    })
    if (req.status !== 'approved') throw new Error('expected approved')
    const grant = req.launches[0]
    expect(grant.mode).toBe('handoff')

    const start = () => collab.start({ callerSessionId: parent.sessionId, launchId: grant.launchId, task: 'Finish phase 2.' })
    const started = await start()
    expect(started).toMatchObject({ status: 'started', mode: 'handoff', reused: false })
    expect(sessions.getSystemPromptAppend(started.sessionId)).toBeUndefined()
    collab.rehydrateSystemPrompts()
    expect(sessions.getSystemPromptAppend(started.sessionId)).toBeUndefined()

    // Sibling, not endpoint: child_session_id stays free so parent→child queries
    // skip it and it can still be linked/spawned against later.
    const row = db
      .prepare(`SELECT kind, child_session_id, config_json FROM session_collaboration_grants WHERE credential_hash = ?`)
      .get(grantIdFor(db, grant.launchId)) as { kind: string; child_session_id: string | null; config_json: string }
    expect(row.kind).toBe('handoff')
    expect(row.child_session_id).toBeNull()
    expect(JSON.parse(row.config_json).handoffSessionId).toBe(started.sessionId)

    const again = await start()
    expect(again).toMatchObject({ reused: true, sessionId: started.sessionId })

    expect(() =>
      collab.send({
        sessionId: parent.sessionId,
        to: started.sessionId,
        content: 'follow-up?',
      }),
    ).toThrow(/one-way/i)
    expect(() => collab.send({ sessionId: started.sessionId, to: parent.sessionId, content: 'hi' }))
      .toThrow(/one-way/i)
    expect(collab.retrieve({ sessionId: started.sessionId }).peers).toEqual([])

    // The grant is not FK-linked to the sibling, so a retry after deletion is reachable.
    sessions.remove(started.sessionId)
    await expect(start()).rejects.toThrow(/no longer exists/i)
  })
})

describe('a session linked from another machine', () => {
  function boot() {
    const booted = bootCollab()
    const projectDir = mkdtempSync(join(tmpdir(), 'collab-proj-'))
    dirs.push(projectDir)
    const projectId = booted.projects.open(projectDir).projectId
    return { ...booted, projectDir, projectId }
  }

  it('records each link once and keeps it across a restart', () => {
    const { collab, sessions, projectId, nodeHome } = boot()
    const session = sessions.create({ projectId, harnessId: 'claude' })
    collab.linkExternalPeer({ sessionId: session.sessionId, peerSessionId: 'desktop-a', grantId: 'grant-a' })
    collab.linkExternalPeer({ sessionId: session.sessionId, peerSessionId: 'desktop-a', grantId: 'grant-a' })
    collab.linkExternalPeer({ sessionId: session.sessionId, peerSessionId: 'desktop-b', grantId: 'grant-b' })
    const expected = [
      { sessionId: 'desktop-a', grantId: 'grant-a' },
      { sessionId: 'desktop-b', grantId: 'grant-b' },
    ]
    expect(sessions.get(session.sessionId)?.externalLinks).toEqual(expected)
    expect(createSqliteSessionStore(openNodeDatabase(join(nodeHome, 'state.sqlite'))).loadAll()
      .find((row) => row.sessionId === session.sessionId)?.externalLinks).toEqual(expected)
  })

  it('refuses a session with channels on its own machine, an unknown one and a bot\'s', async () => {
    const { collab, sessions, projectId, projectDir } = boot()
    const parent = sessions.create({ projectId, harnessId: 'claude', title: 'parent' })
    const req = await collab.request({
      parentSessionId: parent.sessionId,
      launches: [{ agentId: 'claude', title: 'Worker', summary: 'Do it.', config: { cwd: projectDir } }],
    })
    if (req.status !== 'approved') throw new Error('expected approved')
    await collab.start({ callerSessionId: parent.sessionId, launchId: req.launches[0].launchId, task: 'Do it' })

    expect(() => collab.linkExternalPeer({ sessionId: parent.sessionId, peerSessionId: 'desktop', grantId: 'g' }))
      .toThrow(/already collaborates with sessions on its own machine/)
    expect(() => collab.linkExternalPeer({ sessionId: 'missing', peerSessionId: 'desktop', grantId: 'g' }))
      .toThrow(/Unknown session/)
    const bot = sessions.create({ projectId, harnessId: 'claude', botOwner: { botId: 'bot-1', role: 'home' } })
    expect(() => collab.linkExternalPeer({ sessionId: bot.sessionId, peerSessionId: 'desktop', grantId: 'g' }))
      .toThrow(/bot's session/)
  })

  it('cannot be linked from this machine: its mailbox is elsewhere', async () => {
    const { collab, sessions, projectId } = boot()
    const linked = sessions.create({ projectId, harnessId: 'claude' })
    collab.linkExternalPeer({ sessionId: linked.sessionId, peerSessionId: 'desktop', grantId: 'g' })
    const local = sessions.create({ projectId, harnessId: 'claude' })
    await expect(collab.request({
      parentSessionId: local.sessionId,
      launches: [{ mode: 'link', sessionId: linked.sessionId, summary: 'Sync' }],
    })).rejects.toThrow(/holds its mailbox/)
  })
})

describe('a session sharing its mailbox with its desktop', () => {
  it('is linked from a session on this node, and the link carries mail both ways without the desktop', async () => {
    const { collab, sessions, projects } = bootCollab()
    const projectDir = mkdtempSync(join(tmpdir(), 'collab-link-'))
    dirs.push(projectDir)
    const projectId = projects.open(projectDir).projectId
    const initiator = sessions.create({ projectId, harnessId: 'claude', title: 'initiator' })
    const shared = sessions.create({ projectId, harnessId: 'claude', title: 'shared' })
    sessions.setMailboxHost(shared.sessionId, { clientSessionId: 'desk-1' })

    const req = await collab.request({ parentSessionId: initiator.sessionId, launches: [{ mode: 'link', sessionId: shared.sessionId, summary: 'Sync' }] })
    if (req.status !== 'approved') throw new Error('expected approved')
    await collab.start({ callerSessionId: initiator.sessionId, launchId: req.launches[0].launchId, task: 'Confirm the API shape.' })

    // The shared session's tools, as its node serves them; the desktop holds nothing of this link.
    const requestHostAction = vi.fn<HostActionRequestFn>(async () => ({
      actionId: 'a1', state: 'succeeded',
      result: { content: [{ type: 'text', text: JSON.stringify({ status: 'empty', messages: [], peers: [] }) }] },
    }) as never)
    const local = {
      listAgents: () => [],
      request: async () => ({}),
      start: async () => ({}),
      send: async (sessionId: string, args: unknown) => collab.send({ sessionId, ...(args as { to?: string; content: string }) }),
      retrieve: async (sessionId: string, args: unknown) => collab.retrieve({ sessionId, ...(args as { from?: string[] }) }),
    } as NodeCollabToolHandlers
    const tools = forwardExternalMailboxCollab(local, requestHostAction, (id) => (sessions.get(id)?.mailboxHost ? 'host' : null), nodeMailboxHost({
      environmentId: 'env-test',
      meshEnabled: () => true,
      session: (id) => sessions.get(id),
      hasChannels: (id) => collab.hasChannels(id),
      hasPeer: (id, peer) => collab.hasPeer(id, peer),
      hasLaunch: (id, launchId) => collab.hasLaunch(id, launchId),
      isSpawnChild: (id) => collab.isSpawnChild(id),
      setMailboxHost: (id, host) => sessions.setMailboxHost(id, host),
    }))

    const read = await tools.retrieve(shared.sessionId, {}) as { messages: Array<{ content: string }>; peers: Array<{ sessionId: string }>; unavailable?: string }
    expect(read.unavailable).toMatch(/could not be read now/)
    expect(read.messages.map((message) => message.content)).toEqual(['Confirm the API shape.'])
    expect(read.peers).toEqual([expect.objectContaining({ sessionId: initiator.sessionId, relation: 'link' })])
    const sent = await tools.send(shared.sessionId, { to: initiator.sessionId, content: 'Shape confirmed' }) as { status: string }
    expect(sent.status).toBe('sent')
    // No desktop controls the session in this test, so the desktop's part is reported unreadable; the link needs none of it.
    expect(requestHostAction).not.toHaveBeenCalled()
    expect(collab.retrieve({ sessionId: initiator.sessionId }).messages.map((message) => message.content)).toEqual(['Shape confirmed'])
  })
})

describe('continuing a session in a new one', () => {
  async function spawnChild() {
    const booted = bootCollab()
    const projectDir = mkdtempSync(join(tmpdir(), 'collab-proj-'))
    dirs.push(projectDir)
    const project = booted.projects.open(projectDir)
    const parent = booted.sessions.create({ projectId: project.projectId, harnessId: 'claude', title: 'parent' })
    const req = await booted.collab.request({
      parentSessionId: parent.sessionId,
      launches: [{ agentId: 'claude', title: 'Worker - Implementer', summary: 'Do it.', config: { cwd: projectDir } }],
    })
    if (req.status !== 'approved') throw new Error('expected approved')
    const child = await booted.collab.start({ callerSessionId: parent.sessionId, launchId: req.launches[0].launchId, task: 'Do it' })
    const create = () => booted.sessions.create({ projectId: project.projectId, harnessId: 'claude', title: 'next' })
    return { ...booted, parent, childId: child.sessionId, launchId: req.launches[0].launchId, create }
  }

  it('moves a child\'s channel and prompt to its successor', async () => {
    const { collab, sessions, parent, childId, create } = await spawnChild()
    await vi.waitFor(() => expect(sessions.get(childId)?.status).not.toBe('streaming'))
    const successor = create()

    collab.assertContinuable(childId)
    collab.continueSession(childId, successor.sessionId)

    expect(sessions.getSystemPromptAppend(successor.sessionId)).toContain(parent.sessionId)
    expect(sessions.getSystemPromptAppend(childId)).toBeUndefined()
    // The parent still names the old child; the message reaches the successor.
    collab.send({ sessionId: parent.sessionId, to: childId, content: 'more work' })
    const read = collab.retrieve({ sessionId: successor.sessionId })
    expect(read.messages.map((message) => message.content)).toEqual(['more work'])
    expect(() => collab.assertContinuable(childId)).toThrow(/already continued/)
  })

  it('makes the successor the child of a parent on another machine', async () => {
    const { collab, sessions, projects } = bootCollab()
    const projectDir = mkdtempSync(join(tmpdir(), 'collab-proj-'))
    dirs.push(projectDir)
    const projectId = projects.open(projectDir).projectId
    const child = sessions.create({ projectId, harnessId: 'claude', externalParent: { sessionId: 'desktop-parent' } })
    const successor = sessions.create({ projectId, harnessId: 'claude' })

    collab.continueSession(child.sessionId, successor.sessionId)

    expect(sessions.get(successor.sessionId)?.externalParent).toEqual({ sessionId: 'desktop-parent' })
    expect(sessions.getSystemPromptAppend(successor.sessionId)).toContain('desktop-parent')
    expect(sessions.get(child.sessionId)?.externalParent).toBeNull()
    expect(sessions.getSystemPromptAppend(child.sessionId)).toBeUndefined()
  })

  it('moves the links of a session on another machine to its successor', () => {
    const { collab, sessions, projects } = bootCollab()
    const projectDir = mkdtempSync(join(tmpdir(), 'collab-proj-'))
    dirs.push(projectDir)
    const projectId = projects.open(projectDir).projectId
    const linked = sessions.create({ projectId, harnessId: 'claude' })
    collab.linkExternalPeer({ sessionId: linked.sessionId, peerSessionId: 'desktop-peer', grantId: 'grant-1' })
    const successor = sessions.create({ projectId, harnessId: 'claude' })

    collab.continueSession(linked.sessionId, successor.sessionId)

    expect(sessions.get(successor.sessionId)?.externalLinks).toEqual([{ sessionId: 'desktop-peer', grantId: 'grant-1' }])
    expect(sessions.get(linked.sessionId)?.externalLinks).toEqual([])
    // A link never brings a collaboration prompt.
    expect(sessions.getSystemPromptAppend(successor.sessionId)).toBeUndefined()
  })

  it('gives its successor the desktop holding its mail from other machines, and its children here', async () => {
    const { collab, sessions, parent, childId, launchId, create } = await spawnChild()
    await vi.waitFor(() => expect(sessions.get(childId)?.status).not.toBe('streaming'))
    sessions.setMailboxHost(parent.sessionId, { clientSessionId: 'desk-1', forwardedLaunchIds: ['l-desk'] })
    expect(collab.hasPeer(parent.sessionId, childId)).toBe(true)
    expect(collab.hasLaunch(parent.sessionId, launchId)).toBe(true)
    expect(collab.hasLaunch(parent.sessionId, 'launched-elsewhere')).toBe(false)
    expect(collab.isSpawnChild(childId)).toBe(true)
    expect(collab.isSpawnChild(parent.sessionId)).toBe(false)
    const successor = create()

    collab.continueSession(parent.sessionId, successor.sessionId)

    expect(sessions.get(successor.sessionId)?.mailboxHost).toEqual({ clientSessionId: 'desk-1', forwardedLaunchIds: ['l-desk'] })
    expect(sessions.get(parent.sessionId)?.mailboxHost).toBeNull()
    expect(collab.hasPeer(successor.sessionId, childId)).toBe(true)
    expect(collab.hasPeer(parent.sessionId, childId)).toBe(false)
    expect(collab.hasLaunch(successor.sessionId, launchId)).toBe(true)
  })

  it('refuses a session that no longer exists', async () => {
    const { collab } = await spawnChild()
    expect(() => collab.assertContinuable('missing')).toThrow(/no longer exists/)
  })
})

describe('a bot\'s work sessions on this node', () => {
  function botParent() {
    const booted = bootCollab()
    const project = booted.projects.open(booted.nodeHome)
    const parent = booted.sessions.create({
      projectId: project.projectId, harnessId: 'claude', title: 'Bot home', permissionMode: 'acceptEdits',
      botOwner: { botId: 'bot-1', role: 'home' },
    })
    return { ...booted, parent, home: project.path }
  }

  it('starts a spawn inside the home without asking, capped at the bot\'s mode, as the bot\'s work session', async () => {
    const { collab, sessions, parent, home } = botParent()
    const confirm = vi.spyOn(sessions, 'requestAgentsConfirm')
    const result = await collab.request({ parentSessionId: parent.sessionId, requireUserConfirm: true,
      launches: [{ agentId: 'claude-base', title: 'Worker - Implementer', summary: 'Build it', config: { permissionMode: 'bypassPermissions' } }] })
    expect(confirm).not.toHaveBeenCalled()
    if (result.status !== 'approved') throw new Error(`expected approved, got ${result.status}`)
    const started = await collab.start({ callerSessionId: parent.sessionId, launchId: result.launches[0].launchId, task: 'Build it' })
    const child = sessions.get(started.sessionId)!
    expect(child.botOwner).toEqual({ botId: 'bot-1', role: 'work' })
    expect(child.cwd).toBe(home)
    expect(child.permissionMode).toBe('acceptEdits')
  })

  it('hands a work session\'s permission request to the bot that started it, which answers it here', async () => {
    const turns: Array<{ sessionId: string; text: string }> = []
    const booted = bootCollab({
      turnRunner: async ({ session, text, onDelta, onPermission }) => {
        turns.push({ sessionId: session.sessionId, text })
        if (session.botOwner?.role === 'work' && onPermission) {
          const decision = await onPermission({ interactionId: 'req-1', kind: 'permission', toolName: 'Bash', input: { command: 'bun test' }, createdAt: Date.now() })
          onDelta(decision === 'allow' ? 'tests ran' : 'not allowed')
          return { finalText: decision === 'allow' ? 'tests ran' : 'not allowed' }
        }
        onDelta('ok')
        return { finalText: 'ok' }
      },
    })
    const { collab, sessions } = booted
    const project = booted.projects.open(booted.nodeHome)
    const parent = sessions.create({ projectId: project.projectId, harnessId: 'claude', title: 'Bot home', permissionMode: 'default', botOwner: { botId: 'bot-1', role: 'home' } })
    const result = await collab.request({ parentSessionId: parent.sessionId, launches: [{ agentId: 'claude-base', title: 'Worker - Implementer', summary: 'Build it' }] })
    if (result.status !== 'approved') throw new Error(`expected approved, got ${result.status}`)
    const started = await collab.start({ callerSessionId: parent.sessionId, launchId: result.launches[0].launchId, task: 'Build it' })
    const until = async (done: () => boolean, what: string) => {
      for (let i = 0; i < 200 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 10))
      if (!done()) throw new Error(`${what} not observed`)
    }
    await until(() => sessions.get(started.sessionId)?.pendingInteraction?.interactionId === 'req-1', 'the work session\'s request')

    // The bot's own session gets the request as a turn, and lists it.
    await until(() => turns.some((turn) => turn.sessionId === parent.sessionId && turn.text.includes('<superone-bot-work-request>')), 'the bot\'s turn')
    const offered = turns.find((turn) => turn.sessionId === parent.sessionId && turn.text.includes('<superone-bot-work-request>'))!.text
    expect(offered).toContain(`work_session_answer({ sessionId: "${started.sessionId}", requestId: "req-1", decision: "allow" | "deny", reason })`)
    await until(() => sessions.get(parent.sessionId)?.status !== 'streaming', 'the end of the bot\'s turn')
    expect(collab.answerBotWork(parent.sessionId, {})).toMatchObject({ status: 'ok', pending: [{ sessionId: started.sessionId, requestId: 'req-1', kind: 'permission', tool: 'Bash' }] })

    // The work session itself may not answer; the bot's session may, with no lease.
    expect(collab.answerBotWork(started.sessionId, { sessionId: started.sessionId, requestId: 'req-1', decision: 'allow' })).toMatchObject({ status: 'error' })
    expect(collab.answerBotWork(parent.sessionId, { sessionId: started.sessionId, requestId: 'req-1', decision: 'allow' })).toEqual({ status: 'ok', outcome: 'allowed' })
    await until(() => sessions.get(started.sessionId)?.transcript.some((block) => block.text.includes('tests ran')) === true, 'the work session going on')
    expect(collab.answerBotWork(parent.sessionId, { sessionId: started.sessionId, requestId: 'req-1', decision: 'allow' })).toEqual({ status: 'ok', outcome: 'already_answered' })
  })

  it('holds a paused bot\'s turns, stops its running work session, and gives both back on the resume', async () => {
    const turns: Array<{ sessionId: string; text: string }> = []
    const booted = bootCollab({
      turnRunner: async ({ session, text, onDelta, onPermission, signal }) => {
        turns.push({ sessionId: session.sessionId, text })
        const work = session.botOwner?.role === 'work'
        if (work && text.includes('Build it')) {
          // A long run: it ends only when it is stopped.
          await new Promise<void>((resolve) => signal?.addEventListener('abort', () => resolve(), { once: true }))
          throw new Error('aborted')
        }
        // Woken by its bot's message, it asks for a tool.
        if (work && onPermission) await onPermission({ interactionId: 'req-2', kind: 'permission', toolName: 'Bash', input: { command: 'bun test' }, createdAt: Date.now() })
        onDelta('ok')
        return { finalText: 'ok' }
      },
    })
    const { collab, sessions, db, events } = booted
    const project = booted.projects.open(booted.nodeHome)
    const parent = sessions.create({ projectId: project.projectId, harnessId: 'claude', title: 'Bot home', permissionMode: 'default', botOwner: { botId: 'bot-1', role: 'home' } })
    const result = await collab.request({ parentSessionId: parent.sessionId, launches: [{ agentId: 'claude-base', title: 'Worker - Implementer', summary: 'Build it' }] })
    if (result.status !== 'approved') throw new Error(`expected approved, got ${result.status}`)
    const started = await collab.start({ callerSessionId: parent.sessionId, launchId: result.launches[0].launchId, task: 'Build it' })
    const work = started.sessionId
    const until = async (done: () => boolean, what: string) => {
      for (let i = 0; i < 200 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 10))
      if (!done()) throw new Error(`${what} not observed`)
    }
    const turnsOf = (sessionId: string) => turns.filter((turn) => turn.sessionId === sessionId)
    await until(() => sessions.get(work)?.status === 'streaming', 'the work session running')

    // Another bot's pause touches nothing here.
    expect(await collab.setBotPaused({ botId: 'bot-2', paused: true })).toEqual({ stoppedWorkSessions: 0 })
    expect(sessions.get(work)?.status).toBe('streaming')

    expect(await collab.setBotPaused({ botId: 'bot-1', paused: true })).toEqual({ stoppedWorkSessions: 1 })
    expect(sessions.get(work)?.status).toBe('interrupted')
    const reasons = events.listAfter('0').filter((event) => event.aggregateId === work && event.eventType === SESSION_DURABLE_EVENT.turnInterrupted).map((event) => (event.payload as { reason?: string }).reason)
    expect(reasons).toEqual(['bot_paused'])
    // Telling it again stops nothing and says nothing twice.
    expect(await collab.setBotPaused({ botId: 'bot-1', paused: true })).toEqual({ stoppedWorkSessions: 0 })
    const notes = () => db.prepare('SELECT notification_id, state FROM collaboration_wakes WHERE session_id = ? AND notification_id LIKE ?').all(parent.sessionId, 'collab-stop:%') as Array<{ notification_id: string; state: string }>
    expect(notes()).toHaveLength(1)

    // Nothing reaches the paused bot's own session: not the note, not what its mail brings.
    await new Promise((resolve) => setTimeout(resolve, 80))
    expect(turnsOf(parent.sessionId)).toEqual([])
    expect(notes()[0]!.state).toBe('queued')
    // And a restart of the node keeps it so.
    const again = new CollaborationService(booted.deps)
    collaborations.push(again)
    await new Promise((resolve) => setTimeout(resolve, 80))
    expect(turnsOf(parent.sessionId)).toEqual([])
    again.dispose()

    expect(await collab.setBotPaused({ botId: 'bot-1', paused: false })).toEqual({ stoppedWorkSessions: 0 })
    await until(() => turnsOf(parent.sessionId).some((turn) => turn.text.includes('interrupted because the user paused you')), 'the note about the stopped work session')
    expect(turnsOf(parent.sessionId).filter((turn) => turn.text.includes('interrupted because the user paused you'))).toHaveLength(1)

    // The bot may message the session the pause stopped, which a session a person stopped would not take.
    await until(() => sessions.get(parent.sessionId)?.status !== 'streaming', 'the end of the bot\'s turn')
    await collab.send({ sessionId: parent.sessionId, to: work, content: 'go on' })
    await until(() => turnsOf(work).length === 2, 'the work session taking the bot\'s message')
    await until(() => sessions.get(work)?.pendingInteraction?.interactionId === 'req-2', 'the work session\'s request')

    // Paused again while that request waits: the bot is not asked, and may not answer; the request stays for the user.
    await until(() => turnsOf(parent.sessionId).some((turn) => turn.text.includes('requestId: "req-2"')), 'the request reaching the running bot')
    await until(() => sessions.get(parent.sessionId)?.status !== 'streaming', 'the end of the bot\'s turn')
    expect(await collab.setBotPaused({ botId: 'bot-1', paused: true })).toEqual({ stoppedWorkSessions: 1 })
    expect(notes()).toHaveLength(2)
  })

  it('leaves a request raised during a pause to the user, and hands it to the bot on the resume', async () => {
    const turns: Array<{ sessionId: string; text: string }> = []
    const booted = bootCollab({
      turnRunner: async ({ session, text, onDelta, onPermission }) => {
        turns.push({ sessionId: session.sessionId, text })
        if (session.botOwner?.role === 'work' && onPermission) {
          const decision = await onPermission({ interactionId: 'req-1', kind: 'permission', toolName: 'Bash', input: { command: 'bun test' }, createdAt: Date.now() })
          onDelta(decision)
          return { finalText: decision }
        }
        onDelta('ok')
        return { finalText: 'ok' }
      },
    })
    const { collab, sessions } = booted
    const project = booted.projects.open(booted.nodeHome)
    const parent = sessions.create({ projectId: project.projectId, harnessId: 'claude', title: 'Bot home', permissionMode: 'default', botOwner: { botId: 'bot-1', role: 'home' } })
    const result = await collab.request({ parentSessionId: parent.sessionId, launches: [{ agentId: 'claude-base', title: 'Worker - Implementer', summary: 'Build it' }] })
    if (result.status !== 'approved') throw new Error(`expected approved, got ${result.status}`)
    // Paused before the work session asks: nothing running is there to stop.
    expect(await collab.setBotPaused({ botId: 'bot-1', paused: true })).toEqual({ stoppedWorkSessions: 0 })
    const started = await collab.start({ callerSessionId: parent.sessionId, launchId: result.launches[0].launchId, task: 'Build it' })
    const until = async (done: () => boolean, what: string) => {
      for (let i = 0; i < 200 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 10))
      if (!done()) throw new Error(`${what} not observed`)
    }
    const offered = () => turns.some((turn) => turn.sessionId === parent.sessionId && turn.text.includes('requestId: "req-1"'))
    await until(() => sessions.get(started.sessionId)?.pendingInteraction?.interactionId === 'req-1', 'the work session\'s request')
    await new Promise((resolve) => setTimeout(resolve, 80))
    expect(offered()).toBe(false)
    expect(collab.answerBotWork(parent.sessionId, { sessionId: started.sessionId, requestId: 'req-1', decision: 'allow' })).toMatchObject({ status: 'error', message: expect.stringContaining('The user paused you') })
    expect(sessions.get(started.sessionId)?.pendingInteraction?.interactionId).toBe('req-1')

    expect(await collab.setBotPaused({ botId: 'bot-1', paused: false })).toEqual({ stoppedWorkSessions: 0 })
    await until(offered, 'the request reaching the resumed bot')
    await until(() => sessions.get(parent.sessionId)?.status !== 'streaming', 'the end of the bot\'s turn')
    expect(collab.answerBotWork(parent.sessionId, { sessionId: started.sessionId, requestId: 'req-1', decision: 'allow' })).toEqual({ status: 'ok', outcome: 'allowed' })
  })

  it('refuses a cwd outside the home, a host-made checkout and a link', async () => {
    const { collab, sessions, parent, projects } = botParent()
    const outside = mkdtempSync(join(tmpdir(), 'collab-outside-'))
    dirs.push(outside)
    const launch = { agentId: 'claude-base', title: 'Worker - Implementer', summary: 'Build it' }
    await expect(collab.request({ parentSessionId: parent.sessionId, launches: [{ ...launch, config: { cwd: outside } }] })).rejects.toThrow(/inside its home/)
    await expect(collab.request({ parentSessionId: parent.sessionId, launches: [{ ...launch, config: { worktree: { enabled: true, baseBranch: 'HEAD', mode: 'branch' } } }] })).rejects.toThrow(/Make your worktree/)
    const peer = sessions.create({ projectId: projects.open(outside).projectId, harnessId: 'claude', title: 'Peer' })
    await expect(collab.request({ parentSessionId: parent.sessionId, launches: [{ mode: 'link', sessionId: peer.sessionId, summary: 'x' }] })).rejects.toThrow(/does not link/)
  })
})

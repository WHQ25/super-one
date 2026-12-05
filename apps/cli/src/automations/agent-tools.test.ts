import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { decode as toonDecode } from '@toon-format/toon'
import {
  _resetNodeAutomationOverridesForTests,
  createAutomationStore,
  type NodeAutomationConfirmDecision,
  type NodeAutomationConfirmRequest,
} from '@superone/runtime/automations'
import { openNodeDatabase } from '../db/database'
import { ControlLeaseService } from '../session/control-lease'
import { EventLog } from '../session/event-log'
import { SessionRuntime, type NodeSessionRecord, type TurnRunner } from '../session/session-runtime'
import { createNodeAutomationTools, type NodeAutomationTools } from './agent-tools'

const dirs: string[] = []

afterEach(() => {
  _resetNodeAutomationOverridesForTests()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

/** The fields these tests read from automation tool replies. */
interface AutomationReply {
  automation: { id: string; enabled: boolean; agentConfig: unknown }
  automations: unknown[]
  total: number
  deleted: unknown
  message: string
}

function parse(reply: { content: Array<{ text: string }>; isError?: boolean }) {
  const text = reply.content[0]?.text ?? ''
  try {
    return { parsed: JSON.parse(text) as AutomationReply, isError: !!reply.isError }
  } catch {
    return { parsed: toonDecode(text) as unknown as AutomationReply, isError: !!reply.isError }
  }
}

function makeSessionRecord(overrides: Partial<NodeSessionRecord> = {}): NodeSessionRecord {
  return {
    sessionId: 's1',
    projectId: 'proj-1',
    harnessId: 'codex',
    providerId: 'codex',
    title: 'Test',
    status: 'idle',
    transcript: [],
    pendingInteraction: null,
    providerResume: null,
    cwd: null,
    model: 'gpt-5.4',
    effort: 'xhigh',
    apiProviderId: 'prov-codex',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    isPinned: false,
    isHidden: false,
    isUserRenamed: false,
    controllerClientSessionId: null,
    hostActionCapabilityVersion: 0,
    hostActionToolGroups: [],
    alwaysAllowedTools: [],
    ...overrides,
  }
}

function setup(opts: {
  session?: Partial<NodeSessionRecord>
  confirm?: (request: NodeAutomationConfirmRequest) => Promise<NodeAutomationConfirmDecision>
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'sroe-agent-automation-'))
  dirs.push(dir)
  const db = openNodeDatabase(join(dir, 'state.db'))
  const store = createAutomationStore(db, (projectId) => (projectId === 'proj-1' ? dir : null))
  const confirm = vi.fn(opts.confirm ?? (async () => ({ action: 'accept' }) as NodeAutomationConfirmDecision))
  const session = makeSessionRecord(opts.session)
  const tools = createNodeAutomationTools({
    store,
    session: (id) => (id === session.sessionId ? session : null),
    projectPath: (projectId) => (projectId === 'proj-1' ? dir : null),
    confirm: (_sessionId, req) => confirm(req),
  })
  return { dir, db, store, confirm, tools, session }
}

describe('node automation_* tools', () => {
  it('creates, lists, updates, and deletes automations in the node store while inheriting session defaults', async () => {
    const { db, tools, session } = setup()

    const created = parse(await tools.call(session.sessionId, 'automation_apply', {
      action: 'create',
      name: 'Nightly Check',
      prompt: 'Run tests and report regressions',
      schedule: {
        type: 'recurring',
        cron: '0 2 * * *',
        preset: 'daily',
        timeOfDay: '02:00',
        summary: 'Daily at 02:00',
      },
    }))
    expect(created.isError).toBe(false)
    const id = created.parsed.automation.id as string
    expect(created.parsed.automation.agentConfig).toEqual({
      type: 'codex',
      model: 'gpt-5.4',
      effort: 'xhigh',
      reasoningEffort: 'xhigh',
      apiProviderId: 'prov-codex',
      permissionPreset: 'auto-review',
      permissionMode: 'auto',
    })

    const listed = parse(await tools.call(session.sessionId, 'automation_list', {}))
    expect(listed.isError).toBe(false)
    expect(listed.parsed.total).toBe(1)
    expect(listed.parsed.automations[0]).toMatchObject({ id, name: 'Nightly Check', agent: 'codex' })

    const updated = parse(await tools.call(session.sessionId, 'automation_apply', {
      action: 'update',
      id,
      enabled: false,
      name: 'Paused Check',
    }))
    expect(updated.isError).toBe(false)
    expect(updated.parsed.automation).toMatchObject({ id, name: 'Paused Check', enabled: false })

    const deleted = parse(await tools.call(session.sessionId, 'automation_delete', { ids: [id] }))
    expect(deleted.isError).toBe(false)
    expect(deleted.parsed.deleted).toEqual([{ id, name: 'Paused Check' }])

    const after = parse(await tools.call(session.sessionId, 'automation_list', {}))
    expect(after.parsed.total).toBe(0)
    db.close()
  })

  it('auto-allows a bot session managing its own routines and enforces the 15-minute floor', async () => {
    const { db, tools, confirm, session } = setup({
      session: {
        harnessId: 'claude',
        model: 'claude-opus-4-6',
        effort: 'high',
        botOwner: { botId: 'bot-1', role: 'home', promptAppend: 'Be concise.' },
      },
    })

    const auth = await tools.gate({
      sessionId: session.sessionId,
      toolName: 'mcp__superone__automation_apply',
      args: {
        action: 'create',
        name: 'Hourly Check',
        prompt: 'Check CI',
        schedule: { type: 'recurring', cron: '0 * * * *', summary: 'Hourly' },
      },
      signal: new AbortController().signal,
    })
    expect(auth).toEqual({ status: 'allowed' })
    expect(confirm).not.toHaveBeenCalled()

    const tooFast = parse(await tools.call(session.sessionId, 'automation_apply', {
      action: 'create',
      name: 'Too Fast',
      prompt: 'Spam',
      schedule: { type: 'recurring', cron: '*/5 * * * *', summary: 'Every 5 minutes' },
    }))
    expect(tooFast.isError).toBe(true)
    expect(String(tooFast.parsed.message)).toMatch(/15 minutes/)

    const created = parse(await tools.call(session.sessionId, 'automation_apply', {
      action: 'create',
      name: 'Hourly Check',
      prompt: 'Check CI',
      runTarget: 'home',
      schedule: { type: 'recurring', cron: '0 * * * *', summary: 'Hourly' },
    }))
    expect(created.isError).toBe(false)
    expect(created.parsed.automation).toMatchObject({ botId: 'bot-1', runTarget: 'home' })
    db.close()
  })

  it('returns an error when the session has no project', async () => {
    const { db, tools } = setup()
    const reply = parse(await tools.call('unknown', 'automation_list', {}))
    expect(reply.isError).toBe(true)
    expect(String(reply.parsed.message)).toMatch(/No project path/)
    db.close()
  })
})

describe('node automation approval on the session permission path', () => {
  function boot(runner: TurnRunner) {
    const dir = mkdtempSync(join(tmpdir(), 'sroe-automation-gate-'))
    dirs.push(dir)
    const db = openNodeDatabase(join(dir, 'state.db'))
    const envId = 'env-auto'
    const events = new EventLog(db, envId)
    const leases = new ControlLeaseService(db)
    const store = createAutomationStore(db, (projectId) => (projectId === 'proj-1' ? dir : null))
    let runtime: SessionRuntime | null = null
    const tools: NodeAutomationTools = createNodeAutomationTools({
      store,
      session: (sessionId) => runtime?.get(sessionId) ?? null,
      projectPath: (projectId) => (projectId === 'proj-1' ? dir : null),
      confirm: (sessionId, request) => runtime!.requestAutomationConfirm(sessionId, request),
    })
    runtime = new SessionRuntime(db, events, leases, envId, runner, { automationGate: tools.gate })
    const session = runtime.create({
      projectId: 'proj-1',
      harnessId: 'claude',
      model: 'claude-opus-4-6',
      effort: 'high',
    })
    const lease = leases.acquire({
      resource: { environmentId: envId, sessionId: session.sessionId },
      holderClientId: 'client-1',
      ttlMs: 60_000,
    })
    const control = { client: { clientSessionId: 'client-1' }, leaseId: lease.leaseId, generation: lease.generation }
    return { db, runtime, store, tools, session, control }
  }

  async function pending(runtime: SessionRuntime, sessionId: string) {
    return vi.waitFor(() => {
      const interaction = runtime.get(sessionId)?.pendingInteraction
      if (!interaction) throw new Error('no pending interaction')
      return interaction
    })
  }

  it('opens automation_confirm with inherited agent config and applies user confirm overrides on create', async () => {
    const createArgs = {
      action: 'create',
      name: 'Morning Digest',
      prompt: 'Summarize overnight PRs',
      schedule: { type: 'recurring', cron: '0 9 * * *', summary: 'Daily at 09:00' },
      agentConfig: {
        type: 'claude',
        worktree: { kind: 'create', baseBranch: 'main', mode: 'detach', branchName: '', carryLocalChanges: false },
      },
    }
    let decisionSeen: string | null = null
    const { db, runtime, store, tools, session, control } = boot(async ({ onInputAccepted, onPermission }) => {
      onInputAccepted?.()
      decisionSeen = await onPermission!({
        interactionId: 'tool-auto-1',
        kind: 'permission',
        toolName: 'mcp__superone__automation_apply',
        input: createArgs,
        createdAt: Date.now(),
      })
      return { finalText: decisionSeen, providerResume: null }
    })

    runtime.send({ sessionId: session.sessionId, text: 'create automation', ...control })
    const interaction = await pending(runtime, session.sessionId)
    expect(interaction.requestKind).toBe('automation_confirm')
    expect(interaction.allowAlwaysAllow).toBe(false)
    expect(interaction.automationConfirm?.operation).toBe('create')
    expect(interaction.automationConfirm?.items[0]?.agent).toMatchObject({
      type: 'claude',
      model: 'claude-opus-4-6',
      effort: 'high',
      permissionMode: 'bypassPermissions',
    })

    runtime.respondPermission({
      sessionId: session.sessionId,
      interactionId: interaction.interactionId,
      decision: 'allow',
      formAnswers: {
        enabled: false,
        agentConfig: { type: 'claude', model: 'claude-sonnet-4-6', effort: 'medium', permissionMode: 'acceptEdits', sandboxMode: 'on' },
      },
      ...control,
    })
    await vi.waitFor(() => expect(runtime.get(session.sessionId)?.status).not.toBe('streaming'))
    expect(decisionSeen).toBe('allow')

    const created = parse(await tools.call(session.sessionId, 'automation_apply', createArgs))
    expect(created.isError).toBe(false)
    expect(created.parsed.automation.enabled).toBe(false)
    expect(created.parsed.automation.agentConfig).toEqual({
      type: 'claude',
      model: 'claude-sonnet-4-6',
      effort: 'medium',
      permissionMode: 'acceptEdits',
      sandboxMode: 'on',
      worktree: { kind: 'create', baseBranch: 'main', mode: 'detach', branchName: '', carryLocalChanges: false },
    })
    expect(store.listForProject('proj-1', '/ignored')).toHaveLength(1)

    await runtime.dispose()
    db.close()
  })

  it('denies automation_delete when the user declines', async () => {
    let deleteId = ''
    let decisionSeen: string | null = null
    const { db, runtime, store, session, control } = boot(async ({ onInputAccepted, onPermission }) => {
      onInputAccepted?.()
      decisionSeen = await onPermission!({
        interactionId: 'tool-del-1',
        kind: 'permission',
        toolName: 'mcp__superone__automation_delete',
        input: { ids: [deleteId] },
        createdAt: Date.now(),
      })
      return { finalText: decisionSeen, providerResume: null }
    })

    const saved = store.create('proj-1', '/tmp/proj', {
      name: 'To Keep',
      prompt: 'Do not delete',
      agentConfig: { type: 'claude', permissionMode: 'bypassPermissions', sandboxMode: 'off' },
      schedule: { type: 'recurring', cron: '0 9 * * *', summary: 'Daily' },
    })
    deleteId = saved.id

    runtime.send({ sessionId: session.sessionId, text: 'delete it', ...control })
    const interaction = await pending(runtime, session.sessionId)
    expect(interaction.requestKind).toBe('automation_confirm')
    expect(interaction.automationConfirm?.operation).toBe('delete')
    expect(interaction.automationConfirm?.items[0]?.id).toBe(saved.id)

    runtime.respondPermission({
      sessionId: session.sessionId,
      interactionId: interaction.interactionId,
      decision: 'deny',
      ...control,
    })
    await vi.waitFor(() => expect(runtime.get(session.sessionId)?.status).not.toBe('streaming'))
    expect(decisionSeen).toBe('deny')
    expect(store.get(saved.id)).toBeDefined()

    await runtime.dispose()
    db.close()
  })
})

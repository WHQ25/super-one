import { beforeEach, describe, expect, it, vi } from 'vitest'
import { decode as toonDecode } from '@toon-format/toon'
import type { Automation, AutomationSchedule } from '@superone/shared/agent-types'
import type { BuiltInSuperoneToolDeps } from './superone-mcp-builtins'

const {
  listAutomationsForProjectMock,
  getAutomationMock,
  createAutomationMock,
  updateAutomationMock,
  deleteAutomationMock,
} = vi.hoisted(() => ({
  listAutomationsForProjectMock: vi.fn(),
  getAutomationMock: vi.fn(),
  createAutomationMock: vi.fn(),
  updateAutomationMock: vi.fn(),
  deleteAutomationMock: vi.fn(),
}))

vi.mock('../db/db-automations', () => ({
  listAutomationsForProject: listAutomationsForProjectMock,
  getAutomation: getAutomationMock,
  createAutomation: createAutomationMock,
  updateAutomation: updateAutomationMock,
  deleteAutomation: deleteAutomationMock,
  // Real schedule validation uses this; keep a light stub that rejects garbage cron.
  computeNextRunAt: (schedule: { type: string; cron?: string; runAt?: string }) => {
    if (schedule.type === 'one-time') return schedule.runAt
    if (!schedule.cron || schedule.cron === 'not a cron' || !schedule.cron.includes('*')) return undefined
    return '2026-05-01T09:00:00.000Z'
  },
}))

vi.mock('../logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock('../automation-service', () => ({
  notifyAutomationsListChanged: vi.fn(),
}))

const { botSessions } = vi.hoisted(() => ({ botSessions: new Map<string, { bot: { id: string; isMain: boolean }; role: string; review?: true }>() }))
vi.mock('../bots/bot-service', () => ({
  getBotService: () => ({
    isEnabled: () => true,
    sessionBot: (sessionId: string) => botSessions.get(sessionId) ?? null,
    get: (id: string) => (id === 'bot-1' || id === 'bot-2' || id === 'main' ? { id, name: id === 'bot-1' ? 'CI' : id === 'main' ? 'Main' : 'Docs', avatar: { emoji: '🛠️' }, homePath: `/bots/${id}` } : nodeBots[id] ?? null),
    superoneHome: () => '/superone',
  }),
}))

const { nodeBots, createNodeBotRoutineMock, nodeRoutines } = vi.hoisted(() => ({
  nodeBots: {
    'bot-remote': { id: 'bot-remote', name: 'Remote', homePath: '/bots/bot-remote', spec: { runtime: { harnessId: 'claude', permissionMode: 'default' }, computer: { kind: 'remote', environmentId: 'env-1' } } },
    'bot-sandbox': { id: 'bot-sandbox', name: 'Boxed', homePath: '/bots/bot-sandbox', spec: { runtime: { harnessId: 'claude', permissionMode: 'default' }, computer: { kind: 'sandbox', environmentId: 'superone-bot-1' } } },
  } as Record<string, { id: string; name: string; homePath: string; spec: { runtime: { harnessId: string; permissionMode: string }; computer: { kind: string; environmentId: string } } }>,
  createNodeBotRoutineMock: vi.fn(),
  /** The node side of a bot's routines: what it lists, and each change sent to it. */
  nodeRoutines: {
    list: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
  },
}))
vi.mock('../db/db-bots', () => ({ getBotRow: (id: string) => nodeBots[id] ?? null }))
vi.mock('../bots/bot-node', () => ({
  botNodeId: (bot: { spec: { computer: { environmentId: string } } }) => bot.spec.computer.environmentId,
}))
vi.mock('../bots/bot-node-routines', () => ({
  createNodeBotRoutine: createNodeBotRoutineMock,
  listNodeBotRoutines: nodeRoutines.list,
  updateNodeBotRoutine: nodeRoutines.update,
  removeNodeBotRoutines: nodeRoutines.remove,
  // The bot's own permission mode, whatever the routine asked for (the real rule is tested beside it).
  nodeRoutineRunConfig: (runtime: { permissionMode: string }, own: { type: string; model?: string }) => ({ type: own.type, ...(own.model ? { model: own.model } : {}), permissionMode: runtime.permissionMode }),
}))

import {
  _resetAutomationConfirmsForTests,
  automationApplyHandler,
  automationDeleteHandler,
  automationListHandler,
  formatAgentSummary,
  formatScheduleSummary,
  mergeAgentConfig,
  storeAutomationConfirmOverride,
} from './automation-tools'

const PROJECT = '/tmp/proj-a'
const OTHER_PROJECT = '/tmp/proj-b'

function makeAutomation(overrides: Partial<Automation> = {}): Automation {
  return {
    id: 'auto-1',
    name: 'Daily Review',
    prompt: 'Review recent commits and summarize',
    agentConfig: { type: 'claude', permissionMode: 'bypassPermissions', sandboxMode: 'off' },
    schedule: { type: 'recurring', cron: '0 9 * * *', preset: 'daily', timeOfDay: '09:00' },
    projectPath: PROJECT,
    enabled: true,
    nextRunAt: '2026-05-01T09:00:00.000Z',
    createdAt: '2026-04-01T00:00:00.000Z',
    updatedAt: '2026-04-01T00:00:00.000Z',
    ...overrides,
  }
}

function makeDeps(opts?: {
  projectPath?: string | null
  emitHostEvent?: (event: unknown) => void
  session?: Partial<import('./superone-mcp-builtins').SessionTitleSetter>
}): BuiltInSuperoneToolDeps {
  const projectPath = opts?.projectPath === undefined ? PROJECT : opts.projectPath
  const emitHostEvent = opts?.emitHostEvent ?? vi.fn()
  return {
    notifyDevAppReady: vi.fn(),
    sessionId: 'sess-1',
    sessionHost: {
      getSession: () =>
        projectPath === null
          ? null
          : {
              setTitle: vi.fn(),
              projectPath: projectPath ?? undefined,
              emitHostEvent,
              ...opts?.session,
            },
    },
    applyAppSettings: vi.fn(),
  }
}

function parseResult(result: { content: Array<{ text: string }>; isError?: boolean }) {
  const text = result.content[0]?.text ?? ''
  try {
    return { parsed: JSON.parse(text) as Record<string, unknown>, text, isError: !!result.isError }
  } catch {
    try {
      return { parsed: toonDecode(text) as Record<string, unknown>, text, isError: !!result.isError }
    } catch {
      return { parsed: null, text, isError: !!result.isError }
    }
  }
}

describe('formatScheduleSummary', () => {
  it('formats one-time and recurring presets when summary is absent', () => {
    expect(formatScheduleSummary({ type: 'one-time', runAt: '2026-05-01T09:00:00.000Z' })).toContain('once')
    expect(formatScheduleSummary({ type: 'recurring', preset: 'daily', timeOfDay: '09:00', cron: '0 9 * * *' })).toBe(
      'daily 09:00',
    )
    expect(formatScheduleSummary({ type: 'recurring', cron: '*/15 * * * *' })).toBe('cron */15 * * * *')
  })

  it('prefers agent-written natural-language summary', () => {
    expect(
      formatScheduleSummary({
        type: 'recurring',
        cron: '0 9 * * 1-5',
        preset: 'daily',
        timeOfDay: '09:00',
        summary: '每个工作日上午 9 点',
      }),
    ).toBe('每个工作日上午 9 点')
  })
})

describe('formatAgentSummary', () => {
  it('includes permission and sandbox for claude', () => {
    expect(
      formatAgentSummary({
        type: 'claude',
        permissionMode: 'bypassPermissions',
        sandboxMode: 'off',
      }),
    ).toBe('claude · bypassPermissions · sandbox off')
  })

  it('maps codex permissionPreset to unified permissionMode', () => {
    expect(
      formatAgentSummary({ type: 'codex', permissionPreset: 'full-access', reasoningEffort: 'xhigh' }),
    ).toBe('codex · bypassPermissions · xhigh')
  })

  it('summarizes acp with agent id', () => {
    expect(
      formatAgentSummary({
        type: 'acp',
        acpAgentId: 'grok-build',
        permissionMode: 'bypassPermissions',
        model: 'grok-4',
      }),
    ).toBe('acp · bypassPermissions · grok-4 · grok-build')
  })
})

describe('mergeAgentConfig acp/opencode', () => {
  it('merges sparse acp patch', () => {
    const merged = mergeAgentConfig(
      {
        type: 'acp',
        acpAgentId: 'grok-build',
        model: 'grok-4',
        permissionMode: 'default',
      },
      { type: 'acp', permissionMode: 'bypassPermissions' },
    )
    expect(merged).toEqual({
      type: 'acp',
      acpAgentId: 'grok-build',
      model: 'grok-4',
      permissionMode: 'bypassPermissions',
    })
  })

  it('switches type with defaults applied by withAgentDefaults path in apply', () => {
    const merged = mergeAgentConfig(
      { type: 'claude', permissionMode: 'default' },
      { type: 'opencode', model: 'opencode/gpt-5' },
    )
    expect(merged).toEqual({ type: 'opencode', model: 'opencode/gpt-5' })
  })
})

describe('mergeAgentConfig', () => {
  it('merges sparse claude patch without dropping existing fields', () => {
    const merged = mergeAgentConfig(
      {
        type: 'claude',
        model: 'claude-sonnet-4',
        effort: 'high',
        permissionMode: 'default',
        sandboxMode: 'on',
      },
      { type: 'claude', permissionMode: 'bypassPermissions' },
    )
    expect(merged).toEqual({
      type: 'claude',
      model: 'claude-sonnet-4',
      effort: 'high',
      permissionMode: 'bypassPermissions',
      sandboxMode: 'on',
    })
  })

  it('replaces base on type switch', () => {
    const merged = mergeAgentConfig(
      { type: 'claude', permissionMode: 'default', sandboxMode: 'off' },
      { type: 'codex', permissionPreset: 'read-only' },
    )
    expect(merged).toEqual({ type: 'codex', permissionPreset: 'read-only' })
  })
})

describe('automationListHandler', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('errors without a project', async () => {
    const result = await automationListHandler({}, makeDeps({ projectPath: null }))
    const { parsed, isError } = parseResult(result)
    expect(isError).toBe(true)
    expect(parsed?.status).toBe('error')
  })

  it('lists automations as TOON table rows', async () => {
    listAutomationsForProjectMock.mockReturnValue([
      makeAutomation(),
      makeAutomation({ id: 'auto-2', name: 'Nightly', enabled: false }),
    ])
    const result = await automationListHandler({}, makeDeps())
    const { parsed, isError } = parseResult(result)
    expect(isError).toBe(false)
    expect(parsed?.count).toBe(2)
    expect(parsed?.total).toBe(2)
    const rows = parsed?.automations as Array<Record<string, unknown>>
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({ id: 'auto-1', name: 'Daily Review', enabled: true, agent: 'claude' })
    expect(rows[0]?.promptPreview).toMatch(/Review recent/)
    expect(rows[0]?.schedule).toBe('daily 09:00')
  })

  it('filters by enabled and query', async () => {
    listAutomationsForProjectMock.mockReturnValue([
      makeAutomation({ id: 'a1', name: 'Alpha', enabled: true }),
      makeAutomation({ id: 'a2', name: 'Beta', enabled: false }),
      makeAutomation({ id: 'a3', name: 'Alpha 2', enabled: true }),
    ])
    const result = await automationListHandler({ enabled: true, query: 'alpha' }, makeDeps())
    const { parsed } = parseResult(result)
    const rows = parsed?.automations as Array<Record<string, unknown>>
    expect(rows.map((r) => r.id)).toEqual(['a1', 'a3'])
  })

  it('returns full detail for id in current project', async () => {
    getAutomationMock.mockReturnValue(makeAutomation({ prompt: 'Full prompt body' }))
    const result = await automationListHandler({ id: 'auto-1' }, makeDeps())
    const { parsed, isError } = parseResult(result)
    expect(isError).toBe(false)
    expect(parsed?.status).toBe('ok')
    const auto = parsed?.automation as Record<string, unknown>
    expect(auto.prompt).toBe('Full prompt body')
    expect(auto.agentConfig).toMatchObject({ type: 'claude' })
    expect(auto.schedule).toMatchObject({ type: 'recurring' })
  })

  it('rejects detail for other project', async () => {
    getAutomationMock.mockReturnValue(makeAutomation({ projectPath: OTHER_PROJECT }))
    const result = await automationListHandler({ id: 'auto-1' }, makeDeps())
    const { parsed, isError } = parseResult(result)
    expect(isError).toBe(true)
    expect(String(parsed?.message)).toMatch(/not found in current project/)
  })
})

async function applyDirect(
  args: Parameters<typeof automationApplyHandler>[0],
  deps = makeDeps(),
) {
  return parseResult(await automationApplyHandler(args, deps))
}

describe('automationApplyHandler', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    _resetAutomationConfirmsForTests()
  })

  it('creates with defaults without opening an in-tool confirm', async () => {
    const created = makeAutomation({ id: 'new-1' })
    createAutomationMock.mockReturnValue(created)
    const schedule: AutomationSchedule = {
      type: 'recurring',
      cron: '0 9 * * *',
      preset: 'daily',
      timeOfDay: '09:00',
    }
    const emitHostEvent = vi.fn()
    const { parsed, isError } = await applyDirect(
      {
        action: 'create',
        name: 'Daily Review',
        prompt: 'Review recent commits',
        schedule,
      },
      makeDeps({ emitHostEvent }),
    )
    expect(isError).toBe(false)
    expect(parsed?.action).toBe('create')
    expect(emitHostEvent).not.toHaveBeenCalled()
    expect(createAutomationMock).toHaveBeenCalledWith(
      PROJECT,
      expect.objectContaining({
        name: 'Daily Review',
        prompt: 'Review recent commits',
        agentConfig: expect.objectContaining({ type: 'claude' }),
        schedule,
      }),
    )
  })

  it('consumes one-shot confirm override on create and update', async () => {
    createAutomationMock.mockReturnValue(makeAutomation({ id: 'new-1', enabled: false }))
    updateAutomationMock.mockReturnValue(makeAutomation({ id: 'new-1', enabled: false }))
    storeAutomationConfirmOverride('sess-1', {
      action: 'create',
      name: 'Daily Review',
      enabled: false,
      agentConfig: { type: 'claude', permissionMode: 'default', sandboxMode: 'on' },
    })
    const created = await applyDirect({
      action: 'create',
      name: 'Daily Review',
      prompt: 'Review recent commits',
      schedule: { type: 'recurring', cron: '0 9 * * *' },
    })
    expect(created.isError).toBe(false)
    expect(createAutomationMock).toHaveBeenCalledWith(
      PROJECT,
      expect.objectContaining({
        agentConfig: expect.objectContaining({ permissionMode: 'default', sandboxMode: 'on' }),
      }),
    )
    expect(updateAutomationMock).toHaveBeenCalledWith('new-1', { enabled: false })

    getAutomationMock.mockReturnValue(makeAutomation())
    storeAutomationConfirmOverride('sess-1', {
      action: 'update',
      id: 'auto-1',
      enabled: false,
      agentConfig: { type: 'claude', permissionMode: 'acceptEdits' },
    })
    const updated = await applyDirect({ action: 'update', id: 'auto-1', name: 'Renamed' })
    expect(updated.isError).toBe(false)
    expect(updateAutomationMock).toHaveBeenLastCalledWith(
      'auto-1',
      expect.objectContaining({
        name: 'Renamed',
        enabled: false,
        agentConfig: expect.objectContaining({ permissionMode: 'acceptEdits' }),
      }),
    )
  })

  it('requires schedule on create', async () => {
    const result = await automationApplyHandler(
      { action: 'create', name: 'X', prompt: 'Y' } as never,
      makeDeps(),
    )
    const { parsed, isError } = parseResult(result)
    expect(isError).toBe(true)
    expect(String(parsed?.message)).toMatch(/schedule/)
  })

  it('rejects invalid cron on create', async () => {
    const result = await automationApplyHandler(
      {
        action: 'create',
        name: 'Broken',
        prompt: 'x',
        schedule: { type: 'recurring', cron: 'not a cron' },
      },
      makeDeps(),
    )
    const { parsed, isError } = parseResult(result)
    expect(isError).toBe(true)
    expect(String(parsed?.message)).toMatch(/Invalid or unusable cron/i)
    expect(createAutomationMock).not.toHaveBeenCalled()
  })

  it('rejects unparseable runAt on create', async () => {
    const result = await automationApplyHandler(
      {
        action: 'create',
        name: 'Broken',
        prompt: 'x',
        schedule: { type: 'one-time', runAt: 'next tuesday' },
      },
      makeDeps(),
    )
    const { parsed, isError } = parseResult(result)
    expect(isError).toBe(true)
    expect(String(parsed?.message)).toMatch(/Invalid runAt/i)
    expect(createAutomationMock).not.toHaveBeenCalled()
  })

  it('accepts multi-cron recurring schedules and multi-runAt one-time schedules', async () => {
    createAutomationMock.mockImplementation((_path, data) => makeAutomation({ ...data, id: 'multi-1' }))
    const recurring = await applyDirect({
      action: 'create',
      name: 'Monthly Multi',
      prompt: 'Run report',
      schedule: {
        type: 'recurring',
        preset: 'monthly',
        crons: ['0 9 1 * *', '30 14 15 * *'],
        monthlySchedules: [
          { day: 1, times: ['09:00'] },
          { day: 15, times: ['14:30'] },
        ],
        summary: 'Monthly on day 1 at 09:00 and day 15 at 14:30',
      },
    })
    expect(recurring.isError).toBe(false)
    expect(createAutomationMock).toHaveBeenCalledWith(
      '/tmp/proj-a',
      expect.objectContaining({
        schedule: expect.objectContaining({
          cron: '0 9 1 * *',
          crons: ['0 9 1 * *', '30 14 15 * *'],
          monthlySchedules: [
            { day: 1, times: ['09:00'] },
            { day: 15, times: ['14:30'] },
          ],
        }),
      }),
    )

    createAutomationMock.mockClear()
    const oneTime = await applyDirect({
      action: 'create',
      name: 'OneTime Multi',
      prompt: 'Ping twice',
      schedule: {
        type: 'one-time',
        runAts: ['2026-12-06T09:00:00.000Z', '2026-12-07T14:00:00.000Z'],
        summary: 'Dec 6 09:00 and Dec 7 14:00',
      },
    })
    expect(oneTime.isError).toBe(false)
    expect(createAutomationMock).toHaveBeenCalledWith(
      '/tmp/proj-a',
      expect.objectContaining({
        schedule: expect.objectContaining({
          runAt: '2026-12-06T09:00:00.000Z',
          runAts: ['2026-12-06T09:00:00.000Z', '2026-12-07T14:00:00.000Z'],
        }),
      }),
    )
  })

  it('inherits calling session harness, model, effort, and apiProviderId on create', async () => {
    createAutomationMock.mockImplementation((_path, data) => makeAutomation({ ...data, id: 'inherit-1' }))
    const schedule: AutomationSchedule = { type: 'recurring', cron: '0 9 * * *', summary: 'Daily at 09:00' }

    const claudeRes = await applyDirect(
      { action: 'create', name: 'Claude Inherit', prompt: 'Check status', schedule },
      makeDeps({
        session: {
          harnessId: 'claude',
          getUiSettings: () => ({
            permissionMode: 'default',
            selectedModel: 'claude-opus-4-6',
            selectedEffort: 'high',
            apiProviderId: 'prov-1',
          }),
        },
      }),
    )
    expect(claudeRes.isError).toBe(false)
    expect(createAutomationMock).toHaveBeenLastCalledWith(
      PROJECT,
      expect.objectContaining({
        agentConfig: {
          type: 'claude',
          model: 'claude-opus-4-6',
          effort: 'high',
          apiProviderId: 'prov-1',
          permissionMode: 'bypassPermissions',
          sandboxMode: 'off',
        },
      }),
    )

    const codexRes = await applyDirect(
      { action: 'create', name: 'Codex Inherit', prompt: 'Check status', schedule },
      makeDeps({
        session: {
          harnessId: 'codex',
          getUiSettings: () => ({
            selectedCodexModel: 'gpt-5.4',
            selectedCodexReasoningEffort: 'xhigh',
            apiProviderId: 'codex-prov',
          }),
        },
      }),
    )
    expect(codexRes.isError).toBe(false)
    expect(createAutomationMock).toHaveBeenLastCalledWith(
      PROJECT,
      expect.objectContaining({
        agentConfig: {
          type: 'codex',
          model: 'gpt-5.4',
          effort: 'xhigh',
          reasoningEffort: 'xhigh',
          apiProviderId: 'codex-prov',
          permissionPreset: 'auto-review',
          permissionMode: 'auto',
        },
      }),
    )

    const acpRes = await applyDirect(
      { action: 'create', name: 'ACP Inherit', prompt: 'Check status', schedule },
      makeDeps({
        session: {
          harnessId: 'acp-antigravity',
          snapshot: {
            harnessId: 'acp-antigravity',
            acpAgentId: 'antigravity',
            apiProviderId: 'ag-acct',
            selectedModel: 'gemini-3-pro',
            selectedEffort: 'high',
          },
          getUiSettings: () => ({
            selectedModel: 'gemini-3-pro',
            selectedAcpModeId: 'high',
            apiProviderId: 'ag-acct',
          }),
        },
      }),
    )
    expect(acpRes.isError).toBe(false)
    expect(createAutomationMock).toHaveBeenLastCalledWith(
      PROJECT,
      expect.objectContaining({
        agentConfig: {
          type: 'acp',
          acpAgentId: 'antigravity',
          model: 'gemini-3-pro',
          effort: 'high',
          apiProviderId: 'ag-acct',
          permissionMode: 'bypassPermissions',
        },
      }),
    )

    const opencodeRes = await applyDirect(
      { action: 'create', name: 'OpenCode Inherit', prompt: 'Check status', schedule },
      makeDeps({
        session: {
          harnessId: 'opencode',
          getUiSettings: () => ({
            selectedModel: 'anthropic/claude-sonnet-4-6',
            selectedEffort: 'medium',
          }),
        },
      }),
    )
    expect(opencodeRes.isError).toBe(false)
    expect(createAutomationMock).toHaveBeenLastCalledWith(
      PROJECT,
      expect.objectContaining({
        agentConfig: {
          type: 'opencode',
          model: 'anthropic/claude-sonnet-4-6',
          effort: 'medium',
        },
      }),
    )
  })

  it('merges partial same-harness agentConfig with session defaults and isolates different harness targets', async () => {
    createAutomationMock.mockImplementation((_path, data) => makeAutomation({ ...data, id: 'inherit-2' }))
    const schedule: AutomationSchedule = { type: 'recurring', cron: '0 9 * * *', summary: 'Daily at 09:00' }
    const claudeDeps = makeDeps({
      session: {
        harnessId: 'claude',
        getUiSettings: () => ({
          selectedModel: 'claude-opus-4-6',
          selectedEffort: 'high',
          apiProviderId: 'prov-1',
        }),
      },
    })

    const partialSame = await applyDirect(
      {
        action: 'create',
        name: 'Claude Worktree',
        prompt: 'Run checks',
        schedule,
        agentConfig: {
          type: 'claude',
          worktree: { kind: 'create', baseBranch: 'main', mode: 'detach', branchName: '', carryLocalChanges: false },
        },
      },
      claudeDeps,
    )
    expect(partialSame.isError).toBe(false)
    expect(createAutomationMock).toHaveBeenLastCalledWith(
      PROJECT,
      expect.objectContaining({
        agentConfig: {
          type: 'claude',
          model: 'claude-opus-4-6',
          effort: 'high',
          apiProviderId: 'prov-1',
          permissionMode: 'bypassPermissions',
          sandboxMode: 'off',
          worktree: { kind: 'create', baseBranch: 'main', mode: 'detach', branchName: '', carryLocalChanges: false },
        },
      }),
    )

    const differentHarness = await applyDirect(
      {
        action: 'create',
        name: 'Switch to Codex',
        prompt: 'Run checks',
        schedule,
        agentConfig: { type: 'codex' },
      },
      claudeDeps,
    )
    expect(differentHarness.isError).toBe(false)
    expect(createAutomationMock).toHaveBeenLastCalledWith(
      PROJECT,
      expect.objectContaining({
        agentConfig: {
          type: 'codex',
          permissionPreset: 'auto-review',
          permissionMode: 'auto',
        },
      }),
    )

    const differentAcp = await applyDirect(
      {
        action: 'create',
        name: 'Switch ACP Agent',
        prompt: 'Run checks',
        schedule,
        agentConfig: { type: 'acp', acpAgentId: 'antigravity' },
      },
      makeDeps({
        session: {
          harnessId: 'acp-grok',
          snapshot: {
            harnessId: 'acp-grok',
            acpAgentId: 'grok-build',
            apiProviderId: 'grok-prov',
            selectedModel: 'grok-4',
            selectedEffort: 'high',
          },
        },
      }),
    )
    expect(differentAcp.isError).toBe(false)
    expect(createAutomationMock).toHaveBeenLastCalledWith(
      PROJECT,
      expect.objectContaining({
        agentConfig: {
          type: 'acp',
          acpAgentId: 'antigravity',
          permissionMode: 'bypassPermissions',
        },
      }),
    )
  })

  it('validates worktree and preserves it across confirm overrides on create', async () => {
    const invalid = await applyDirect({
      action: 'create',
      name: 'Bad Worktree',
      prompt: 'Run',
      schedule: { type: 'recurring', cron: '0 9 * * *', summary: 'Daily' },
      agentConfig: { type: 'claude', worktree: { kind: 'create' } as never },
    })
    expect(invalid.isError).toBe(true)
    expect(String(invalid.parsed?.message)).toMatch(/worktree/)

    createAutomationMock.mockImplementation((_path, data) => makeAutomation({ ...data, id: 'wt-1' }))
    storeAutomationConfirmOverride('sess-1', {
      action: 'create',
      name: 'With Worktree',
      agentConfig: { type: 'claude', model: 'claude-sonnet-4-6', effort: 'medium', permissionMode: 'acceptEdits', sandboxMode: 'on' },
    })
    const created = await applyDirect({
      action: 'create',
      name: 'With Worktree',
      prompt: 'Run',
      schedule: { type: 'recurring', cron: '0 9 * * *', summary: 'Daily' },
      agentConfig: {
        type: 'claude',
        worktree: { kind: 'create', baseBranch: 'main', mode: 'detach', branchName: '', carryLocalChanges: true },
      },
    })
    expect(created.isError).toBe(false)
    expect(createAutomationMock).toHaveBeenLastCalledWith(
      PROJECT,
      expect.objectContaining({
        agentConfig: {
          type: 'claude',
          model: 'claude-sonnet-4-6',
          effort: 'medium',
          permissionMode: 'acceptEdits',
          sandboxMode: 'on',
          worktree: { kind: 'create', baseBranch: 'main', mode: 'detach', branchName: '', carryLocalChanges: true },
        },
      }),
    )
  })

  it('rejects out-of-range dayOfWeek', async () => {
    const result = await automationApplyHandler(
      {
        action: 'create',
        name: 'Weekly',
        prompt: 'x',
        schedule: { type: 'recurring', cron: '0 9 * * 1', dayOfWeek: [7] },
      },
      makeDeps(),
    )
    const { isError } = parseResult(result)
    expect(isError).toBe(true)
    expect(createAutomationMock).not.toHaveBeenCalled()
  })

  it('updates enabled (toggle) directly', async () => {
    getAutomationMock.mockReturnValue(makeAutomation())
    updateAutomationMock.mockReturnValue(makeAutomation({ enabled: false }))
    const { parsed, isError } = await applyDirect({
      action: 'update',
      id: 'auto-1',
      enabled: false,
    })
    expect(isError).toBe(false)
    expect(parsed?.action).toBe('update')
    expect(updateAutomationMock).toHaveBeenCalledWith('auto-1', { enabled: false })
  })

  it('rejects update without fields', async () => {
    getAutomationMock.mockReturnValue(makeAutomation())
    const result = await automationApplyHandler({ action: 'update', id: 'auto-1' }, makeDeps())
    const { parsed, isError } = parseResult(result)
    expect(isError).toBe(true)
    expect(String(parsed?.message)).toMatch(/at least one/)
  })

  it('rejects update for other project', async () => {
    getAutomationMock.mockReturnValue(makeAutomation({ projectPath: OTHER_PROJECT }))
    const result = await automationApplyHandler(
      { action: 'update', id: 'auto-1', enabled: false },
      makeDeps(),
    )
    const { isError } = parseResult(result)
    expect(isError).toBe(true)
  })

  it('passes schedule update without forcing enabled', async () => {
    getAutomationMock.mockReturnValue(makeAutomation({ enabled: false }))
    updateAutomationMock.mockReturnValue(makeAutomation({ enabled: false }))
    const schedule = { type: 'recurring' as const, cron: '0 10 * * *', preset: 'daily' as const, timeOfDay: '10:00' }
    const { isError } = await applyDirect({ action: 'update', id: 'auto-1', schedule })
    expect(isError).toBe(false)
    expect(updateAutomationMock).toHaveBeenCalledWith(
      'auto-1',
      expect.objectContaining({ schedule: expect.objectContaining({ cron: '0 10 * * *' }) }),
    )
    // Must not inject enabled:true — db preserves existing.enabled when omitted
    const patch = updateAutomationMock.mock.calls[0]![1] as Record<string, unknown>
    expect(patch).not.toHaveProperty('enabled')
  })

  it('rolls back create when disable step fails', async () => {
    const created = makeAutomation({ id: 'new-1', enabled: true })
    createAutomationMock.mockReturnValue(created)
    updateAutomationMock.mockReturnValue(undefined)
    deleteAutomationMock.mockReturnValue(true)
    const { isError } = await applyDirect({
      action: 'create',
      name: 'Paused',
      prompt: 'x',
      enabled: false,
      schedule: { type: 'recurring', cron: '0 9 * * *' },
    })
    expect(isError).toBe(true)
    expect(deleteAutomationMock).toHaveBeenCalledWith('new-1')
  })

  it('merges sparse agentConfig on update instead of full replace', async () => {
    getAutomationMock.mockReturnValue(
      makeAutomation({
        agentConfig: {
          type: 'claude',
          model: 'claude-sonnet-4',
          effort: 'high',
          permissionMode: 'default',
          sandboxMode: 'on',
        },
      }),
    )
    updateAutomationMock.mockReturnValue(makeAutomation())
    await applyDirect({
      action: 'update',
      id: 'auto-1',
      agentConfig: { type: 'claude', permissionMode: 'bypassPermissions' },
    })
    expect(updateAutomationMock).toHaveBeenCalledWith(
      'auto-1',
      expect.objectContaining({
        agentConfig: {
          type: 'claude',
          model: 'claude-sonnet-4',
          effort: 'high',
          permissionMode: 'bypassPermissions',
          sandboxMode: 'on',
        },
      }),
    )
  })
})

describe('automationDeleteHandler', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    _resetAutomationConfirmsForTests()
  })

  it('requires ids', async () => {
    const result = await automationDeleteHandler({ ids: [] }, makeDeps())
    const { isError } = parseResult(result)
    expect(isError).toBe(true)
  })

  it('returns not_found when no ids match current project', async () => {
    getAutomationMock.mockReturnValue(undefined)
    const result = await automationDeleteHandler({ ids: ['missing'] }, makeDeps())
    const { parsed, isError } = parseResult(result)
    expect(isError).toBe(false)
    expect(parsed?.status).toBe('not_found')
    expect(parsed?.deleted).toEqual([])
    expect(parsed?.notFound).toEqual(['missing'])
  })

  it('deletes directly without opening an in-tool confirm', async () => {
    getAutomationMock.mockReturnValue(makeAutomation())
    deleteAutomationMock.mockReturnValue(true)
    const emitHostEvent = vi.fn()
    const deps = makeDeps({ emitHostEvent })
    const result = await automationDeleteHandler({ ids: ['auto-1'] }, deps)
    const { parsed, isError } = parseResult(result)
    expect(emitHostEvent).not.toHaveBeenCalled()
    expect(isError).toBe(false)
    expect(parsed?.status).toBe('ok')
    expect(parsed?.deleted).toEqual([{ id: 'auto-1', name: 'Daily Review' }])
    expect(deleteAutomationMock).toHaveBeenCalledWith('auto-1')
  })
})

describe('bot routines through automation_apply', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    _resetAutomationConfirmsForTests()
    botSessions.clear()
  })

  it('makes a routine of the calling bot in its home', async () => {
    botSessions.set('sess-1', { bot: { id: 'bot-1', isMain: false }, role: 'home' })
    createAutomationMock.mockReturnValue(makeAutomation({ id: 'r1', botId: 'bot-1', runTarget: 'home', projectPath: '/bots/bot-1' }))
    const result = await applyDirect(
      {
        action: 'create', name: 'Heartbeat', prompt: 'Check the checklist', runTarget: 'home',
        schedule: { type: 'recurring', cron: '0 * * * *', summary: 'Hourly' },
      },
      makeDeps({ projectPath: '/bots/bot-1' }),
    )
    expect(result.isError).toBe(false)
    expect(createAutomationMock).toHaveBeenCalledWith('/bots/bot-1', expect.objectContaining({ botId: 'bot-1', runTarget: 'home' }))
  })

  it.each(['bot-remote', 'bot-sandbox'])('creates the routine of %s on the node the bot runs on, not here', async (botId) => {
    botSessions.set('sess-1', { bot: { id: botId, isMain: false }, role: 'home' })
    createNodeBotRoutineMock.mockResolvedValue(makeAutomation({ id: 'r-node', botId, runTarget: 'home' }))
    const result = await applyDirect(
      { action: 'create', name: 'Heartbeat', prompt: 'Check the checklist', runTarget: 'home', schedule: { type: 'recurring', cron: '0 * * * *', summary: 'Hourly' } },
      makeDeps({ projectPath: `/bots/${botId}` }),
    )
    expect(result.isError).toBe(false)
    expect(createNodeBotRoutineMock).toHaveBeenCalledWith(botId, expect.objectContaining({ botId, runTarget: 'home' }), expect.objectContaining({ superoneHome: '/superone' }))
    expect(createAutomationMock).not.toHaveBeenCalled()
    expect(result.parsed?.automation).toMatchObject({ environmentId: nodeBots[botId]!.spec.computer.environmentId })
  })

  it('refuses a routine more often than every 15 minutes, another bot\'s routine, and runTarget outside bots', async () => {
    botSessions.set('sess-1', { bot: { id: 'bot-1', isMain: false }, role: 'home' })
    const often = parseResult(await automationApplyHandler({ action: 'create', name: 'x', prompt: 'p', schedule: { type: 'recurring', cron: '*/5 * * * *', summary: 'Every 5 minutes' } }, makeDeps()))
    expect(often.parsed?.message).toMatch(/at most every 15 minutes/)
    const other = parseResult(await automationApplyHandler({ action: 'create', name: 'x', prompt: 'p', botId: 'bot-2', schedule: { type: 'recurring', cron: '0 * * * *', summary: 'Hourly' } }, makeDeps()))
    expect(other.parsed?.message).toMatch(/only its own routines/)
    botSessions.clear()
    const plain = parseResult(await automationApplyHandler({ action: 'create', name: 'x', prompt: 'p', runTarget: 'home', schedule: { type: 'recurring', cron: '0 * * * *', summary: 'Hourly' } }, makeDeps()))
    expect(plain.parsed?.message).toMatch(/for a bot/)
  })
})

describe('another bot\'s routines, named with botId', () => {
  const hourly = { type: 'recurring' as const, cron: '0 * * * *', summary: 'Hourly' }
  const onNode = (botId: string, overrides: Partial<Automation> = {}) => makeAutomation({ id: 'r-node', name: 'Heartbeat', botId, runTarget: 'home', projectPath: `/bots/${botId}`, agentConfig: { type: 'claude', permissionMode: 'default' }, ...overrides })
  const asMain = () => botSessions.set('sess-1', { bot: { id: 'main', isMain: true }, role: 'home' })
  const deps = () => makeDeps({ projectPath: '/bots/main' })

  beforeEach(() => {
    vi.resetAllMocks()
    _resetAutomationConfirmsForTests()
    botSessions.clear()
  })

  it('lists the routines of a bot on another computer from that computer, and says where they are', async () => {
    asMain()
    nodeRoutines.list.mockResolvedValue([onNode('bot-remote'), onNode('bot-remote', { id: 'r-2', name: 'Nightly', enabled: false })])
    const listed = parseResult(await automationListHandler({ botId: 'bot-remote' }, deps()))
    expect(listed.isError).toBe(false)
    expect(listed.parsed).toMatchObject({ botId: 'bot-remote', environmentId: 'env-1', total: 2 })
    expect((listed.parsed?.automations as Array<{ id: string }>).map((row) => row.id)).toEqual(['r-node', 'r-2'])
    expect(nodeRoutines.list).toHaveBeenCalledWith(nodeBots['bot-remote'])
    // This desktop's store is not what was asked.
    expect(listAutomationsForProjectMock).not.toHaveBeenCalled()

    const one = parseResult(await automationListHandler({ botId: 'bot-remote', id: 'r-2' }, deps()))
    expect(one.parsed?.automation).toMatchObject({ id: 'r-2', botId: 'bot-remote', environmentId: 'env-1' })
    const none = parseResult(await automationListHandler({ botId: 'bot-remote', id: 'nope' }, deps()))
    expect(none.parsed?.message).toContain('Not a routine of Remote: nope')
  })

  it('says the computer could not be reached instead of listing nothing', async () => {
    asMain()
    nodeRoutines.list.mockRejectedValue(new Error('Remote\'s computer is not connected.'))
    const listed = parseResult(await automationListHandler({ botId: 'bot-remote' }, deps()))
    expect(listed.isError).toBe(true)
    expect(listed.parsed?.message).toBe('Remote\'s routines live on the computer it runs on, which could not be reached: Remote\'s computer is not connected.')
    // Nothing is changed either.
    const updated = parseResult(await automationApplyHandler({ action: 'update', id: 'r-node', botId: 'bot-remote', enabled: false }, deps()))
    expect(updated.parsed?.message).toContain('could not be reached')
    const deleted = parseResult(await automationDeleteHandler({ ids: ['r-node'], botId: 'bot-remote' }, deps()))
    expect(deleted.parsed?.message).toContain('could not be reached')
    expect(nodeRoutines.update).not.toHaveBeenCalled()
    expect(nodeRoutines.remove).not.toHaveBeenCalled()
  })

  it('lists and deletes the routines of a bot on this machine from this desktop\'s store', async () => {
    asMain()
    listAutomationsForProjectMock.mockReturnValue([
      makeAutomation({ id: 'r-local', botId: 'bot-1', projectPath: '/bots/bot-1' }),
      makeAutomation({ id: 'not-a-routine', projectPath: '/bots/bot-1' }),
    ])
    deleteAutomationMock.mockReturnValue(true)
    const listed = parseResult(await automationListHandler({ botId: 'bot-1' }, deps()))
    expect(listAutomationsForProjectMock).toHaveBeenCalledWith('/bots/bot-1')
    expect(listed.parsed).toMatchObject({ botId: 'bot-1', total: 1 })
    expect(listed.parsed?.environmentId).toBeUndefined()

    const deleted = parseResult(await automationDeleteHandler({ ids: ['r-local', 'not-a-routine'], botId: 'bot-1' }, deps()))
    expect(deleted.parsed).toMatchObject({ deleted: [{ id: 'r-local', name: 'Daily Review' }], notFound: ['not-a-routine'] })
    expect(deleteAutomationMock).toHaveBeenCalledTimes(1)
    expect(nodeRoutines.list).not.toHaveBeenCalled()
  })

  it.each([
    ['a bot that is not the main bot', { bot: { id: 'bot-1', isMain: false }, role: 'home' }, 'only its own routines'],
    ['a work session of the main bot', { bot: { id: 'main', isMain: true }, role: 'work' }, 'from that bot\'s own sessions'],
    ['a review of the main bot', { bot: { id: 'main', isMain: true }, role: 'home', review: true as const }, 'from that bot\'s own sessions'],
    ['the user\'s own session', null, 'from that bot\'s own sessions'],
  ])('refuses %s naming another bot, before any computer is asked', async (_who, caller, message) => {
    if (caller) botSessions.set('sess-1', caller)
    getAutomationMock.mockReturnValue(null)
    for (const result of [
      await automationListHandler({ botId: 'bot-remote' }, deps()),
      await automationApplyHandler({ action: 'update', id: 'r-node', botId: 'bot-remote', enabled: false }, deps()),
      await automationDeleteHandler({ ids: ['r-node'], botId: 'bot-remote' }, deps()),
    ]) {
      const { parsed, isError } = parseResult(result)
      expect(isError).toBe(true)
      expect(parsed?.message).toContain(message)
    }
    expect(nodeRoutines.list).not.toHaveBeenCalled()
    expect(nodeRoutines.update).not.toHaveBeenCalled()
    expect(nodeRoutines.remove).not.toHaveBeenCalled()
  })

  it('refuses a caller that has no session on this desktop, such as one on a node, without asking any computer', async () => {
    asMain()
    for (const result of [
      await automationListHandler({ botId: 'bot-remote' }, makeDeps({ projectPath: null })),
      await automationApplyHandler({ action: 'update', id: 'r-node', botId: 'bot-remote', enabled: false }, makeDeps({ projectPath: null })),
      await automationDeleteHandler({ ids: ['r-node'], botId: 'bot-remote' }, makeDeps({ projectPath: null })),
    ]) {
      expect(parseResult(result).parsed?.message).toContain('No project path for the current session')
    }
    expect(nodeRoutines.list).not.toHaveBeenCalled()
  })

  it('updates a routine on the bot\'s computer, there and not here', async () => {
    asMain()
    getAutomationMock.mockReturnValue(null)
    nodeRoutines.list.mockResolvedValue([onNode('bot-sandbox')])
    nodeRoutines.update.mockResolvedValue(onNode('bot-sandbox', { name: 'Check in', enabled: false }))
    const result = parseResult(await automationApplyHandler({ action: 'update', id: 'r-node', botId: 'bot-sandbox', name: 'Check in', enabled: false, schedule: hourly, runTarget: 'isolated' }, deps()))
    expect(result.isError).toBe(false)
    expect(nodeRoutines.update).toHaveBeenCalledWith('bot-sandbox', 'r-node', { name: 'Check in', enabled: false, schedule: expect.objectContaining({ cron: '0 * * * *' }), runTarget: 'isolated' })
    expect(result.parsed?.automation).toMatchObject({ id: 'r-node', name: 'Check in', enabled: false, environmentId: 'superone-bot-1' })
    expect(updateAutomationMock).not.toHaveBeenCalled()
  })

  it('keeps a routine there on the bot\'s own permission mode, and holds it to the 15 minute floor', async () => {
    asMain()
    getAutomationMock.mockReturnValue(null)
    nodeRoutines.list.mockResolvedValue([onNode('bot-remote')])
    nodeRoutines.update.mockResolvedValue(onNode('bot-remote'))
    await automationApplyHandler({ action: 'update', id: 'r-node', botId: 'bot-remote', agentConfig: { type: 'claude', model: 'opus', permissionMode: 'bypassPermissions' } }, deps())
    // What is handed on is already the bot's own mode, not the one asked for.
    expect(nodeRoutines.update).toHaveBeenCalledWith('bot-remote', 'r-node', { agentConfig: { type: 'claude', model: 'opus', permissionMode: 'default' } })

    const often = parseResult(await automationApplyHandler({ action: 'update', id: 'r-node', botId: 'bot-remote', schedule: { type: 'recurring', cron: '*/5 * * * *', summary: 'Every 5 minutes' } }, deps()))
    expect(often.parsed?.message).toMatch(/at most every 15 minutes/)
    expect(nodeRoutines.update).toHaveBeenCalledTimes(1)
  })

  it('says how to reach a routine it cannot find here, and reports one the computer refuses', async () => {
    asMain()
    getAutomationMock.mockReturnValue(null)
    // Without botId only this desktop's store is searched: the main bot is told to name the bot.
    const unnamed = parseResult(await automationApplyHandler({ action: 'update', id: 'r-node', enabled: false }, deps()))
    expect(unnamed.parsed?.message).toContain('For another bot\'s routine, pass that bot\'s botId.')
    expect(nodeRoutines.list).not.toHaveBeenCalled()

    // Gone from the node between the confirmation and the write.
    nodeRoutines.list.mockResolvedValue([onNode('bot-remote')])
    nodeRoutines.update.mockRejectedValue(new Error('Not a routine of Remote: r-node'))
    const gone = parseResult(await automationApplyHandler({ action: 'update', id: 'r-node', botId: 'bot-remote', enabled: true }, deps()))
    expect(gone.isError).toBe(true)
    expect(gone.parsed?.message).toBe('Not a routine of Remote: r-node')
  })

  it('removes routines on the bot\'s computer, and reports what was not there', async () => {
    asMain()
    nodeRoutines.list.mockResolvedValue([onNode('bot-remote'), onNode('bot-remote', { id: 'r-2', name: 'Nightly' })])
    nodeRoutines.remove.mockResolvedValue({ deleted: [onNode('bot-remote')], missing: ['r-2'], failed: [] })
    const result = parseResult(await automationDeleteHandler({ ids: ['r-node', 'r-2', 'someone-elses'], botId: 'bot-remote' }, deps()))
    // Only ids that are that bot's routines are sent; the rest is not found.
    expect(nodeRoutines.remove).toHaveBeenCalledWith('bot-remote', ['r-node', 'r-2'])
    expect(result.parsed).toMatchObject({ status: 'ok', deleted: [{ id: 'r-node', name: 'Heartbeat' }], notFound: ['someone-elses', 'r-2'] })
    expect(deleteAutomationMock).not.toHaveBeenCalled()
    expect(getAutomationMock).not.toHaveBeenCalled()
  })
})

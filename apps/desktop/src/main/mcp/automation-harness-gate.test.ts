import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentEvent, Automation, PermissionRequest } from '@superone/shared/agent-types'

const mocks = vi.hoisted(() => ({
  getSessionHost: vi.fn(),
  getAutomation: vi.fn(),
  createAutomation: vi.fn(),
  updateAutomation: vi.fn(),
  botSessions: new Map<string, { bot: { id: string; isMain: boolean }; role: string }>(),
  /** The routines of the bot on another computer, as its node answers; a rejection is a node that cannot be reached. */
  listNodeBotRoutines: vi.fn(),
  updateNodeBotRoutine: vi.fn(),
  removeNodeBotRoutines: vi.fn(),
}))

const REMOTE_BOT = { id: 'bot-remote', name: 'Remote', homePath: '/bots/bot-remote', spec: { runtime: { harnessId: 'claude' }, computer: { kind: 'remote', environmentId: 'env-1' } } }
vi.mock('../db/db-bots', () => ({ getBotRow: (id: string) => (id === 'bot-remote' ? REMOTE_BOT : null) }))
vi.mock('../bots/bot-node', () => ({ botNodeId: () => 'env-1' }))
vi.mock('../bots/bot-node-routines', () => ({
  listNodeBotRoutines: mocks.listNodeBotRoutines,
  updateNodeBotRoutine: mocks.updateNodeBotRoutine,
  removeNodeBotRoutines: mocks.removeNodeBotRoutines,
  nodeRoutineRunConfig: (_runtime: unknown, own: unknown) => own,
}))

vi.mock('./superone-mcp-server', () => ({
  getSessionHost: mocks.getSessionHost,
}))

vi.mock('../db/db-automations', () => ({
  listAutomationsForProject: vi.fn(() => []),
  getAutomation: mocks.getAutomation,
  createAutomation: mocks.createAutomation,
  updateAutomation: mocks.updateAutomation,
  deleteAutomation: vi.fn(),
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

vi.mock('../bots/bot-service', () => ({
  getBotService: () => ({
    isEnabled: () => true,
    sessionBot: (sessionId: string) => mocks.botSessions.get(sessionId) ?? null,
    get: (id: string) =>
      id === 'bot-1' || id === 'bot-2'
        ? { id, name: id === 'bot-1' ? 'CI' : 'Docs', avatar: { emoji: '🛠️' }, homePath: `/bots/${id}` }
        : id === 'bot-remote' ? REMOTE_BOT : null,
  }),
}))

import {
  _resetAutomationConfirmsForTests,
  automationApplyHandler,
  resolveAutomationConfirm,
} from './automation-tools'
import {
  AUTOMATION_APPLY_QUALIFIED,
  AUTOMATION_DELETE_QUALIFIED,
  gateAutomationCall,
  isAutomationTool,
} from './automation-harness-gate'

function makeAutomation(overrides: Partial<Automation> = {}): Automation {
  return {
    id: 'auto-1',
    name: 'Daily Review',
    prompt: 'Review recent commits',
    agentConfig: { type: 'claude', permissionMode: 'bypassPermissions', sandboxMode: 'off' },
    schedule: { type: 'recurring', cron: '0 9 * * *', preset: 'daily', timeOfDay: '09:00' },
    enabled: true,
    projectPath: '/proj',
    createdAt: '2026-04-01T00:00:00.000Z',
    updatedAt: '2026-04-01T00:00:00.000Z',
    ...overrides,
  }
}

function install(opts: { projectPath?: string | null } = {}) {
  const events: AgentEvent[] = []
  const sessionHost = {
    getSession: () =>
      opts.projectPath === null
        ? null
        : {
            projectPath: opts.projectPath ?? '/proj',
            setTitle: () => {},
            emitHostEvent: (event: AgentEvent) => events.push(event),
          },
  }
  mocks.getSessionHost.mockReturnValue(sessionHost)
  return { events, sessionHost }
}

function lastRequest(events: AgentEvent[]): PermissionRequest | undefined {
  const evt = [...events].reverse().find((e) => e.type === 'permission_request')
  return evt?.type === 'permission_request' ? evt.request : undefined
}

function answerNext(
  events: AgentEvent[],
  action: 'accept' | 'decline' | 'cancel',
  content?: Record<string, unknown>,
) {
  const timer = setInterval(() => {
    const req = lastRequest(events)
    if (!req) return
    clearInterval(timer)
    resolveAutomationConfirm(req.requestId, action, content)
  }, 5)
}

beforeEach(() => {
  vi.clearAllMocks()
  _resetAutomationConfirmsForTests()
  mocks.botSessions.clear()
})

afterEach(() => {
  _resetAutomationConfirmsForTests()
})

describe('gateAutomationCall', () => {
  it('recognizes only qualified automation_apply and automation_delete names', () => {
    expect(isAutomationTool(AUTOMATION_APPLY_QUALIFIED)).toBe(true)
    expect(isAutomationTool(AUTOMATION_DELETE_QUALIFIED)).toBe(true)
    expect(isAutomationTool('mcp__superone__automation_list')).toBe(false)
    expect(isAutomationTool('automation_apply')).toBe(false)
  })

  it('opens AutomationConfirmPrompt for create and forwards confirm-card edits', async () => {
    const { events, sessionHost } = install()
    mocks.createAutomation.mockReturnValue(makeAutomation({ id: 'new-1', enabled: false }))
    mocks.updateAutomation.mockReturnValue(makeAutomation({ id: 'new-1', enabled: false }))

    answerNext(events, 'accept', {
      enabled: false,
      agentConfig: { type: 'claude', permissionMode: 'default', sandboxMode: 'on' },
    })

    const auth = await gateAutomationCall(
      'sess-1',
      AUTOMATION_APPLY_QUALIFIED,
      {
        action: 'create',
        name: 'Daily Review',
        prompt: 'Review commits',
        schedule: { type: 'recurring', cron: '0 9 * * *' },
      },
      { defaultToNo: true, decisionReason: 'classifier flagged' },
    )

    expect(auth).toEqual({ status: 'allowed' })
    const req = lastRequest(events)
    expect(req).toMatchObject({
      requestKind: 'automation_confirm',
      allowAlwaysAllow: false,
      riskLevel: 'medium',
      defaultToNo: true,
      decisionReason: 'classifier flagged',
    })

    await automationApplyHandler(
      {
        action: 'create',
        name: 'Daily Review',
        prompt: 'Review commits',
        schedule: { type: 'recurring', cron: '0 9 * * *' },
      },
      { sessionId: 'sess-1', sessionHost },
    )
    expect(mocks.createAutomation).toHaveBeenCalledWith(
      '/proj',
      expect.objectContaining({
        agentConfig: expect.objectContaining({ permissionMode: 'default', sandboxMode: 'on' }),
      }),
    )
    expect(mocks.updateAutomation).toHaveBeenCalledWith('new-1', { enabled: false })
  })

  it('opens AutomationConfirmPrompt for update and delete and returns rejected on decline', async () => {
    const { events } = install()
    mocks.getAutomation.mockReturnValue(makeAutomation())

    answerNext(events, 'decline')
    const updateAuth = await gateAutomationCall('sess-1', AUTOMATION_APPLY_QUALIFIED, {
      action: 'update',
      id: 'auto-1',
      enabled: false,
    })
    expect(updateAuth.status).toBe('rejected')

    answerNext(events, 'decline')
    const deleteAuth = await gateAutomationCall('sess-1', AUTOMATION_DELETE_QUALIFIED, {
      ids: ['auto-1'],
    })
    expect(deleteAuth.status).toBe('rejected')
    expect(lastRequest(events)?.riskLevel).toBe('high')
  })

  it('asks before the main bot changes or removes a routine on another bot\'s computer', async () => {
    const { events } = install({ projectPath: '/bots/main' })
    mocks.botSessions.set('sess-1', { bot: { id: 'main', isMain: true }, role: 'home' })
    mocks.getAutomation.mockReturnValue(null)
    mocks.listNodeBotRoutines.mockResolvedValue([makeAutomation({ id: 'r-node', name: 'Heartbeat', botId: 'bot-remote', runTarget: 'home', projectPath: '/bots/bot-remote' })])

    answerNext(events, 'decline')
    const update = await gateAutomationCall('sess-1', AUTOMATION_APPLY_QUALIFIED, { action: 'update', id: 'r-node', botId: 'bot-remote', enabled: false })
    expect(update.status).toBe('rejected')
    // The card names whose routine it is.
    expect(lastRequest(events)?.automationConfirm?.items[0]).toMatchObject({ id: 'r-node', name: 'Heartbeat', bot: { id: 'bot-remote', name: 'Remote' }, runTarget: 'home' })

    events.length = 0
    answerNext(events, 'accept')
    const remove = await gateAutomationCall('sess-1', AUTOMATION_DELETE_QUALIFIED, { ids: ['r-node'], botId: 'bot-remote' })
    expect(remove.status).toBe('allowed')
    expect(lastRequest(events)?.riskLevel).toBe('high')
    expect(lastRequest(events)?.automationConfirm?.items[0]).toMatchObject({ id: 'r-node', bot: { id: 'bot-remote', name: 'Remote' }, runTarget: 'home' })
    // The gate only asks: nothing was written to the node.
    expect(mocks.updateNodeBotRoutine).not.toHaveBeenCalled()
    expect(mocks.removeNodeBotRoutines).not.toHaveBeenCalled()
  })

  it('refuses a change when the bot\'s computer cannot be asked, instead of letting it through unconfirmed', async () => {
    const { events } = install({ projectPath: '/bots/main' })
    mocks.botSessions.set('sess-1', { bot: { id: 'main', isMain: true }, role: 'home' })
    mocks.getAutomation.mockReturnValue(null)
    mocks.listNodeBotRoutines.mockRejectedValue(new Error('Build box is not connected.'))

    const update = await gateAutomationCall('sess-1', AUTOMATION_APPLY_QUALIFIED, { action: 'update', id: 'r-node', botId: 'bot-remote', enabled: true })
    expect(update).toEqual({ status: 'rejected', reason: 'Remote\'s routines live on the computer it runs on, which could not be reached: Build box is not connected.' })
    const remove = await gateAutomationCall('sess-1', AUTOMATION_DELETE_QUALIFIED, { ids: ['r-node'], botId: 'bot-remote' })
    expect(remove.status).toBe('rejected')
    expect(events).toEqual([])
  })

  it('auto-allows a bot managing its own routine without prompting', async () => {
    const { events } = install({ projectPath: '/bots/bot-1' })
    mocks.botSessions.set('sess-1', { bot: { id: 'bot-1', isMain: false }, role: 'home' })
    mocks.getAutomation.mockReturnValue(makeAutomation({ id: 'r1', botId: 'bot-1', projectPath: '/bots/bot-1' }))

    expect(
      await gateAutomationCall('sess-1', AUTOMATION_APPLY_QUALIFIED, {
        action: 'create',
        name: 'Heartbeat',
        prompt: 'Check',
        schedule: { type: 'recurring', cron: '0 * * * *' },
      }),
    ).toEqual({ status: 'allowed' })
    expect(
      await gateAutomationCall('sess-1', AUTOMATION_APPLY_QUALIFIED, {
        action: 'update',
        id: 'r1',
        enabled: false,
      }),
    ).toEqual({ status: 'allowed' })
    expect(
      await gateAutomationCall('sess-1', AUTOMATION_DELETE_QUALIFIED, {
        ids: ['r1'],
      }),
    ).toEqual({ status: 'allowed' })
    expect(events).toHaveLength(0)
  })

  it('lets through invalid inputs, missing automations, and unavailable sessions without prompting', async () => {
    const { events } = install()
    mocks.getAutomation.mockReturnValue(undefined)

    expect(
      await gateAutomationCall('sess-1', AUTOMATION_APPLY_QUALIFIED, {
        action: 'create',
        name: '',
        prompt: 'x',
      }),
    ).toEqual({ status: 'allowed' })
    expect(
      await gateAutomationCall('sess-1', AUTOMATION_APPLY_QUALIFIED, {
        action: 'update',
        id: 'missing',
        enabled: false,
      }),
    ).toEqual({ status: 'allowed' })
    expect(
      await gateAutomationCall('sess-1', AUTOMATION_DELETE_QUALIFIED, {
        ids: ['missing'],
      }),
    ).toEqual({ status: 'allowed' })
    expect(events).toHaveLength(0)

    install({ projectPath: null })
    expect(
      await gateAutomationCall('sess-1', AUTOMATION_APPLY_QUALIFIED, {
        action: 'create',
        name: 'Test',
        prompt: 'x',
        schedule: { type: 'recurring', cron: '0 9 * * *' },
      }),
    ).toEqual({ status: 'allowed' })
  })

  it('returns cancelled when the turn aborts while the prompt is open', async () => {
    install()
    const controller = new AbortController()
    setTimeout(() => controller.abort(), 10)
    const auth = await gateAutomationCall(
      'sess-1',
      AUTOMATION_APPLY_QUALIFIED,
      {
        action: 'create',
        name: 'Daily Review',
        prompt: 'Review',
        schedule: { type: 'recurring', cron: '0 9 * * *' },
      },
      { signal: controller.signal },
    )
    expect(auth.status).toBe('cancelled')
  })
})

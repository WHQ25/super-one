import { describe, expect, it, vi } from 'vitest'
import type { AgentEvent, ChatMessage } from '@superone/shared/agent-types'
import type { NodeSessionRecord } from '../session/types'
import { AutomationService } from './service'
import type { AutomationRecord, AutomationStore } from './store'

type FakeSession = Pick<NodeSessionRecord, 'sessionId' | 'projectId' | 'status' | 'pendingInteraction' | 'controllerClientSessionId' | 'hostActionToolGroups' | 'botOwner' | 'closed'>

function routine(overrides: Partial<AutomationRecord> = {}): AutomationRecord {
  return {
    id: 'r1', projectId: 'home-project', projectPath: '/node/bots/b1', name: 'Check CI', prompt: 'Look at CI.',
    agentConfig: { type: 'claude', permissionMode: 'acceptEdits' }, schedule: { type: 'recurring', cron: '0 * * * *' }, enabled: true,
    createdAt: '', updatedAt: '', botId: 'b1', runTarget: 'isolated', botPrompt: '<superone-bot>run</superone-bot>', ...overrides,
  }
}

function harness(home: Partial<FakeSession> | null) {
  const sessions = new Map<string, FakeSession>()
  if (home) sessions.set('home', { sessionId: 'home', projectId: 'home-project', status: 'idle', pendingInteraction: null, controllerClientSessionId: 'desk-1', hostActionToolGroups: ['superone'], botOwner: { botId: 'b1', role: 'home' }, ...home } as FakeSession)
  const published: Array<{ sessionId: string; event: AgentEvent }> = []
  const sent: Array<{ sessionId: string; text: string; source?: string }> = []
  const created: Array<Record<string, unknown>> = []
  const reply: ChatMessage = { id: 'm1', role: 'assistant', status: 'complete', content: [{ type: 'text', text: 'CI is green.' }], createdAt: '', providerId: 'claude' }
  const runtime = {
    list: (projectId: string) => [...sessions.values()].filter((s) => s.projectId === projectId),
    get: (id: string) => sessions.get(id) ?? null,
    create: (input: Record<string, unknown>) => {
      created.push(input)
      const session = { sessionId: `run-${created.length}`, projectId: input.projectId as string, status: 'idle', pendingInteraction: null } as FakeSession
      sessions.set(session.sessionId, session)
      return session
    },
    sendWithoutLease: vi.fn(async (input: { sessionId: string; text: string; source?: string }) => { sent.push(input) }),
    messages: () => [reply],
    publishHarnessEvent: (sessionId: string, event: AgentEvent) => { published.push({ sessionId, event }) },
  }
  const statuses: Array<[string, string]> = []
  const store = {
    get: (id: string) => (id === 'r1' ? current : undefined),
    updateRunStatus: (_id: string, status: string) => { statuses.push([_id, status]) },
    update: vi.fn(),
    refreshAllNextRunAt: vi.fn(),
    listDue: () => [],
  } as unknown as AutomationStore
  let current = routine()
  const service = new AutomationService({ store, sessions: runtime as never, resolveProjectPath: () => '/node/bots/b1', log: { info: () => {}, error: () => {} } })
  ;(service as unknown as { stopped: boolean }).stopped = false
  return { service, created, sent, published, statuses, setRoutine: (next: AutomationRecord) => { current = next } }
}

describe('a bot\'s routines on its node', () => {
  it('runs an isolated routine as the bot\'s run session and leaves a result row in the Home Thread', async () => {
    const { service, created, published, statuses } = harness({})
    expect(await service.runNow('r1')).toEqual({ sessionId: 'run-1', status: 'completed' })
    expect(created[0]).toMatchObject({
      botOwner: { botId: 'b1', role: 'run' }, systemPromptAppend: '<superone-bot>run</superone-bot>',
      controllerClientSessionId: 'desk-1', hostActionToolGroups: ['superone'], cwd: '/node/bots/b1', permissionMode: 'acceptEdits',
    })
    // Claude reads the mode itself.
    expect(created[0]).not.toHaveProperty('permissionPreset')
    expect(published).toHaveLength(1)
    const event = published[0]!
    expect(event.sessionId).toBe('home')
    expect(event.event).toMatchObject({ type: 'user_message_appended', message: { providerId: 'system', metadata: {
      botNotice: { kind: 'result', botId: 'b1', automationId: 'r1', status: 'completed', runSessionId: 'run-1', summary: 'CI is green.' },
      systemNotice: { source: 'bot-routine' },
    } } })
    expect(statuses.at(-1)).toEqual(['r1', 'completed'])
  })

  it('sends a heartbeat into a free Home Thread as a host turn and skips a busy one', async () => {
    const free = harness({})
    free.setRoutine(routine({ runTarget: 'home' }))
    expect(await free.service.runNow('r1')).toEqual({ sessionId: 'home', status: 'completed' })
    expect(free.sent[0]).toMatchObject({ sessionId: 'home', source: 'task-notification' })
    expect(free.sent[0]!.text).toContain('<superone-routine name="Check CI">')

    const busy = harness({ pendingInteraction: { interactionId: 'p1' } as never })
    busy.setRoutine(routine({ runTarget: 'home' }))
    expect(await busy.service.runNow('r1')).toEqual({ sessionId: 'home', status: 'skipped' })
    expect(busy.sent).toEqual([])
  })

  it('fails a heartbeat when the bot has no Home Thread here', async () => {
    const { service, setRoutine } = harness(null)
    setRoutine(routine({ runTarget: 'home' }))
    expect((await service.runNow('r1')).status).toBe('error')
  })
})

describe('a Codex bot\'s routine on its node', () => {
  it('runs on the preset its permission mode stands for, and on the node\'s default when it names none', async () => {
    const { service, created, setRoutine } = harness({})
    setRoutine(routine({ agentConfig: { type: 'codex', permissionMode: 'default' } }))
    await service.runNow('r1')
    expect(created[0]).toMatchObject({ harnessId: 'codex', permissionPreset: 'default' })
    setRoutine(routine({ agentConfig: { type: 'codex', permissionMode: 'bypassPermissions' } }))
    await service.runNow('r1')
    expect(created[1]).toMatchObject({ permissionPreset: 'full-access' })
    // One stored before the desktop wrote the bot's mode into it is not widened here.
    setRoutine(routine({ agentConfig: { type: 'codex' } }))
    await service.runNow('r1')
    expect(created[2]).not.toHaveProperty('permissionPreset')
  })
})

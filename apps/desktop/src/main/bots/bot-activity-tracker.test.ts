import { describe, expect, it, vi } from 'vitest'
import type { AgentEvent } from '@superone/shared/agent-types'
import type { BotTaskRecord } from '@superone/shared/bot-home'
import { createBotActivityTracker } from './bot-activity-tracker'

function createFakeManager() {
  let listener: ((sessionId: string, event: AgentEvent, replay?: boolean) => void) | null = null
  const snapshots = new Map<string, { projectPath: string; harnessId: 'claude' | 'codex'; title: string; acpAgentId: null }>()
  return {
    sessions: {
      onAny: (fn: (sessionId: string, event: AgentEvent, replay?: boolean) => void) => {
        listener = fn
        return () => { listener = null }
      },
      getSession: (id: string) => {
        const snap = snapshots.get(id)
        return snap ? { snapshot: snap } : null
      },
    } as never,
    setSnapshot: (id: string, snap: { projectPath: string; harnessId: 'claude' | 'codex'; title: string; acpAgentId: null }) => {
      snapshots.set(id, snap)
    },
    emit: (sessionId: string, event: AgentEvent, replay = false) => {
      listener?.(sessionId, event, replay)
    },
  }
}

describe('createBotActivityTracker', () => {
  it('tracks multiple concurrent sessions with todo priority and cleans up on idle', () => {
    let now = 10_000
    const mgr = createFakeManager()
    mgr.setSnapshot('s1', { projectPath: '/bot', harnessId: 'claude', title: 'Fix auth timeout', acpAgentId: null })
    mgr.setSnapshot('s2', { projectPath: '/repo', harnessId: 'codex', title: 'Research pricing', acpAgentId: null })
    const changed = vi.fn()
    const bots = {
      sessionBot: (id: string) => (id === 's1' || id === 's2'
        ? { bot: { id: 'bot-1' }, role: id === 's1' ? 'home' : 'work' }
        : id === 'room-1'
          ? { bot: { id: 'bot-1' }, role: 'room' }
          : null),
      get: () => ({ id: 'bot-1', harnessId: 'claude', homePath: '/bot' }),
    } as never

    const tracker = createBotActivityTracker({
      sessions: mgr.sessions,
      bots,
      onActivityChanged: changed,
      now: () => now,
    })

    mgr.emit('room-1', { type: 'status_change', status: 'streaming' })
    expect(tracker.listForBot('bot-1')).toHaveLength(0)

    mgr.emit('s1', { type: 'status_change', status: 'streaming' })
    now += 1000
    mgr.emit('s2', { type: 'status_change', status: 'streaming' })
    now += 1000
    mgr.emit('s1', {
      type: 'todos_updated',
      todos: [
        { id: '1', subject: 'Inspect logs', description: '', status: 'completed' },
        { id: '2', subject: 'Patch retry', activeForm: '正在修改重试逻辑', description: '', status: 'in_progress' },
      ],
    })
    mgr.emit('s2', {
      type: 'content_delta',
      messageId: 'm1',
      delta: { type: 'tool_use', toolUseId: 't1', toolName: 'WebFetch', input: JSON.stringify({ url: 'https://linear.app/pricing' }) },
    })

    const list = tracker.listForBot('bot-1')
    expect(list).toHaveLength(2)
    expect(list[0]).toMatchObject({
      sessionId: 's1',
      title: 'Fix auth timeout',
      harnessId: 'claude',
      signal: { source: 'todo', kind: 'custom', text: '正在修改重试逻辑', todoStep: { current: 2, total: 2 } },
    })
    expect(list[1]).toMatchObject({
      sessionId: 's2',
      title: 'Research pricing',
      harnessId: 'codex',
      signal: { source: 'tool', kind: 'browse_web', target: 'linear.app' },
    })

    mgr.emit('s1', { type: 'status_change', status: 'idle' })
    expect(tracker.listForBot('bot-1').map((a) => a.sessionId)).toEqual(['s2'])
    expect(changed).toHaveBeenCalled()
    tracker.dispose()
  })

  it('includes active tasks without a local streaming session as goal fallback', () => {
    const mgr = createFakeManager()
    const tracker = createBotActivityTracker({
      sessions: mgr.sessions,
      bots: { sessionBot: () => null, get: () => ({ id: 'bot-1', harnessId: 'claude', homePath: '/bot' }) } as never,
      onActivityChanged: vi.fn(),
    })

    const task: BotTaskRecord = {
      taskId: 'task-1',
      homeId: 'bot-home:bot-1' as never,
      botId: 'bot-1',
      originRequestId: 'req-1',
      goal: '检查 CI 构建失败原因',
      status: 'running',
      messageEntryIds: [],
      constraints: [],
      alternatives: [],
      decisions: [],
      effects: [],
      dependencies: [],
      openQuestions: [],
      artifactRefs: [],
      sessionRefs: [],
      createdAt: '2027-01-01T00:00:00.000Z',
      updatedAt: '2027-01-01T00:00:00.000Z',
    }

    const list = tracker.listForBot('bot-1', [task])
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({
      sessionId: 'task:task-1',
      taskId: 'task-1',
      signal: { source: 'goal', kind: 'custom', text: '检查 CI 构建失败原因' },
    })
    tracker.dispose()
  })
})

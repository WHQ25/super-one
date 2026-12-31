import { describe, expect, it } from 'vitest'
import {
  BOT_ACTIVITY_MIN_DWELL_MS,
  applyEventToBotActivity,
  createSessionActivityState,
  extractTodoActivitySignal,
  extractToolActivitySignal,
  formatBotActivityStatus,
} from './bot-activity-status'
import { resources } from './i18n'

function makeT(locale: 'en' | 'zh') {
  return (key: string, params?: Record<string, string | number>): string => {
    let cur: unknown = resources[locale].translation
    for (const part of key.split('.')) {
      cur = (cur as Record<string, unknown> | undefined)?.[part]
    }
    const template = typeof cur === 'string' ? cur : key
    return template.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(params?.[name] ?? ''))
  }
}

describe('bot-activity-status', () => {
  it('prioritizes in_progress todo and toggles step counts between collapsed and expanded', () => {
    const signal = extractTodoActivitySignal([
      { id: '1', subject: 'Inspect logs', description: '', status: 'completed' },
      { id: '2', subject: 'Fix auth timeout', activeForm: '正在修改登录超时重试逻辑', description: '', status: 'in_progress' },
      { id: '3', subject: 'Run tests', description: '', status: 'pending' },
    ])
    expect(signal).toEqual({
      source: 'todo',
      kind: 'custom',
      text: '正在修改登录超时重试逻辑',
      todoStep: { current: 2, total: 3 },
    })

    const tZh = makeT('zh')
    expect(formatBotActivityStatus(signal!, tZh, { includeTodoSteps: false })).toBe('正在修改登录超时重试逻辑')
    expect(formatBotActivityStatus(signal!, tZh, { includeTodoSteps: true })).toBe('正在修改登录超时重试逻辑 (2/3)')
  })

  it('keeps P1 todo above P3 tool calls and clears stale todo on new user turn', () => {
    const state = createSessionActivityState(1000, 'Fix login timeout')
    applyEventToBotActivity(state, {
      type: 'todos_updated',
      todos: [
        { id: '1', subject: 'Patch auth retry', activeForm: 'Updating auth retry logic', description: '', status: 'in_progress' },
        { id: '2', subject: 'Verify tests', description: '', status: 'pending' },
      ],
    }, { now: 1100 })
    expect(state.displayed.source).toBe('todo')

    applyEventToBotActivity(state, {
      type: 'content_delta',
      messageId: 'm1',
      delta: { type: 'tool_use', toolUseId: 'tu1', toolName: 'Read', input: JSON.stringify({ file_path: '/repo/src/auth.ts' }) },
    }, { now: 3000 })
    expect(state.displayed.source).toBe('todo')
    expect(state.displayed.text).toBe('Updating auth retry logic')

    applyEventToBotActivity(state, {
      type: 'user_message_appended',
      message: { id: 'u2', role: 'user', status: 'complete', content: [{ type: 'text', text: 'Next task' }], createdAt: '' },
    }, { now: 4000 })
    expect(state.displayed.source).toBe('thinking')
  })

  it('humanizes tools without leaking raw tool names or shell commands', () => {
    const tZh = makeT('zh')
    const tEn = makeT('en')

    const readSig = extractToolActivitySignal('Read', { file_path: '/Users/dev/app/src/auth-middleware.ts' })
    expect(formatBotActivityStatus(readSig!, tZh)).toBe('正在查看 auth-middleware.ts')

    const editSig = extractToolActivitySignal('Edit', { file_path: '/Users/dev/app/src/auth.ts' })
    expect(formatBotActivityStatus(editSig!, tEn)).toBe('Editing auth.ts')

    const testSig = extractToolActivitySignal('Bash', { command: 'bunx vitest run src/auth.test.ts' })
    expect(formatBotActivityStatus(testSig!, tZh)).toBe('正在运行单元测试')

    const summarySig = extractToolActivitySignal('Bash', { command: 'echo 1', description: '检查数据库连接状态' })
    expect(formatBotActivityStatus(summarySig!, tZh)).toBe('检查数据库连接状态')

    const webSig = extractToolActivitySignal('WebFetch', { url: 'https://www.linear.app/pricing' })
    expect(formatBotActivityStatus(webSig!, tZh)).toBe('正在查看 linear.app')

    const botPostSig = extractToolActivitySignal('mcp__superone__bot_home_post', { text: 'done' })
    expect(formatBotActivityStatus(botPostSig!, tZh)).toBe('正在整理回复')

    expect(extractToolActivitySignal('TodoWrite', { todos: [] })).toBeNull()
  })

  it('coalesces consecutive reads and applies dwell time for rapid P3 tool switches', () => {
    const state = createSessionActivityState(1000)
    const tZh = makeT('zh')

    applyEventToBotActivity(state, {
      type: 'content_delta',
      messageId: 'm1',
      delta: { type: 'tool_use', toolUseId: 'r1', toolName: 'Read', input: JSON.stringify({ file_path: '/a/auth.ts' }) },
    }, { now: 1000 })
    expect(formatBotActivityStatus(state.displayed, tZh)).toBe('正在查看 auth.ts')

    applyEventToBotActivity(state, {
      type: 'content_delta',
      messageId: 'm1',
      delta: { type: 'tool_use', toolUseId: 'r2', toolName: 'Read', input: JSON.stringify({ file_path: '/a/token.ts' }) },
    }, { now: 1200 })
    expect(formatBotActivityStatus(state.displayed, tZh)).toBe('正在查看 auth.ts 等 2 个文件')

    const changedDuringDwell = applyEventToBotActivity(state, {
      type: 'content_delta',
      messageId: 'm1',
      delta: { type: 'tool_use', toolUseId: 'b1', toolName: 'Bash', input: JSON.stringify({ command: 'bunx vitest run' }) },
    }, { now: 1000 + BOT_ACTIVITY_MIN_DWELL_MS - 100 })
    expect(changedDuringDwell).toBe(false)
    expect(state.displayed.kind).toBe('read_file')

    const changedAfterDwell = applyEventToBotActivity(state, {
      type: 'content_delta',
      messageId: 'm1',
      delta: { type: 'tool_use', toolUseId: 'b2', toolName: 'Bash', input: JSON.stringify({ command: 'bunx vitest run' }) },
    }, { now: 1000 + BOT_ACTIVITY_MIN_DWELL_MS + 100 })
    expect(changedAfterDwell).toBe(true)
    expect(state.displayed.kind).toBe('run_tests')
  })

  it('tracks P2 task_progress and compacting indicators', () => {
    const state = createSessionActivityState(1000)
    const tZh = makeT('zh')

    applyEventToBotActivity(state, {
      type: 'task_progress',
      taskId: 'sub1',
      description: 'Investigating CI',
      currentPhase: '分析最近 10 次 CI 构建日志',
      usage: { totalTokens: 0, toolUses: 1, durationMs: 1000 },
    }, { now: 1200 })
    expect(formatBotActivityStatus(state.displayed, tZh)).toBe('分析最近 10 次 CI 构建日志')

    applyEventToBotActivity(state, {
      type: 'status_indicator',
      indicator: 'compacting',
    }, { now: 1300 })
    expect(formatBotActivityStatus(state.displayed, tZh)).toBe('正在整理上下文')
  })
})

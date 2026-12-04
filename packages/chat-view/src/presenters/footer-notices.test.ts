import i18n from 'i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { ChatMessage, ModelFallbackMeta, ModelOption } from '@superone/shared/agent-types'
import { initializeChatViewI18n } from '../i18n'
import {
  collectTurnFooterNotices,
  isFooterAttachableNoticeMessage,
  partitionFooterNotices,
} from './footer-notices'

beforeAll(async () => {
  await initializeChatViewI18n('en')
})

function user(id: string, text = 'hello', overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id,
    role: 'user',
    status: 'complete',
    content: [{ type: 'text', text }],
    createdAt: '2026-09-14T00:00:00.000Z',
    providerId: 'claude',
    ...overrides,
  }
}

function assistant(id: string, overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id,
    role: 'assistant',
    status: 'complete',
    content: [{ type: 'text', text: 'reply' }],
    createdAt: '2026-09-14T00:00:01.000Z',
    providerId: 'claude',
    ...overrides,
  }
}

function systemNotice(id: string, text = 'warning'): ChatMessage {
  return {
    id,
    role: 'assistant',
    status: 'complete',
    providerId: 'system',
    createdAt: '2026-09-14T00:00:02.000Z',
    content: [{ type: 'text', text }],
    metadata: { systemNotice: { source: 'Claude Code', level: 'warning' } },
  }
}

function pluginNotice(id: string, level?: 'error'): ChatMessage {
  return {
    id,
    role: 'assistant',
    status: 'complete',
    providerId: 'system',
    createdAt: '2026-09-14T00:00:02.000Z',
    content: [{ type: 'text', text: 'module missing' }],
    metadata: { pluginNotice: { plugin: 'my-plugin', ...(level ? { level } : {}) } },
  }
}

function modelFallbackNotice(id: string, meta: ModelFallbackMeta): ChatMessage {
  return {
    id,
    role: 'assistant',
    status: 'complete',
    providerId: 'system',
    createdAt: '2026-09-14T00:00:02.000Z',
    content: [{ type: 'text', text: 'model fallback' }],
    metadata: { modelFallback: meta },
  }
}

const MODEL_CATALOG: ModelOption[] = [
  { id: 'claude-opus-5', name: 'Opus 5', description: '' },
  { id: 'claude-fable-5', name: 'Fable 5', description: '' },
]

describe('partitionFooterNotices', () => {
  it('attaches trailing systemNotice and error pluginNotice to the preceding assistant turn', () => {
    const messages = [user('u1'), assistant('a1'), systemNotice('sn1'), pluginNotice('pn1', 'error')]
    const plan = partitionFooterNotices(messages)
    expect(plan.attachedByAssistantId.get('a1')?.map(m => m.id)).toEqual(['sn1', 'pn1'])
    expect([...plan.foldedIds]).toEqual(['sn1', 'pn1'])
  })

  it('leaves non-error pluginNotice and botNotice unattached even when systemNotice is also set', () => {
    const botRow: ChatMessage = {
      ...systemNotice('bot1', 'routine done'),
      metadata: {
        botNotice: { kind: 'result', botId: 'b1', automationId: 'auto1', name: 'Daily', status: 'completed', runSessionId: 'r1', summary: 'ok' },
        systemNotice: { source: 'bot-routine', level: 'info' },
      },
    }
    const messages = [user('u1'), assistant('a1'), pluginNotice('pn-info'), botRow]
    const plan = partitionFooterNotices(messages)
    expect(plan.attachedByAssistantId.size).toBe(0)
    expect(plan.foldedIds.size).toBe(0)
  })

  it('keeps notices before the first assistant turn as orphans', () => {
    const messages = [pluginNotice('pn-boot', 'error'), user('u1'), assistant('a1')]
    const plan = partitionFooterNotices(messages)
    expect(plan.attachedByAssistantId.size).toBe(0)
    expect(plan.foldedIds.size).toBe(0)
  })

  it('does not attach notices across a new user message while keeping mid-turn steers and hidden wakes attached', () => {
    const messages = [
      user('u1'),
      assistant('a1'),
      user('steer', 'focus here', { metadata: { transcriptBoundary: { messageId: 'a1', order: 1, content: {}, items: {} } } }),
      user('wake', 'wake', { metadata: { source: 'task-notification' } }),
      systemNotice('sn-mid'),
      user('u2', 'next prompt'),
      systemNotice('sn-after-u2'),
    ]
    const plan = partitionFooterNotices(messages)
    expect(plan.attachedByAssistantId.get('a1')?.map(m => m.id)).toEqual(['sn-mid'])
    expect([...plan.foldedIds]).toEqual(['sn-mid'])
  })

  it('honors mountedAssistantIds and resolves compactErrorTargetId', () => {
    const messages = [user('u1'), assistant('a1'), systemNotice('sn1'), user('u2'), assistant('a2'), systemNotice('sn2')]
    const plan = partitionFooterNotices(messages, {
      compactError: 'context too small',
      mountedAssistantIds: new Set(['a1']),
    })
    expect(plan.attachedByAssistantId.get('a1')?.map(m => m.id)).toEqual(['sn1'])
    expect(plan.attachedByAssistantId.has('a2')).toBe(false)
    expect([...plan.foldedIds]).toEqual(['sn1'])
    expect(plan.compactErrorTargetId).toBeNull()

    const mountedLast = partitionFooterNotices(messages, {
      compactError: 'context too small',
      mountedAssistantIds: new Set(['a1', 'a2']),
    })
    expect(mountedLast.compactErrorTargetId).toBe('a2')

    const noAssistant = partitionFooterNotices([user('u1')], { compactError: 'context too small' })
    expect(noAssistant.compactErrorTargetId).toBeNull()
  })

  it('folds local and declined modelFallback notices while keeping session swaps standalone', () => {
    const localRow = modelFallbackNotice('fb-local', {
      trigger: 'refusal',
      fromModel: 'claude-fable-5',
      toModel: 'claude-opus-5',
      scope: 'local',
    })
    const declinedRow = modelFallbackNotice('fb-declined', {
      trigger: 'refusal',
      fromModel: 'claude-fable-5',
      outcome: 'declined',
    })
    const sessionRow = modelFallbackNotice('fb-session', {
      trigger: 'overloaded',
      fromModel: 'claude-fable-5',
      toModel: 'claude-opus-5',
      scope: 'session',
    })
    const defaultScopeRow = modelFallbackNotice('fb-default', {
      trigger: 'overloaded',
      toModel: 'claude-opus-5',
    })

    expect(isFooterAttachableNoticeMessage(localRow)).toBe(true)
    expect(isFooterAttachableNoticeMessage(declinedRow)).toBe(true)
    expect(isFooterAttachableNoticeMessage(sessionRow)).toBe(false)
    expect(isFooterAttachableNoticeMessage(defaultScopeRow)).toBe(false)

    const messages = [user('u1'), assistant('a1'), localRow, declinedRow, sessionRow, defaultScopeRow]
    const plan = partitionFooterNotices(messages)
    expect(plan.attachedByAssistantId.get('a1')?.map(m => m.id)).toEqual(['fb-local', 'fb-declined'])
    expect([...plan.foldedIds]).toEqual(['fb-local', 'fb-declined'])

    const orphanPlan = partitionFooterNotices([localRow, declinedRow, user('u1')])
    expect(orphanPlan.attachedByAssistantId.size).toBe(0)
    expect(orphanPlan.foldedIds.size).toBe(0)
  })
})

describe('collectTurnFooterNotices', () => {
  it('extracts inline error notices for non-terminal turns and skips them when terminal errorInfo is present', () => {
    const nonTerminal = assistant('a1', {
      status: 'complete',
      content: [{ type: 'notice', id: 'n1', level: 'error', text: 'strict review required' }],
    })
    const items = collectTurnFooterNotices({
      message: nonTerminal,
      isStreaming: false,
      t: i18n.t.bind(i18n),
      language: i18n.language,
    })
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ tone: 'error', label: 'Error', body: 'strict review required' })

    const terminal = assistant('a2', {
      status: 'error',
      content: [{ type: 'notice', id: 'n2', level: 'error', text: 'fatal error' }],
      metadata: { errorInfo: { raw: 'fatal error' } },
    })
    expect(collectTurnFooterNotices({
      message: terminal,
      isStreaming: false,
      t: i18n.t.bind(i18n),
      language: i18n.language,
    })).toEqual([])
  })

  it('extracts Codex failed MCP startup and reauthentication actions', () => {
    const onReauth = vi.fn()
    const reauthTurn = assistant('a1', {
      metadata: {
        codex: {
          threadId: 't1',
          usage: null,
          items: [],
          mcpStartup: [
            { name: 'linear', status: 'failed', failureReason: 'reauthenticationRequired' },
            { name: 'github', status: 'ready' },
          ],
        },
      },
    })
    const desktopItems = collectTurnFooterNotices({
      message: reauthTurn,
      isStreaming: false,
      mcpReauth: { busy: false, onReauth },
      t: i18n.t.bind(i18n),
      language: i18n.language,
    })
    expect(desktopItems).toHaveLength(1)
    expect(desktopItems[0]).toMatchObject({
      tone: 'warning',
      label: 'MCP Sign-in Required',
      body: 'MCP server linear needs re-authentication',
    })
    desktopItems[0].action?.onClick()
    expect(onReauth).toHaveBeenCalledWith(['linear'])

    const mobileItems = collectTurnFooterNotices({
      message: reauthTurn,
      isStreaming: false,
      t: i18n.t.bind(i18n),
      language: i18n.language,
    })
    expect(mobileItems[0].action).toBeUndefined()

    const startupFailedTurn = assistant('a2', {
      metadata: {
        codex: {
          threadId: 't1',
          usage: null,
          items: [],
          mcpStartup: [{ name: 'local', status: 'failed' }],
        },
      },
    })
    const failedItems = collectTurnFooterNotices({
      message: startupFailedTurn,
      isStreaming: false,
      t: i18n.t.bind(i18n),
      language: i18n.language,
    })
    expect(failedItems[0]).toMatchObject({
      tone: 'warning',
      label: 'MCP Startup Failed',
      body: 'MCP server local failed to start',
    })
  })

  it('formats Claude storage warnings in English and Chinese and keeps literal informational text and details', async () => {
    const storageNotice: ChatMessage = {
      id: 'sn-storage',
      role: 'assistant',
      status: 'complete',
      providerId: 'system',
      createdAt: '2026-09-14T00:00:02.000Z',
      content: [{ type: 'text', text: 'English fallback' }],
      metadata: {
        systemNotice: {
          source: 'Claude Code',
          kind: 'storage',
          level: 'warning',
          code: 'ENOSPC',
          details: { lost: ['transcript'], transcriptSessionIds: ['s1'] },
        },
      },
    }
    const infoNotice: ChatMessage = {
      id: 'sn-info',
      role: 'assistant',
      status: 'complete',
      providerId: 'system',
      createdAt: '2026-09-14T00:00:02.000Z',
      content: [{ type: 'text', text: '<b>literal</b>' }],
      metadata: { systemNotice: { source: 'Claude Code', level: 'info' } },
    }
    const base = assistant('a1')

    const enItems = collectTurnFooterNotices({
      message: base,
      isStreaming: false,
      attachedMessages: [storageNotice, infoNotice, pluginNotice('pn-err', 'error')],
      compactError: 'context too small',
      t: i18n.t.bind(i18n),
      language: 'en',
    })
    expect(enItems).toHaveLength(4)
    expect(enItems[0]).toMatchObject({
      tone: 'warning',
      label: 'Storage Warning',
      title: 'Claude Code · Storage Warning',
    })
    expect(enItems[0].body).toContain('disk is full')
    expect(enItems[0].detailsRows).toEqual([
      { label: 'code', value: 'ENOSPC' },
      { label: 'lost', value: 'transcript' },
      { label: 'transcriptSessionIds', value: 's1' },
    ])
    expect(enItems[1]).toMatchObject({
      tone: 'info',
      label: 'Claude Code Notice',
      body: '<b>literal</b>',
    })
    expect(enItems[2]).toMatchObject({
      tone: 'error',
      label: 'Plugin Error',
      title: 'my-plugin',
      body: 'module missing',
    })
    expect(enItems[3]).toMatchObject({
      tone: 'error',
      label: 'Compaction failed',
      body: 'context too small',
    })

    await i18n.changeLanguage('zh')
    try {
      const zhItems = collectTurnFooterNotices({
        message: base,
        isStreaming: false,
        attachedMessages: [storageNotice],
        t: i18n.t.bind(i18n),
        language: 'zh',
      })
      expect(zhItems[0]).toMatchObject({
        label: '存储警告',
        title: 'Claude Code · 存储警告',
      })
      expect(zhItems[0].body).toContain('磁盘已满')
      expect(zhItems[0].body).toContain('会话记录')
    } finally {
      await i18n.changeLanguage('en')
    }
  })

  it('builds warning footer badges for attached local and declined modelFallback notices', async () => {
    const localRow = modelFallbackNotice('fb-local', {
      trigger: 'overloaded',
      fromModel: 'claude-fable-5',
      toModel: 'claude-opus-5',
      scope: 'local',
    })
    const declinedRow = modelFallbackNotice('fb-declined', {
      trigger: 'refusal',
      fromModel: 'claude-fable-5',
      outcome: 'declined',
      refusalCategory: 'cyber',
    })
    const declinedOtherTriggerRow = modelFallbackNotice('fb-declined-other', {
      trigger: 'model_not_found',
      outcome: 'declined',
    })
    const localNoModelRow = modelFallbackNotice('fb-local-generic', {
      trigger: 'server_error',
      scope: 'local',
    })

    const items = collectTurnFooterNotices({
      message: assistant('a1'),
      isStreaming: false,
      attachedMessages: [localRow, declinedRow, declinedOtherTriggerRow, localNoModelRow],
      models: MODEL_CATALOG,
      t: i18n.t.bind(i18n),
      language: 'en',
    })

    expect(items).toHaveLength(4)
    expect(items[0]).toMatchObject({
      id: 'fb-local',
      tone: 'warning',
      label: 'Fallback · Opus 5',
      title: 'This response came from Opus 5',
      body: 'Only this response used a fallback model (primary model overloaded). Your session model is unchanged.',
      detailsRows: [
        { label: 'from', value: 'claude-fable-5' },
        { label: 'to', value: 'claude-opus-5' },
        { label: 'trigger', value: 'overloaded' },
        { label: 'scope', value: 'local' },
      ],
      dataAttr: {
        'data-model-fallback': 'overloaded',
        'data-model-fallback-outcome': 'swapped',
        'data-model-fallback-scope': 'local',
      },
    })
    expect(items[1]).toMatchObject({
      id: 'fb-declined',
      tone: 'warning',
      label: 'Fable 5 declined',
      title: 'Fable 5 declined',
      body: 'No fallback model was available.',
      detailsRows: [
        { label: 'model', value: 'claude-fable-5' },
        { label: 'trigger', value: 'refusal' },
        { label: 'category', value: 'cyber' },
      ],
      dataAttr: {
        'data-model-fallback': 'refusal',
        'data-model-fallback-outcome': 'declined',
      },
    })
    expect(items[2]).toMatchObject({
      id: 'fb-declined-other',
      label: 'The model declined',
      body: 'No fallback model was available (model unavailable).',
    })
    expect(items[3]).toMatchObject({
      id: 'fb-local-generic',
      label: 'Local fallback',
      title: 'Switched model',
    })

    await i18n.changeLanguage('zh')
    try {
      const zhItems = collectTurnFooterNotices({
        message: assistant('a1'),
        isStreaming: false,
        attachedMessages: [localRow, declinedRow],
        models: MODEL_CATALOG,
        t: i18n.t.bind(i18n),
        language: 'zh',
      })
      expect(zhItems[0]).toMatchObject({
        label: '仅本次 · Opus 5',
        title: '本次回复由 Opus 5 生成',
      })
      expect(zhItems[0].body).toContain('主模型负载过高')
      expect(zhItems[1]).toMatchObject({
        label: 'Fable 5 拒绝回答',
        body: '无可用备用模型。',
      })
    } finally {
      await i18n.changeLanguage('en')
    }
  })
})

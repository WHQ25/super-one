// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { botHomeIdFor, type BotHomeReadPage } from '@superone/shared/bot-home'
import { createDefaultPerSessionState, createDefaultProjectState } from '../defaults'
import { deliverSessionTurn } from './session-turn'
import {
  applyBotRuntimeToSession,
  botIdFromHomeSessionId,
  ensureBotHomeStub,
  projectBotHomePageToSession,
  refreshBotHomeSession,
  subscribeBotHomeSession,
  unsubscribeBotHomeSession,
} from './bot-home-session'
import type { ChatStore, ProjectState } from '../types'

describe('bot-home-session native ChatStore adapter', () => {
  const originalApp = (window as unknown as { app?: unknown }).app

  afterEach(() => {
    unsubscribeBotHomeSession('/bots/bot-1', botHomeIdFor('bot-1'))
    ;(window as unknown as { app?: unknown }).app = originalApp
  })

  it('extracts botId only from durable bot-home session ids', () => {
    expect(botIdFromHomeSessionId('bot-home:alpha')).toBe('alpha')
    expect(botIdFromHomeSessionId('sess-regular')).toBeNull()
    expect(botIdFromHomeSessionId(null)).toBeNull()
  })

  it('projects BotHome entries, tasks, and pending interactions onto native PerSessionState', () => {
    const prev = createDefaultPerSessionState()
    const page: BotHomeReadPage = {
      home: { kind: 'bot_home', botId: 'bot-1', homeId: botHomeIdFor('bot-1'), environmentId: 'local', projectPath: '/bots/bot-1' },
      entries: [
        {
          entryId: 'e1',
          homeId: botHomeIdFor('bot-1'),
          botId: 'bot-1',
          position: 1,
          revision: 1,
          changeSeq: 1,
          authorKind: 'user',
          authorId: 'desktop:owner',
          requestId: 'req-1',
          text: 'deploy staging',
          status: 'completed',
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
        {
          entryId: 'e2',
          homeId: botHomeIdFor('bot-1'),
          botId: 'bot-1',
          position: 2,
          revision: 1,
          changeSeq: 2,
          authorKind: 'bot',
          authorId: 'bot-1',
          requestId: 'req-1',
          text: 'Checking cluster...',
          status: 'streaming',
          createdAt: '2026-01-01T00:00:01.000Z',
          updatedAt: '2026-01-01T00:00:01.000Z',
        },
      ],
      tasks: [
        {
          taskId: 't1',
          homeId: botHomeIdFor('bot-1'),
          botId: 'bot-1',
          originRequestId: 'req-1',
          goal: 'deploy staging',
          status: 'running',
          messageEntryIds: ['e1', 'e2'],
          constraints: [],
          alternatives: [],
          decisions: [],
          effects: [],
          dependencies: [],
          openQuestions: [],
          artifactRefs: [],
          sessionRefs: [],
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:01.000Z',
        },
      ],
      pendingInteractions: [
        {
          questionId: 'perm-1',
          homeId: botHomeIdFor('bot-1'),
          botId: 'bot-1',
          ownerKind: 'session',
          ownerId: 's1',
          ownerRevision: 1,
          replyTarget: 's1',
          interactionKind: 'permission',
          toolName: 'Bash',
          prompt: 'Run deploy.sh?',
          options: ['allow', 'deny'],
          state: 'pending',
          createdAt: '2026-01-01T00:00:02.000Z',
        },
        {
          questionId: 'plan-1',
          homeId: botHomeIdFor('bot-1'),
          botId: 'bot-1',
          ownerKind: 'session',
          ownerId: 's1',
          ownerRevision: 1,
          replyTarget: 's1',
          interactionKind: 'plan_approval',
          prompt: 'Apply migration plan?',
          state: 'pending',
          createdAt: '2026-01-01T00:00:03.000Z',
        },
        {
          questionId: 'q-1',
          homeId: botHomeIdFor('bot-1'),
          botId: 'bot-1',
          ownerKind: 'session',
          ownerId: 's1',
          ownerRevision: 1,
          replyTarget: 's1',
          interactionKind: 'question',
          prompt: 'Pick target',
          questions: [
            { question: 'Pick env?', header: 'Env', options: [{ label: 'staging' }, { label: 'prod' }] },
          ],
          state: 'pending',
          createdAt: '2026-01-01T00:00:04.000Z',
        },
      ],
      hasMore: false,
      nextBeforePosition: null,
      snapshotChangeSeq: 4,
    }

    const projected = projectBotHomePageToSession(prev, page)
    expect(projected.messages?.map((m) => ({ id: m.id, role: m.role, status: m.status }))).toEqual([
      { id: 'e1', role: 'user', status: 'complete' },
      { id: 'e2', role: 'assistant', status: 'streaming' },
    ])
    expect(projected.status).toBe('streaming')
    expect(projected.pendingPermissions).toHaveLength(1)
    expect(projected.pendingPermissions?.[0]).toMatchObject({ requestId: 'perm-1', toolName: 'Bash' })
    expect(projected.pendingPlanApproval).toMatchObject({ requestId: 'plan-1', planContent: 'Apply migration plan?' })
    expect(projected.pendingQuestion?.requestId).toBe('q-1')
    expect(projected.pendingQuestion?.questions[0]?.question).toBe('Pick env?')
    expect(projected._historyHydrated).toBe(true)
    expect(projected.session).toBeNull()
  })

  it('drops a harness queue while a Home task is still running', () => {
    const prev = createDefaultPerSessionState()
    prev.status = 'streaming'
    prev.queuedMessages = [{
      id: 'queued-1',
      role: 'user',
      status: 'complete',
      providerId: 'claude',
      content: [{ type: 'text', text: 'openai 有什么新闻?' }],
      createdAt: '2026-01-01T00:00:02.000Z',
    }]
    const page: BotHomeReadPage = {
      home: { kind: 'bot_home', botId: 'bot-1', homeId: botHomeIdFor('bot-1'), environmentId: 'local', projectPath: '/bots/bot-1' },
      entries: [
        {
          entryId: 'e1',
          homeId: botHomeIdFor('bot-1'),
          botId: 'bot-1',
          position: 1,
          revision: 1,
          changeSeq: 1,
          authorKind: 'user',
          authorId: 'desktop:owner',
          requestId: 'req-1',
          text: 'openai 有什么新闻?',
          status: 'completed',
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
        {
          entryId: 'e2',
          homeId: botHomeIdFor('bot-1'),
          botId: 'bot-1',
          position: 2,
          revision: 1,
          changeSeq: 2,
          authorKind: 'bot',
          authorId: 'bot-1',
          requestId: 'req-1',
          text: 'Looking that up.',
          status: 'completed',
          createdAt: '2026-01-01T00:00:01.000Z',
          updatedAt: '2026-01-01T00:00:01.000Z',
        },
      ],
      tasks: [{
        taskId: 't1',
        homeId: botHomeIdFor('bot-1'),
        botId: 'bot-1',
        originRequestId: 'req-1',
        goal: 'openai news',
        status: 'running',
        messageEntryIds: ['e1', 'e2'],
        constraints: [],
        alternatives: [],
        decisions: [],
        effects: [],
        dependencies: [],
        openQuestions: [],
        artifactRefs: [],
        sessionRefs: [],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:01.000Z',
      }],
      pendingInteractions: [],
      hasMore: false,
      nextBeforePosition: null,
      snapshotChangeSeq: 2,
    }

    const projected = projectBotHomePageToSession(prev, page)
    expect(projected.queuedMessages).toEqual([])
    expect(projected.status).toBe('streaming')
    expect(projected.messages?.map((message) => message.status)).toEqual(['complete', 'complete'])
  })

  it('projects attachment-only entries and quote metadata into native ChatMessage rows', () => {
    const sid = botHomeIdFor('bot-1')
    const page: BotHomeReadPage = {
      home: { kind: 'bot_home', botId: 'bot-1', homeId: sid, environmentId: 'local', projectPath: '/bots/bot-1' },
      entries: [
        {
          entryId: 'e-att-only',
          homeId: sid,
          botId: 'bot-1',
          position: 1,
          revision: 1,
          changeSeq: 1,
          authorKind: 'user',
          authorId: 'desktop:owner',
          requestId: 'req-1',
          replyToEntryId: 'e-prev',
          quoteText: 'Option 2',
          text: '',
          attachments: [
            { id: 'a1', refId: 'attref_1', name: 'spec.pdf', mimeType: 'application/pdf', size: 120, kind: 'document' },
          ],
          status: 'completed',
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      tasks: [],
      pendingInteractions: [],
      hasMore: false,
      nextBeforePosition: null,
      snapshotChangeSeq: 1,
    }
    const projected = projectBotHomePageToSession(createDefaultPerSessionState(), page)
    const msg = projected.messages?.[0]
    expect(msg?.attachments).toEqual([
      { id: 'a1', name: 'spec.pdf', mimeType: 'application/pdf', base64: '', preview: true },
    ])
    expect(msg?.replyToEntryId).toBe('e-prev')
    expect(msg?.quoteText).toBe('Option 2')
    expect(msg?.content[0]).toEqual({ type: 'document', id: 'a1', name: 'spec.pdf' })
  })

  it('stages images and non-image documents via deliverSessionTurn with deterministic stagingKeys and opaque refs', async () => {
    const sid = botHomeIdFor('bot-1')
    const stagedInputs: Array<Record<string, unknown>> = []
    const sendInputs: Array<Record<string, unknown>> = []
    ;(window as unknown as { app: { bots: Record<string, unknown> } }).app = {
      bots: {
        homeStageAttachment: vi.fn(async (input: Record<string, unknown>) => {
          stagedInputs.push(input)
          return {
            id: input.id,
            refId: `attref_${String(input.stagingKey)}`,
            botId: 'bot-1',
            environmentId: 'local',
            name: input.name,
            mimeType: input.mimeType,
            size: 16,
            kind: String(input.mimeType).startsWith('image/') ? 'image' : 'document',
            status: 'ready',
          }
        }),
        homeSend: vi.fn(async (input: Record<string, unknown>) => {
          sendInputs.push(input)
          return { accepted: true, deduplicated: false }
        }),
      },
    }

    const writeScope = {
      target: { projectPath: '/bots/bot-1', sessionId: sid },
      sessionId: () => sid,
      patch: vi.fn(),
    }

    await deliverSessionTurn(vi.fn() as never, writeScope as never, {
      projectPath: '/bots/bot-1',
      titleText: '',
      request: {
        sessionId: sid,
        clientMessageId: 'desk-doc-1',
        text: '',
        replyToEntryId: 'entry-a',
        quoteText: 'Option 2',
        images: [
          { id: 'img-1', name: 'shot.png', mimeType: 'image/png', base64: 'AQID' },
          { id: 'pdf-1', name: 'spec.pdf', mimeType: 'application/pdf', base64: 'JVBERi0=' },
          { id: 'txt-1', name: 'notes.txt', mimeType: 'text/plain', base64: '', originalPath: '/tmp/notes.txt' },
        ],
      },
    })

    expect(stagedInputs).toEqual([
      expect.objectContaining({ botId: 'bot-1', stagingKey: 'desk-doc-1:att:0', name: 'shot.png', base64: 'AQID' }),
      expect.objectContaining({ botId: 'bot-1', stagingKey: 'desk-doc-1:att:1', name: 'spec.pdf', base64: 'JVBERi0=' }),
      expect.objectContaining({ botId: 'bot-1', stagingKey: 'desk-doc-1:att:2', name: 'notes.txt', sourcePath: '/tmp/notes.txt' }),
    ])
    expect(sendInputs).toHaveLength(1)
    expect(sendInputs[0]).toMatchObject({
      botId: 'bot-1',
      clientMessageId: 'desk-doc-1',
      replyToEntryId: 'entry-a',
      quoteText: 'Option 2',
      attachments: [
        expect.objectContaining({ refId: 'attref_desk-doc-1:att:0', name: 'shot.png' }),
        expect.objectContaining({ refId: 'attref_desk-doc-1:att:1', name: 'spec.pdf' }),
        expect.objectContaining({ refId: 'attref_desk-doc-1:att:2', name: 'notes.txt' }),
      ],
    })
    expect(JSON.stringify(sendInputs[0]?.attachments)).not.toContain('/tmp/notes.txt')
  })

  it('refreshes and subscribes to live onHomeChanged updates without creating a harness session', async () => {
    const listeners: Array<(botId: string) => void> = []
    let text = 'hello initial'
    const homeMarkRead = vi.fn(async () => undefined)
    const homeOpen = vi.fn(async () => ({
      home: { kind: 'bot_home' as const, botId: 'bot-1', homeId: botHomeIdFor('bot-1'), environmentId: 'local', projectPath: '/bots/bot-1' },
      activeRevision: 'r1',
      lastWorkingRevision: 'r1',
      latestChangeSeq: 1,
      unreadCount: 1,
      readPosition: 0,
      previewText: text,
      pendingInteractions: [],
      activeTasks: [],
      legacySessionId: null,
    }))
    const homeRead = vi.fn(async (): Promise<BotHomeReadPage> => ({
      home: { kind: 'bot_home', botId: 'bot-1', homeId: botHomeIdFor('bot-1'), environmentId: 'local', projectPath: '/bots/bot-1' },
      entries: [{
        entryId: 'e1',
        homeId: botHomeIdFor('bot-1'),
        botId: 'bot-1',
        position: 1,
        revision: 1,
        changeSeq: 1,
        authorKind: 'bot',
        authorId: 'bot-1',
        requestId: 'req-1',
        text,
        status: 'completed',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      }],
      tasks: [],
      pendingInteractions: [],
      hasMore: false,
      nextBeforePosition: null,
      snapshotChangeSeq: 1,
    }))
    const homeSubscribe = vi.fn(async () => ({
      events: [{ seq: 2, homeId: botHomeIdFor('bot-1'), botId: 'bot-1', kind: 'entry_updated' as const, payload: {}, createdAt: '2026-01-01T00:00:01.000Z' }],
      latestChangeSeq: 2,
      resyncRequired: false,
    }))
    ;(window as unknown as { app: { bots: Record<string, unknown> } }).app = {
      bots: {
        homeOpen,
        homeRead,
        homeMarkRead,
        homeSubscribe,
        onHomeChanged: (cb: (botId: string) => void) => {
          listeners.push(cb)
          return () => {
            const idx = listeners.indexOf(cb)
            if (idx >= 0) listeners.splice(idx, 1)
          }
        },
      },
    }

    const sid = botHomeIdFor('bot-1')
    let state = {
      projectSessions: {
        '/bots/bot-1': {
          _activeSessionId: sid,
          _sessions: { [sid]: createDefaultPerSessionState() },
          hasPendingInteraction: false,
        },
      },
    } as unknown as ChatStore
    const set = (updater: unknown) => {
      const patch = typeof updater === 'function' ? updater(state) : updater
      state = { ...state, ...patch }
    }
    const get = () => state

    subscribeBotHomeSession(set as never, get, '/bots/bot-1', sid)
    await refreshBotHomeSession(set as never, get, '/bots/bot-1', sid)

    expect(state.projectSessions['/bots/bot-1']._sessions[sid].messages[0]?.content[0]).toEqual({ type: 'text', text: 'hello initial' })
    expect(homeMarkRead).toHaveBeenCalledWith({ botId: 'bot-1', position: 1, changeSeq: 1 })

    text = 'hello updated'
    for (const cb of listeners) cb('bot-1')
    await vi.waitFor(() => {
      expect(state.projectSessions['/bots/bot-1']._sessions[sid].messages[0]?.content[0]).toEqual({ type: 'text', text: 'hello updated' })
    })
  })

  it('seeds and projects non-Claude bot runtime fields instead of defaulting to claude', async () => {
    const sid = botHomeIdFor('grok-1')
    const grokRuntime = {
      harnessId: 'acp-grok' as const,
      acpAgentId: 'grok-build',
      model: 'grok-4',
      effort: 'high',
      permissionMode: 'auto' as const,
      apiProviderId: null,
    }
    const stub = ensureBotHomeStub(
      { _activeSessionId: null, _sessions: {}, hasPendingInteraction: false } as unknown as ProjectState,
      '/bots/grok-1',
      sid,
      undefined,
      grokRuntime,
    )
    expect(stub.sessionProvider).toBe('acp-grok')
    expect(stub.preferredProvider).toBe('acp-grok')
    expect(stub.acpAgentId).toBe('grok-build')
    expect(stub.selectedModel).toBe('grok-4')
    expect(stub.selectedEffort).toBe('high')
    expect(stub.permissionMode).toBe('auto')
    expect(applyBotRuntimeToSession(stub, grokRuntime)).toBe(stub)

    const cleared = applyBotRuntimeToSession(stub, { harnessId: 'claude', permissionMode: 'default' })
    expect(cleared.sessionProvider).toBe('claude')
    expect(cleared.preferredProvider).toBe('claude')
    expect(cleared.acpAgentId).toBeNull()

    const page: BotHomeReadPage = {
      home: { kind: 'bot_home', botId: 'grok-1', homeId: sid, environmentId: 'local', projectPath: '/bots/grok-1' },
      entries: [{
        entryId: 'e1',
        homeId: sid,
        botId: 'grok-1',
        position: 1,
        revision: 1,
        changeSeq: 1,
        authorKind: 'bot',
        authorId: 'grok-1',
        requestId: 'req-1',
        text: 'hi from grok',
        status: 'completed',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      }],
      tasks: [],
      pendingInteractions: [],
      hasMore: false,
      nextBeforePosition: null,
      snapshotChangeSeq: 1,
    }
    const projected = projectBotHomePageToSession(createDefaultPerSessionState(), page, grokRuntime)
    expect(projected.sessionProvider).toBe('acp-grok')
    expect(projected.preferredProvider).toBe('acp-grok')
    expect(projected.acpAgentId).toBe('grok-build')
    expect(projected.messages?.[0]?.providerId).toBe('acp-grok')

    ;(window as unknown as { app: { bots: Record<string, unknown> } }).app = {
      bots: {
        list: vi.fn(async () => [{ id: 'grok-1', spec: { runtime: grokRuntime } }]),
        homeOpen: vi.fn(async () => ({
          home: { kind: 'bot_home' as const, botId: 'grok-1', homeId: sid, environmentId: 'local', projectPath: '/bots/grok-1' },
          activeRevision: 'r1',
          lastWorkingRevision: 'r1',
          latestChangeSeq: 1,
          unreadCount: 0,
          readPosition: 0,
          previewText: 'hi from grok',
          pendingInteractions: [],
          activeTasks: [],
          legacySessionId: null,
        })),
        homeRead: vi.fn(async () => page),
      },
    }

    let state = {
      harnessResources: {},
      projectSessions: {
        '/bots/grok-1': {
          ...createDefaultProjectState(),
          _activeSessionId: sid,
          _sessions: { [sid]: createDefaultPerSessionState() },
          hasPendingInteraction: false,
        },
      },
    } as unknown as ChatStore
    const set = (updater: unknown) => {
      const patch = typeof updater === 'function' ? updater(state) : updater
      state = { ...state, ...patch }
    }
    const get = () => state

    await refreshBotHomeSession(set as never, get, '/bots/grok-1', sid)

    const refreshed = state.projectSessions['/bots/grok-1']._sessions[sid]
    expect(refreshed.sessionProvider).toBe('acp-grok')
    expect(refreshed.preferredProvider).toBe('acp-grok')
    expect(refreshed.acpAgentId).toBe('grok-build')
    expect(refreshed.selectedModel).toBe('grok-4')
    expect(refreshed.selectedEffort).toBe('high')
    expect(refreshed.permissionMode).toBe('auto')
    expect(refreshed.messages[0]?.providerId).toBe('acp-grok')
  })

  it('re-syncs the active bot-home session model and harness when bots.onChanged fires', async () => {
    const sid = botHomeIdFor('bot-1')
    const botChangeListeners: Array<() => void> = []
    let currentRuntime: Record<string, unknown> = {
      harnessId: 'acp-grok',
      acpAgentId: 'grok-build',
      model: 'grok-4',
    }
    ;(window as unknown as { app: { bots: Record<string, unknown> } }).app = {
      bots: {
        list: vi.fn(async () => [{ id: 'bot-1', spec: { runtime: currentRuntime } }]),
        onHomeChanged: () => () => {},
        onChanged: (cb: () => void) => {
          botChangeListeners.push(cb)
          return () => {
            const idx = botChangeListeners.indexOf(cb)
            if (idx >= 0) botChangeListeners.splice(idx, 1)
          }
        },
      },
    }

    const initial = applyBotRuntimeToSession(createDefaultPerSessionState(), {
      harnessId: 'acp-grok',
      acpAgentId: 'grok-build',
      model: 'grok-4',
    })
    let state = {
      harnessResources: {},
      projectSessions: {
        '/bots/bot-1': {
          ...createDefaultProjectState(),
          _activeSessionId: sid,
          _sessions: { [sid]: initial },
          hasPendingInteraction: false,
        },
      },
    } as unknown as ChatStore
    const set = (updater: unknown) => {
      const patch = typeof updater === 'function' ? updater(state) : updater
      state = { ...state, ...patch }
    }
    const get = () => state

    subscribeBotHomeSession(set as never, get, '/bots/bot-1', sid)
    currentRuntime = { harnessId: 'codex', model: 'gpt-5-codex' }
    for (const cb of botChangeListeners) cb()

    await vi.waitFor(() => {
      const session = state.projectSessions['/bots/bot-1']._sessions[sid]
      expect(session.sessionProvider).toBe('codex')
      expect(session.preferredProvider).toBe('codex')
      expect(session.acpAgentId).toBeNull()
      expect(session.selectedCodexModel).toBe('gpt-5-codex')
    })
  })

  it('marks liveReveal only on newly arrived post after hydration and projects rich widget/suggestion entries', () => {
    const sid = botHomeIdFor('bot-1')
    const initialPage: BotHomeReadPage = {
      home: { kind: 'bot_home', botId: 'bot-1', homeId: sid, environmentId: 'local', projectPath: '/bots/bot-1' },
      entries: [
        {
          entryId: 'e-init',
          homeId: sid,
          botId: 'bot-1',
          position: 1,
          revision: 1,
          changeSeq: 1,
          authorKind: 'bot',
          authorId: 'bot-1',
          requestId: 'r1',
          status: 'completed',
          text: 'Initial history',
          widgets: [{
            id: 'w-sug',
            template: '@native/ui/task-suggestion',
            title: 'Run migration',
            data: {
              suggestionId: 'sug-desk-1',
              botId: 'bot-1',
              title: 'Run migration',
              tldr: 'Apply v42',
              prompt: 'Apply migration safely',
            },
          }],
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      suggestions: [{
        suggestionId: 'sug-desk-1',
        homeId: sid,
        botId: 'bot-1',
        entryId: 'e-init',
        sourceEnvironmentId: 'local',
        title: 'Run migration',
        tldr: 'Apply v42',
        prompt: 'Apply migration safely',
        state: 'pending',
        createdAt: '2026-01-01T00:00:00.000Z',
      }],
      tasks: [],
      pendingInteractions: [],
      hasMore: false,
      nextBeforePosition: null,
      snapshotChangeSeq: 1,
    }
    const hydrated = {
      ...createDefaultPerSessionState(),
      ...projectBotHomePageToSession(createDefaultPerSessionState(), initialPage),
    }
    expect(hydrated.messages[0]?.metadata?.botHome?.liveReveal).toBeUndefined()

    const livePage: BotHomeReadPage = {
      ...initialPage,
      entries: [
        ...initialPage.entries,
        {
          entryId: 'e-live-new',
          homeId: sid,
          botId: 'bot-1',
          position: 2,
          revision: 1,
          changeSeq: 2,
          authorKind: 'bot',
          authorId: 'bot-1',
          requestId: 'r2',
          status: 'completed',
          text: 'Arrived live',
          createdAt: '2026-01-01T00:00:05.000Z',
          updatedAt: '2026-01-01T00:00:05.000Z',
        },
      ],
      suggestions: [{
        ...initialPage.suggestions![0]!,
        state: 'launched',
        launchedRequestId: 'r2',
      }],
      snapshotChangeSeq: 2,
    }
    const updated = projectBotHomePageToSession(hydrated, livePage)
    expect(updated.messages?.[0]?.metadata?.botHome?.liveReveal).toBeUndefined()
    expect(updated.messages?.[1]?.metadata?.botHome?.liveReveal).toBe(true)
    const sugResult = updated.messages?.[0]?.content.find((b) => b.type === 'tool_result')
    expect(sugResult?.type === 'tool_result' ? JSON.parse(sugResult.summary).taskSuggestion.state : null).toBe('launched')
  })
})

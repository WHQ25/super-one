/** @vitest-environment jsdom */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { chatActions, activeSessionState, editorState, useChatStore, mentionPopup, sessionScope, goalState, scheduledSend, providerSelection } = vi.hoisted(() => {
  const mentionPopup = {
    props: null as null | { query: string; onResultState?: (q: string, isEmpty: boolean) => void },
  }
  const activeSessionState = {
    draftText: '',
    draftRemoteDeviceId: null as string | null,
    draftJson: null as object | null,
    status: 'idle' as 'idle' | 'streaming',
    ultracode: false,
    composerBorderTurn: null as 'ultracode' | 'codex-ultra' | 'codex-persistent' | null,
    composerBorderArmed: null as 'ultracode' | 'codex-ultra' | 'codex-persistent' | null,
    selectedCodexReasoningEffort: undefined as 'persistent' | 'ultra' | 'high' | undefined,
    attachments: [] as Array<{ id?: string; mimeType: string; base64: string; name: string }>,
    browserAnnotations: [] as Array<{ id: string }>,
    imageEdits: [] as Array<{ id: string; imageName: string; intro: string; changes: Array<{ id: string; kind: 'move' | 'mask'; label: string; name: string; text: string }>; ignored: string[]; uploadPaths?: string[] }>,
    mentions: [] as Array<{ kind: 'file' | 'directory' | 'agent'; value: string; displayName: string }>,
    permissionMode: 'default' as const,
    hasPendingInteraction: false,
    queuedMessages: [] as Array<{ id: string }>,
    miniAppContexts: {} as Record<string, never>,
    userSelections: [] as string[],
    replyComments: [] as Array<{ id: string; messageId: string; quote: string; text: string }>,
    projectAdditionalDirs: [] as string[],
    userAdditionalDirs: [] as string[],
    codexProjectAdditionalDirs: [] as string[],
    codexUserAdditionalDirs: [] as string[],
    additionalDirs: [] as string[],
    projectExtraDirs: [] as string[],
    additionalDirsDirty: false,
    // The composer border reads the Codex effort the selector shows.
    codexModels: [] as Array<{ id: string }>,
    messages: [] as unknown[],
    cwd: '/project' as string,
    homedir: '/home/user' as string,
    slashCommands: [] as Array<{ name: string; description: string; argumentHint: string; isSkill: boolean }>,
    preferredProvider: 'claude' as HarnessId,
    sessionProvider: null as HarnessId | null,
    acpSlashCommands: [] as Array<{ name: string; description: string; argumentHint: string; isSkill: boolean }>,
    acpSlashCommandsStatus: 'idle' as 'idle' | 'loading' | 'ready' | 'error',
    acpAgentId: null as string | null,
    sessionGoal: null as { objective: string; status: string } | null,
    agents: [] as Array<{ name: string }>,
    selectedCodexCollaborationMode: 'default' as const,
    codexPlanRejectHintActive: false,
    chatInputFocusNonce: 0,
    chatInputRestoreFocusNonce: 0,
    promptSuggestion: null as string | null,
    promptSuggestions: [] as string[],
    showDirManager: false,
    showReviewPanel: false,
    _activeSessionId: 'session-1',
    slashCommandOutput: null as { command: string; content: string; mode?: 'overlay' | 'popup' } | null,
    // Liveness fields: `isUnsentSession` reads them to decide whether this
    // session has a conversation to schedule against.
    pendingPermissions: [] as unknown[],
    pendingQuestion: null as unknown,
    pendingPlanApproval: null as unknown,
    awaitingAssistantReply: false,
    pluginStatus: {} as Record<string, string>,
    runtimeCapabilities: undefined as undefined | {
      harnessId: HarnessId
      supportsCompact?: boolean
      supportsAdditionalDirs?: boolean
      supportsQueuedSteer?: boolean
    },
  }

  const chatActions = {
    // Mirrors the real action: a plain-text write drops the doc snapshot unless
    // the composer is echoing its own editor (see stores/.../session-slice.ts).
    setDraftText: vi.fn((text: string, _target?: unknown, opts?: { keepDoc?: boolean }) => {
      activeSessionState.draftText = text
      if (!opts?.keepDoc) activeSessionState.draftJson = null
    }),
    setDraftJson: vi.fn((json: object | null) => {
      activeSessionState.draftJson = json
    }),
    sendMessage: vi.fn(async (
      _content?: unknown,
      _segments?: unknown,
      _mentions?: unknown,
      _attachments?: unknown,
      _target?: unknown,
      _options?: { clientMessageId?: string; steer?: boolean },
    ) => {}),
    steerQueuedMessage: vi.fn(async () => true),
    switchToSession: vi.fn(async () => undefined),
    editQueuedMessage: vi.fn(),
    interrupt: vi.fn(),
    toggleOpen: vi.fn(),
    addAttachment: vi.fn(),
    removeAttachment: vi.fn(),
    removeAttachmentById: vi.fn(),
    clearAttachments: vi.fn(),
    addImageEdit: vi.fn(),
    addMention: vi.fn(),
    removeMention: vi.fn(),
    dismissSlashCommandOutput: vi.fn(),
    setShowDirManager: vi.fn((show: boolean) => {
      activeSessionState.showDirManager = show
    }),
    setShowReviewPanel: vi.fn((show: boolean) => {
      activeSessionState.showReviewPanel = show
    }),
    toggleMiniAppContext: vi.fn(),
    clearMiniAppContext: vi.fn(),
    removeUserSelectionAt: vi.fn(),
    clearUserSelections: vi.fn(),
    activeProject: '/project',
    // Read by the `/side` eligibility selector. Empty means "no session row",
    // which is what this suite's composer-only scenarios actually describe.
    projectSessions: {} as Record<string, unknown>,
    isOpen: true,
    harnessResources: {
      claude: null,
      codex: null,
      'acp-grok': { agents: [], selectedAgentId: null },
      opencode: { models: [], agents: [], commands: [] },
    },
    ensureAcpSlashCommands: vi.fn(),
    _cursorSlashItems: [] as Array<{ name: string; description: string; argumentHint: string; isSkill: boolean; promptBody?: string }>,
    codexPrompts: [] as Array<{ name: string; description: string; argumentHint: string; isSkill: boolean }>,
    codexSkills: [] as Array<{ name: string; description: string; argumentHint?: string }>,
  }

  const codexCollaborationModeSpy = vi.fn()
  const useChatStore = Object.assign(
    (selector: (state: typeof chatActions) => unknown) => selector(chatActions),
    {
      getState: () => ({
        ...chatActions,
        setSelectedCodexCollaborationMode: codexCollaborationModeSpy,
      }),
    },
  )

  const editorState = {
    text: '',
    /** Every value handed to `editor.commands.setContent`, newest last. */
    setContentCalls: [] as unknown[],
    onUpdate: null as null | ((payload: { editor: unknown }) => void),
    handleKeyDown: null as null | ((view: unknown, event: KeyboardEvent) => boolean),
    handlePaste: null as null | ((view: unknown, event: ClipboardEvent) => boolean),
    /** Every value handed to `chain().insertContent`, newest last. */
    insertContentCalls: [] as unknown[],
    /** Mention nodes the doc holds besides its text. */
    mentionNodes: [] as Array<Record<string, unknown>>,
    editor: null as unknown,
    composing: false,
    destroyed: false,
  }

  const sessionScope = {
    value: null as { projectPath: string; sessionId: string } | null,
  }

  const goalState = {
    threadId: undefined as string | undefined,
    /** `window.environment.callSession`, which carries `session.getGoal` / `session.setGoal`. */
    callSession: vi.fn(),
  }

  // The queued send lives in main, so the composer only ever sees it through IPC.
  const scheduledSend = {
    row: null as null | Record<string, unknown>,
    get: vi.fn(async (): Promise<unknown> => scheduledSend.row),
    set: vi.fn(async (_sessionId: string, _patch: unknown) => null),
    clear: vi.fn(async (_sessionId: string) => undefined),
    listeners: new Set<(event: unknown) => void>(),
  }

  const providerSelection = { resolvedId: null as string | null }

  return { chatActions, activeSessionState, editorState, useChatStore, mentionPopup, sessionScope, goalState, scheduledSend, providerSelection }
})

const prepareMediaTargetMock = vi.hoisted(() => vi.fn(async (target: unknown) => target))
vi.mock('./media-composer/prepare-media-target', () => ({ prepareMediaTarget: prepareMediaTargetMock }))
vi.mock('@/lib/prepare-composer-session', () => ({ prepareComposerSession: vi.fn(async () => 'session-1') }))

vi.mock('@tiptap/react', () => {
  const stripHtml = (value: string) => value.replace(/<[^>]+>/g, '')

  /** Accepts both shapes `setContent` is called with: an HTML string or doc JSON. */
  const textFromContent = (value: unknown) => {
    if (typeof value === 'string') return stripHtml(value)
    if (!value || typeof value !== 'object') return ''
    const doc = value as { content?: Array<{ content?: Array<{ type: string; text?: string }> }> }
    const nodes = doc.content?.[0]?.content ?? []
    return nodes.map((node) => (node.type === 'hardBreak' ? '\n' : node.text ?? '')).join('')
  }

  const createEditor = () => {
    const editor = {
      setEditable: vi.fn(),
      on: vi.fn(),
      off: vi.fn(),
      storage: {
        slashDecoration: { slashCommands: [] as unknown[] },
        promptSuggestion: {
          suggestion: null as string | null,
          hint: null as string | null,
          onAccept: null as ((text: string) => void) | null,
          clickLabel: 'Click',
        },
        sessionMentionDecoration: { context: [] as unknown[] },
        gitMentionDecoration: { context: null },
      },
      getText: () => {
        if (editorState.destroyed) throw new Error('Destroyed editor accessed')
        return editorState.text
      },
      // Each attachment with an id has its chip in the document, as the real editor does.
      getJSON: () => ({ type: 'doc', content: [{ type: 'paragraph', content: [
        ...activeSessionState.attachments.flatMap((a) => (a.id ? [{ type: 'attachment', attrs: { id: a.id } }] : [])),
        ...(editorState.text ? [{ type: 'text', text: editorState.text }] : []),
      ] }] }),
      chain: () => {
        const chain = {
          focus: () => chain,
          setContent: (value: unknown) => {
            editorState.text = textFromContent(value)
            return chain
          },
          clearContent: () => {
            editorState.text = ''
            return chain
          },
          insertContent: (value: unknown) => {
            editorState.insertContentCalls.push(value)
            return chain
          },
          insertContentAt: () => chain,
          deleteRange: () => chain,
          setHardBreak: () => chain,
          scrollIntoView: () => chain,
          run: () => {
            editorState.onUpdate?.({ editor })
            return true
          },
        }
        return chain
      },
      commands: {
        focus: vi.fn(),
        clearContent: vi.fn(() => {
          editorState.text = ''
          editorState.onUpdate?.({ editor })
        }),
        setContent: vi.fn((value: unknown) => {
          editorState.setContentCalls.push(value)
          editorState.text = textFromContent(value)
          editorState.onUpdate?.({ editor })
        }),
        blur: vi.fn(),
        setHardBreak: vi.fn(),
      },
      state: {
        selection: { from: editorState.text.length },
        doc: {
          get firstChild() {
            return {
              content: { size: editorState.text.length },
              forEach: () => {},
            }
          },
          descendants: (callback: (node: { isText: boolean; text: string; type: { name: string }; isBlock: boolean }, pos: number) => boolean | void) => {
            for (const attrs of editorState.mentionNodes) callback({ isText: false, text: '', type: { name: 'mention' }, isBlock: false, attrs } as never, 0)
            if (!editorState.text) return
            callback({ isText: true, text: editorState.text, type: { name: 'text' }, isBlock: false }, 1)
          },
          resolve: () => ({
            parent: { textBetween: () => editorState.text },
            parentOffset: editorState.text.length,
            start: () => 1,
          }),
        },
      },
      view: {
        dispatch: vi.fn(),
        hasFocus: vi.fn(() => false),
        dom: document.createElement('div'),
        get composing() {
          return editorState.composing
        },
      },
      get isDestroyed() {
        return editorState.destroyed
      },
    }

    Object.defineProperty(editor, 'isEmpty', {
      get: () => editorState.text.length === 0,
    })

    return editor
  }

  return {
    useEditor: (config: {
      onUpdate?: (payload: { editor: unknown }) => void
      editorProps?: {
        handleKeyDown?: (view: unknown, event: KeyboardEvent) => boolean
        handlePaste?: (view: unknown, event: ClipboardEvent) => boolean
      }
    }) => {
      editorState.onUpdate = config.onUpdate ?? null
      editorState.handleKeyDown = config.editorProps?.handleKeyDown ?? null
      editorState.handlePaste = config.editorProps?.handlePaste ?? null
      // Real `useEditor` hands back the same instance across renders. Handing
      // back a fresh one would re-run every effect that depends on the editor,
      // hiding bugs that only show when an effect legitimately does not re-run.
      editorState.editor ??= createEditor()
      return editorState.editor
    },
    EditorContent: () => (
      <div
        data-testid="editor"
        contentEditable
        suppressContentEditableWarning
        onInput={(e) => {
          editorState.text = e.currentTarget.textContent ?? ''
          if (editorState.editor) editorState.onUpdate?.({ editor: editorState.editor })
        }}
      >
        {editorState.text}
      </div>
    ),
  }
})

const toastMock = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), info: vi.fn(), loading: vi.fn(), dismiss: vi.fn() }))
vi.mock('sonner', () => ({ toast: toastMock }))

vi.mock('@tiptap/starter-kit', () => ({
  default: { configure: () => ({}) },
}))

vi.mock('@tiptap/extension-placeholder', () => ({
  default: { configure: () => ({}) },
}))

vi.mock('./mentions/mention-node', () => ({
  MentionNode: {},
}))

vi.mock('./image-compress', () => ({
  downscaleImage: async (file: File) => ({ attachment: { name: file.name, mimeType: file.type, base64: 'QUJD' }, downscaled: false }),
  base64ToFile: (base64: string, type: string, name: string) => new File([base64], name, { type }),
}))

vi.mock('./paste-chip-node', () => ({
  PasteChipNode: {},
  liftBlockPasteChips: (doc: unknown) => doc,
}))

vi.mock('./slash/slash-decoration', () => ({
  SlashDecoration: { configure: () => ({}) },
}))

vi.mock('./prompt-suggestion', () => ({
  PromptSuggestion: {},
}))

vi.mock('@/stores/chat', () => ({
  CODEX_REJECT_PLAN_PLACEHOLDER: 'reject-plan',
  CLAUDE_INTERCEPTED_COMMAND_NAMES: new Set(['clear', 'provider', 'mcp', 'workflows']),
  runClaudeInterceptedCommand: vi.fn(),
  useChatStore,
  useActiveSession: (selector: (state: typeof activeSessionState) => unknown) => selector(activeSessionState),
  useIsRemoteLocked: () => !!activeSessionState.draftRemoteDeviceId,
  useSessionScope: () => sessionScope.value,
  selectCodexPrompts: (state: typeof chatActions) => state.codexPrompts,
  selectActiveCodexSkills: (state: typeof chatActions) => state.codexSkills,
  selectActiveCursorSlashItems: (state: typeof chatActions) => state._cursorSlashItems,
  selectOpenCodeCommands: (state: typeof chatActions) => state.harnessResources.opencode.commands,
  getLatestCodexThreadId: () => goalState.threadId,
}))

vi.mock('@/stores/app', () => {
  const appState = { recentFolders: [] as unknown[], currentFolder: null, _worktrees: {} as Record<string, never>, viewingBotId: null as string | null }
  const useAppStore = (selector: (state: typeof appState) => unknown) => selector(appState)
  useAppStore.getState = () => appState
  return {
    useEffectiveProjectRoot: () => null,
    selectEffectiveProjectRoot: () => null,
    useAppStore,
  }
})

vi.mock('./ContextUsage', () => ({
  ContextUsage: () => null,
}))

vi.mock('./mentions/MentionPopup', () => ({
  MentionPopup: (props: { query: string; onResultState?: (q: string, isEmpty: boolean) => void }) => {
    mentionPopup.props = props
    return <div data-testid="mention-popup" data-query={props.query} />
  },
}))

vi.mock('./AttachmentChipNode', () => ({
  AttachmentChipNode: () => null,
}))

vi.mock('./ContextBar', () => ({
  ContextBar: () => null,
}))

vi.mock('./ModelSelector', () => ({
  ModelSelector: () => null,
}))

vi.mock('../model-selector/useSelectorProviders', () => ({
  useResolvedProviderId: () => providerSelection.resolvedId,
}))

vi.mock('./GoalIndicator', () => ({
  GoalIndicator: ({
    goal,
    harnessName,
    composing,
    onExitCompose,
    onEdit,
    onPause,
  }: {
    goal: { objective: string } | null
    harnessName: string
    composing: boolean
    onExitCompose: () => void
    onEdit: () => void
    onPause?: () => Promise<void>
  }) => (
    <div data-testid="goal-indicator" data-harness={harnessName} data-composing={composing}>
      {goal?.objective}
      <button type="button" data-testid="goal-exit" onClick={onExitCompose}>Exit</button>
      <button type="button" data-testid="goal-edit" onClick={onEdit}>Edit</button>
      {onPause ? <button type="button" data-testid="goal-pause" onClick={() => void onPause()}>Pause</button> : null}
    </div>
  ),
}))

vi.mock('./slash/ProviderSlashPopup', () => ({
  ProviderSlashPopup: () => null,
}))


vi.mock('./ReviewPanel', () => ({
  ReviewPanel: () => <div>review panel</div>,
}))

vi.mock('./StopButton', () => ({
  StopButton: () => null,
}))

import { useCodexRealtimeViewStore } from '@/stores/codex-realtime-view'
import { useQueuedSteeringStore } from '@/stores/queued-steering'
import { runClaudeInterceptedCommand } from '@/stores/chat'
import { ChatInput } from './ChatInput'
import { chatInputAPI } from './chat-input-api'
import { useOriginalUploads } from './attachment-originals'
import { HARNESS_CAPABILITIES } from '@superone/shared/harness/harness-capabilities'
import type { HarnessId } from '@superone/shared/agent-types'
import { resetRealtimeCallForTests, useRealtimeCallStore } from '@/stores/realtime-call'

it('keeps a remote draft observable without echoing mobile edits into the store', async () => {
  activeSessionState.draftRemoteDeviceId = 'phone'
  activeSessionState.draftText = 'Editing on phone'
  const { rerender } = render(<ChatInput />)
  await waitFor(() => expect(editorState.text).toBe('Editing on phone'))
  expect(screen.getByTestId('editor').closest('[inert]')).not.toBeNull()
  expect(chatActions.setDraftText).not.toHaveBeenCalled()
  expect(chatActions.setDraftJson).not.toHaveBeenCalled()

  activeSessionState.draftText = 'Latest mobile content'
  rerender(<ChatInput />)
  await waitFor(() => expect(editorState.text).toBe('Latest mobile content'))
  expect(chatActions.setDraftText).not.toHaveBeenCalled()
  activeSessionState.draftRemoteDeviceId = null
  rerender(<ChatInput />)
  expect(screen.getByTestId('editor').closest('[inert]')).toBeNull()
  const editor = editorState.editor as { setEditable: ReturnType<typeof vi.fn> }
  expect(editor.setEditable).toHaveBeenLastCalledWith(true, false)
})

beforeEach(() => {
  vi.clearAllMocks()
  editorState.text = ''
  editorState.setContentCalls = []
  editorState.onUpdate = null
  editorState.handleKeyDown = null
  editorState.handlePaste = null
  editorState.insertContentCalls = []
  editorState.editor = null
  editorState.composing = false
  editorState.destroyed = false
  activeSessionState.draftText = ''
  activeSessionState.draftRemoteDeviceId = null
  activeSessionState.draftJson = null
  activeSessionState.status = 'idle'
  activeSessionState.awaitingAssistantReply = false
  activeSessionState.ultracode = false
  activeSessionState.composerBorderTurn = null
  activeSessionState.composerBorderArmed = null
  activeSessionState.selectedCodexReasoningEffort = undefined
  activeSessionState.attachments = []
  activeSessionState.imageEdits = []
  activeSessionState.mentions = []
  activeSessionState.preferredProvider = 'claude'
  activeSessionState.sessionProvider = null
  activeSessionState.acpAgentId = null
  activeSessionState.sessionGoal = null
  activeSessionState.promptSuggestion = null
  activeSessionState.promptSuggestions = []
  chatActions._cursorSlashItems = []
  chatActions.codexPrompts = []
  chatActions.codexSkills = []
  activeSessionState.showDirManager = false
  activeSessionState.showReviewPanel = false
  activeSessionState._activeSessionId = 'session-1'
  activeSessionState.additionalDirs = []
  activeSessionState.projectExtraDirs = []
  activeSessionState.additionalDirsDirty = false
  activeSessionState.messages = []
  activeSessionState.runtimeCapabilities = undefined
  useCodexRealtimeViewStore.setState({ sessions: {} })
  sessionScope.value = null
  editorState.mentionNodes = []
  goalState.threadId = undefined
  goalState.callSession.mockReset()
  scheduledSend.get.mockReset().mockImplementation(async () => scheduledSend.row)
  Object.assign(window.environment, {
    callSession: (connection: string, sessionId: string, method: string, input: { patch?: unknown }) => {
      if (method === 'session.scheduledSend.get') return scheduledSend.get()
      if (method === 'session.scheduledSend.set') return scheduledSend.set(sessionId, input.patch)
      if (method === 'session.scheduledSend.clear') return scheduledSend.clear(sessionId)
      return goalState.callSession(connection, sessionId, method, input)
    },
    onScheduledSendChanged: (cb: (event: unknown) => void) => {
      scheduledSend.listeners.add(cb)
      return () => scheduledSend.listeners.delete(cb)
    },
  })
  toastMock.error.mockReset()
  scheduledSend.row = null
  scheduledSend.listeners.clear()
  providerSelection.resolvedId = null
  Object.assign(window, {
    app: {
      ...window.app,
      getGitMentionCapabilities: vi.fn(async () => ({ repo: 'not-repo', github: false })),
      getMediaServerPort: vi.fn(async () => 0),
      // Spreading `window.app` drops the shared proxy defaults (a proxy over an
      // empty target enumerates nothing), so these have to be named explicitly.
    },
  })
  mentionPopup.props = null
})

/** The mock editor is held as `unknown`; the ghost lives in extension storage. */
function ghostSuggestion(): string | null {
  const editor = editorState.editor as
    | { storage: { promptSuggestion: { suggestion: string | null } } }
    | null
  return editor?.storage.promptSuggestion.suggestion ?? null
}

function ghostOnAccept(): ((text: string) => void) | null {
  const editor = editorState.editor as
    | { storage: { promptSuggestion: { onAccept: ((text: string) => void) | null } } }
    | null
  return editor?.storage.promptSuggestion.onAccept ?? null
}

function ghostClickLabel(): string | null {
  const editor = editorState.editor as
    | { storage: { promptSuggestion: { clickLabel: string } } }
    | null
  return editor?.storage.promptSuggestion.clickLabel ?? null
}

function typeInEditor(value: string) {
  const editor = screen.getByTestId('editor')
  editor.textContent = value
  fireEvent.input(editor)
}

/** First argument of the most recent `sendMessage` call. */
function sentText(): string | undefined {
  const calls = chatActions.sendMessage.mock.calls as unknown[][]
  return calls.at(-1)?.[0] as string | undefined
}

/**
 * Send stays disabled until the queued-send read resolves. A click in that
 * window hits `handleSend` while `canSend` is still false, so the handler
 * returns and `sendMessage` is never called. Waiting only for the IPC call to
 * start passes on a fast machine and fails when CI is slower.
 */
async function clickSend(): Promise<void> {
  const send = await waitFor(() => {
    const button = screen.getByRole('button', { name: /^send$/i })
    expect(button).toBeEnabled()
    return button
  })
  fireEvent.click(send)
}

describe('ChatInput', () => {
  it.each([
    { provider: 'codex' as const, effort: 'persistent' as const, mode: 'codex-persistent' as const },
    { provider: 'codex' as const, effort: 'ultra' as const, mode: 'codex-ultra' as const },
    { provider: 'claude' as const, effort: undefined, mode: 'ultracode' as const },
  ])('draws the $mode border while armed or running its first turn and clears it once idle', ({ provider, effort, mode }) => {
    activeSessionState.preferredProvider = provider
    activeSessionState.selectedCodexReasoningEffort = effort
    activeSessionState.ultracode = mode === 'ultracode'
    const { container, rerender } = render(<ChatInput />)
    const border = () => container.querySelector(`[data-mode="${mode}"]`)
    expect(border()).not.toBeInTheDocument()

    activeSessionState.composerBorderArmed = mode
    rerender(<ChatInput />)
    expect(border()).toBeInTheDocument()

    activeSessionState.awaitingAssistantReply = true
    activeSessionState.composerBorderTurn = mode
    activeSessionState.composerBorderArmed = null
    rerender(<ChatInput />)
    expect(border()).toBeInTheDocument()

    activeSessionState.status = 'streaming'
    activeSessionState.awaitingAssistantReply = false
    if (provider === 'codex') activeSessionState.selectedCodexReasoningEffort = 'high'
    else activeSessionState.ultracode = false
    rerender(<ChatInput />)
    expect(border()).toBeInTheDocument()

    activeSessionState.status = 'idle'
    activeSessionState.awaitingAssistantReply = false
    activeSessionState.composerBorderTurn = null
    activeSessionState.selectedCodexReasoningEffort = effort
    activeSessionState.ultracode = mode === 'ultracode'
    rerender(<ChatInput />)
    expect(border()).not.toBeInTheDocument()
  })

  it('does not access a destroyed editor while Activity restores effects', () => {
    editorState.destroyed = true
    expect(() => render(<ChatInput />)).not.toThrow()
  })

  it('opens the Codex review panel after switching providers without remounting', () => {
    const { rerender } = render(<ChatInput />)

    activeSessionState.preferredProvider = 'codex'
    rerender(<ChatInput />)

    const editor = screen.getByTestId('editor')
    editor.textContent = '/review'
    fireEvent.input(editor)

    rerender(<ChatInput />)

    chatActions.setDraftText.mockClear()
    chatActions.setShowReviewPanel.mockClear()

    const slashButton = screen.getAllByText('/review').map((node) => node.closest('button')).find(Boolean) ?? null
    expect(slashButton).toBeTruthy()

    fireEvent.mouseDown(slashButton!)

    expect(chatActions.setShowReviewPanel).toHaveBeenCalledWith(true)
  })

  it('does not subscribe or refocus when the project focus changes outside a scoped pane', () => {
    sessionScope.value = { projectPath: '/project', sessionId: 'session-1' }
    let projectActiveSessionId = 'session-1'
    const readProjectActiveSessionId = vi.fn(() => projectActiveSessionId)
    Object.defineProperty(activeSessionState, '_activeSessionId', {
      configurable: true,
      get: readProjectActiveSessionId,
      set: (value: string) => { projectActiveSessionId = value },
    })

    try {
      const { rerender } = render(<ChatInput />)
      const firstEditor = editorState.editor as { commands: { focus: ReturnType<typeof vi.fn> } }
      firstEditor.commands.focus.mockClear()

      activeSessionState._activeSessionId = 'session-2'
      rerender(<ChatInput />)

      const nextEditor = editorState.editor as { commands: { focus: ReturnType<typeof vi.fn> } }
      expect(readProjectActiveSessionId).not.toHaveBeenCalled()
      expect(firstEditor.commands.focus).not.toHaveBeenCalled()
      expect(nextEditor.commands.focus).not.toHaveBeenCalled()
    } finally {
      Object.defineProperty(activeSessionState, '_activeSessionId', {
        configurable: true,
        writable: true,
        value: projectActiveSessionId,
      })
    }
  })

  it('primes the Codex goal from the app server, then renders the shared snapshot', async () => {
    // Codex is the one harness that has to be asked; the read lands in the store
    // as a `session_goal` event, which is what the indicator actually reads.
    activeSessionState.preferredProvider = 'codex'
    goalState.threadId = 'thread-1'
    goalState.callSession.mockResolvedValue({ goal: null })
    activeSessionState.sessionGoal = { objective: 'Ship the goal UX', status: 'active' }

    render(<ChatInput />)

    await waitFor(() => {
      expect(goalState.callSession).toHaveBeenCalledWith('local', 'session-1', 'session.getGoal', {})
      expect(goalState.callSession).toHaveBeenCalledWith('local', 'session-1', 'session.catchUpPrompt', {})
    })
    const indicator = screen.getByTestId('goal-indicator')
    expect(indicator).toHaveTextContent('Ship the goal UX')
    expect(indicator).toHaveAttribute('data-harness', 'Codex')
  })

  it('enters Grok goal mode from a bare /goal, then sends the draft as the goal', async () => {
    activeSessionState.preferredProvider = 'acp-grok'
    activeSessionState.sessionProvider = 'acp-grok'
    activeSessionState.acpAgentId = 'grok-build'
    activeSessionState.draftText = '/goal'
    editorState.text = '/goal'

    const { rerender } = render(<ChatInput />)
    await clickSend()

    // Nothing was posted; the chip announces the mode instead of a dialog.
    expect(chatActions.sendMessage).not.toHaveBeenCalled()
    const chip = screen.getByTestId('goal-indicator')
    expect(chip).toHaveAttribute('data-composing', 'true')
    expect(chip).toHaveAttribute('data-harness', 'Grok')

    typeInEditor('Ship login')
    // The store mock is not reactive; the app re-renders on the draft write.
    rerender(<ChatInput />)
    await clickSend()

    expect(sentText()).toBe('/goal Ship login')
    // Mode ends with the send; with no live goal there is nothing left to show.
    expect(screen.queryByTestId('goal-indicator')).toBeNull()
  })

  it('sets a Grok goal typed inline without a detour through goal mode', async () => {
    activeSessionState.preferredProvider = 'acp-grok'
    activeSessionState.sessionProvider = 'acp-grok'
    activeSessionState.acpAgentId = 'grok-build'
    activeSessionState.draftText = '/goal Ship login'
    editorState.text = '/goal Ship login'

    render(<ChatInput />)
    await clickSend()

    expect(sentText()).toBe('/goal Ship login')
    expect(screen.queryByTestId('goal-indicator')).toBeNull()
  })

  it('leaves goal mode on Escape and keeps the draft', async () => {
    activeSessionState.preferredProvider = 'acp-grok'
    activeSessionState.sessionProvider = 'acp-grok'
    activeSessionState.acpAgentId = 'grok-build'
    activeSessionState.draftText = '/goal'
    editorState.text = '/goal'

    render(<ChatInput />)
    await clickSend()
    expect(screen.getByTestId('goal-indicator')).toHaveAttribute('data-composing', 'true')

    typeInEditor('half a thought')
    act(() => {
      editorState.handleKeyDown!(null, new KeyboardEvent('keydown', { key: 'Escape' }))
    })

    expect(screen.queryByTestId('goal-indicator')).toBeNull()
    expect(screen.getByTestId('editor')).toHaveTextContent('half a thought')
  })

  it('edits a live Grok goal by re-entering goal mode with the objective in the composer', () => {
    activeSessionState.preferredProvider = 'acp-grok'
    activeSessionState.sessionProvider = 'acp-grok'
    activeSessionState.acpAgentId = 'grok-build'
    activeSessionState.sessionGoal = { objective: 'Ship login', status: 'active' }

    render(<ChatInput />)
    fireEvent.click(screen.getByTestId('goal-edit'))

    expect(screen.getByTestId('goal-indicator')).toHaveAttribute('data-composing', 'true')
    expect(editorState.text).toBe('Ship login')
  })

  it('sets a Codex goal over RPC before any turn has run, leaving the thread to its host', async () => {
    activeSessionState.preferredProvider = 'codex'
    goalState.callSession.mockResolvedValue({ ok: true })
    activeSessionState.draftText = '/goal'
    editorState.text = '/goal'

    const { rerender } = render(<ChatInput />)
    const send = document.querySelector('button .lucide-arrow-up')!.closest('button')!
    // Query dispatch precedes the state update that enables sending.
    await waitFor(() => expect(send).toBeEnabled())
    fireEvent.click(send)
    expect(screen.getByTestId('goal-indicator')).toHaveAttribute('data-composing', 'true')

    typeInEditor('Ship the goal UX')
    rerender(<ChatInput />)
    fireEvent.click(send)

    expect(goalState.callSession).toHaveBeenCalledWith('local', 'session-1', 'session.setGoal', { objective: 'Ship the goal UX' })
    expect(chatActions.sendMessage).not.toHaveBeenCalled()
    expect(toastMock.error).not.toHaveBeenCalled()
  })

  it('sends Grok /goal pause through as a prompt', async () => {
    activeSessionState.preferredProvider = 'acp-grok'
    activeSessionState.sessionProvider = 'acp-grok'
    activeSessionState.acpAgentId = 'grok-build'
    activeSessionState.draftText = '/goal pause'
    editorState.text = '/goal pause'

    render(<ChatInput />)
    const send = document.querySelector('button .lucide-arrow-up')!.closest('button')!
    await waitFor(() => expect(send).toBeEnabled())
    fireEvent.click(send)

    expect(sentText()).toBe('/goal pause')
    expect(screen.queryByTestId('goal-indicator')).toBeNull()
  })

  it('shows a live Grok goal next to the model controls', () => {
    activeSessionState.preferredProvider = 'acp-grok'
    activeSessionState.sessionProvider = 'acp-grok'
    activeSessionState.acpAgentId = 'grok-build'
    activeSessionState.sessionGoal = { objective: 'Ship login', status: 'active' }

    render(<ChatInput />)

    const indicator = screen.getByTestId('goal-indicator')
    expect(indicator).toHaveTextContent('Ship login')
    expect(indicator).toHaveAttribute('data-harness', 'Grok')
  })

  it('pauses a live Grok goal with interrupt instead of posting /goal pause', async () => {
    activeSessionState.preferredProvider = 'acp-grok'
    activeSessionState.sessionProvider = 'acp-grok'
    activeSessionState.acpAgentId = 'grok-build'
    activeSessionState.status = 'streaming'
    activeSessionState.sessionGoal = { objective: 'Ship login', status: 'active' }

    render(<ChatInput />)
    fireEvent.click(screen.getByTestId('goal-pause'))

    await waitFor(() => expect(chatActions.interrupt).toHaveBeenCalled())
    expect(chatActions.sendMessage).not.toHaveBeenCalled()
  })

  it('posts /goal pause from the chip only when the Grok turn is idle', async () => {
    activeSessionState.preferredProvider = 'acp-grok'
    activeSessionState.sessionProvider = 'acp-grok'
    activeSessionState.acpAgentId = 'grok-build'
    activeSessionState.status = 'idle'
    activeSessionState.sessionGoal = { objective: 'Ship login', status: 'active' }

    render(<ChatInput />)
    fireEvent.click(screen.getByTestId('goal-pause'))

    await waitFor(() => expect(chatActions.sendMessage).toHaveBeenCalled())
    expect(sentText()).toBe('/goal pause')
    expect(chatActions.interrupt).not.toHaveBeenCalled()
  })

  it('keeps the goal surface out of a harness that has none', () => {
    activeSessionState.preferredProvider = 'opencode'
    activeSessionState.sessionProvider = 'opencode'
    activeSessionState.sessionGoal = { objective: 'Ship login', status: 'active' }

    render(<ChatInput />)

    expect(screen.queryByTestId('goal-indicator')).toBeNull()
  })

  it('sets a Claude condition typed inline as a /goal turn', async () => {
    activeSessionState.draftText = '/goal all tests pass'
    editorState.text = '/goal all tests pass'

    render(<ChatInput />)
    await clickSend()

    expect(sentText()).toBe('/goal all tests pass')
    expect(screen.queryByTestId('goal-indicator')).toBeNull()
  })

  it('sends Claude /goal clear through as a prompt', async () => {
    // Claude has no pause, so `clear` is its whole lifecycle vocabulary — it must
    // reach the CLI rather than reopen the editor on the word "clear".
    activeSessionState.draftText = '/goal clear'
    editorState.text = '/goal clear'

    render(<ChatInput />)
    await clickSend()

    expect(sentText()).toBe('/goal clear')
    expect(screen.queryByTestId('goal-indicator')).toBeNull()
  })

  it('passes the mosaic session scope as the sendMessage target', async () => {
    sessionScope.value = { projectPath: '/project', sessionId: 'sid-new' }
    activeSessionState.draftText = 'hello from tile'
    editorState.text = 'hello from tile'

    render(<ChatInput />)
    await clickSend()

    expect(chatActions.sendMessage).toHaveBeenCalledWith(
      'hello from tile',
      expect.any(Array),
      expect.any(Array),
      expect.any(Array),
      { projectPath: '/project', sessionId: 'sid-new' },
      undefined,
    )
  })

  it('steers directly when Enter is pressed twice within the 100ms send delay', async () => {
    activeSessionState.status = 'streaming'
    activeSessionState.sessionProvider = 'claude'
    const { rerender } = render(<ChatInput />)
    await waitFor(() => expect(scheduledSend.get).toHaveBeenCalled())
    await act(async () => {})
    typeInEditor('change course')
    rerender(<ChatInput />)

    act(() => { editorState.handleKeyDown?.(null, new KeyboardEvent('keydown', { key: 'Enter' })) })
    expect(chatActions.sendMessage).not.toHaveBeenCalled()
    rerender(<ChatInput />)
    act(() => { editorState.handleKeyDown?.(null, new KeyboardEvent('keydown', { key: 'Enter' })) })

    expect(chatActions.sendMessage).toHaveBeenCalledExactlyOnceWith(
      'change course',
      expect.any(Array),
      expect.any(Array),
      expect.any(Array),
      { projectPath: '/project', sessionId: 'session-1' },
      { steer: true },
    )
    expect(chatActions.steerQueuedMessage).not.toHaveBeenCalled()
  })

  it('sends after 100ms and promotes to steer when second Enter arrives within 400ms', async () => {
    activeSessionState.status = 'streaming'
    activeSessionState.sessionProvider = 'claude'
    const { rerender } = render(<ChatInput />)
    await waitFor(() => expect(scheduledSend.get).toHaveBeenCalled())
    await act(async () => {})
    typeInEditor('change course')
    rerender(<ChatInput />)

    act(() => { editorState.handleKeyDown?.(null, new KeyboardEvent('keydown', { key: 'Enter' })) })
    expect(chatActions.sendMessage).not.toHaveBeenCalled()
    await waitFor(() => expect(chatActions.sendMessage).toHaveBeenCalledExactlyOnceWith(
      'change course',
      expect.any(Array),
      expect.any(Array),
      expect.any(Array),
      { projectPath: '/project', sessionId: 'session-1' },
      { clientMessageId: expect.stringMatching(/^user_/) },
    ))
    const sentId = chatActions.sendMessage.mock.calls[0]?.[5]?.clientMessageId
    expect(sentId).toMatch(/^user_/)
    expect(chatActions.steerQueuedMessage).not.toHaveBeenCalled()

    rerender(<ChatInput />)
    act(() => { editorState.handleKeyDown?.(null, new KeyboardEvent('keydown', { key: 'Enter' })) })
    expect(useQueuedSteeringStore.getState().ids.has(sentId!)).toBe(true)
    await waitFor(() => expect(chatActions.steerQueuedMessage).toHaveBeenCalledExactlyOnceWith(
      sentId,
      { projectPath: '/project', sessionId: 'session-1' },
      { silent: true },
    ))
  })

  it('waits for an in-flight send before steering on double Enter', async () => {
    activeSessionState.status = 'streaming'
    activeSessionState.sessionProvider = 'claude'
    let resolveSend!: () => void
    chatActions.sendMessage.mockImplementationOnce(() => new Promise<void>((resolve) => { resolveSend = resolve }))
    const { rerender } = render(<ChatInput />)
    await waitFor(() => expect(scheduledSend.get).toHaveBeenCalled())
    await act(async () => {})
    typeInEditor('change course')
    rerender(<ChatInput />)

    act(() => { editorState.handleKeyDown?.(null, new KeyboardEvent('keydown', { key: 'Enter' })) })
    await waitFor(() => expect(chatActions.sendMessage).toHaveBeenCalledOnce())
    const sentId = chatActions.sendMessage.mock.calls[0]?.[5]?.clientMessageId
    expect(sentId).toMatch(/^user_/)

    rerender(<ChatInput />)
    act(() => { editorState.handleKeyDown?.(null, new KeyboardEvent('keydown', { key: 'Enter' })) })
    await act(async () => {})
    expect(chatActions.steerQueuedMessage).not.toHaveBeenCalled()

    await act(async () => { resolveSend() })
    expect(chatActions.steerQueuedMessage).toHaveBeenCalledExactlyOnceWith(
      sentId,
      { projectPath: '/project', sessionId: 'session-1' },
      { silent: true },
    )
  })

  it('queues a send made while the agent works after a single Enter without steering', async () => {
    activeSessionState.status = 'streaming'
    activeSessionState.sessionProvider = 'claude'
    const { rerender } = render(<ChatInput />)
    await waitFor(() => expect(scheduledSend.get).toHaveBeenCalled())
    await act(async () => {})
    typeInEditor('later please')
    rerender(<ChatInput />)

    act(() => { editorState.handleKeyDown?.(null, new KeyboardEvent('keydown', { key: 'Enter' })) })

    await waitFor(() => expect(chatActions.sendMessage).toHaveBeenCalledOnce())
    expect(chatActions.sendMessage.mock.calls[0]).toEqual([
      'later please',
      expect.any(Array),
      expect.any(Array),
      expect.any(Array),
      { projectPath: '/project', sessionId: 'session-1' },
      { clientMessageId: expect.stringMatching(/^user_/) },
    ])
    await new Promise((resolve) => setTimeout(resolve, 350))
    rerender(<ChatInput />)
    act(() => { editorState.handleKeyDown?.(null, new KeyboardEvent('keydown', { key: 'Enter' })) })
    await act(async () => {})
    expect(chatActions.steerQueuedMessage).not.toHaveBeenCalled()
  })

  it('places the realtime voice control immediately after the send control', () => {
    activeSessionState.preferredProvider = 'codex'
    activeSessionState.sessionProvider = 'codex'

    render(<ChatInput />)

    const send = document.querySelector('button .lucide-arrow-up')?.closest('button')
    const realtime = document.querySelector('button .lucide-audio-lines')?.closest('button')
    expect(send).toBeTruthy()
    expect(realtime).toBeTruthy()
    expect(send!.compareDocumentPosition(realtime!) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0)
  })

  it('hides the realtime voice entry while a Codex turn streams and restores it when idle', () => {
    activeSessionState.preferredProvider = 'codex'
    activeSessionState.sessionProvider = 'codex'
    activeSessionState.status = 'streaming'

    const { rerender } = render(<ChatInput />)

    expect(document.querySelector('button .lucide-audio-lines')).not.toBeInTheDocument()

    activeSessionState.status = 'idle'
    rerender(<ChatInput />)

    expect(document.querySelector('button .lucide-audio-lines')?.closest('button')).toBeEnabled()
  })

  it('keeps the realtime voice control mounted while a delegated Codex turn is streaming', () => {
    activeSessionState.preferredProvider = 'codex'
    activeSessionState.sessionProvider = 'codex'

    const { rerender } = render(<ChatInput />)
    const realtime = document.querySelector('button .lucide-audio-lines')?.closest('button')
    expect(realtime).toBeTruthy()

    act(() => {
      useCodexRealtimeViewStore.getState().setRealtimeSession('session-1', 'realtime-1')
    })
    activeSessionState.status = 'streaming'
    rerender(<ChatInput />)

    expect(document.querySelector('button .lucide-audio-lines')?.closest('button')).toBe(realtime)
  })

  it('hides the additional directory hint after realtime voice starts', () => {
    activeSessionState.preferredProvider = 'codex'
    activeSessionState.sessionProvider = 'codex'
    activeSessionState.additionalDirs = ['/extra']

    render(<ChatInput />)
    expect(screen.getByText('extra')).toBeInTheDocument()

    act(() => {
      useCodexRealtimeViewStore.getState().setRealtimeSession('session-1', 'realtime-1')
    })

    expect(screen.queryByText('extra')).toBeNull()
  })
})

describe('ChatInput prompt suggestions', () => {
  // Claude emits a single `suggestion`; xAI/Grok emits a `suggestions` list. The first
  // entry always takes the ghost slot so Tab-to-accept works the same in both harnesses;
  // only the alternatives beyond it get a chip. No string appears on both surfaces.
  it('renders a single suggestion as ghost text only, without a chip row', () => {
    activeSessionState.promptSuggestion = 'Add a pending count to the Projects header'
    activeSessionState.promptSuggestions = ['Add a pending count to the Projects header']

    render(<ChatInput />)

    expect(ghostSuggestion()).toBe('Add a pending count to the Projects header')
    expect(
      screen.queryByRole('button', { name: 'Add a pending count to the Projects header' }),
    ).toBeNull()
  })

  it('keeps the first of a multi-option set as ghost text and chips only the rest', () => {
    activeSessionState.promptSuggestion = 'Ship it'
    activeSessionState.promptSuggestions = ['Ship it', 'Explain the diff first', 'Run the tests']

    render(<ChatInput />)

    expect(ghostSuggestion()).toBe('Ship it')
    expect(screen.queryByRole('button', { name: 'Ship it' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Explain the diff first' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Run the tests' })).toBeTruthy()
  })

  it('applies the clicked suggestion chip to the composer', async () => {
    activeSessionState.promptSuggestion = 'Ship it'
    activeSessionState.promptSuggestions = ['Ship it', 'Explain the diff first']

    render(<ChatInput />)
    fireEvent.click(screen.getByRole('button', { name: 'Explain the diff first' }))

    await waitFor(() => expect(editorState.text).toBe('Explain the diff first'))
  })

  it('wires onAccept to apply the ghost suggestion to the composer', async () => {
    activeSessionState.promptSuggestion = 'Ship it'
    activeSessionState.promptSuggestions = ['Ship it']

    render(<ChatInput />)

    const onAccept = ghostOnAccept()
    expect(onAccept).toBeTypeOf('function')
    expect(ghostClickLabel()).toBe('Click')
    act(() => onAccept?.('Ship it'))

    await waitFor(() => expect(editorState.text).toBe('Ship it'))
  })

  it('hides both suggestion surfaces while a turn is streaming', () => {
    activeSessionState.status = 'streaming'
    activeSessionState.promptSuggestion = 'Ship it'
    activeSessionState.promptSuggestions = ['Ship it', 'Explain the diff first']

    render(<ChatInput />)

    expect(ghostSuggestion()).toBeNull()
    expect(ghostOnAccept()).toBeNull()
    expect(screen.queryByRole('button', { name: 'Ship it' })).toBeNull()
  })
})

describe('ChatInput draft restore', () => {
  it('rebuilds the composer from a plain-text draft without swallowing mention tags', async () => {
    // What editing a queued message hands back: the raw text, no doc snapshot.
    // Restoring it through an HTML string would drop the `<superone-ref>` element
    // and take the file mention with it.
    const draft =
      'check <superone-ref><kind>file</kind><name>a.ts</name><value>src/a.ts</value></superone-ref> please'
    activeSessionState.draftText = draft

    render(<ChatInput />)

    await waitFor(() => expect(editorState.text).toBe(draft))
  })

  it('paints an external plain-text write into a composer that was already typed in', async () => {
    const { rerender } = render(<ChatInput />)
    typeInEditor('half typed')

    // What a writer outside the composer does (the "make a commit" button, a
    // widget, a mini-app): replace the draft text, with no doc snapshot to go
    // with it. The composer has to rebuild from that text.
    expect(activeSessionState.draftJson).not.toBeNull()
    chatActions.setDraftText('make a commit')
    rerender(<ChatInput />)

    await waitFor(() => expect(editorState.text).toBe('make a commit'))
  })

  it('still paints an external write after an editor update that left the text alone', async () => {
    const { rerender } = render(<ChatInput />)
    typeInEditor('half typed')

    // Inserting an attachment chip updates the doc without changing getText(),
    // so this effect never re-runs to consume the echo marker.
    act(() => {
      editorState.onUpdate?.({ editor: editorState.editor })
    })

    chatActions.setDraftText('make a commit')
    rerender(<ChatInput />)

    await waitFor(() => expect(editorState.text).toBe('make a commit'))
  })

  it('keeps the doc snapshot when the composer echoes its own typing', () => {
    render(<ChatInput />)

    typeInEditor('hello')

    // Dropping the snapshot on every keystroke would rebuild the doc from plain
    // text and cost the mention/attachment chips their inline positions.
    expect(chatActions.setDraftText).toHaveBeenCalledWith('hello', undefined, { keepDoc: true })
  })

  it('restores a multi-line plain-text draft as doc JSON, so the breaks survive', async () => {
    activeSessionState.draftText = 'first line\nsecond line'

    render(<ChatInput />)

    // An HTML string would collapse the newline; hardBreak nodes do not.
    await waitFor(() => expect(editorState.setContentCalls).toHaveLength(1))
    expect(editorState.setContentCalls[0]).toEqual({
      type: 'doc',
      content: [{
        type: 'paragraph',
        content: [
          { type: 'text', text: 'first line' },
          { type: 'hardBreak' },
          { type: 'text', text: 'second line' },
        ],
      }],
    })
  })
})

describe('ChatInput @-mention no-match suppression', () => {
  it('keeps the popup hidden while typing further past a query that returned no matches', () => {
    render(<ChatInput />)

    typeInEditor('@zzz')
    expect(screen.getByTestId('mention-popup')).toHaveAttribute('data-query', 'zzz')

    mentionPopup.props!.onResultState!('zzz', true)

    typeInEditor('@zzzz')
    expect(screen.queryByTestId('mention-popup')).toBeNull()

    typeInEditor('@zzzzz')
    expect(screen.queryByTestId('mention-popup')).toBeNull()
  })

  it('does not re-flash the popup on each backspace, only re-showing once the query is below the no-match length', () => {
    render(<ChatInput />)

    typeInEditor('@zzz')
    expect(screen.getByTestId('mention-popup')).toHaveAttribute('data-query', 'zzz')
    mentionPopup.props!.onResultState!('zzz', true)

    typeInEditor('@zzzz')
    expect(screen.queryByTestId('mention-popup')).toBeNull()

    typeInEditor('@zzz')
    expect(screen.queryByTestId('mention-popup')).toBeNull()

    typeInEditor('@zz')
    expect(screen.getByTestId('mention-popup')).toHaveAttribute('data-query', 'zz')
  })

  it('re-shows the popup when the user backspaces and retypes different characters past a prior no-match prefix', () => {
    render(<ChatInput />)

    typeInEditor('@claudesessoi')
    expect(screen.getByTestId('mention-popup')).toHaveAttribute('data-query', 'claudesessoi')
    mentionPopup.props!.onResultState!('claudesessoi', true)

    typeInEditor('@claudesessoix')
    expect(screen.queryByTestId('mention-popup')).toBeNull()

    typeInEditor('@claudesessio')
    expect(screen.getByTestId('mention-popup')).toHaveAttribute('data-query', 'claudesessio')
  })

  it('keeps the popup open during IME composition even when transient pinyin exceeds the prior no-match length', () => {
    const { rerender } = render(<ChatInput />)

    editorState.composing = true
    typeInEditor('@chu')
    rerender(<ChatInput />)
    expect(screen.getByTestId('mention-popup')).toHaveAttribute('data-query', 'chu')

    mentionPopup.props!.onResultState!('chu', true)

    typeInEditor("@chu'su")
    rerender(<ChatInput />)
    expect(screen.getByTestId('mention-popup')).toHaveAttribute('data-query', "chu'su")

    editorState.composing = false
    typeInEditor('@出宿')
    rerender(<ChatInput />)
    expect(screen.getByTestId('mention-popup')).toHaveAttribute('data-query', '出宿')
  })

  it('tracks the no-match length per @ token so a later @ is not suppressed by an earlier one', () => {
    const { rerender } = render(<ChatInput />)

    typeInEditor('@aaa')
    rerender(<ChatInput />)
    expect(screen.getByTestId('mention-popup')).toHaveAttribute('data-query', 'aaa')
    mentionPopup.props!.onResultState!('aaa', true)

    typeInEditor('@aaa@bbb')
    rerender(<ChatInput />)

    expect(screen.getByTestId('mention-popup')).toHaveAttribute('data-query', 'bbb')
  })

  it('keeps the popup closed after Escape and treats further typing as plain text', () => {
    const { rerender } = render(<ChatInput />)

    typeInEditor('@session')
    rerender(<ChatInput />)
    expect(screen.getByTestId('mention-popup')).toHaveAttribute('data-query', 'session')

    expect(editorState.handleKeyDown).toBeTruthy()
    let handled = false
    act(() => {
      const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
      handled = editorState.handleKeyDown!(null, esc)
    })
    expect(handled).toBe(true)
    rerender(<ChatInput />)
    expect(screen.queryByTestId('mention-popup')).toBeNull()

    // Same @ token — continue typing must not re-open the popup.
    typeInEditor('@session more')
    rerender(<ChatInput />)
    expect(screen.queryByTestId('mention-popup')).toBeNull()

    // Removing the @ clears dismissal; a fresh @ re-enables matching.
    typeInEditor('plain text')
    rerender(<ChatInput />)
    expect(screen.queryByTestId('mention-popup')).toBeNull()

    typeInEditor('@file')
    rerender(<ChatInput />)
    expect(screen.getByTestId('mention-popup')).toHaveAttribute('data-query', 'file')
  })
})

describe('ChatInput slash command grouping', () => {
  it.each([
    { descriptions: ['Create new skills', 'Create new skills'], count: 1 },
    { descriptions: ['Create new skills', 'Create a Codex skill'], count: 2 },
  ])('keeps $count skill rows and current highlights while filtering same-named skills', ({ descriptions, count }) => {
    activeSessionState.preferredProvider = 'codex'
    activeSessionState.sessionProvider = 'codex'
    chatActions.codexSkills = [
      ...descriptions.map((description) => ({ name: 'skill-creator', description })),
      { name: 'release', description: 'Release app' },
      { name: 'shadcn', description: 'UI components' },
    ]

    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const { rerender } = render(<ChatInput />)
      for (const query of ['/', '/s', '/sk', '/ski', '/skil', '/skill', '/skill-', '/skill-c']) {
        typeInEditor(query)
        rerender(<ChatInput />)
        const rows = screen.getAllByRole('button').filter((button) =>
          button.querySelector('.font-medium')?.textContent === '/skill-creator',
        )
        expect(rows).toHaveLength(count)
        for (const row of rows) {
          expect(Array.from(row.querySelectorAll('.text-highlighted')).map((span) => span.textContent).join('')).toBe(query)
        }
      }
      expect(screen.getByText('Skills').parentElement).toHaveTextContent(`Skills· ${count}`)
      expect(errors.mock.calls.filter((args) => args.join(' ').includes('same key'))).toHaveLength(0)
    } finally {
      errors.mockRestore()
    }
  })

  it('shows account commands only for Codex with the official OpenAI provider', () => {
    activeSessionState.preferredProvider = 'codex'

    const { rerender } = render(<ChatInput />)
    typeInEditor('/')
    rerender(<ChatInput />)
    expect(screen.queryByText('Sign in to ChatGPT')).toBeTruthy()
    expect(screen.queryByText('Sign out of ChatGPT')).toBeTruthy()
    expect(screen.queryByText('Show auth status')).toBeNull()
    expect(screen.queryByText('Show available commands')).toBeNull()

    providerSelection.resolvedId = 'custom-provider'
    rerender(<ChatInput />)
    expect(screen.queryByText('Sign in to ChatGPT')).toBeNull()
    expect(screen.queryByText('Sign out of ChatGPT')).toBeNull()
  })

  it('shows the local add-dir command in the Codex slash popup', () => {
    activeSessionState.preferredProvider = 'codex'

    const { rerender } = render(<ChatInput />)
    typeInEditor('/')
    rerender(<ChatInput />)

    const addDirButton = screen.getByText('Manage additional working directories').closest('button')
    expect(addDirButton).toBeTruthy()
    expect(addDirButton).toHaveTextContent('/add-dir')
  })

  it('offers add-dir to ACP, which also accepts extra working roots', () => {
    activeSessionState.preferredProvider = 'acp-grok'
    activeSessionState.sessionProvider = 'acp-grok'

    const { rerender } = render(<ChatInput />)
    typeInEditor('/')
    rerender(<ChatInput />)

    expect(screen.queryByText('Manage additional working directories')).toBeTruthy()
  })

  it('hides add-dir for a harness that reads only its cwd', () => {
    activeSessionState.preferredProvider = 'opencode'
    activeSessionState.sessionProvider = 'opencode'

    const { rerender } = render(<ChatInput />)
    typeInEditor('/')
    rerender(<ChatInput />)

    expect(screen.queryByText('Manage additional working directories')).toBeNull()
  })

  it('restores add-dir when the provider switches to a supporting harness without a remount', () => {
    activeSessionState.preferredProvider = 'opencode'
    activeSessionState.sessionProvider = 'opencode'

    const { rerender } = render(<ChatInput />)
    typeInEditor('/')
    rerender(<ChatInput />)
    expect(screen.queryByText('Manage additional working directories')).toBeNull()

    // Same mounted component, new provider — a memo that forgot to depend on the
    // provider would keep serving the unsupported catalog.
    activeSessionState.preferredProvider = 'codex'
    activeSessionState.sessionProvider = 'codex'
    rerender(<ChatInput />)

    expect(screen.queryByText('Manage additional working directories')).toBeTruthy()
  })

  it('splits the slash popup into Slash commands and Skills sections with commands listed first', () => {
    activeSessionState.slashCommands = [
      { name: 'release', description: 'Release the app', argumentHint: '', isSkill: true },
      { name: 'clear', description: 'Clear conversation', argumentHint: '', isSkill: false },
      { name: 'tdd', description: 'Run the TDD workflow', argumentHint: '', isSkill: true },
      { name: 'compact', description: 'Compact the context', argumentHint: '', isSkill: false },
    ]

    const { rerender } = render(<ChatInput />)
    typeInEditor('/')
    rerender(<ChatInput />)

    expect(screen.getByText('Slash commands')).toBeInTheDocument()
    expect(screen.getByText('Skills')).toBeInTheDocument()

    const order = screen
      .getAllByRole('button')
      .map((b) => b.querySelector('.font-medium')?.textContent)
      .filter((name): name is string => typeof name === 'string' && name.startsWith('/'))

    // Claude accepts extra roots, so the host `/add-dir` entry joins the
    // commands group — skills still come after every command.
    expect(order.slice(0, 4).sort()).toEqual([
      '/add-dir[project|session] [dir]', '/clear', '/compact', '/goal<condition>',
    ])
    expect(order.slice(4, 6).sort()).toEqual(['/release', '/tdd'])
  })

  it('limits slash command and skill descriptions to two lines', () => {
    activeSessionState.slashCommands = [
      { name: 'clear', description: 'Clear conversation', argumentHint: '', isSkill: false },
      { name: 'release', description: 'Release the app', argumentHint: '', isSkill: true },
    ]

    const { rerender } = render(<ChatInput />)
    typeInEditor('/')
    rerender(<ChatInput />)

    expect(screen.getByText('Clear conversation')).toHaveClass('line-clamp-2')
    expect(screen.getByText('Release the app')).toHaveClass('line-clamp-2')
  })

  it('keeps slash command names single-line and lets argument hints compress', () => {
    activeSessionState.slashCommands = [
      {
        name: 'execute-plan',
        description: 'Execute a PR Plan DAG',
        argumentHint: '<design-doc-path> [--effort N] [--concurrency N] [--dry-run]',
        isSkill: false,
      },
    ]

    const { rerender } = render(<ChatInput />)
    typeInEditor('/')
    rerender(<ChatInput />)

    // Command name is split across highlight spans — match the outer wrapper by classes.
    const commandName = screen.getByText((_, el) =>
      el?.classList.contains('shrink-0') === true
      && el.classList.contains('whitespace-nowrap')
      && el.textContent === '/execute-plan',
    )
    expect(commandName).toBeTruthy()
    const argumentHint = screen.getByText(/<design-doc-path>/)
    expect(argumentHint).toHaveClass('truncate', 'min-w-0', 'flex-1')
  })

  it('shows Codex skill, custom command, and review argument hints', () => {
    activeSessionState.preferredProvider = 'codex'
    activeSessionState.sessionProvider = 'codex'
    chatActions.codexSkills = [{ name: 'release', description: 'Release app', argumentHint: '[alpha|stable]' }]
    chatActions.codexPrompts = [{ name: 'deploy', description: 'Deploy app', argumentHint: '<env>', isSkill: false }]

    const { rerender } = render(<ChatInput />)
    typeInEditor('/')
    rerender(<ChatInput />)

    expect(screen.getByText('[alpha|stable]')).toBeInTheDocument()
    expect(screen.getByText('<env>')).toBeInTheDocument()
    expect(screen.getByText('branch <name> | commit <sha>')).toBeInTheDocument()
  })

  it('drops the per-row skill badge now that skills have their own section', () => {
    activeSessionState.slashCommands = [
      { name: 'clear', description: 'Clear conversation', argumentHint: '', isSkill: false },
      { name: 'release', description: 'Release the app', argumentHint: '', isSkill: true },
    ]

    const { rerender } = render(<ChatInput />)
    typeInEditor('/')
    rerender(<ChatInput />)

    expect(screen.getByText('Slash commands')).toBeInTheDocument()
    expect(screen.queryByText('skill')).toBeNull()
  })

  it('does not show Claude project skills/commands when provider is ACP', () => {
    activeSessionState.preferredProvider = 'acp-grok'
    activeSessionState.sessionProvider = 'acp-grok'
    activeSessionState.slashCommands = [
      { name: 'compact', description: 'Claude compact', argumentHint: '', isSkill: false },
      { name: 'tdd', description: 'Claude skill', argumentHint: '', isSkill: true },
      { name: 'release', description: 'Claude skill', argumentHint: '', isSkill: true },
    ]
    activeSessionState.acpSlashCommands = [
      { name: 'web', description: 'ACP web search', argumentHint: 'q', isSkill: false },
    ]

    const { rerender } = render(<ChatInput />)
    typeInEditor('/')
    rerender(<ChatInput />)

    const labels = screen
      .getAllByRole('button')
      .map((b) => b.querySelector('.font-medium')?.textContent ?? '')
      .filter(Boolean)

    expect(labels.some((label) => label.startsWith('/web'))).toBe(true)
    expect(labels.some((label) => label.startsWith('/clear'))).toBe(true)
    expect(labels.some((label) => label.startsWith('/compact'))).toBe(false)
    expect(labels.some((label) => label.startsWith('/tdd'))).toBe(false)
    expect(labels.some((label) => label.startsWith('/release'))).toBe(false)
    expect(screen.queryByText('Skills')).toBeNull()
  })

  it('shows host /recap for Grok ACP and hides it for other ACP agents', () => {
    activeSessionState.preferredProvider = 'acp-grok'
    activeSessionState.sessionProvider = 'acp-grok'
    activeSessionState.acpAgentId = 'grok-build'
    activeSessionState.acpSlashCommands = []

    const { rerender } = render(<ChatInput />)
    typeInEditor('/')
    rerender(<ChatInput />)

    let labels = screen
      .getAllByRole('button')
      .map((b) => b.querySelector('.font-medium')?.textContent ?? '')
      .filter(Boolean)
    expect(labels.some((label) => label.startsWith('/recap'))).toBe(true)
    expect(labels.some((label) => label.startsWith('/clear'))).toBe(true)
    expect(labels.some((label) => label.startsWith('/mcp'))).toBe(true)
    expect(labels.some((label) => label.startsWith('/workflows'))).toBe(true)

    activeSessionState.acpAgentId = 'opencode'
    rerender(<ChatInput />)
    typeInEditor('/')
    rerender(<ChatInput />)

    labels = screen
      .getAllByRole('button')
      .map((b) => b.querySelector('.font-medium')?.textContent ?? '')
      .filter(Boolean)
    expect(labels.some((label) => label.startsWith('/recap'))).toBe(false)
    expect(labels.some((label) => label.startsWith('/clear'))).toBe(true)
  })

  it('shows Cursor host commands and scanned skills, not Claude or workflows', () => {
    activeSessionState.preferredProvider = 'cursor'
    activeSessionState.sessionProvider = 'cursor'
    activeSessionState.slashCommands = [
      { name: 'compact', description: 'Claude compact', argumentHint: '', isSkill: false },
      { name: 'tdd', description: 'Claude skill', argumentHint: '', isSkill: true },
    ]
    chatActions._cursorSlashItems = [
      { name: 'review', description: 'Review the diff', argumentHint: '', isSkill: true },
      { name: 'ship', description: 'Ship it', argumentHint: '', isSkill: false },
    ]

    const { rerender } = render(<ChatInput />)
    typeInEditor('/')
    rerender(<ChatInput />)

    const labels = screen
      .getAllByRole('button')
      .map((b) => b.querySelector('.font-medium')?.textContent ?? '')
      .filter(Boolean)

    expect(labels.some((label) => label.startsWith('/clear'))).toBe(true)
    expect(labels.some((label) => label.startsWith('/mcp'))).toBe(true)
    expect(labels.some((label) => label.startsWith('/review'))).toBe(true)
    expect(labels.some((label) => label.startsWith('/ship'))).toBe(true)
    expect(labels.some((label) => label.startsWith('/workflows'))).toBe(false)
    expect(labels.some((label) => label.startsWith('/compact'))).toBe(true)
    expect(labels.some((label) => label.startsWith('/add-dir'))).toBe(true)
    expect(labels.some((label) => label.startsWith('/tdd'))).toBe(false)
    expect(screen.getAllByRole('button').some((button) => (button.textContent ?? '').includes('Claude compact'))).toBe(false)
  })

  it('hides Cursor /compact and /add-dir when the live session cannot compact or take extra roots', () => {
    activeSessionState.preferredProvider = 'cursor'
    activeSessionState.sessionProvider = 'cursor'
    activeSessionState.runtimeCapabilities = {
      harnessId: 'cursor',
      supportsCompact: false,
      supportsAdditionalDirs: false,
      supportsQueuedSteer: false,
    }

    const { rerender } = render(<ChatInput />)
    typeInEditor('/')
    rerender(<ChatInput />)

    const labels = screen
      .getAllByRole('button')
      .map((b) => b.querySelector('.font-medium')?.textContent ?? '')
      .filter(Boolean)

    expect(labels.some((label) => label.startsWith('/clear'))).toBe(true)
    expect(labels.some((label) => label.startsWith('/mcp'))).toBe(true)
    expect(labels.some((label) => label.startsWith('/compact'))).toBe(false)
    expect(labels.some((label) => label.startsWith('/add-dir'))).toBe(false)
  })

  // The popup and a typed send share one slash policy; send-message.test.ts covers the typed side.
  it.each([
    ['claude', 'clear'],
    ['claude', 'workflows'],
    [ 'acp-grok', 'workflows'],
    ['cursor', 'clear'],
  ] as const)('runs the %s host command /%s from the popup instead of writing it', (harness, name) => {
    activeSessionState.preferredProvider = harness
    activeSessionState.sessionProvider = harness
    activeSessionState.acpAgentId = 'grok-build'
    activeSessionState.acpSlashCommands = []
    activeSessionState.slashCommands = [{ name, description: `${name} command`, argumentHint: '', isSkill: false }]

    const { rerender } = render(<ChatInput />)
    typeInEditor(`/${name}`)
    rerender(<ChatInput />)

    chatActions.setDraftText.mockClear()
    const button = screen.getAllByText(`/${name}`).map((node) => node.closest('button')).find(Boolean)
    fireEvent.mouseDown(button!)

    expect(runClaudeInterceptedCommand).toHaveBeenCalledWith(name)
    expect(chatActions.setDraftText.mock.calls.at(-1)?.[0] ?? '').not.toContain(`/${name} `)
  })

  it('enters Codex plan mode from the /plan row instead of writing it', () => {
    activeSessionState.preferredProvider = 'codex'
    activeSessionState.sessionProvider = 'codex'

    const { rerender } = render(<ChatInput />)
    typeInEditor('/plan')
    rerender(<ChatInput />)

    const button = screen.getAllByText('/plan').map((node) => node.closest('button')).find(Boolean)
    fireEvent.mouseDown(button!)

    expect(useChatStore.getState().setSelectedCodexCollaborationMode).toHaveBeenCalledWith('plan', undefined)
    expect(runClaudeInterceptedCommand).not.toHaveBeenCalled()
  })

  it('expands a Cursor command body including newlines into the editor', () => {
    activeSessionState.preferredProvider = 'cursor'
    activeSessionState.sessionProvider = 'cursor'
    chatActions._cursorSlashItems = [
      {
        name: 'ship',
        description: 'Ship it',
        argumentHint: '',
        isSkill: false,
        promptBody: 'Ship the current branch.\nThen tag the release.',
      },
    ]

    const { rerender } = render(<ChatInput />)
    typeInEditor('/')
    rerender(<ChatInput />)

    chatActions.setDraftText.mockClear()
    fireEvent.mouseDown(screen.getByText('Ship it').closest('button')!)

    expect(chatActions.setDraftText.mock.calls.at(-1)?.[0]).toBe(
      'Ship the current branch.\nThen tag the release.',
    )
  })

  it('lists a Cursor skill and command with the same name and expands only the command', () => {
    activeSessionState.preferredProvider = 'cursor'
    activeSessionState.sessionProvider = 'cursor'
    chatActions._cursorSlashItems = [
      { name: 'review', description: 'Skill review', argumentHint: '', isSkill: true },
      {
        name: 'review',
        description: 'Command review',
        argumentHint: '',
        isSkill: false,
        promptBody: 'Review the diff.',
      },
    ]

    const { rerender } = render(<ChatInput />)
    typeInEditor('/')
    rerender(<ChatInput />)

    expect(screen.getByText('Skill review')).toBeTruthy()
    expect(screen.getByText('Command review')).toBeTruthy()

    chatActions.setDraftText.mockClear()
    fireEvent.mouseDown(screen.getByText('Command review').closest('button')!)
    expect(chatActions.setDraftText.mock.calls.at(-1)?.[0]).toBe('Review the diff.')

    chatActions.setDraftText.mockClear()
    fireEvent.mouseDown(screen.getByText('Skill review').closest('button')!)
    expect(chatActions.setDraftText.mock.calls.at(-1)?.[0]).toBe('/review ')
  })
})

describe('ChatInput scheduled send', () => {
  const SEND_AT = Date.UTC(2026, 0, 1, 14, 30, 0)
  const SCREENSHOT = { id: 'att-1', name: 'screenshot.png', mimeType: 'image/png', base64: 'iVBORw0KGgo=' }

  function queued(overrides: Record<string, unknown> = {}) {
    return {
      sessionId: 'session-1',
      sendAt: SEND_AT,
      message: null,
      armed: false,
      source: 'rate_limit',
      ...overrides,
    }
  }

  it('sends immediately while nothing is queued', async () => {
    const { rerender } = render(<ChatInput />)
    await waitFor(() => expect(scheduledSend.get).toHaveBeenCalled())
    typeInEditor('ship it')
    rerender(<ChatInput />)
    await clickSend()

    expect(chatActions.sendMessage).toHaveBeenCalled()
    expect(scheduledSend.set).not.toHaveBeenCalled()
  })

  it('queues the composer draft for the offered time instead of sending it now', async () => {
    scheduledSend.row = queued()
    const { rerender } = render(<ChatInput />)
    await screen.findByRole('button', { name: /schedule for/i })

    typeInEditor('finish the migration')
    rerender(<ChatInput />)
    fireEvent.click(screen.getByRole('button', { name: /schedule for/i }))

    await waitFor(() => expect(scheduledSend.set).toHaveBeenCalledWith(
      'session-1',
      { armed: true, message: 'finish the migration', attachments: null, sendAt: SEND_AT },
    ))
    expect(chatActions.sendMessage).not.toHaveBeenCalled()
  })

  it('queues the composer attachments with the text', async () => {
    scheduledSend.row = queued()
    activeSessionState.attachments = [SCREENSHOT]
    const { rerender } = render(<ChatInput />)
    await screen.findByRole('button', { name: /schedule for/i })

    typeInEditor('what is wrong here?')
    rerender(<ChatInput />)
    fireEvent.click(screen.getByRole('button', { name: /schedule for/i }))

    await waitFor(() => expect(scheduledSend.set).toHaveBeenCalledWith(
      'session-1',
      { armed: true, message: 'what is wrong here?', attachments: [SCREENSHOT], sendAt: SEND_AT },
    ))
  })

  it('follows an attachment added after arming without restating the text', async () => {
    scheduledSend.row = queued({ armed: true, message: 'look at this' })
    const { rerender } = render(<ChatInput />)
    await screen.findByRole('button', { name: /cancel scheduled send/i })
    typeInEditor('look at this')
    rerender(<ChatInput />)
    scheduledSend.set.mockClear()

    activeSessionState.attachments = [SCREENSHOT]
    rerender(<ChatInput />)

    await waitFor(
      () => expect(scheduledSend.set).toHaveBeenCalledWith('session-1', { attachments: [SCREENSHOT] }),
      { timeout: 2000 },
    )
  })

  it('leaves the draft in the composer, because the schedule mirrors it', async () => {
    scheduledSend.row = queued()
    const { rerender } = render(<ChatInput />)
    await screen.findByRole('button', { name: /schedule for/i })

    typeInEditor('finish the migration')
    rerender(<ChatInput />)
    chatActions.setDraftText.mockClear()
    fireEvent.click(screen.getByRole('button', { name: /schedule for/i }))

    expect(editorState.text).toBe('finish the migration')
    expect(chatActions.setDraftText).not.toHaveBeenCalledWith('')
  })

  it('follows later edits so what goes out is what the composer says', async () => {
    scheduledSend.row = queued({ armed: true, message: 'first draft' })
    const { rerender } = render(<ChatInput />)
    await screen.findByRole('button', { name: /cancel scheduled send/i })
    scheduledSend.set.mockClear()

    typeInEditor('second draft')
    rerender(<ChatInput />)

    await waitFor(
      () => expect(scheduledSend.set).toHaveBeenCalledWith(
        'session-1',
        { message: 'second draft' },
      ),
      { timeout: 2000 },
    )
  })

  it('will not send before it knows whether this session has something queued', async () => {
    let resolveRead: (row: unknown) => void = () => {}
    scheduledSend.get.mockImplementation(() => new Promise((resolve) => { resolveRead = resolve }))
    const { rerender } = render(<ChatInput />)
    typeInEditor('send this now')
    rerender(<ChatInput />)

    act(() => {
      editorState.handleKeyDown?.(null, new KeyboardEvent('keydown', { key: 'Enter' }))
    })
    // The draft is persisted per session and the armed row mirrors it, so
    // sending into the read window would put the same text out twice.
    expect(chatActions.sendMessage).not.toHaveBeenCalled()

    await act(async () => { resolveRead(queued({ armed: true, message: 'send this now' })) })
    expect(chatActions.sendMessage).not.toHaveBeenCalled()
  })

  it('refuses to send past an unanswered offer either', async () => {
    scheduledSend.row = queued()
    const { rerender } = render(<ChatInput />)
    await screen.findByRole('button', { name: /schedule for/i })

    typeInEditor('try it anyway')
    rerender(<ChatInput />)
    act(() => {
      editorState.handleKeyDown?.(null, new KeyboardEvent('keydown', { key: 'Enter' }))
    })

    // Under a usage limit an immediate send only bounces off the same wall. The
    // way out is switching provider, which retires the offer in main.
    expect(chatActions.sendMessage).not.toHaveBeenCalled()
  })

  it('refuses an immediate send while anything is queued, whatever queued it', async () => {
    scheduledSend.row = queued({ armed: true, message: 'run the tests', source: 'manual' })
    const { rerender } = render(<ChatInput />)
    await screen.findByRole('button', { name: /cancel scheduled send/i })

    typeInEditor('send this now')
    rerender(<ChatInput />)
    act(() => {
      editorState.handleKeyDown?.(null, new KeyboardEvent('keydown', { key: 'Enter' }))
    })

    // Sending now would empty the composer the schedule mirrors, so the same
    // text would go out again at the due time. Cancel first.
    expect(chatActions.sendMessage).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: /^send$/i })).toBeNull()
  })

  it('does not blank a queued message when the composer is emptied', async () => {
    scheduledSend.row = queued({ armed: true, message: 'run the tests', source: 'manual' })
    render(<ChatInput />)
    await screen.findByRole('button', { name: /cancel scheduled send/i })
    scheduledSend.set.mockClear()

    // The draft is shared with ordinary sends, so an empty composer is not an
    // instruction to reduce a queued prompt to the default.
    await new Promise((resolve) => setTimeout(resolve, 900))

    expect(scheduledSend.set).not.toHaveBeenCalled()
  })

  it('empties the composer only once the mirrored text has actually gone out', async () => {
    scheduledSend.row = queued({ armed: true, message: 'finish the migration' })
    const { rerender } = render(<ChatInput />)
    await screen.findByRole('button', { name: /cancel scheduled send/i })
    typeInEditor('finish the migration')
    rerender(<ChatInput />)

    // A plain removal — cancelled, or an offer a new turn superseded.
    act(() => {
      scheduledSend.listeners.forEach((cb) =>
        cb({ sessionId: 'session-1', scheduled: null, delivered: false }),
      )
    })
    expect(editorState.text).toBe('finish the migration')

    expect(chatActions.clearAttachments).not.toHaveBeenCalled()

    act(() => {
      scheduledSend.listeners.forEach((cb) =>
        cb({ sessionId: 'session-1', scheduled: null, delivered: true }),
      )
    })
    expect(editorState.text).toBe('')
    // The attachments went out with it.
    expect(chatActions.clearAttachments).toHaveBeenCalled()
  })

  it('cancels without disturbing the composer it was mirroring', async () => {
    scheduledSend.row = queued({ armed: true, message: 'finish the migration' })
    const { rerender } = render(<ChatInput />)
    await screen.findByRole('button', { name: /cancel scheduled send/i })
    typeInEditor('finish the migration')
    rerender(<ChatInput />)

    fireEvent.click(screen.getByRole('button', { name: /cancel scheduled send/i }))

    expect(scheduledSend.set).toHaveBeenCalledWith('session-1', { armed: false })
    expect(editorState.text).toBe('finish the migration')
  })

  it('drops a hand-made schedule entirely on cancel, since nothing offered it', async () => {
    scheduledSend.row = queued({ armed: true, message: 'run the tests', source: 'manual' })
    render(<ChatInput />)

    fireEvent.click(await screen.findByRole('button', { name: /cancel scheduled send/i }))

    expect(scheduledSend.clear).toHaveBeenCalledWith('session-1')
    expect(scheduledSend.set).not.toHaveBeenCalled()
  })
})

describe('ChatInput paste', () => {
  it('pastes a copied message back with its chips where they were', async () => {
    render(<ChatInput />)
    const mention = '{&quot;kind&quot;:&quot;file&quot;,&quot;value&quot;:&quot;src/a.ts&quot;,&quot;displayName&quot;:&quot;a.ts&quot;}'
    const html = `<div data-superone-copy=""><img src="data:image/png;base64,QUJD" alt="shot.png"> see  <span data-superone-mention="${mention}">@src/a.ts</span>  and<div data-superone-paste="">l1<br>l2</div></div>`
    const clipboardData = {
      getData: (type: string) => (type === 'text/html' ? html : type === 'text/plain' ? 'see this' : ''),
      items: [],
    }
    const preventDefault = vi.fn()
    let handled = false
    act(() => {
      handled = editorState.handlePaste!(null, { clipboardData, preventDefault } as unknown as ClipboardEvent)
    })

    expect(handled).toBe(true)
    expect(preventDefault).toHaveBeenCalled()
    // One insert, every chip in its copied place; text stays text, minus the
    // space sending padded each mention with.
    await waitFor(() => expect(editorState.insertContentCalls).toHaveLength(1))
    expect(editorState.insertContentCalls[0]).toEqual([
      { type: 'attachment', attrs: { id: expect.any(String) } },
      { type: 'text', text: ' see ' },
      { type: 'mention', attrs: { kind: 'file', value: 'src/a.ts', displayName: 'a.ts' } },
      { type: 'text', text: ' and' },
      { type: 'pasteChip', attrs: { text: 'l1\nl2' } },
    ])
    expect(chatActions.addMention.mock.calls[0]?.[0]).toEqual({ kind: 'file', value: 'src/a.ts', displayName: 'a.ts' })
    // The scoped action passes the session target as a second argument.
    expect(chatActions.addAttachment.mock.calls[0]?.[0]).toMatchObject({ name: 'shot.png', mimeType: 'image/png' })
  })

  it('pastes text copied from the composer back through the editor, chips and all', () => {
    render(<ChatInput />)
    const copied = 'see @src/a.ts'
    const dom = (editorState.editor as { view: { dom: HTMLElement } }).view.dom
    const copy = new Event('copy') as ClipboardEvent
    Object.defineProperty(copy, 'clipboardData', { value: { getData: (type: string) => (type === 'text/plain' ? copied : '') } })
    dom.dispatchEvent(copy)

    const clipboardData = { getData: (type: string) => (type === 'text/plain' ? copied : '<p data-pm-slice="1 1 []">see</p>'), items: [] }
    let handled = true
    act(() => {
      handled = editorState.handlePaste!(null, { clipboardData, preventDefault: vi.fn() } as unknown as ClipboardEvent)
    })

    expect(handled).toBe(false)
    expect(editorState.insertContentCalls).toEqual([])
  })

  const paste = (text: string, html = '') => {
    const preventDefault = vi.fn()
    let handled: unknown
    act(() => {
      handled = editorState.handlePaste!(null, { clipboardData: { getData: (type: string) => (type === 'text/plain' ? text : html), items: [] }, preventDefault } as unknown as ClipboardEvent)
    })
    return { handled, preventDefault }
  }

  it('turns a paste of more than three lines into a paste chip', () => {
    render(<ChatInput />)
    const { preventDefault } = paste('one\ntwo\nthree\nfour')
    expect(preventDefault).toHaveBeenCalled()
    expect(editorState.insertContentCalls).toEqual([{ type: 'pasteChip', attrs: { text: 'one\ntwo\nthree\nfour' } }])
  })

  it('stages an image edit handed over by the AI editor on its own session, in one insert with its chips where the prompt had them', async () => {
    const edit = {
      id: 'e1',
      imageName: 'street.png',
      intro: 'Edit "street.png" (800×600 px).',
      changes: [
        { id: '0', kind: 'move' as const, label: 'Move Buildings', name: 'target 1', text: 'Target 1: "Buildings" at [10, 10, 110, 60]' },
        { id: '1', kind: 'mask' as const, label: 'Masked Area', name: 'the masked area', text: 'Mask: "street-ai-mask.png"' },
      ],
      ignored: [],
    }
    const png = (name: string) => ({ base64: 'QUJD', mimeType: 'image/png', name })
    sessionScope.value = { projectPath: '/project', sessionId: 'session-1' }
    render(<ChatInput />)
    await act(() => chatInputAPI.insertImageEdit!(edit, [
      { image: png('street.png'), original: true },
      { text: 'move ' },
      { changeId: '0' },
      { text: ' like ' },
      { image: png('style.png') },
      { changeId: '1' },
    ]))

    const ids = chatActions.addAttachment.mock.calls.map((call) => (call[0] as { id: string }).id)
    expect(chatActions.addAttachment.mock.calls.map((call) => (call[0] as { name: string }).name)).toEqual(['street.png', 'style.png'])
    // The chips read their change from the store, so the edit is there before they are.
    expect(chatActions.addImageEdit).toHaveBeenCalledWith({ ...edit, originalAttachmentId: ids[0] }, sessionScope.value)
    expect(editorState.insertContentCalls).toEqual([[
      { type: 'attachment', attrs: { id: ids[0] } },
      { type: 'text', text: 'move ' },
      { type: 'imageEdit', attrs: { editId: 'e1', changeId: '0', kind: 'move', label: 'Move Buildings', name: 'target 1' } },
      { type: 'text', text: ' like ' },
      { type: 'attachment', attrs: { id: ids[1] } },
      { type: 'imageEdit', attrs: { editId: 'e1', changeId: '1', kind: 'mask', label: 'Masked Area', name: 'the masked area' } },
    ]])
  })

  it('inserts path-only AI image edits with change chips and file mentions without attaching images', async () => {
    const edit = {
      id: 'e2',
      imageName: 'street.png',
      intro: 'Edit "street.png" (800×600 px).',
      changes: [
        { id: '0', kind: 'move' as const, label: 'Move Buildings', name: 'target 1', text: 'Target 1: "Buildings" at [10, 10, 110, 60]' },
      ],
      ignored: [],
    }
    const mention = { kind: 'file' as const, value: '/staged/style.png', displayName: 'style.png' }
    sessionScope.value = { projectPath: '/project', sessionId: 'session-1' }
    render(<ChatInput />)
    await act(() => chatInputAPI.insertImageEdit!(edit, [
      { text: 'move ' },
      { changeId: '0' },
      { text: ' like ' },
      { mention },
    ]))

    expect(chatActions.addAttachment).not.toHaveBeenCalled()
    expect(chatActions.addMention).toHaveBeenCalledWith(mention, sessionScope.value)
    expect(chatActions.addImageEdit).toHaveBeenCalledWith(edit, sessionScope.value)
    expect(editorState.insertContentCalls).toEqual([[
      { type: 'text', text: 'move ' },
      { type: 'imageEdit', attrs: { editId: 'e2', changeId: '0', kind: 'move', label: 'Move Buildings', name: 'target 1' } },
      { type: 'text', text: ' like ' },
      { type: 'mention', attrs: mention },
    ]])
  })

  it('prefers the browser URL over the HTML title and preserves line breaks', () => {
    render(<ChatInput />)
    const url = 'https://example.com/path'
    expect(paste(url, `<a href="${url}">示例网站</a>`).handled).toBe(true)
    paste('a\r\nb')
    expect(editorState.insertContentCalls).toEqual([
      [{ type: 'text', text: url }],
      [{ type: 'text', text: 'a' }, { type: 'hardBreak' }, { type: 'text', text: 'b' }],
    ])
  })

  it('inserts short text and lone links as inline text', () => {
    render(<ChatInput />)
    for (const text of ['one word', `https://example.com/${'a'.repeat(600)}`]) {
      const { handled, preventDefault } = paste(text)
      expect(handled).toBe(true)
      expect(preventDefault).toHaveBeenCalled()
      expect(editorState.insertContentCalls.at(-1)).toEqual([{ type: 'text', text }])
    }
  })

  it('attaches a copied file instead of chipping the name it carries as text', () => {
    render(<ChatInput />)
    const clipboardData = {
      getData: (type: string) => (type === 'text/plain' ? 'a.png' : ''),
      items: [{ kind: 'file', type: 'image/png', getAsFile: () => new File(['x'], 'a.png', { type: 'image/png' }) }],
    }
    act(() => {
      editorState.handlePaste!(null, { clipboardData, preventDefault: vi.fn() } as unknown as ClipboardEvent)
    })

    expect(editorState.insertContentCalls).toEqual([])
  })

  it('leaves a paste with real image files to the file path', () => {
    render(<ChatInput />)
    const clipboardData = {
      getData: (type: string) => (type === 'text/html' ? '<div data-superone-copy=""><img src="data:image/png;base64,QUJD"></div>' : ''),
      items: [{ kind: 'file', type: 'image/png', getAsFile: () => new File(['x'], 'a.png', { type: 'image/png' }) }],
    }
    act(() => {
      editorState.handlePaste!(null, { clipboardData, preventDefault: vi.fn() } as unknown as ClipboardEvent)
    })

    expect(editorState.insertContentCalls).toEqual([])
  })

  it('converts pasted GitHub issue/PR URLs into git mention chips', () => {
    render(<ChatInput />)
    const { handled, preventDefault } = paste('See https://github.com/org/repo/issues/42 please')
    expect(handled).toBe(true)
    expect(preventDefault).toHaveBeenCalled()
    expect(editorState.insertContentCalls).toEqual([
      [
        { type: 'text', text: 'See ' },
        { type: 'mention', attrs: { kind: 'git', value: 'issue:github:https://github.com/org/repo/issues/42', displayName: 'org/repo#42' } },
        { type: 'text', text: ' please' },
      ],
    ])
  })

  it('leaves GitHub PR sub-path URLs as plain text on paste', () => {
    render(<ChatInput />)
    const { handled, preventDefault } = paste('https://github.com/org/repo/pull/42/files')
    expect(handled).toBe(true)
    expect(preventDefault).toHaveBeenCalled()
    expect(editorState.insertContentCalls).toEqual([[{ type: 'text', text: 'https://github.com/org/repo/pull/42/files' }]])
  })
})

afterEach(() => act(() => resetRealtimeCallForTests()))

describe('global voice entry in the shared composer', () => {
  it.each(Object.keys(HARNESS_CAPABILITIES) as HarnessId[])('returns to the same global call from %s while streaming', (harness) => {
    activeSessionState.sessionProvider = harness
    activeSessionState.status = 'streaming'
    useRealtimeCallStore.setState({ state: 'active', projectPath: '/voice-project', sessionId: 'voice-session' })
    render(<ChatInput />)
    expect(screen.getByRole('button', { name: 'Return to Voice Conversation' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: 'Start Voice Conversation' })).toBeNull()
    expect(useRealtimeCallStore.getState()).toMatchObject({ state: 'active', projectPath: '/voice-project', sessionId: 'voice-session' })
  })

  it.each(Object.keys(HARNESS_CAPABILITIES) as HarnessId[])('keeps idle voice start availability scoped to %s capabilities', (harness) => {
    activeSessionState.sessionProvider = harness
    render(<ChatInput />)
    expect(screen.queryByRole('button', { name: 'Start Voice Conversation' }) !== null)
      .toBe(!!HARNESS_CAPABILITIES[harness].supportsRealtimeVoice)
  })
})

it('returns to the voice view in its own scoped composer across projects without navigating', () => {
  sessionScope.value = { projectPath: '/voice-project', sessionId: 'voice-session' }
  useRealtimeCallStore.setState({ state: 'active', projectPath: '/voice-project', sessionId: 'voice-session' })
  useCodexRealtimeViewStore.getState().setView('voice-session', 'thread')
  render(<ChatInput />)
  fireEvent.click(screen.getByRole('button', { name: 'Return to Voice Conversation' }))
  expect(chatActions.switchToSession).not.toHaveBeenCalled()
  expect(useCodexRealtimeViewStore.getState().sessions['voice-session']?.view).toBe('realtime')
})

describe('ChatInput remote file drop', () => {
  const REMOTE = { projectPath: 'remote:node:/repo', sessionId: 'remote-session' }
  const STAGED = '/zone/remote-session/attachment/t/notes.txt'
  const NODE_PATH = '/node/sync/remote-session/attachment/t/notes.txt'
  const app = () => window.app as unknown as Record<string, ReturnType<typeof vi.fn>>

  beforeEach(() => {
    useOriginalUploads.setState({ statuses: {} })
    Object.assign(window.app, {
      getPathForFile: vi.fn((file: File) => `/Users/me/${file.name}`),
      pathStat: vi.fn(async (path: string) => ({ isDirectory: path.endsWith('/folder') })),
      stageRemoteFile: vi.fn(async () => ({ path: STAGED, nodePath: NODE_PATH })),
      attachmentOriginalStatus: vi.fn(async (paths: string[]) => Object.fromEntries(paths.map((path) => [path, { state: 'uploading', progress: 0.5 }]))),
    })
  })

  const drop = (...files: File[]) => {
    // Bubbles from the editor to the composer box that takes drops.
    fireEvent.drop(screen.getByTestId('editor'), { dataTransfer: { files, types: ['Files'] } })
  }

  it('stages a dropped file for a remote session and names its node path; a folder is refused', async () => {
    sessionScope.value = REMOTE
    render(<ChatInput />)
    drop(new File(['n'], 'notes.txt', { type: 'text/plain' }), new File([''], 'folder'))
    await waitFor(() => expect(chatActions.addMention).toHaveBeenCalled())
    expect(app().stageRemoteFile).toHaveBeenCalledTimes(1)
    expect(app().stageRemoteFile).toHaveBeenCalledWith({ ...REMOTE, sourcePath: '/Users/me/notes.txt' })
    expect(chatActions.addMention.mock.calls[0]?.[0]).toEqual({ kind: 'file', value: NODE_PATH, displayName: 'notes.txt', uploadPath: STAGED })
    expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining('folder'))
  })

  it('stages every file of one drop into the node session a draft became', async () => {
    sessionScope.value = { ...REMOTE, sessionId: 'draft' }
    prepareMediaTargetMock.mockClear()
    // The draft has a node session only after the first file asks for one.
    prepareMediaTargetMock.mockImplementation(async (target) => {
      const { sessionId } = target as { sessionId: string }
      return sessionId === 'draft' && prepareMediaTargetMock.mock.calls.length > 1 ? null : { ...REMOTE, sessionId: 'node-session' }
    })
    render(<ChatInput />)
    drop(new File(['a'], 'a.txt', { type: 'text/plain' }), new File(['b'], 'b.txt', { type: 'text/plain' }))
    await waitFor(() => expect(chatActions.addMention).toHaveBeenCalledTimes(2))
    expect(app().stageRemoteFile.mock.calls.map(([request]) => (request as { sessionId: string }).sessionId)).toEqual(['node-session', 'node-session'])
    expect(chatActions.addMention.mock.calls.map(([, owner]) => owner)).toEqual([
      { ...REMOTE, sessionId: 'node-session' }, { ...REMOTE, sessionId: 'node-session' },
    ])
    prepareMediaTargetMock.mockImplementation(async (target) => target)
  })

  it('asks before uploading a large file and skips it when declined', async () => {
    sessionScope.value = REMOTE
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    render(<ChatInput />)
    const big = new File(['x'], 'dump.sql')
    Object.defineProperty(big, 'size', { value: 200 * 1024 * 1024 })
    drop(big)
    await waitFor(() => expect(confirm).toHaveBeenCalledWith(expect.stringContaining('dump.sql')))
    expect(app().stageRemoteFile).not.toHaveBeenCalled()
    confirm.mockRestore()
  })

  it('names a row of another project on the same node by its node path, without fetching it', async () => {
    sessionScope.value = REMOTE
    const fetchRemoteEntries = vi.fn()
    Object.assign(window.app, { fetchRemoteEntries })
    render(<ChatInput />)
    const row = JSON.stringify([{ folder: 'remote:node:/other', path: 'docs/notes.txt', isDirectory: false }])
    fireEvent.drop(screen.getByTestId('editor'), { dataTransfer: {
      files: [], types: ['application/x-superone-tree-entries'], getData: () => row,
    } })
    await waitFor(() => expect(chatActions.addMention).toHaveBeenCalled())
    expect(fetchRemoteEntries).not.toHaveBeenCalled()
    expect(app().stageRemoteFile).not.toHaveBeenCalled()
    expect(chatActions.addMention.mock.calls[0]?.[0]).toMatchObject({ kind: 'file', value: '/other/docs/notes.txt' })
  })

  it('fetches a remote tree row on drop into a local session and names the local copy', async () => {
    sessionScope.value = { projectPath: '/Users/me', sessionId: 'local' }
    const fetchRemoteEntries = vi.fn(async () => [{ path: '/cache/notes.txt', size: 1, isDirectory: false }])
    Object.assign(window.app, { fetchRemoteEntries })
    render(<ChatInput />)
    const row = JSON.stringify([{ folder: 'remote:node:/repo', path: 'docs/notes.txt', isDirectory: false }])
    fireEvent.drop(screen.getByTestId('editor'), { dataTransfer: {
      files: [], types: ['application/x-superone-tree-entries'], getData: () => row,
    } })
    await waitFor(() => expect(chatActions.addMention).toHaveBeenCalled())
    expect(fetchRemoteEntries).toHaveBeenCalledWith(['remote:node:/repo/docs/notes.txt'])
    expect(chatActions.addMention.mock.calls[0]?.[0]).toMatchObject({ kind: 'file', value: '/cache/notes.txt' })
  })

  it('keeps the local path for a local session', async () => {
    sessionScope.value = { projectPath: '/Users/me', sessionId: 'local' }
    render(<ChatInput />)
    drop(new File(['n'], 'notes.txt', { type: 'text/plain' }))
    await waitFor(() => expect(chatActions.addMention).toHaveBeenCalled())
    expect(app().stageRemoteFile).not.toHaveBeenCalled()
    const mention = chatActions.addMention.mock.calls[0]?.[0] as Record<string, unknown>
    expect(mention).toMatchObject({ kind: 'file', value: expect.stringMatching(/notes\.txt$/), displayName: 'notes.txt' })
    expect(mention).not.toHaveProperty('uploadPath')
  })

  it('holds Send until a file the draft names has reached the node', async () => {
    sessionScope.value = REMOTE
    editorState.mentionNodes = [{ kind: 'file', value: NODE_PATH, displayName: 'notes.txt', uploadPath: STAGED }]
    render(<ChatInput />)
    typeInEditor('read this')
    await waitFor(() => expect(app().attachmentOriginalStatus).toHaveBeenCalledWith([STAGED]))
    await waitFor(() => expect(useOriginalUploads.getState().statuses[STAGED]?.state).toBe('uploading'))
    expect(screen.getByRole('button', { name: 'Waiting for uploads to the remote node' })).toBeDisabled()
    act(() => useOriginalUploads.setState({ statuses: { [STAGED]: { state: 'ready' } } }))
    await clickSend()
    expect(chatActions.sendMessage).toHaveBeenCalled()
  })
})

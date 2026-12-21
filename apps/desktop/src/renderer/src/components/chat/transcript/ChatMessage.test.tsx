/** @vitest-environment jsdom */

import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatMessage as ChatMessageType } from '@superone/shared/agent-types'
import { ChatMessage, findLastAssistantMessageId, isRedundantTurnSummaryMarker } from './ChatMessage'
import { createDefaultPerSessionState, createDefaultProjectState, useChatStore } from '@/stores/chat'
import { useAppStore } from '@/stores/app'
import { useCodexRealtimeViewStore } from '@/stores/codex-realtime-view'
import { VirtualTranscriptContext } from './virtual-transcript-context'

vi.mock('./ForkButton', () => ({
  ForkButton: ({ className }: { className?: string }) => <button type="button" aria-label="fork" className={className} />,
}))

function createCodexMessage(overrides: Partial<ChatMessageType> = {}): ChatMessageType {
  return {
    id: 'msg-1',
    role: 'assistant',
    status: 'streaming',
    content: [],
    createdAt: new Date().toISOString(),
    providerId: 'codex',
    ...overrides,
  }
}

function createClaudeMessage(content: ChatMessageType['content']): ChatMessageType {
  return {
    id: 'msg-1',
    role: 'assistant',
    status: 'complete',
    content,
    createdAt: new Date().toISOString(),
    providerId: 'claude',
  }
}

function setupSession(streamingTokens: { input: number; output: number }) {
  const project = createDefaultProjectState()
  const session = {
    ...createDefaultPerSessionState(),
    status: 'streaming' as const,
    streamingTokens,
  }
  useChatStore.setState({
    activeProject: '/test',
    projectSessions: {
      '/test': {
        ...project,
        _activeSessionId: 'sid-1',
        _sessions: {
          'sid-1': session,
        },
      },
    },
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  // Tests assert full process content; opt into Detail Mode so compact default doesn't hide it.
  useAppStore.setState({ detailChatMode: true })
  setupSession({ input: 100, output: 50 })
})

afterEach(() => {
  vi.useRealTimers()
  useChatStore.setState({
    activeProject: null,
    projectSessions: {},
  })
})

describe('shared ContentBlock harness virtualization', () => {
  it.each(['claude', 'codex', 'acp-grok', 'opencode', 'cursor', 'dsh'] as const)('virtualizes a long %s turn through the common adapter', providerId => {
    const content: ChatMessageType['content'] = Array.from({ length: 96 }, (_, index) => ({
      type: 'tool_use', toolName: 'Bash', toolUseId: `command-${index}`,
      input: JSON.stringify({ command: `echo ${index}` }), status: 'complete',
    }))
    const observeBlock = vi.fn(() => () => {})
    const { container } = render(
      <VirtualTranscriptContext.Provider value={{ viewportRef: { current: null }, observeBlock, preserveBlockAnchor: vi.fn() }}>
        <ChatMessage message={{ ...createClaudeMessage(content), providerId, status: 'streaming' }} sessionStatus="streaming" isLastAssistant />
      </VirtualTranscriptContext.Provider>,
    )
    expect(container.querySelectorAll('[data-virtual-segment]')).toHaveLength(12)
    expect(observeBlock).toHaveBeenCalledTimes(12)
    expect(container.querySelector('[data-tool-use-id]')).toBeNull()
  })
})

it('shows a remote transport failure and puts its message back in the composer on Edit', async () => {
  const path = 'remote:node:/work/app'
  const error = 'WebSocket closed before the session was created'
  const message: ChatMessageType = {
    id: 'first', role: 'user', status: 'complete', providerId: 'local', createdAt: '',
    content: [{ type: 'text', text: 'Recover this turn' }], metadata: { sendFailure: { error } },
  }
  const project = createDefaultProjectState()
  project._activeSessionId = 'origin'
  project._sessions.origin = { ...createDefaultPerSessionState(), messages: [message] }
  useChatStore.setState({ activeProject: path, projectSessions: { [path]: project } })
  render(<ChatMessage message={message} sessionStatus="idle" isLastAssistant={false} />)
  fireEvent.focus(screen.getByRole('button', { name: 'Resend' }))
  await act(async () => { await vi.advanceTimersByTimeAsync(0) })
  expect(screen.getByRole('tooltip')).toHaveTextContent(error)
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
  expect(useChatStore.getState().projectSessions[path]._sessions.origin.draftText).toBe('Recover this turn')
})

describe('OpenCode patch Detail statistics', () => {
  const patchText = '*** Begin Patch\n*** Update File: /test/a.ts\n@@\n-old\n+new\n+extra\n*** Update File: /test/a.ts\n@@\n-old2\n+new2\n*** Add File: /test/b.ts\n+one\n+two\n*** End Patch'

  function message(result = 'Applied', isError = false): ChatMessageType {
    return {
      ...createClaudeMessage([
        { type: 'tool_use', toolName: 'Read', toolUseId: 'read', input: '{"file_path":"/test/a.ts"}', status: 'complete' },
        { type: 'tool_result', toolUseId: 'read', summary: '' },
        { type: 'tool_use', toolName: 'patch', toolUseId: 'patch', input: JSON.stringify({ patchText }), status: 'complete' },
        { type: 'tool_result', toolUseId: 'patch', summary: result, isError },
        { type: 'tool_use', toolName: 'CodeExecution', toolUseId: 'code', input: '{"code":"return 42"}', status: 'complete' },
        { type: 'tool_result', toolUseId: 'code', summary: '42' },
        { type: 'text', text: 'Patched the files.' },
      ]),
      providerId: 'opencode',
    }
  }

  it('counts patch files/lines under Detail and matches the tool header after disclosure', async () => {
    useAppStore.setState({ detailChatMode: false, autoExpandFileDiffs: false })
    const { container } = render(<ChatMessage message={message()} sessionStatus="idle" isLastAssistant />)
    const detail = container.querySelector('.turn-detail-section > button') as HTMLButtonElement
    expect(detail).not.toBeNull()
    expect(within(detail).getByTitle('3 tool calls')).toHaveTextContent('3')
    expect(within(detail).getByTitle('2 files changed')).toHaveTextContent('2')
    expect(within(detail).getByText('+5')).toBeInTheDocument()
    expect(within(detail).getByText('-2')).toBeInTheDocument()
    await act(async () => { fireEvent.click(detail) })
    const patch = container.querySelector('[data-tool-use-id="patch"]') as HTMLElement
    expect(within(patch).getByText('2 files')).toBeInTheDocument()
    expect(within(patch).getByText('+5')).toBeInTheDocument()
    expect(within(patch).getByText('-2')).toBeInTheDocument()
    // UI-only child file rows never become extra calls or double-count Detail.
    await act(async () => { fireEvent.click(within(patch).getByText('Patch Applied')) })
    expect(within(detail).getByTitle('3 tool calls')).toHaveTextContent('3')
    expect(within(detail).getByText('+5')).toBeInTheDocument()
  })

  it.each([
    ['failed', 'Patch failed', true],
    ['denied', '[denied] Not permitted', true],
  ])('does not count %s patch mutations in Detail', (_status, result, isError) => {
    useAppStore.setState({ detailChatMode: false })
    const { container } = render(<ChatMessage message={message(result, isError)} sessionStatus="idle" isLastAssistant />)
    const detail = container.querySelector('.turn-detail-section > button') as HTMLButtonElement
    expect(within(detail).getByTitle('3 tool calls')).toBeInTheDocument()
    expect(within(detail).queryByTitle('2 files changed')).toBeNull()
    expect(within(detail).queryByText('+5')).toBeNull()
    expect(within(detail).queryByText('-2')).toBeNull()
  })
})

describe('ChatMessage fork affordance', () => {
  const spoken = (): ChatMessageType => ({
    ...createCodexMessage({ status: 'complete', content: [{ type: 'text', text: 'On it.' }] }),
    id: 'codex-realtime-item-1',
    metadata: { codexTimeline: { provenance: 'realtime-assistant', realtimeSessionId: 'rt-1' } },
  })

  it('offers fork on an ordinary completed Codex turn', () => {
    render(
      <ChatMessage
        message={createCodexMessage({ status: 'complete', content: [{ type: 'text', text: 'Done.' }] })}
        sessionStatus="idle"
        isLastAssistant
      />,
    )
    expect(screen.queryByLabelText('fork')).toBeTruthy()
  })

  it('hides fork on a realtime voice segment, whose synthetic id has no fork point', () => {
    render(<ChatMessage message={spoken()} sessionStatus="idle" isLastAssistant />)
    expect(screen.queryByLabelText('fork')).toBeNull()
  })
})

describe('ChatMessage goal bubble', () => {
  const user = (text: string): ChatMessageType => ({
    id: 'user-1',
    role: 'user',
    status: 'complete',
    content: [{ type: 'text', text }],
    createdAt: new Date().toISOString(),
    providerId: 'user',
  })

  it('shows a sent /goal as the objective under a Goal label', () => {
    const { container } = render(
      <ChatMessage message={user('/goal Ship the login flow')} sessionStatus="idle" isLastAssistant={false} />,
    )

    expect(screen.getByText('Goal')).toBeInTheDocument()
    expect(container.querySelector('.lucide-goal')).not.toBeNull()
    expect(screen.getByText('Ship the login flow')).toBeInTheDocument()
    expect(screen.queryByText('/goal Ship the login flow')).toBeNull()
  })

  it('keeps a lifecycle line as an ordinary bubble', () => {
    const { container } = render(
      <ChatMessage message={user('/goal clear')} sessionStatus="idle" isLastAssistant={false} />,
    )

    expect(screen.queryByText('Goal')).toBeNull()
    expect(container.querySelector('.lucide-goal')).toBeNull()
    expect(screen.getByText('/goal clear')).toBeInTheDocument()
  })
})

describe('ChatMessage voice delegation bubble', () => {
  const delegation: ChatMessageType = {
    id: 'user-item-1',
    role: 'user',
    status: 'complete',
    content: [{
      type: 'text',
      text: '<realtime_delegation>\n  <input>Check the diff &amp; report &lt;risks&gt;</input>\n'
        + '  <transcript_delta>user: check it\nassistant: on it</transcript_delta>\n</realtime_delegation>',
    }],
    createdAt: new Date().toISOString(),
    providerId: 'codex',
    metadata: { codexTimeline: { provenance: 'realtime-delegated', turnId: 'turn-1' } },
  }

  beforeEach(() => {
    useChatStore.setState({
      activeProject: '/p',
      projectSessions: {
        '/p': { ...createDefaultProjectState(), _activeSessionId: 'sid-1', _sessions: { 'sid-1': createDefaultPerSessionState() } },
      },
    })
  })
  afterEach(() => {
    useCodexRealtimeViewStore.setState({ sessions: {} })
  })

  it('shows the instruction under a Voice Delegation label that jumps to the spoken turn', () => {
    const { container } = render(
      <ChatMessage message={delegation} sessionStatus="idle" isLastAssistant={false} />,
    )

    expect(screen.getByText('Check the diff & report <risks>')).toBeInTheDocument()
    expect(container.textContent).not.toContain('realtime_delegation')
    expect(container.querySelector('.lucide-audio-lines')).not.toBeNull()
    // Spoken context is folded until asked for.
    expect(screen.queryByText('on it')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Transcript (2)' }))
    expect(screen.getByText('on it')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Voice Delegation' }))
    expect(useCodexRealtimeViewStore.getState().sessions['sid-1']).toMatchObject({
      view: 'realtime',
      pendingJump: { view: 'realtime', turnId: 'turn-1' },
    })
  })

  it('shows a transcript-only handoff as the script, once', () => {
    const scriptOnly: ChatMessageType = {
      ...delegation,
      content: [{
        type: 'text',
        text: '<realtime_delegation>\n  Follow the transcript.\n'
          + '  <transcript_delta>user: check it\nassistant: on it</transcript_delta>\n</realtime_delegation>',
      }],
    }
    render(<ChatMessage message={scriptOnly} sessionStatus="idle" isLastAssistant={false} />)

    expect(screen.getByText('check it')).toBeInTheDocument()
    expect(screen.getByText('on it')).toBeInTheDocument()
    expect(screen.getAllByText('check it')).toHaveLength(1)
    expect(screen.queryByText('Follow the transcript.')).toBeNull()
    expect(screen.getByRole('button', { name: 'Transcript (2)' })).toHaveAttribute('aria-expanded', 'true')
  })
})

describe('ChatMessage copy affordance', () => {
  it('omits copy actions from a voice user message', () => {
    const { container } = render(
      <ChatMessage
        message={{
          id: 'voice-user-1',
          role: 'user',
          status: 'complete',
          content: [{ type: 'text', text: 'Voice request' }],
          createdAt: new Date().toISOString(),
          providerId: 'codex',
        }}
        sessionStatus="idle"
        isLastAssistant={false}
        hideCopyActions
      />,
    )

    expect(container.querySelector('.lucide-copy')).toBeNull()
  })

  it('omits copy actions from a voice assistant message', () => {
    const { container } = render(
      <ChatMessage
        message={createCodexMessage({
          status: 'complete',
          content: [{ type: 'text', text: 'Voice response' }],
        })}
        sessionStatus="idle"
        isLastAssistant
        hideCopyActions
      />,
    )

    expect(container.querySelector('.lucide-copy')).toBeNull()
  })

  it('stacks user message actions above the turn scroll indicator (z-30 > z-20)', () => {
    const { container } = render(
      <ChatMessage
        message={createUserMessage('Hello world')}
        sessionStatus="idle"
        isLastAssistant={false}
      />,
    )

    const actions = container.querySelector('[data-user-actions]')
    expect(actions).not.toBeNull()
    expect(actions).toHaveClass('relative', 'z-30', 'pt-1')
    const copyGroup = actions!.closest('.group\\/copy')
    expect(copyGroup).not.toBeNull()
    expect(copyGroup).toHaveClass('hover:z-30', 'focus-within:z-30')
  })
})

describe('ChatMessage icon-only footer', () => {
  it('reserves one text line so hover time and fork do not change the row height', () => {
    const { container } = render(
      <ChatMessage
        message={{
          ...createClaudeMessage([{ type: 'text', text: 'ok' }]),
          metadata: { durationMs: 1_500, completedAt: '2026-10-08T05:00:00.000Z' },
        }}
        sessionStatus="idle"
        isLastAssistant
      />,
    )

    const footer = container.querySelector('.group\\/footer')
    expect(footer).not.toBeNull()
    expect(footer).toHaveClass('min-h-4', 'w-full')
    const reveal = footer!.querySelector('time')?.parentElement
    expect(reveal).toHaveClass('absolute', 'left-full', 'hidden', 'h-4', 'group-hover/footer:flex')
    expect(reveal?.parentElement).toHaveClass('relative', 'w-fit', 'min-h-4')
    expect(reveal).toContainElement(footer!.querySelector('[aria-label="fork"]'))
  })
})

describe('ChatMessage token footer', () => {
  it('falls back to metadata.usage for completed ACP turns without consumedTokens', () => {
    render(
      <ChatMessage
        message={{
          ...createClaudeMessage([{ type: 'text', text: 'ok' }]),
          providerId: 'acp-grok',
          metadata: {
            usage: {
              inputTokens: 1200,
              outputTokens: 340,
              cacheReadInputTokens: 0,
              cacheCreationInputTokens: 0,
            },
          },
        }}
        sessionStatus="idle"
        isLastAssistant
      />,
    )
    expect(screen.getByText('1.2k')).toBeTruthy()
    expect(screen.getByText('340')).toBeTruthy()
  })

  it('clears token highlight when the message stops streaming', () => {
    const streamingMessage = createCodexMessage()
    const { rerender } = render(
      <ChatMessage message={streamingMessage} sessionStatus="streaming" isLastAssistant />,
    )

    act(() => {
      setupSession({ input: 200, output: 80 })
    })

    expect(screen.getByText('200').parentElement).toHaveClass('text-primary')
    expect(screen.getByText('80').parentElement).toHaveClass('text-emerald-400')

    rerender(
      <ChatMessage
        message={createCodexMessage({
          status: 'complete',
          metadata: {
            consumedTokens: { input: 499820, output: 22438 },
            codex: {
              threadId: 'thread-1',
              usage: {
                totalInputTokens: 240,
                totalCachedInputTokens: 0,
                totalCacheWriteInputTokens: 0,
                totalOutputTokens: 100,
                lastInputTokens: 240,
                lastCachedInputTokens: 0,
                lastCacheWriteInputTokens: 0,
                lastOutputTokens: 100,
                reasoningOutputTokens: 0,
                contextWindow: 200000,
              },
              items: [],
            },
          },
        })}
        sessionStatus="idle"
        isLastAssistant
      />,
    )

    expect(screen.getByText('499.8k').parentElement).not.toHaveClass('text-primary')
    expect(screen.getByText('22.4k').parentElement).not.toHaveClass('text-emerald-400')
  })
})

describe('ChatMessage MCP startup footer', () => {
  it('hides the startup state after every MCP server has settled', () => {
    render(
      <ChatMessage
        message={createCodexMessage({
          metadata: {
            codex: {
              threadId: 'thread-1',
              usage: null,
              items: [],
              mcpStartup: [
                { name: 'superone', status: 'ready' },
                { name: 'github', status: 'ready' },
              ],
            },
          },
        })}
        sessionStatus="streaming"
        isLastAssistant
      />,
    )

    expect(screen.queryByText(/Starting MCP servers/)).toBeNull()
  })

  it('shows the startup state while an MCP server is still starting', () => {
    render(
      <ChatMessage
        message={createCodexMessage({
          metadata: {
            codex: {
              threadId: 'thread-1',
              usage: null,
              items: [],
              mcpStartup: [
                { name: 'superone', status: 'ready' },
                { name: 'github', status: 'starting' },
              ],
            },
          },
        })}
        sessionStatus="streaming"
        isLastAssistant
      />,
    )

    expect(screen.getByText('Starting MCP servers 1/2')).toBeTruthy()
  })
})

describe('ChatMessage reasoning grouping', () => {
  it('merges two thinking blocks straddling a hidden tool into one reasoning card', () => {
    const { container } = render(
      <ChatMessage
        message={createClaudeMessage([
          { type: 'thinking', thinking: 'Let me rename the session.' },
          { type: 'tool_use', toolName: 'mcp__superone__session_rename', toolUseId: 't1', input: '{}', status: 'complete' },
          { type: 'tool_result', toolUseId: 't1', summary: 'renamed' },
          { type: 'thinking', thinking: 'Acknowledge briefly.' },
        ])}
        sessionStatus="idle"
        isLastAssistant
      />,
    )
    expect(container.querySelectorAll('.thinking-node')).toHaveLength(1)
  })

  it('keeps thinking blocks separate when split by visible content', () => {
    const { container } = render(
      <ChatMessage
        message={createClaudeMessage([
          { type: 'thinking', thinking: 'First.' },
          { type: 'text', text: 'Here is the answer.' },
          { type: 'thinking', thinking: 'Second.' },
        ])}
        sessionStatus="idle"
        isLastAssistant
      />,
    )
    expect(container.querySelectorAll('.thinking-node')).toHaveLength(2)
  })

  it('stops wait_for shimmer after the turn is interrupted', () => {
    const waitInput = JSON.stringify({ description: '等待 Grok 生成 Android 测试汇总' })
    const { rerender, container } = render(
      <ChatMessage
        message={{
          ...createClaudeMessage([{
            type: 'tool_use',
            toolName: 'mcp__superone__computer_wait_for',
            toolUseId: 'wait-1',
            input: waitInput,
            status: 'streaming',
          }]),
          status: 'streaming',
        }}
        sessionStatus="streaming"
        isLastAssistant
      />,
    )
    expect(container.querySelector('.animate-shimmer')).not.toBeNull()
    expect(container.textContent).toContain('Waiting For')

    rerender(
      <ChatMessage
        message={{
          ...createClaudeMessage([{
            type: 'tool_use',
            toolName: 'mcp__superone__computer_wait_for',
            toolUseId: 'wait-1',
            input: waitInput,
            status: 'complete',
          }]),
          status: 'interrupted',
        }}
        sessionStatus="idle"
        isLastAssistant
      />,
    )
    expect(container.querySelector('.animate-shimmer')).toBeNull()
    expect(container.textContent).toContain('Wait For')
    expect(container.textContent).toContain('Interrupted')
  })
})

function createUserMessage(text: string, id = 'msg-user-1'): ChatMessageType {
  return {
    id,
    role: 'user',
    status: 'complete',
    content: [{ type: 'text', text }],
    createdAt: new Date().toISOString(),
    providerId: 'claude',
  }
}

function createCollabTaskMessage(text: string, fromSessionTitle?: string): ChatMessageType {
  return {
    id: 'msg-collab-1',
    role: 'user',
    status: 'complete',
    content: [{ type: 'text', text }],
    createdAt: new Date().toISOString(),
    providerId: 'claude',
    metadata: {
      source: 'collaboration',
      collaboration: {
        kind: 'initial_task',
        direction: 'inbound',
        fromSessionId: 'parent-1',
        fromSessionTitle,
        ...(fromSessionTitle ? { fromProjectPath: '/parent-repo' } : {}),
      },
    },
  }
}

describe('ChatMessage capability mention bubble', () => {
  it('renders collab chip and following text in one inline user-text wrapper', () => {
    const body =
      '派另一个grok去集成resumeDropsTurn和小透传字段，我们继续讨论cross-session'
    const text =
      `<superone-capability><name>Agents Collaboration</name><id>collab</id></superone-capability> ${body}`
    const { container } = render(
      <ChatMessage message={createUserMessage(text)} sessionStatus="idle" isLastAssistant={false} />,
    )

    const wrap = container.querySelector('.user-text-with-mentions')
    expect(wrap).not.toBeNull()
    // Chip + rest must be siblings under one inline wrapper (not stacked headers).
    const chip = wrap!.querySelector('[data-mention-kind="collab"]')
    const rest = wrap!.querySelector('.user-text-rest')
    expect(chip).not.toBeNull()
    expect(chip).toHaveTextContent('Agents Collaboration')
    expect(rest).not.toBeNull()
    expect(rest).toHaveTextContent(body)
    // Normal user bubble (right-aligned), not collab mailbox / initial-task chrome.
    expect(container.querySelector('.justify-end')).not.toBeNull()
    expect(screen.queryByText('Agent task')).toBeNull()
  })

  it('renders widget capability chip from a popup tag', () => {
    const text =
      '<superone-capability><name>Widget</name><id>widget</id></superone-capability> show a chart'
    const { container } = render(
      <ChatMessage message={createUserMessage(text)} sessionStatus="idle" isLastAssistant={false} />,
    )
    const chip = container.querySelector('[data-mention-kind="widget"]')
    expect(chip).not.toBeNull()
    expect(chip).toHaveTextContent('Widget')
  })

  it('keeps the retired debug chip readable in stored messages', () => {
    const text =
      '<superone-capability><name>Debug</name><id>debug</id></superone-capability> this crashed'
    const { container } = render(
      <ChatMessage message={createUserMessage(text)} sessionStatus="idle" isLastAssistant={false} />,
    )
    const chip = container.querySelector('[data-mention-kind="debug"]')
    expect(chip).not.toBeNull()
    expect(chip).toHaveTextContent('Debug')
  })

  it('renders an @agent chip with the agent name, not its provider ref', () => {
    const text =
      '<superone-agent><name>Codex</name><ref>codex-base</ref></superone-agent> 帮我审一下'
    const { container } = render(
      <ChatMessage message={createUserMessage(text)} sessionStatus="idle" isLastAssistant={false} />,
    )
    const chip = container.querySelector('[data-mention-kind="agent-profile"]')
    expect(chip).not.toBeNull()
    expect(chip).toHaveTextContent('Codex')
    expect(chip).not.toHaveTextContent('codex-base')
    // The harness mark is the point of naming an agent — assert it actually renders.
    expect(chip!.querySelector('.mention-chip__icon svg')).not.toBeNull()
  })

  it('keeps the agent name on an ACP ref, whose value carries a second id', () => {
    const text = '<superone-agent><name>Grok</name><ref>acp-base:grok-build</ref></superone-agent> hi'
    const { container } = render(
      <ChatMessage message={createUserMessage(text)} sessionStatus="idle" isLastAssistant={false} />,
    )
    const chip = container.querySelector('[data-mention-kind="agent-profile"]')
    expect(chip).toHaveTextContent('Grok')
    expect(chip).not.toHaveTextContent('acp-base')
    expect(chip!.querySelector('.mention-chip__icon svg')).not.toBeNull()
  })

  it('renders session chip with title, not raw sessionId', () => {
    const sid = 'a9382a53-7d35-4a01-9e13-411bcbc8e850'
    const text =
      `<superone-session><title>用这个session测试一下</title><sessionId>${sid}</sessionId></superone-session> 看下工具`
    const { container } = render(
      <ChatMessage message={createUserMessage(text)} sessionStatus="idle" isLastAssistant={false} />,
    )
    const chip = container.querySelector('[data-mention-kind="session"]')
    expect(chip).not.toBeNull()
    expect(chip).toHaveTextContent('用这个session测试一下')
    expect(chip).not.toHaveTextContent(sid)
  })
})

/** jsdom reports every element as 0px tall, so the 50vh clamp never trips on its own. */
function stubBodyHeight(px: number): () => void {
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => px })
  // jsdom lays nothing out, so the viewport the clamp measures against is 0 unless stubbed.
  Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, get: () => 800 })
  return () => {
    if (original) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', original)
    delete (document.documentElement as { clientHeight?: number }).clientHeight
  }
}

describe('ChatMessage collaboration initial task', () => {
  it('renders the launch task as right-aligned markdown instead of a paste chip', () => {
    const task = `## Review request\n\n${Array.from({ length: 40 }, (_, i) => `- step ${i}`).join('\n')}`
    const { container } = render(
      <ChatMessage message={createCollabTaskMessage(task, 'Mobile file preview')} sessionStatus="idle" isLastAssistant={false} />,
    )

    const title = screen.getByRole('link', { name: 'Mobile file preview' })
    expect(title.parentElement).toHaveTextContent('Task from Mobile file preview')
    // A session chip on the message's own host; the chip resolves the parent's project.
    expect(title).toHaveAttribute('href', 'session://localhost/parent-1')
    // Markdown, not the `35 lines` LongTextChip the plain-text path would produce.
    expect(container.querySelector('.chat-md')).not.toBeNull()
    expect(screen.getByText('Review request').tagName).toBe('H2')
    expect(container.querySelector('.justify-end')).not.toBeNull()
  })

  it('keeps the generic label for tasks recorded before the parent title was captured', () => {
    render(
      <ChatMessage message={createCollabTaskMessage('Do the thing')} sessionStatus="idle" isLastAssistant={false} />,
    )

    expect(screen.getByText('Agent task')).toBeInTheDocument()
  })

  it('puts the copy action under the task bubble like other user bubbles', () => {
    const { container } = render(
      <ChatMessage message={createCollabTaskMessage('Do the thing')} sessionStatus="idle" isLastAssistant={false} />,
    )

    const bubble = container.querySelector('.portable-user-message')!
    const copyIcon = container.querySelector('.lucide-copy')!
    expect(screen.getByText('Agent task').parentElement).not.toContainElement(copyIcon as HTMLElement)
    expect(bubble).not.toContainElement(copyIcon as HTMLElement)
    expect(bubble.compareDocumentPosition(copyIcon) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('clamps a task taller than half the viewport until the expand toggle is clicked', () => {
    const restore = stubBodyHeight(900)
    try {
      const { container } = render(
        <ChatMessage message={createCollabTaskMessage('# Long task\n\nbody')} sessionStatus="idle" isLastAssistant={false} />,
      )

      const toggle = screen.getByRole('button', { name: 'Expand' })
      expect(container.querySelector('.max-h-\\[50vh\\]')).not.toBeNull()

      act(() => { toggle.click() })

      expect(container.querySelector('.max-h-\\[50vh\\]')).toBeNull()
      expect(screen.getByRole('button', { name: 'Collapse' })).toBeInTheDocument()
    } finally {
      restore()
    }
  })

  it('leaves short tasks unclamped with no expand toggle', () => {
    const restore = stubBodyHeight(120)
    try {
      const { container } = render(
        <ChatMessage message={createCollabTaskMessage('Do the thing.')} sessionStatus="idle" isLastAssistant={false} />,
      )

      expect(screen.queryByRole('button', { name: 'Expand' })).toBeNull()
      expect(container.querySelector('.max-h-\\[50vh\\]')).toBeNull()
    } finally {
      restore()
    }
  })
})

describe('isRedundantTurnSummaryMarker', () => {
  it('is true when an assistant already has the same metadata.turnSummary', () => {
    expect(isRedundantTurnSummaryMarker(
      { kind: 'summary', text: 'parser race fixed' },
      [
        createClaudeMessage([{ type: 'text', text: 'done' }]),
        {
          ...createClaudeMessage([{ type: 'text', text: 'ok' }]),
          id: 'a2',
          metadata: { turnSummary: 'parser race fixed' },
        },
      ],
    )).toBe(true)
  })

  it('is false when no assistant carries that turnSummary', () => {
    expect(isRedundantTurnSummaryMarker(
      { kind: 'summary', text: 'orphan only' },
      [createClaudeMessage([{ type: 'text', text: 'done' }])],
    )).toBe(false)
  })

  it('never treats recap markers as redundant', () => {
    expect(isRedundantTurnSummaryMarker(
      { kind: 'recap', text: 'You fixed the parser.', auto: true },
      [{
        ...createClaudeMessage([{ type: 'text', text: 'ok' }]),
        metadata: { turnSummary: 'You fixed the parser.' },
      }],
    )).toBe(false)
  })
})

describe('findLastAssistantMessageId', () => {
  const live: ChatMessageType = { ...createClaudeMessage([{ type: 'text', text: 'working' }]), id: 'a1', status: 'streaming' }
  const marker = (text: string): ChatMessageType => ({
    ...createClaudeMessage([{ type: 'text', text }]),
    id: `marker-${text}`,
    providerId: 'system',
  })

  it('skips a compact marker sitting below the live reply', () => {
    expect(findLastAssistantMessageId([
      live,
      marker('__compact__:auto:1234::'),
      { ...createClaudeMessage([]), id: 'u-steer', role: 'user' },
    ])).toBe('a1')
  })

  it('skips a turn-meta marker', () => {
    expect(findLastAssistantMessageId([
      live,
      marker('__turn_meta__:{"kind":"recap","text":"recapped"}'),
    ])).toBe('a1')
  })

  it('still returns a real system-provider assistant row', () => {
    const wake = { ...createClaudeMessage([{ type: 'text', text: 'Background task completed' }]), id: 'sys-1', providerId: 'system' }
    expect(findLastAssistantMessageId([live, wake])).toBe('sys-1')
  })

  it('skips a model-fallback notice appended below the streaming reply', () => {
    const notice: ChatMessageType = {
      ...createClaudeMessage([{ type: 'text', text: 'Switched to claude-sonnet-5 (overloaded)' }]),
      id: 'fallback-1',
      providerId: 'system',
      metadata: { modelFallback: { trigger: 'overloaded', toModel: 'claude-sonnet-5' } },
    }
    expect(findLastAssistantMessageId([live, notice])).toBe('a1')
  })

  it('is undefined when nothing qualifies', () => {
    expect(findLastAssistantMessageId([marker('__compact__:auto:1::')])).toBeUndefined()
  })
})

describe('ChatMessage compact process header', () => {
  it('shows tool, file, and line stats on the collapsed Detail disclosure', () => {
    useAppStore.setState({ detailChatMode: false })
    render(
      <ChatMessage
        message={createClaudeMessage([
          { type: 'thinking', thinking: 'plan the edit' },
          { type: 'tool_use', toolName: 'Read', toolUseId: 'r1', input: '{"file_path":"a.ts"}' },
          { type: 'tool_result', toolUseId: 'r1', summary: 'ok' },
          {
            type: 'tool_use',
            toolName: 'Edit',
            toolUseId: 'e1',
            input: '{"file_path":"a.ts","old_string":"a\\nb","new_string":"c\\nd\\ne"}',
          },
          { type: 'tool_result', toolUseId: 'e1', summary: 'ok' },
          {
            type: 'tool_use',
            toolName: 'Write',
            toolUseId: 'w1',
            input: '{"file_path":"b.ts","content":"one\\ntwo"}',
          },
          { type: 'tool_result', toolUseId: 'w1', summary: 'ok' },
          { type: 'text', text: 'All done.' },
        ])}
        sessionStatus="idle"
        isLastAssistant
      />,
    )

    expect(screen.getByText('Detail')).toBeTruthy()
    expect(screen.getByTitle('3 tool calls')).toBeTruthy()
    expect(screen.getByTitle('2 files changed')).toBeTruthy()
    expect(screen.getByText('+5')).toBeTruthy()
    expect(screen.getByText('-2')).toBeTruthy()
    expect(screen.getByText('All done.')).toBeTruthy()
  })

  it('keeps mid-turn markdown visible while the tools around it collapse', () => {
    useAppStore.setState({ detailChatMode: false })
    render(
      <ChatMessage
        message={createClaudeMessage([
          { type: 'thinking', thinking: 'plan the edit' },
          { type: 'text', text: 'Here is the plan.' },
          { type: 'tool_use', toolName: 'Read', toolUseId: 'r1', input: '{"file_path":"a.ts"}' },
          { type: 'tool_result', toolUseId: 'r1', summary: 'ok' },
          {
            type: 'tool_use',
            toolName: 'Edit',
            toolUseId: 'e1',
            input: '{"file_path":"a.ts","old_string":"a","new_string":"b"}',
          },
          { type: 'tool_result', toolUseId: 'e1', summary: 'ok' },
          { type: 'text', text: 'All done.' },
        ])}
        sessionStatus="idle"
        isLastAssistant
      />,
    )

    expect(screen.getByText('Here is the plan.')).toBeTruthy()
    expect(screen.getByText('All done.')).toBeTruthy()
  })

  it('still tightens a text block onto the reasoning it follows across a collapsed run', () => {
    useAppStore.setState({ detailChatMode: false })
    const { container } = render(
      <ChatMessage
        message={createClaudeMessage([
          { type: 'thinking', thinking: 'plan the edit' },
          { type: 'text', text: 'Here is the plan.' },
          { type: 'tool_use', toolName: 'Read', toolUseId: 'r1', input: '{"file_path":"a.ts"}' },
          { type: 'tool_result', toolUseId: 'r1', summary: 'ok' },
          {
            type: 'tool_use',
            toolName: 'Edit',
            toolUseId: 'e1',
            input: '{"file_path":"a.ts","old_string":"a","new_string":"b"}',
          },
          { type: 'tool_result', toolUseId: 'e1', summary: 'ok' },
          { type: 'text', text: 'All done.' },
        ])}
        sessionStatus="idle"
        isLastAssistant
      />,
    )

    // The thinking segment sits in a collapsed run, so the pinned text opens its own run —
    // its spacing must still be derived from the real turn, not from the run it starts.
    const afterThinking = container.querySelector('.after-thinking')
    expect(afterThinking?.textContent).toContain('Here is the plan.')
  })
})

describe('remote pending reply footer', () => {
  it('replaces sending with live metadata inside the assistant footer and keeps one spinner', () => {
    const pending = createCodexMessage()
    const { container, rerender } = render(<ChatMessage message={pending} sessionStatus="idle" isLastAssistant pendingTurn="sending" />)
    const footer = screen.getByText('Sending…').closest('[data-pending-turn]')!
    expect(footer.closest('.assistant-reply')).not.toBeNull()
    expect(footer.querySelectorAll('.animate-spin')).toHaveLength(1)
    // Counters still held from the preceding turn must not appear during send.
    expect(footer).not.toHaveTextContent('100')
    expect(footer).not.toHaveTextContent('50')
    act(() => { vi.advanceTimersByTime(2000) })
    expect(footer).toHaveTextContent('Sending…')

    rerender(<ChatMessage message={{ ...pending, content: [{ type: 'text', text: 'Reply started' }] }} sessionStatus="streaming" isLastAssistant />)
    expect(screen.queryByText('Sending…')).toBeNull()
    expect(screen.getByText('Reply started')).toBeInTheDocument()
    expect(container.querySelector('.assistant-reply .group\\/footer')).toHaveTextContent('100')
    expect(container.querySelectorAll('.animate-spin')).toHaveLength(1)
  })

  it('keeps only one spinner when MCP startup begins before the clock is visible', () => {
    const message = createCodexMessage({ metadata: { codex: { threadId: 'thread', usage: null, items: [], mcpStartup: [{ name: 'server', status: 'starting' }] } } })
    const { container } = render(<ChatMessage message={message} sessionStatus="streaming" isLastAssistant />)
    expect(container.querySelectorAll('.animate-spin')).toHaveLength(1)
  })
})

describe('session retry footer', () => {
  it.each(['claude', 'codex', 'acp-grok', 'opencode', 'cursor', 'dsh'] as const)('shows a neutral inline retry for %s and returns to normal output after recovery', providerId => {
    const message = createCodexMessage({ providerId })
    const { container, rerender } = render(<ChatMessage message={message} sessionStatus="streaming" isLastAssistant
      apiRetry={{ attempt: 2, maxRetries: 5, delayMs: 4000, message: 'rate limited' }} />)
    const retry = screen.getByText(/Retrying API request \(2\/5\)/)
    expect(retry.closest('.assistant-reply .group\\/footer')).not.toBeNull()
    expect(container.querySelectorAll('.animate-spin')).toHaveLength(1)
    expect(container.querySelector('[data-turn-retry]')).toHaveTextContent('4s')
    expect(container.querySelector('[data-turn-retry]')?.outerHTML).not.toMatch(/text-warning|text-error|bg-warning|bg-error/)
    act(() => { vi.advanceTimersByTime(1000) })
    expect(container.querySelector('[data-turn-retry]')).toHaveTextContent('3s')
    rerender(<ChatMessage message={{ ...message, content: [{ type: 'text', text: 'Recovered reply' }] }} sessionStatus="streaming" isLastAssistant />)
    expect(container.querySelector('[data-turn-retry]')).toBeNull()
    expect(screen.getByText('Recovered reply')).toBeInTheDocument()
  })

  it('shows the capacity error instead of a leftover retry spinner once the turn has failed', () => {
    const message = createCodexMessage({
      status: 'error',
      providerId: 'acp-grok',
      metadata: {
        errorInfo: {
          code: 'overloaded',
          httpStatus: 429,
          raw: 'resource-exhausted: The model is currently at capacity due to high demand.',
        },
      },
    })
    render(<ChatMessage message={message} sessionStatus="error" isLastAssistant
      apiRetry={{ attempt: 1, maxRetries: 2, delayMs: 0, phase: 'retrying' }} />)
    expect(screen.getByRole('button', { name: 'Service Busy' })).toBeInTheDocument()
    expect(screen.queryByText(/Retrying API request/)).toBeNull()
  })

  it('keeps exhausted retries actionable in the footer when the session is idle', () => {
    const retry = vi.fn()
    const { container } = render(<ChatMessage message={createCodexMessage({ status: 'error' })} sessionStatus="idle" isLastAssistant
      apiRetry={{ attempt: 5, delayMs: 0, phase: 'exhausted' }} onRetry={retry} />)
    expect(screen.getByText('API retries exhausted').closest('.group\\/footer')).not.toBeNull()
    expect(container.querySelectorAll('.animate-spin')).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: /try again/i }))
    expect(retry).toHaveBeenCalledOnce()
  })

  it('replaces the entire footer with the retry indicator without token spend', () => {
    const message = createCodexMessage({
      metadata: { consumedTokens: { input: 271300, output: 17200 } },
    })
    const { container } = render(<ChatMessage message={message} sessionStatus="streaming" isLastAssistant
      apiRetry={{ attempt: 3, maxRetries: 15, delayMs: 4000, message: 'rate limited' }} />)
    expect(screen.getByText(/Retrying API request \(3\/15\)/)).toBeInTheDocument()
    expect(container.querySelector('.tabular-nums')).toBeNull()
    expect(screen.queryByText(/271\.3k/)).toBeNull()
    expect(screen.queryByText(/17\.2k/)).toBeNull()
  })
})

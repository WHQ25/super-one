/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ChatMessage, HarnessId } from '@superone/shared/agent-types'
import { useAppStore } from '@/stores/app'
import { useChatStore } from '@/stores/chat'
import { projectWindowMessage } from '@superone/runtime/stream/delivery/window-projection'
import { DetailViews } from '@superone/runtime/stream/delivery/projection'
import { createDetailClient, type DetailTransport } from '@superone/chat-core'
import { DetailScopeProvider } from '@superone/chat-view/detail-scope'
import { ChatStatusBar } from './ChatStatusBar'

const PROJECT = '/tmp/superone-status'

type Activity = 'agent' | 'bash' | 'monitor'

const ACTIVITY = {
  agent: {
    id: 'agent-1',
    chip: 'Agent',
    panel: 'Running Agent',
    body: 'Chrome Extension Engineer',
    toolName: 'Agent',
    input: { description: 'Chrome Extension Engineer', subagent_type: 'self', run_in_background: true },
  },
  bash: {
    id: 'bash-1',
    chip: 'Bash',
    panel: 'Background Bash',
    body: 'bun test',
    toolName: 'Bash',
    input: { command: 'bun test', run_in_background: true, description: 'run tests' },
  },
  monitor: {
    id: 'mon',
    chip: 'Monitor',
    panel: 'Background Monitor',
    body: 'watch the build',
    toolName: 'Monitor',
    input: { command: 'tail -f build.log', description: 'watch the build' },
  },
} as const

function activityMessage(kind: Activity): ChatMessage {
  const activity = ACTIVITY[kind]
  return {
    id: 'a1',
    role: 'assistant',
    status: 'complete',
    createdAt: '2026-01-01T00:00:00.000Z',
    providerId: 'test',
    content: [{
      type: 'tool_use',
      toolName: activity.toolName,
      toolUseId: activity.id,
      input: JSON.stringify(activity.input),
      status: 'complete',
      parentToolUseId: null,
    }],
  }
}

function seed(harness: HarnessId, kind: Activity, message = activityMessage(kind)): void {
  useChatStore.getState().ensureSession(PROJECT)
  useChatStore.setState({ activeProject: PROJECT })
  useChatStore.setState((state) => {
    const project = state.projectSessions[PROJECT]
    const sid = project._activeSessionId!
    return {
      projectSessions: {
        ...state.projectSessions,
        [PROJECT]: {
          ...project,
          _sessions: {
            ...project._sessions,
            [sid]: {
              ...project._sessions[sid],
              sessionProvider: harness,
              preferredProvider: harness,
              status: 'idle',
              messages: [message],
              taskProgress: {
                [ACTIVITY[kind].id]: {
                  description: ACTIVITY[kind].body,
                  taskId: 'task-1',
                  completed: false,
                  totalTokens: 0,
                  toolUses: 0,
                  durationMs: 0,
                  toolHistory: [],
                },
              },
            },
          },
        },
      },
    }
  })
}

beforeEach(() => {
  Object.assign(window.app, {
    getGitInfo: vi.fn(async () => ({ branch: 'main', dirty: { files: 0, insertions: 0, deletions: 0 } })),
    getWorktreeInfo: vi.fn(async () => ({ isWorktree: false, currentBranch: 'main', entries: [] })),
    collaborationMailbox: { list: async () => [], onChanged: () => () => {} },
  })
  useAppStore.setState({ experimentalRemoteNodesEnabled: false, currentFolder: PROJECT, _worktrees: {} })
})

afterEach(cleanup)

function activityChip(name: string): HTMLElement {
  const chip = screen.getAllByRole('button', { name }).find((element) => !element.getAttribute('aria-haspopup'))
  if (!chip) throw new Error(`${name} chip missing`)
  return chip
}

describe('background task stop control', () => {
  it.each([
    ['claude', 'agent'],
    ['dsh', 'agent'],
    ['claude', 'bash'],
    ['dsh', 'bash'],
    ['claude', 'monitor'],
    ['dsh', 'monitor'],
  ] as const)('shows the stop control for a %s %s', async (harness, kind) => {
    seed(harness, kind)
    const user = userEvent.setup()
    render(<ChatStatusBar />)
    await user.click(await waitFor(() => activityChip(ACTIVITY[kind].chip)))
    expect(await screen.findByText(ACTIVITY[kind].panel)).toBeTruthy()
    expect(screen.getByTitle('Stop task')).toBeTruthy()
  })

  it.each([
    ['codex', 'agent'],
    ['acp-grok', 'agent'],
    ['acp-antigravity', 'bash'],
    ['opencode', 'monitor'],
    ['cursor', 'agent'],
    ['acp-grok', 'bash'],
    ['acp-grok', 'monitor'],
  ] as const)('hides the stop control for a %s %s', async (harness, kind) => {
    seed(harness, kind)
    const user = userEvent.setup()
    render(<ChatStatusBar />)
    await user.click(await waitFor(() => activityChip(ACTIVITY[kind].chip)))
    await waitFor(() => expect(screen.getByText(ACTIVITY[kind].panel)).toBeTruthy())
    expect(screen.getByText(ACTIVITY[kind].body)).toBeTruthy()
    expect(screen.queryByTitle('Stop task')).toBeNull()
  })
})

describe('remote background shell rows', () => {
  it.each(['bash', 'monitor'] as const)('keeps a projected %s header collapsed and loads it on open', async (kind) => {
    const source = activityMessage(kind)
    source.content.push({ type: 'tool_result', toolUseId: ACTIVITY[kind].id, summary: 'Command running in background with ID: task-1' })
    seed('claude', kind, projectWindowMessage(source))
    const views = new DetailViews()
    views.open('session')
    const subscribe = vi.fn<DetailTransport['subscribe']>(async (target, id) => views.subscribe('session', id, target.detailRef, source))
    const client = createDetailClient({ subscribe, unsubscribe: () => {} }, { newId: () => crypto.randomUUID() })
    const user = userEvent.setup()
    const { container } = render(<DetailScopeProvider scope={{ client, environmentId: 'node', sessionId: 'session' }}>
      <ChatStatusBar />
    </DetailScopeProvider>)
    await user.click(await waitFor(() => activityChip(ACTIVITY[kind].chip)))
    await screen.findByText(ACTIVITY[kind].panel)

    const header = container.querySelector<HTMLElement>('.activity-panel .tool-node > div')!
    expect(header).toHaveTextContent(ACTIVITY[kind].input.description)
    expect(container.querySelector('.activity-panel .bg-terminal-bg')).toBeNull()
    expect(subscribe).not.toHaveBeenCalled()

    await act(async () => { fireEvent.click(header) })
    const panel = container.querySelector('.activity-panel')
    await waitFor(() => expect(panel).toHaveTextContent('Command running in background with ID: task-1'))
    // A Bash row's terminal echoes the full command; a generic Monitor row shows its output.
    if (kind === 'bash') expect(panel).toHaveTextContent(ACTIVITY.bash.input.command)
    expect(subscribe).toHaveBeenCalledTimes(1)
  })
})

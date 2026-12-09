/** @vitest-environment jsdom */

import { renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const hoisted = vi.hoisted(() => ({
  callSession: vi.fn(),
  storeState: {
    activeProject: '/Users/me/proj' as string | null,
    projectSessions: { '/Users/me/proj': { _activeSessionId: 'local-session' } } as Record<string, { _activeSessionId?: string }>,
  },
}))

vi.mock('@/lib/session-client', () => ({ callSession: hoisted.callSession }))
vi.mock('@/stores/chat', () => ({
  useChatStore: (selector: (s: typeof hoisted.storeState) => unknown) => selector(hoisted.storeState),
}))

import { SessionScopeProvider } from '@/stores/chat-store/session-scope'
import { useWorkflowAgents } from './use-workflow-agents'

const NODE_DIR = '/home/node/.claude/projects/-p/s/subagents/workflows/wf_1'
const agent = { agentId: 'a1', jsonlPath: `${NODE_DIR}/agent-a1.jsonl`, label: 'read:dock', toolCount: 3, state: 'running', phase: 'Read' }

describe('useWorkflowAgents', () => {
  beforeEach(() => {
    hoisted.callSession.mockReset()
    // The desktop's own disk has no such directory: a node path read locally is empty.
    Object.assign(window, { app: { listWorkflowAgents: vi.fn().mockResolvedValue([]) } })
  })

  it('reads a remote session\'s agents from the host that ran it', async () => {
    hoisted.callSession.mockResolvedValue([agent])
    const wrapper = ({ children }: { children: ReactNode }) => (
      <SessionScopeProvider value={{ projectPath: 'remote:node-1:/home/node/p', sessionId: 'node-session' }}>{children}</SessionScopeProvider>
    )
    const { result } = renderHook(() => useWorkflowAgents(NODE_DIR, true), { wrapper })
    await waitFor(() => expect(result.current).toEqual([agent]))
    expect(hoisted.callSession).toHaveBeenCalledWith('remote:node-1:/home/node/p', 'node-session', 'session.workflowAgents', { transcriptDir: NODE_DIR })
  })

  it('reads the active session when the card is outside a pane scope', async () => {
    hoisted.callSession.mockResolvedValue([agent])
    const { result } = renderHook(() => useWorkflowAgents(NODE_DIR, true))
    await waitFor(() => expect(result.current).toEqual([agent]))
    expect(hoisted.callSession).toHaveBeenCalledWith('/Users/me/proj', 'local-session', 'session.workflowAgents', { transcriptDir: NODE_DIR })
  })

  it('asks only for what changed and keeps a finished agent\'s prompt and result', async () => {
    const done = { ...agent, state: 'completed', prompt: 'Read the dock code', result: 'a long report', resultText: 'a long report' }
    const running = { ...agent, agentId: 'a2', label: 'read:browser', jsonlPath: `${NODE_DIR}/agent-a2.jsonl` }
    hoisted.callSession
      .mockResolvedValueOnce([done, running])
      .mockResolvedValueOnce([{ agentId: 'a1', jsonlPath: done.jsonlPath, label: 'read:dock', toolCount: 4, state: 'completed', phase: 'Read', bodyOmitted: true }, { ...running, toolCount: 9 }])
    const { result, rerender } = renderHook(({ tick }) => useWorkflowAgents(NODE_DIR, true, tick), { initialProps: { tick: 0 } })
    await waitFor(() => expect(result.current).toEqual([done, running]))
    rerender({ tick: 1 })
    await waitFor(() => expect(result.current).toEqual([{ ...done, toolCount: 4 }, { ...running, toolCount: 9 }]))
    expect(hoisted.callSession).toHaveBeenLastCalledWith('/Users/me/proj', 'local-session', 'session.workflowAgents', { transcriptDir: NODE_DIR, have: ['a1'] })
  })

  it('keeps the rows it has when a later poll fails', async () => {
    hoisted.callSession.mockResolvedValueOnce([agent]).mockRejectedValue(new Error('connection lost'))
    const { result, rerender } = renderHook(({ tick }) => useWorkflowAgents(NODE_DIR, true, tick), { initialProps: { tick: 0 } })
    await waitFor(() => expect(result.current).toEqual([agent]))
    rerender({ tick: 1 })
    await waitFor(() => expect(hoisted.callSession).toHaveBeenCalledTimes(2))
    expect(result.current).toEqual([agent])
  })

  it('stays empty when the host does not serve the read', async () => {
    hoisted.callSession.mockRejectedValue(Object.assign(new Error('unsupported'), { code: 'unsupported' }))
    const { result } = renderHook(() => useWorkflowAgents(NODE_DIR, true))
    await waitFor(() => expect(hoisted.callSession).toHaveBeenCalled())
    expect(result.current).toEqual([])
  })
})

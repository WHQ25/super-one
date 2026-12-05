/** @vitest-environment jsdom */
import { fireEvent, render } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const stopLive = vi.fn()
const startLive = vi.fn((..._args: unknown[]) => stopLive)

const hoisted = vi.hoisted(() => ({
  bashOutput: undefined as { content: string; finished: boolean; outputPath?: string } | undefined,
  taskProgress: undefined as { completed?: boolean; status?: 'completed' | 'failed' | 'stopped'; outputFile?: string } | undefined,
}))

vi.mock('@/stores/chat', () => ({
  useBashOutput: () => hoisted.bashOutput,
  useActiveSession: (selector: (s: { taskProgress?: Record<string, typeof hoisted.taskProgress>; pendingPermissions?: unknown[] }) => unknown) =>
    selector({
      taskProgress: hoisted.taskProgress ? { 'call-1': hoisted.taskProgress } : {},
      pendingPermissions: [],
    }),
  useSessionScope: () => ({ projectPath: '/repo', sessionId: 's1' }),
  useChatStore: (selector: (s: { activeProject: string }) => unknown) => selector({ activeProject: '/repo' }),
}))

vi.mock('@/stores/chat-store/helpers/bash-output-live', () => ({
  startBashOutputLive: (...args: unknown[]) => startLive(...args),
}))

vi.mock('../background-task-action', () => ({
  BackgroundTaskActionButton: () => null,
}))

import { BashTerminalView } from './BashTerminalView'

describe('BashTerminalView on-demand watch', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    hoisted.bashOutput = { content: '', finished: false, outputPath: '/tmp/task.log' }
    hoisted.taskProgress = { completed: false, outputFile: '/tmp/task.log' }
    ;(window as unknown as { app?: unknown }).app = {
      readBashOutputFile: vi.fn(async () => ''),
      readBashOutputMore: vi.fn(async () => ''),
    }
  })

  it('watches live output only while expanded and stops on collapse or unmount', () => {
    const { container, unmount } = render(
      <BashTerminalView
        toolUseId="call-1"
        command="gh run watch"
        isStreaming={false}
        renderFileTool={() => null}
      />,
    )

    expect(startLive).not.toHaveBeenCalled()

    const header = container.querySelector('.tool-node > div')!
    fireEvent.click(header)
    expect(startLive).toHaveBeenCalledTimes(1)
    expect(startLive).toHaveBeenCalledWith({
      toolUseId: 'call-1',
      outputPath: '/tmp/task.log',
      projectKey: '/repo',
    })

    fireEvent.click(header)
    expect(stopLive).toHaveBeenCalledTimes(1)

    fireEvent.click(header)
    expect(startLive).toHaveBeenCalledTimes(2)

    unmount()
    expect(stopLive).toHaveBeenCalledTimes(2)
  })

  it('does not watch completed tasks when expanded', () => {
    hoisted.bashOutput = { content: '', finished: true, outputPath: '/tmp/done.log' }
    hoisted.taskProgress = { completed: true, status: 'completed', outputFile: '/tmp/done.log' }

    const { container } = render(
      <BashTerminalView
        toolUseId="call-1"
        command="gh run watch"
        isStreaming={false}
        renderFileTool={() => null}
      />,
    )

    fireEvent.click(container.querySelector('.tool-node > div')!)
    expect(startLive).not.toHaveBeenCalled()
  })
})

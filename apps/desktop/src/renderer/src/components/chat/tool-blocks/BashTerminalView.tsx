import { useCallback, useEffect, useState, type ReactNode } from 'react'
import type { BashEditToolUse } from '@superone/shared/bash-edit-diff'
import { BashTerminalPresenter } from '@superone/chat-view/presenters/BashTerminalPresenter'
import { useActiveSession, useBashOutput, useChatStore, useSessionScope } from '@/stores/chat'
import { startBashOutputLive } from '@/stores/chat-store/helpers/bash-output-live'
import { AnsiText } from '@superone/chat-view/presenters/ansi'
import { BackgroundTaskActionButton } from '../background-task-action'
import type { BashToolPresenterProps } from './presenters/ToolBlockPresenter'

function readBashOutputFile(path: string, lines: number): Promise<string> {
  return window.app.readBashOutputFile(path, lines)
}

function readBashOutputMore(toolUseId: string, lines: number): Promise<string> {
  return window.app.readBashOutputMore(toolUseId, lines)
}

function renderBashAnsiText(text: string): ReactNode {
  return <AnsiText text={text} />
}

export function BashTerminalView({
  renderFileTool,
  onExpandedChange,
  ...props
}: BashToolPresenterProps & { renderFileTool: (row: BashEditToolUse) => ReactNode }) {
  const bashOutput = useBashOutput(props.toolUseId)
  const taskProgress = useActiveSession((state) => state.taskProgress?.[props.toolUseId])
  const isPendingPermission = useActiveSession((state) => (
    state.pendingPermissions?.some((permission) => permission.toolUseId === props.toolUseId) ?? false
  ))
  const scope = useSessionScope()
  const activeProject = useChatStore((state) => state.activeProject)
  const projectKey = scope?.projectPath ?? activeProject
  const [expanded, setExpanded] = useState(false)

  const handleExpandedChange = useCallback((next: boolean) => {
    setExpanded(next)
    onExpandedChange?.(next)
  }, [onExpandedChange])

  const liveOutputPath = bashOutput?.outputPath || taskProgress?.outputFile || props.resultOutputPath
  const taskCompleted = taskProgress?.completed === true || bashOutput?.finished === true
  const shouldWatch = expanded
    && Boolean(liveOutputPath)
    && !taskCompleted
    && (props.isStreaming || Boolean(taskProgress && !taskProgress.completed) || Boolean(bashOutput && !bashOutput.finished))

  useEffect(() => {
    if (!shouldWatch || !liveOutputPath) return
    const stop = startBashOutputLive({
      toolUseId: props.toolUseId,
      outputPath: liveOutputPath,
      projectKey,
    })
    return () => {
      stop()
    }
  }, [shouldWatch, liveOutputPath, props.toolUseId, projectKey])

  const isForegroundRunning = !props.runInBackground
    && !props.backgroundActivity
    && !isPendingPermission
    && taskProgress?.completed !== true
    && ((props.isStreaming && !props.fallbackResult && !props.isDenied) || (!!bashOutput && !bashOutput.finished))

  return (
    <BashTerminalPresenter
      {...props}
      resultOutputPath={props.resultOutputPath ?? taskProgress?.outputFile ?? bashOutput?.outputPath}
      onExpandedChange={handleExpandedChange}
      trailingAction={props.trailingAction ?? (isForegroundRunning ? <BackgroundTaskActionButton toolUseId={props.toolUseId} /> : undefined)}
      bashOutput={bashOutput}
      taskProgress={taskProgress}
      isPendingPermission={isPendingPermission}
      readOutputFile={readBashOutputFile}
      readOutputMore={readBashOutputMore}
      renderAnsiText={renderBashAnsiText}
      renderFileTool={renderFileTool}
    />
  )
}

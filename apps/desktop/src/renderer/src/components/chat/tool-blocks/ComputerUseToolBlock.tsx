import { useMemo } from 'react'
import {
  ComputerUseToolBlockPresenter,
  type ComputerUseToolBlockPresenterProps,
} from '@superone/chat-view/presenters/ComputerUseToolBlock'
import type { RunContinuation } from '@superone/chat-view/presenters/run-display'
import { useAppIcon } from '@/hooks/use-app-icon'
import { liveRunId, useJevRunActions } from '@/hooks/use-jev-run-actions'
import { getStallColor, type StallLevel } from '@/lib/stall-utils'
import { ActionRecordingView, parseActionRecording } from './ActionRecordingView'
import {
  computerTargetBundleId,
  parseComputerResult,
} from '@superone/chat-view/presenters/computer-tool-display'
import { ComputerResultView } from './computer-result-view'
import { ToolScreenshotView } from './ToolScreenshotView'

interface ComputerUseToolBlockProps extends Omit<
  ComputerUseToolBlockPresenterProps,
  | 'elapsedClassName'
  | 'identityIcon'
  | 'renderScreenshot'
  | 'renderResult'
  | 'recording'
  | 'runActions'
  | 'runContinuations'
> {
  runContinuations?: RunContinuation[]
  stallLevel: StallLevel
}

/** Desktop host adapter for app identity, media loading, and rich result sections. */
export function ComputerUseToolBlock(props: ComputerUseToolBlockProps) {
  if (props.op === 'memory_read' || props.op === 'memory_write') {
    return <ComputerUseToolBlockPresenter {...props} />
  }
  return <DesktopComputerUseToolBlock {...props} />
}

function DesktopComputerUseToolBlock({
  op,
  params,
  result,
  isError,
  stallLevel,
  ...props
}: ComputerUseToolBlockProps) {
  const info = useMemo(
    () => parseComputerResult(op, result, !!isError, params),
    [op, result, isError, params],
  )
  const bundleId = useMemo(
    () => computerTargetBundleId(op, params, info),
    [op, params, info],
  )
  const appIcon = useAppIcon(bundleId)
  const recording = useMemo(() => parseActionRecording(result), [result])
  // The open call is the last one: a resume names its run, the start does not.
  const runActions = useJevRunActions(op === 'run', liveRunId(props.runContinuations) ?? info.runId)

  return (
    <ComputerUseToolBlockPresenter
      {...props}
      op={op}
      params={params}
      result={result}
      isError={isError}
      elapsedClassName={getStallColor(stallLevel)}
      identityIcon={appIcon ? (
        <img
          src={appIcon}
          alt=""
          draggable={false}
          className="size-3.5 shrink-0 rounded-[22%] object-contain"
        />
      ) : undefined}
      renderScreenshot={(path, label, unavailableLabel) => (
        <ToolScreenshotView path={path} label={label} unavailableLabel={unavailableLabel} />
      )}
      renderResult={(text) => <ComputerResultView text={text} />}
      recording={recording ? <ActionRecordingView recording={recording} /> : undefined}
      runActions={runActions}
    />
  )
}

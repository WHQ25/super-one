import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronRight, CornerDownRight, CornerUpLeft } from 'lucide-react'
import { Streamdown } from 'streamdown'
import { cn } from '@superone/ui/lib/utils'
import {
  extractOrchestratorDescription,
  extractOrchestratorPlan,
  extractOrchestratorReport,
  orchestratorSummaryFromText,
} from '@superone/shared/orchestrator-tools'
import {
  CompactLabeledToolRow,
  ToolErrorText,
  ToolStatusBadge,
  ToolStatusIcon,
  toolRowTone,
  withStreamingEllipsis,
} from './ToolRow'

export type OrchestratorHandoffDirection = 'to-executor' | 'to-planner'

export interface OrchestratorHandoffBlockPresenterProps {
  direction: OrchestratorHandoffDirection
  params: Record<string, unknown>
  result?: string | null
  isStreaming: boolean
  isError?: boolean
  isDenied?: boolean
  allowExpand?: boolean
  defaultExpanded?: boolean
}

export function OrchestratorHandoffBlockPresenter({
  direction,
  params,
  result,
  isStreaming,
  isError,
  isDenied,
  allowExpand = true,
  defaultExpanded = false,
}: OrchestratorHandoffBlockPresenterProps) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(defaultExpanded)

  const detailText = useMemo(
    () => (direction === 'to-executor' ? extractOrchestratorPlan(params) : extractOrchestratorReport(params)),
    [direction, params],
  )
  const summary = useMemo(
    () => orchestratorSummaryFromText(detailText) || extractOrchestratorDescription(params),
    [detailText, params],
  )

  const tone = toolRowTone(isDenied, isError)
  const isToExecutor = direction === 'to-executor'
  const label = withStreamingEllipsis(
    isToExecutor
      ? (isStreaming
          ? t('chat.orchestrator.handingOffToExecutor')
          : t('chat.orchestrator.handoffToExecutor'))
      : (isStreaming
          ? t('chat.orchestrator.handingBackToPlanner')
          : t('chat.orchestrator.handoffToPlanner')),
    isStreaming,
  )

  const directionIcon = isToExecutor
    ? <CornerDownRight className="size-3.5 shrink-0 text-primary" />
    : <CornerUpLeft className="size-3.5 shrink-0 text-muted-foreground" />
  const icon = <ToolStatusIcon tone={tone} fallback={directionIcon} />

  if (!allowExpand) {
    return (
      <CompactLabeledToolRow
        icon={icon}
        label={label}
        summary={summary || undefined}
        streaming={isStreaming}
        tone={tone}
      />
    )
  }

  const errorText = (isDenied || isError) && typeof result === 'string' && result.trim()
    ? result.trim()
    : undefined
  const bodyText = errorText ?? detailText
  const canExpand = !isStreaming && bodyText.length > 0

  const containerClass = cn(
    'my-2 min-w-0 rounded-md border transition-colors',
    tone === 'denied' && 'border-error/30 bg-error/10',
    tone === 'error' && 'border-warning/30 bg-warning/10',
    tone === 'default' && isToExecutor && 'border-primary/20 bg-primary/[0.04]',
    tone === 'default' && !isToExecutor && 'border-border/70 bg-muted/25',
    canExpand && tone === 'default' && isToExecutor && 'hover:bg-primary/[0.08]',
    canExpand && tone === 'default' && !isToExecutor && 'hover:bg-muted/40',
    canExpand && tone === 'error' && 'hover:bg-warning/15',
    canExpand && tone === 'denied' && 'hover:bg-error/15',
  )

  const labelClass = cn(
    'shrink-0 font-medium',
    tone === 'denied' && 'text-error',
    tone === 'error' && 'text-warning',
    tone === 'default' && isToExecutor && 'text-primary',
    tone === 'default' && !isToExecutor && 'text-foreground',
    isStreaming && tone !== 'denied' && 'animate-shimmer',
  )

  const headerContent = (
    <>
      {icon}
      <span className={labelClass}>{label}</span>
      {summary ? (
        <span className="min-w-0 flex-1 truncate text-muted-foreground" title={summary}>
          {summary}
        </span>
      ) : (
        <span className="flex-1" />
      )}
      <ToolStatusBadge tone={tone} />
      {canExpand ? (
        <ChevronRight
          className={cn(
            'size-3.5 shrink-0 text-muted-foreground transition-transform duration-150',
            expanded && 'rotate-90',
          )}
        />
      ) : null}
    </>
  )

  return (
    <div
      className={containerClass}
      data-testid="orchestrator-handoff"
      data-direction={direction}
    >
      {canExpand ? (
        <button
          type="button"
          className="flex w-full min-w-0 cursor-pointer items-center gap-2 px-2.5 py-1.5 text-left text-xs"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
        >
          {headerContent}
        </button>
      ) : (
        <div className="flex min-w-0 items-center gap-2 px-2.5 py-1.5 text-xs">
          {headerContent}
        </div>
      )}
      {canExpand && expanded ? (
        <div className="border-t border-border/50 px-2.5 py-2">
          {errorText ? (
            <ToolErrorText>{errorText}</ToolErrorText>
          ) : (
            <div className="flex flex-col gap-1">
              <span className="text-2xs font-medium text-muted-foreground">
                {isToExecutor ? t('chat.orchestrator.planLabel') : t('chat.orchestrator.reportLabel')}
              </span>
              <div className="max-h-72 overflow-y-auto text-xs">
                <Streamdown mode="static" className="chat-md text-xs">
                  {detailText}
                </Streamdown>
              </div>
            </div>
          )}
        </div>
      ) : null}
    </div>
  )
}

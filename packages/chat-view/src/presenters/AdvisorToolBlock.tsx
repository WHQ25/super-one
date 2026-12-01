import { useMemo, useState, type ComponentType } from 'react'
import { useTranslation } from 'react-i18next'
import { ADVISOR_REDACTED_RESULT, parseAdvisorCallInput } from '@superone/shared/claude-advisor'
import { formatClaudeModelId } from '@superone/shared/claude-model-name'
import { useRunningSeconds } from '../use-working-duration'
import {
  formatElapsed,
  SubagentBlockPresenter,
  type SubagentColorClasses,
  type SubagentMarkdownProps,
} from './SubagentBlock'

export interface AdvisorToolBlockPresenterProps {
  toolUseId?: string
  /** `AdvisorCallInput` JSON: model and tokens arrive once the response ends. */
  input: string
  result?: string
  isError?: boolean
  /** `streaming` while the advisor runs; the turn seals it `complete` when it ends. */
  status?: 'streaming' | 'complete'
  startedAt?: number
  /** Seconds between the call and its result, set with the result. */
  elapsedSeconds?: number
  defaultExpanded?: boolean
  /** Drawn from the session's subagent color pool, like a subagent card. */
  colors: SubagentColorClasses
  formatTokens: (tokens: number) => string
  Markdown: ComponentType<SubagentMarkdownProps>
}

/**
 * Claude's server-side advisor run, drawn as a subagent card. The advisor
 * streams nothing while it reads the conversation, so the card's live timer is
 * the only sign the turn is still working; a redacted result has no text.
 */
export function AdvisorToolBlockPresenter({
  toolUseId,
  input,
  result,
  isError,
  status,
  startedAt,
  elapsedSeconds,
  defaultExpanded,
  colors,
  formatTokens,
  Markdown,
}: AdvisorToolBlockPresenterProps) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(defaultExpanded ?? false)
  const { model, inputTokens, outputTokens } = useMemo(() => parseAdvisorCallInput(input), [input])
  const modelName = model ? formatClaudeModelId(model) : undefined
  const hasResult = result !== undefined
  const isRunning = !hasResult && status === 'streaming'
  const isFailed = hasResult && isError === true
  const isRedacted = result === ADVISOR_REDACTED_RESULT
  // Readable advice is the whole run (it has no tool calls), so it opens straight into the body.
  const advice = hasResult && !isFailed && !isRedacted ? result : undefined
  const recordedElapsed = elapsedSeconds ?? 0
  const liveElapsed = useRunningSeconds(startedAt, isRunning, recordedElapsed)
  const elapsed = isRunning ? liveElapsed : recordedElapsed

  return (
    <SubagentBlockPresenter
      toolUseId={toolUseId ?? ''}
      taskInput={{
        name: '',
        teamName: '',
        subagentType: t('chat.advisor.title'),
        description: isRunning
          ? t('chat.advisor.reviewing')
          : modelName ?? (hasResult && !isFailed ? t('chat.advisor.reviewed') : ''),
        prompt: '',
      }}
      colors={colors}
      isAsync={false}
      isRunning={isRunning}
      isComplete={!isRunning}
      isFailed={isFailed}
      isStopped={!hasResult && !isRunning}
      expanded={expanded}
      onExpandedChange={setExpanded}
      // Running or stopped, the advisor has produced nothing to open.
      expandable={hasResult}
      canOpenFullView={false}
      onOpenFullView={() => {}}
      startedAt={startedAt}
      recordedElapsed={recordedElapsed}
      stats={{ toolCalls: 0, inputTokens, outputTokens }}
      childContent={isRedacted ? (
        <p className="px-3 py-1.5 text-xs text-muted-foreground">{t('chat.advisor.redacted')}</p>
      ) : advice ? (
        <div className="max-h-96 overflow-y-auto px-3 py-1.5 text-xs">
          <Markdown text={advice} />
        </div>
      ) : undefined}
      diagnostic={isFailed ? t('chat.advisor.error', { code: result }) : undefined}
      trailingAction={!expanded && elapsed > 0 ? (
        <span className="tabular-nums">{formatElapsed(elapsed)}</span>
      ) : undefined}
      formatTokens={formatTokens}
      Markdown={Markdown}
    />
  )
}

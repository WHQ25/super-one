import { Bot } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Kbd } from '@superone/ui/components/ui/kbd'
import {
  AGENT_ENVIRONMENT_MENTION_NAV_PREFIX,
  agentEnvironmentNavigateValue,
  type ParsedAgentEnvironmentMentionQuery,
} from '@superone/shared/agent-environment-mention'

/** `@agent <env> <name>` as the popup's chrome needs it. */
export interface AgentEnvironmentChromeState {
  parsed: ParsedAgentEnvironmentMentionQuery
  loading: boolean
  failed: boolean
  environmentCount: number
}

export function AgentEnvironmentMentionHeader({ state, onNavigate }: { state: AgentEnvironmentChromeState; onNavigate: (prefix: string) => void }) {
  const { t } = useTranslation()
  const { parsed } = state
  const filter = parsed.phase === 'agent' ? parsed.nameQuery : parsed.environmentQuery
  return (
    <div className="flex min-w-0 items-center gap-1.5 border-b border-border/50 px-2 py-1.5 text-xs">
      <Bot className="size-3.5 shrink-0 text-foreground" />
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1 gap-y-0.5 text-muted-foreground">
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onNavigate(AGENT_ENVIRONMENT_MENTION_NAV_PREFIX)}
          className="shrink-0 font-medium text-foreground hover:underline"
        >
          {t('chat.mentionPopup.capabilityAgentEnvironment')}
        </button>
        {parsed.phase === 'agent' ? (
          <>
            <span className="shrink-0 text-muted-foreground/50">/</span>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onNavigate(agentEnvironmentNavigateValue(parsed.environment))}
              className="min-w-0 max-w-40 truncate font-medium text-foreground/90 hover:underline"
              title={parsed.environment.label}
            >
              {parsed.environment.label}
            </button>
          </>
        ) : null}
        {filter ? (
          <>
            <span className="shrink-0 text-muted-foreground/50">/</span>
            <span className="min-w-0 max-w-48 truncate text-muted-foreground" title={filter}>“{filter}”</span>
          </>
        ) : null}
      </div>
    </div>
  )
}

export function AgentEnvironmentMentionEmpty({ state }: { state: AgentEnvironmentChromeState }) {
  const { t } = useTranslation()
  if (state.loading) return null
  const message = state.failed
    ? t('chat.mentionPopup.agentEnvironmentsFailed')
    : state.parsed.phase === 'agent'
      ? t('chat.mentionPopup.noAgentsOnEnvironment')
      : state.environmentCount === 0
        ? t('chat.mentionPopup.noAgentEnvironmentTargets')
        : t('chat.mentionPopup.noEnvironments')
  return (
    <div className="px-2 py-3 text-xs text-muted-foreground">
      <div className="font-medium text-foreground/80">{message}</div>
    </div>
  )
}

export function AgentEnvironmentMentionFooter({ state }: { state: AgentEnvironmentChromeState }) {
  const { t } = useTranslation()
  const choosingMachine = state.parsed.phase === 'environment'
  return (
    <>
      <Kbd>↵</Kbd> {t(choosingMachine ? 'chat.mentionPopup.hintOpenEnvironment' : 'chat.mentionPopup.hintSelectAgent')}
      <span className="mx-1.5">&middot;</span>
      <Kbd>↑↓</Kbd> {t('chat.mentionPopup.hintNavigate')}
      <span className="mx-1.5">&middot;</span>
      <Kbd>esc</Kbd> {t('chat.mentionPopup.hintClose')}
    </>
  )
}

import { MessageSquare, Server } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Kbd } from '@superone/ui/components/ui/kbd'
import { ENVIRONMENT_MENTION_NAV_PREFIX, type parseEnvironmentMentionQuery } from '@superone/shared/environment-mention'

type ParsedEnvironmentMentionQuery = NonNullable<ReturnType<typeof parseEnvironmentMentionQuery>>
import type { ParsedBotMentionQuery } from '@/components/bots/bot-mentions'
import { BotMentionEmpty, BotMentionFooter, BotMentionHeader } from '@/components/bots/BotMentionRows'
import { GitMentionEmpty, GitMentionFooter, GitMentionHeader } from './GitMentionRows'
import type { ParsedGitMentionQuery, GitMentionRefsUnavailable } from './git-mention-query'
import { SESSION_MENTION_NAV_PREFIX, type ParsedSessionMentionQuery } from './session-mention-query'
import {
  AgentEnvironmentMentionEmpty,
  AgentEnvironmentMentionFooter,
  AgentEnvironmentMentionHeader,
  type AgentEnvironmentChromeState,
} from './AgentEnvironmentMentionChrome'

export function MentionPopupHeader({
  parsedBotQuery,
  gitParsed,
  isEnvironmentMode,
  parsedEnvironmentQuery,
  agentEnvironment,
  isSessionMode,
  sessionScopeLabel,
  sessionTitleQ,
  showBreadcrumbs,
  projectName,
  breadcrumbs,
  onNavigate,
}: {
  parsedBotQuery: ParsedBotMentionQuery | null
  gitParsed: ParsedGitMentionQuery | null
  isEnvironmentMode: boolean
  parsedEnvironmentQuery: ParsedEnvironmentMentionQuery | null
  agentEnvironment: AgentEnvironmentChromeState | null
  isSessionMode: boolean
  sessionScopeLabel: string
  sessionTitleQ: string
  showBreadcrumbs: boolean
  projectName: string
  breadcrumbs: string[]
  onNavigate: (prefix: string) => void
}) {
  const { t } = useTranslation()
  if (parsedBotQuery) {
    return <BotMentionHeader parsed={parsedBotQuery} onNavigate={onNavigate} />
  }
  if (gitParsed) {
    return <GitMentionHeader parsed={gitParsed} onNavigate={onNavigate} />
  }
  if (agentEnvironment) return <AgentEnvironmentMentionHeader state={agentEnvironment} onNavigate={onNavigate} />
  if (isEnvironmentMode) {
    return (
      <div className="flex min-w-0 items-center gap-1.5 border-b border-border/50 px-2 py-1.5 text-xs">
        <Server className="size-3.5 shrink-0 text-foreground" />
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1 gap-y-0.5 text-muted-foreground">
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onNavigate(ENVIRONMENT_MENTION_NAV_PREFIX)}
            className="shrink-0 font-medium text-foreground hover:underline"
          >
            {t('chat.mentionPopup.capabilityEnvironment')}
          </button>
          {parsedEnvironmentQuery?.nameQuery ? (
            <>
              <span className="shrink-0 text-muted-foreground/50">/</span>
              <span className="min-w-0 max-w-48 truncate text-muted-foreground" title={parsedEnvironmentQuery.nameQuery}>
                “{parsedEnvironmentQuery.nameQuery}”
              </span>
            </>
          ) : null}
        </div>
      </div>
    )
  }
  if (isSessionMode) {
    return (
      <div className="flex min-w-0 items-center gap-1.5 border-b border-border/50 px-2 py-1.5 text-xs">
        <MessageSquare className="size-3.5 shrink-0 text-foreground" />
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1 gap-y-0.5 text-muted-foreground">
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onNavigate(SESSION_MENTION_NAV_PREFIX)}
            className="shrink-0 font-medium text-foreground hover:underline"
          >
            {t('chat.mentionPopup.capabilitySession')}
          </button>
          {sessionScopeLabel ? (
            <>
              <span className="shrink-0 text-muted-foreground/50">/</span>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onNavigate(SESSION_MENTION_NAV_PREFIX)}
                className="min-w-0 max-w-40 truncate font-medium text-foreground/90 hover:underline"
                title={sessionScopeLabel}
              >
                {sessionScopeLabel}
              </button>
            </>
          ) : null}
          {sessionTitleQ ? (
            <>
              <span className="shrink-0 text-muted-foreground/50">/</span>
              <span className="min-w-0 max-w-48 truncate text-muted-foreground" title={sessionTitleQ}>
                “{sessionTitleQ}”
              </span>
            </>
          ) : null}
        </div>
      </div>
    )
  }
  if (showBreadcrumbs) {
    return (
      <div className="flex items-center gap-0.5 px-2 py-1 text-xs text-muted-foreground">
        <button
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onNavigate('')}
          className="hover:text-foreground"
        >
          {projectName}
        </button>
        {breadcrumbs.map((seg, i) => (
          <span key={i} className="flex items-center gap-0.5">
            <span>/</span>
            <button
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onNavigate(breadcrumbs.slice(0, i + 1).join('/') + '/')}
              className="hover:text-foreground"
            >
              {seg}
            </button>
          </span>
        ))}
      </div>
    )
  }
  return null
}

export function MentionPopupEmptyState({
  parsedBotQuery,
  gitParsed,
  gitLoading,
  gitUnavailable,
  isEnvironmentMode,
  environmentLoading,
  environmentCount,
  agentEnvironment,
  isSessionMode,
  sessionLoading,
  sessionPhase,
}: {
  parsedBotQuery: ParsedBotMentionQuery | null
  gitParsed: ParsedGitMentionQuery | null
  gitLoading: boolean
  gitUnavailable: GitMentionRefsUnavailable | null
  isEnvironmentMode: boolean
  environmentLoading: boolean
  environmentCount: number
  agentEnvironment: AgentEnvironmentChromeState | null
  isSessionMode: boolean
  sessionLoading: boolean
  sessionPhase?: ParsedSessionMentionQuery['phase']
}) {
  const { t } = useTranslation()
  if (parsedBotQuery) return <BotMentionEmpty portal={parsedBotQuery.portal} />
  if (gitParsed) {
    return (
      <GitMentionEmpty
        parsed={gitParsed}
        itemCount={0}
        loading={gitLoading}
        unavailable={gitUnavailable}
      />
    )
  }
  if (agentEnvironment) return <AgentEnvironmentMentionEmpty state={agentEnvironment} />
  if (isEnvironmentMode && !environmentLoading) {
    return (
      <div className="px-2 py-3 text-xs text-muted-foreground">
        <div className="font-medium text-foreground/80">
          {environmentCount === 0
            ? t('chat.mentionPopup.noEnvironmentTargets')
            : t('chat.mentionPopup.noEnvironments')}
        </div>
      </div>
    )
  }
  if (isSessionMode && !sessionLoading) {
    return (
      <div className="px-2 py-3 text-xs text-muted-foreground">
        <div className="font-medium text-foreground/80">
          {sessionPhase === 'recent'
            ? t('chat.mentionPopup.noRecentSessions')
            : t('chat.mentionPopup.noSessions')}
        </div>
      </div>
    )
  }
  return null
}

export function MentionPopupLoadingRows({
  isEnvironmentMode,
  environmentLoading,
  agentEnvironmentLoading,
  isSessionMode,
  sessionLoading,
  isGitMode,
  gitLoading,
  itemCount,
}: {
  isEnvironmentMode: boolean
  environmentLoading: boolean
  agentEnvironmentLoading: boolean
  isSessionMode: boolean
  sessionLoading: boolean
  isGitMode: boolean
  gitLoading: boolean
  itemCount: number
}) {
  const { t } = useTranslation()
  return (
    <>
      {(isEnvironmentMode && environmentLoading) || agentEnvironmentLoading ? (
        <div className="px-2 py-1.5 text-2xs text-muted-foreground">
          {t('chat.mentionPopup.loadingEnvironments')}
        </div>
      ) : null}
      {isSessionMode && sessionLoading ? (
        <div className="px-2 py-1.5 text-2xs text-muted-foreground">
          {t('chat.mentionPopup.loadingSessions')}
        </div>
      ) : null}
      {isGitMode && gitLoading && itemCount === 0 ? (
        <div className="px-2 py-1.5 text-2xs text-muted-foreground">
          {t('chat.mentionPopup.loadingGitRefs')}
        </div>
      ) : null}
    </>
  )
}

export function MentionPopupFooter({
  parsedBotQuery,
  gitParsed,
  isEnvironmentMode,
  parsedEnvironmentQuery,
  agentEnvironment,
  isSessionMode,
  parsedSessionQuery,
}: {
  parsedBotQuery: ParsedBotMentionQuery | null
  gitParsed: ParsedGitMentionQuery | null
  isEnvironmentMode: boolean
  parsedEnvironmentQuery: ParsedEnvironmentMentionQuery | null
  agentEnvironment: AgentEnvironmentChromeState | null
  isSessionMode: boolean
  parsedSessionQuery: ParsedSessionMentionQuery | null
}) {
  const { t } = useTranslation()
  return (
    <div className="border-t border-border px-2 py-1 text-xs text-muted-foreground shrink-0">
      {parsedBotQuery ? (
        <BotMentionFooter parsed={parsedBotQuery} />
      ) : gitParsed ? (
        <GitMentionFooter parsed={gitParsed} />
      ) : agentEnvironment ? (
        <AgentEnvironmentMentionFooter state={agentEnvironment} />
      ) : isEnvironmentMode && !parsedEnvironmentQuery?.nameQuery ? (
        <>
          <Kbd>↵</Kbd> {t('chat.mentionPopup.hintSelectEnvironment')}
          <span className="mx-1.5">&middot;</span>
          {t('chat.mentionPopup.hintTypeEnvironment')}
          <span className="mx-1.5">&middot;</span>
          <Kbd>esc</Kbd> {t('chat.mentionPopup.hintClose')}
        </>
      ) : isEnvironmentMode ? (
        <>
          <Kbd>↵</Kbd> {t('chat.mentionPopup.hintSelectEnvironment')}
          <span className="mx-1.5">&middot;</span>
          <Kbd>↑↓</Kbd> {t('chat.mentionPopup.hintNavigate')}
          <span className="mx-1.5">&middot;</span>
          <Kbd>esc</Kbd> {t('chat.mentionPopup.hintClose')}
        </>
      ) : isSessionMode && parsedSessionQuery?.projectToken ? (
        <>
          <Kbd>tab</Kbd> {t('chat.mentionPopup.hintCompleteProject')}
          <span className="mx-1.5">&middot;</span>
          <Kbd>↵</Kbd> {t('chat.mentionPopup.hintSelectSession')}
          <span className="mx-1.5">&middot;</span>
          <Kbd>esc</Kbd> {t('chat.mentionPopup.hintClose')}
        </>
      ) : isSessionMode && parsedSessionQuery?.phase === 'recent' ? (
        <>
          <Kbd>↵</Kbd> {t('chat.mentionPopup.hintSelectSession')}
          <span className="mx-1.5">&middot;</span>
          {t('chat.mentionPopup.hintTypeTitle')}
          <span className="mx-1.5">&middot;</span>
          <Kbd>esc</Kbd> {t('chat.mentionPopup.hintClose')}
        </>
      ) : isSessionMode ? (
        <>
          <Kbd>↵</Kbd> {t('chat.mentionPopup.hintSelectSession')}
          <span className="mx-1.5">&middot;</span>
          <Kbd>↑↓</Kbd> {t('chat.mentionPopup.hintNavigate')}
          <span className="mx-1.5">&middot;</span>
          <Kbd>esc</Kbd> {t('chat.mentionPopup.hintClose')}
        </>
      ) : (
        <>
          <Kbd>tab</Kbd> autocomplete
          <span className="mx-1.5">&middot;</span>
          <Kbd>↵</Kbd> select
          <span className="mx-1.5">&middot;</span>
          <Kbd>↑↓</Kbd> {t('chat.mentionPopup.hintNavigate')}
          <span className="mx-1.5">&middot;</span>
          <Kbd>esc</Kbd> {t('chat.mentionPopup.hintClose')}
        </>
      )}
    </div>
  )
}

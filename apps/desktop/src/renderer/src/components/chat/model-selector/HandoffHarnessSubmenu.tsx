import { createContext, createElement, useCallback, useMemo, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import { Forward } from 'lucide-react'
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from '@superone/ui/components/ui/dropdown-menu'
import { resolveSessionIcon } from '@superone/ui/components/harness/resolve-session-icon'
import { acpAgentDisplayName, isAcpProtocolHarness, isAntigravityAcpAgent, isGrokAcpAgent } from '@superone/shared/acp-brand'
import type { AcpAgentDescriptor } from '@superone/shared/agent-types'
import {
  orderSuggestionHarnesses,
  suggestionHarnessKey,
  type SuggestionHarnessOption,
} from '@superone/shared/suggestion-harness-order'
import { useAppStore } from '@/stores/app'
import { useActiveSession, useChatStore, useSessionScope } from '@/stores/chat'
import { acpHarnessForAgent } from '@/stores/chat-store/harness/acp-slots'
import { resolveProvider } from '@/stores/chat-store/helpers/provider-routing'
import { useProjectHarnessCatalog } from '@/hooks/use-project-harness-catalog'
import { findActiveBot, isBotDmSession } from '@/components/bots/use-active-bot'
import { useBots } from '@/components/sidebar/use-bots'
import { useBootstrapHarnesses } from '@/components/chat/chat-suggestions/use-bootstrap-harnesses'
import { catalogIdForSessionProvider, isPickerHarnessEnabled } from '@/lib/harness-visibility'
import { continueInNewSession } from '@/lib/session-continuation'

const EMPTY_ACP_AGENTS: AcpAgentDescriptor[] = []

export const ModelSelectorFooterContext = createContext<ReactNode>(null)

function optionLabel(option: SuggestionHarnessOption): string {
  if (isAcpProtocolHarness(option.provider)) {
    return option.label || acpAgentDisplayName(option.acpAgentId)
  }
  return option.label
}

function HarnessBrandIcon({ option }: { option: Pick<SuggestionHarnessOption, 'provider' | 'acpAgentId'> }) {
  const Icon = resolveSessionIcon(option.provider, isAcpProtocolHarness(option.provider) ? option.acpAgentId : null)
  if (!Icon) return null
  return (
    <span aria-hidden className="flex size-4 shrink-0 items-center justify-center">
      {createElement(Icon, { status: 'default', size: 16, renderLevel: 'compact' })}
    </span>
  )
}

export function HandoffHarnessSubmenuView({
  options,
  activeKey,
  disabledReason,
  onSelect,
}: {
  options: SuggestionHarnessOption[]
  activeKey: string
  disabledReason?: string
  onSelect: (option: SuggestionHarnessOption) => void
}) {
  const { t } = useTranslation()
  if (options.length === 0) return null
  const label = t('chatModelSelector.handOffTo')
  const description = t('chatModelSelector.handOffToDescription')
  return (
    <>
      <DropdownMenuSeparator />
      {disabledReason ? (
        <DropdownMenuItem
          disabled
          title={disabledReason}
          aria-label={`${label}. ${disabledReason}`}
          className="items-center gap-2 px-2 py-1.5 text-sm"
        >
          <Forward className="size-4 shrink-0" aria-hidden />
          <div className="min-w-0 flex-1">
            <div className="truncate leading-tight">{label}</div>
            <div className="truncate text-xs font-normal leading-tight text-muted-foreground">{description}</div>
          </div>
        </DropdownMenuItem>
      ) : (
        <DropdownMenuSub>
          <DropdownMenuSubTrigger className="items-center gap-2 px-2 py-1.5 text-sm">
            <Forward className="size-4 shrink-0" aria-hidden />
            <div className="min-w-0 flex-1">
              <div className="truncate leading-tight">{label}</div>
              <div className="truncate text-xs font-normal leading-tight text-muted-foreground">{description}</div>
            </div>
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="min-w-48">
            {options.map((option, index) => {
              const prev = index > 0 ? options[index - 1] : null
              const showSeparator = Boolean(prev && isAcpProtocolHarness(prev.provider) !== isAcpProtocolHarness(option.provider))
              const isCurrent = option.key === activeKey
              return (
                <div key={option.key}>
                  {showSeparator && <DropdownMenuSeparator />}
                  <DropdownMenuItem
                    onSelect={() => onSelect(option)}
                    className="gap-2 px-2 py-1.5 text-sm"
                  >
                    <HarnessBrandIcon option={option} />
                    <span className="min-w-0 flex-1 truncate">{optionLabel(option)}</span>
                    {isCurrent && (
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {t('chatModelSelector.handOffToCurrent')}
                      </span>
                    )}
                  </DropdownMenuItem>
                </div>
              )
            })}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      )}
    </>
  )
}

export function HandoffHarnessSubmenu() {
  const { t } = useTranslation()
  const scope = useSessionScope()
  const projectPath = useChatStore((s) => scope?.projectPath ?? s.activeProject)
  const initializeHarness = useChatStore((s) => s.initializeHarness)
  const grokAgents = useChatStore((s) => s.harnessResources['acp-grok']?.agents ?? EMPTY_ACP_AGENTS)
  const antiAgents = useChatStore((s) => s.harnessResources['acp-antigravity']?.agents ?? EMPTY_ACP_AGENTS)
  const experimentalAgentsEnabled = useAppStore((s) => s.experimentalAgentsEnabled)
  const enabledExperimentalAgents = useAppStore((s) => s.enabledExperimentalAgents)
  const localHarnessCatalog = useBootstrapHarnesses(initializeHarness)
  const harnessCatalog = useProjectHarnessCatalog(localHarnessCatalog)
  const session = useActiveSession(useShallow((s) => ({
    sessionId: scope?.sessionId ?? s._activeSessionId,
    hasMessages: s.messages.length > 0,
    hostSessionOwned: s.hostSessionOwned,
    status: s.status,
    hasPendingInteraction: s.hasPendingInteraction,
    continuedIn: s._continuedIn ?? null,
    sessionProvider: s.sessionProvider,
    preferredProvider: s.preferredProvider,
    acpAgentId: s.acpAgentId,
  })))
  const botsEnabled = useAppStore((s) => Boolean(s.experimentalBotsEnabled))
  const bots = useBots(botsEnabled && Boolean(projectPath || session.sessionId))
  const isBotDm = isBotDmSession(findActiveBot(bots, projectPath, session.sessionId), session.sessionId, scope)

  const isAllowed = useCallback(
    (provider: SuggestionHarnessOption['provider'], agentId?: string | null) =>
      isPickerHarnessEnabled(harnessCatalog, provider, agentId, {
        enabledExperimentalAgents,
        legacyExperimentalAgentsEnabled: experimentalAgentsEnabled,
      }),
    [enabledExperimentalAgents, experimentalAgentsEnabled, harnessCatalog],
  )

  const visibleAcpAgents = useMemo(() => (
    [...grokAgents, ...antiAgents]
      .map((agent) => {
        if (agent.installed) return agent
        const catalogId = catalogIdForSessionProvider(acpHarnessForAgent(agent.id), agent.id)
        const row = catalogId ? harnessCatalog?.find((r) => r.id === catalogId) : undefined
        return row?.enabled && (row.state === 'ready' || row.state === 'needs_auth' || row.state === 'installing')
          ? { ...agent, installed: true }
          : agent
      })
      .filter((agent) => (
        (isGrokAcpAgent(agent.id) || isAntigravityAcpAgent(agent.id))
        && isAllowed(acpHarnessForAgent(agent.id), agent.id)
      ))
  ), [antiAgents, grokAgents, harnessCatalog, isAllowed])

  const options = useMemo(
    () => orderSuggestionHarnesses({
      ranks: [],
      acpAgents: visibleAcpAgents.map((a) => ({ id: a.id, name: a.name })),
      includeClaude: isAllowed('claude'),
      includeCodex: isAllowed('codex'),
      includeOpenCode: isAllowed('opencode'),
      includeCursor: isAllowed('cursor'),
      includeDeepseek: isAllowed('dsh'),
      harnessOrder: [],
      defaultHarness: null,
      secondaryHarness: null,
    }),
    [isAllowed, visibleAcpAgents],
  )

  if (isBotDm || !projectPath || !session.sessionId || (!session.hasMessages && !session.hostSessionOwned)) {
    return null
  }

  const activeKey = suggestionHarnessKey(
    resolveProvider({ sessionProvider: session.sessionProvider, preferredProvider: session.preferredProvider }),
    session.acpAgentId,
  )
  const disabledReason = session.continuedIn
    ? t('chatModelSelector.handOffToContinued')
    : session.status !== 'idle' || session.hasPendingInteraction
      ? t('chatModelSelector.handOffToBusy')
      : undefined

  return (
    <HandoffHarnessSubmenuView
      options={options}
      activeKey={activeKey}
      disabledReason={disabledReason}
      onSelect={(option) => {
        continueInNewSession(projectPath, session.sessionId!, {
          provider: option.provider,
          acpAgentId: isAcpProtocolHarness(option.provider) ? option.acpAgentId : null,
        })
      }}
    />
  )
}

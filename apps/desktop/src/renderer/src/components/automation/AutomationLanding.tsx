import { useCallback, useMemo, useState, type MouseEvent } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Check, ChevronDown, Folder, FolderOpen } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { AcpAgentDescriptor } from '@superone/shared/agent-types'
import { acpAgentDisplayName, isAcpProtocolHarness, isAntigravityAcpAgent, isGrokAcpAgent } from '@superone/shared/acp-brand'
import { displayHostPath, parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import {
  orderSuggestionHarnesses,
  resolveMenuTabOption,
  suggestionHarnessKey,
  type SuggestionHarnessOption,
} from '@superone/shared/suggestion-harness-order'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@superone/ui/components/ui/dropdown-menu'
import { ScrollArea } from '@superone/ui/components/ui/scroll-area'
import { Tabs, TabsList, TabsTrigger } from '@superone/ui/components/ui/tabs'
import { cn } from '@superone/ui/lib/utils'
import { apiKeyDefault } from '@/harness-ui/api-key-defaults'
import { resolveHarnessControls } from '@/harness-ui/controls'
import { ActiveProviderHint } from '@/components/chat/chat-suggestions/active-provider-hint'
import { supportsAutomationHarness } from '@/harness-ui/strategies'
import { useProjectHarnessCatalog } from '@/hooks/use-project-harness-catalog'
import { selectAutomationHarness } from '@/lib/automation-composer-actions'
import { catalogIdForSessionProvider, isPickerHarnessEnabled } from '@/lib/harness-visibility'
import { useAppStore } from '@/stores/app'
import { useAutomationComposerStore } from '@/stores/automation-composer'
import { useChatStore, type ChatProvider } from '@/stores/chat'
import { acpHarnessForAgent } from '@/stores/chat-store/harness/acp-slots'
import { useMultiHostSidebarStore } from '@/stores/multi-host-sidebar'
import { useBootstrapHarnesses } from '@/components/chat/chat-suggestions/use-bootstrap-harnesses'

const EMPTY_ACP_AGENTS: AcpAgentDescriptor[] = []
const TAB_TRIGGER_CLASS =
  'relative z-10 inline-flex flex-none items-center justify-center gap-1 whitespace-nowrap rounded px-3 py-1.5 text-xs font-medium max-w-[9.5rem] transition-colors'

function optionLabel(option: SuggestionHarnessOption): string {
  if (isAcpProtocolHarness(option.provider)) {
    return option.label || acpAgentDisplayName(option.acpAgentId)
  }
  return option.label
}

interface ProjectOption {
  pathKey: string
  name: string
  disabled: boolean
}

export function AutomationLanding() {
  const { t } = useTranslation()
  const draft = useAutomationComposerStore((state) => state.active)
  const setProjectPath = useAutomationComposerStore((state) => state.setProjectPath)
  const initializeHarness = useChatStore((s) => s.initializeHarness)
  const grokAgents = useChatStore((s) => s.harnessResources['acp-grok']?.agents ?? EMPTY_ACP_AGENTS)
  const antiAgents = useChatStore((s) => s.harnessResources['acp-antigravity']?.agents ?? EMPTY_ACP_AGENTS)
  const experimentalAgentsEnabled = useAppStore((s) => s.experimentalAgentsEnabled)
  const enabledExperimentalAgents = useAppStore((s) => s.enabledExperimentalAgents)
  const recentFolders = useAppStore((s) => s.recentFolders)
  const environments = useMultiHostSidebarStore((s) => s.environments)
  const localHarnessCatalog = useBootstrapHarnesses(initializeHarness)
  const [agentMenuOpen, setAgentMenuOpen] = useState(false)

  const targetHost = draft ? parseRemoteProjectKey(draft.projectPath)?.connectionId : undefined
  const harnessCatalog = useProjectHarnessCatalog(localHarnessCatalog, targetHost ?? 'local')

  const isAllowed = useCallback((provider: ChatProvider, agentId?: string | null) => (
    supportsAutomationHarness(provider)
    && isPickerHarnessEnabled(harnessCatalog, provider, agentId, {
      enabledExperimentalAgents,
      legacyExperimentalAgentsEnabled: experimentalAgentsEnabled,
    })
  ), [harnessCatalog, enabledExperimentalAgents, experimentalAgentsEnabled])

  const visibleAcpAgents = useMemo(() => {
    const all = [...grokAgents, ...antiAgents].map((agent) => {
      if (agent.installed) return agent
      const catalogId = catalogIdForSessionProvider(acpHarnessForAgent(agent.id), agent.id)
      const row = catalogId ? harnessCatalog?.find((r) => r.id === catalogId) : undefined
      return row?.enabled && (row.state === 'ready' || row.state === 'needs_auth' || row.state === 'installing')
        ? { ...agent, installed: true }
        : agent
    })
    return all.filter((agent) => (
      (isGrokAcpAgent(agent.id) || isAntigravityAcpAgent(agent.id))
      && isAllowed(acpHarnessForAgent(agent.id), agent.id)
    ))
  }, [grokAgents, antiAgents, harnessCatalog, isAllowed])

  const orderedHarnesses = useMemo(
    () => orderSuggestionHarnesses({
      ranks: [],
      acpAgents: visibleAcpAgents.map((a) => ({ id: a.id, name: a.name })),
      includeClaude: isAllowed('claude'),
      includeCodex: isAllowed('codex'),
      includeOpenCode: isAllowed('opencode'),
      includeCursor: false,
      includeDeepseek: false,
      harnessOrder: [],
      defaultHarness: null,
      secondaryHarness: null,
    }),
    [visibleAcpAgents, isAllowed],
  )

  const draftProjectPath = draft?.projectPath
  const projectOptions = useMemo<ProjectOption[]>(() => {
    const activeConnectionId = draftProjectPath !== undefined ? parseRemoteProjectKey(draftProjectPath)?.connectionId ?? 'local' : 'local'
    const bucket = environments.find((entry) => entry.connectionId === activeConnectionId)
    if (bucket && bucket.checkouts.length > 0) {
      return bucket.checkouts.map((checkout): ProjectOption => ({
        pathKey: checkout.pathKey,
        name: checkout.name,
        disabled: bucket.connection !== 'connected' || checkout.missing === true,
      }))
    }
    return recentFolders
      .filter((folder) => (parseRemoteProjectKey(folder.path)?.connectionId ?? 'local') === activeConnectionId)
      .map((folder): ProjectOption => ({
        pathKey: folder.path,
        name: folder.name,
        disabled: folder.missing === true,
      }))
  }, [draftProjectPath, environments, recentFolders])

  if (!draft) return null

  const { harnessId, acpAgentId } = draft.agent
  const activeKey = suggestionHarnessKey(harnessId, acpAgentId)
  const fixedHarness = orderedHarnesses[0] ?? null
  const menuHarnesses = orderedHarnesses.slice(1)
  const fixedActive = fixedHarness != null && activeKey === fixedHarness.key
  const menuTabOption = resolveMenuTabOption({
    menuHarnesses,
    activeKey,
    rememberedMenu: null,
    secondaryPinned: false,
  })
  const menuTabActive = orderedHarnesses.length > 0 && !fixedActive
  const PickerIcon = resolveHarnessControls(harnessId, { acpAgentId })?.controls.PickerIcon

  const activateOption = (option: SuggestionHarnessOption) => {
    setAgentMenuOpen(false)
    selectAutomationHarness(option.provider, isAcpProtocolHarness(option.provider) ? option.acpAgentId : null)
  }

  const onMenuTabActivate = (event: MouseEvent) => {
    if (menuTabActive) return
    event.preventDefault()
    event.stopPropagation()
    if (menuTabOption) activateOption(menuTabOption)
  }

  const selectedProject = projectOptions.find((entry) => entry.pathKey === draft.projectPath)
  const projectLabel = selectedProject?.name
    ?? displayHostPath(draft.projectPath).split(/[\\/]/).filter(Boolean).pop()
    ?? draft.projectPath

  return (
    <div
      className="-mb-3 flex min-h-0 flex-1 flex-col items-center justify-center gap-4 px-4"
      style={{ animation: 'fade-in 300ms ease-out' }}
    >
      <div className="flex flex-col items-center gap-3">
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={harnessId}
            initial={{ opacity: 0, y: 12, scale: 0.85 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -12, scale: 0.85 }}
            transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
          >
            {PickerIcon ? <PickerIcon size={72} acpAgentId={acpAgentId ?? undefined} /> : null}
          </motion.div>
        </AnimatePresence>

        {apiKeyDefault(harnessId) && <ActiveProviderHint provider={harnessId} apiProviderId={draft.agent.apiProviderId} />}

        {fixedHarness && orderedHarnesses.length > 1 && (
          <Tabs
            value={fixedActive ? 'fixed' : 'menu'}
            onValueChange={(value) => {
              if (value === 'fixed' && fixedHarness) {
                activateOption(fixedHarness)
                return
              }
              if (value === 'menu' && menuTabOption && menuHarnesses.length === 1) {
                activateOption(menuTabOption)
              }
            }}
          >
            <TabsList>
              <TabsTrigger
                value="fixed"
                className={cn(TAB_TRIGGER_CLASS, 'text-muted-foreground hover:text-foreground data-[state=active]:text-foreground')}
              >
                <span className="truncate">{optionLabel(fixedHarness)}</span>
              </TabsTrigger>
              {menuHarnesses.length === 1 && menuTabOption ? (
                <TabsTrigger
                  value="menu"
                  className={cn(TAB_TRIGGER_CLASS, 'text-muted-foreground hover:text-foreground data-[state=active]:text-foreground')}
                >
                  <span className="truncate">{optionLabel(menuTabOption)}</span>
                </TabsTrigger>
              ) : menuHarnesses.length > 1 ? (
                <div
                  data-slot="tabs-trigger"
                  data-state={menuTabActive ? 'active' : 'inactive'}
                  className={cn(TAB_TRIGGER_CLASS, 'p-0', menuTabActive ? 'text-foreground' : 'text-muted-foreground')}
                >
                  <DropdownMenu
                    open={agentMenuOpen}
                    onOpenChange={(open) => {
                      if (open && !menuTabActive) return
                      setAgentMenuOpen(open)
                    }}
                  >
                    <DropdownMenuTrigger asChild>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={menuTabActive}
                        className={cn(
                          'inline-flex min-w-0 max-w-[9.5rem] items-center justify-center gap-1 whitespace-nowrap rounded px-3 py-1.5 text-xs font-medium transition-colors hover:text-foreground',
                          menuTabActive ? 'text-foreground' : 'text-muted-foreground',
                        )}
                        onPointerDown={onMenuTabActivate}
                        onClick={onMenuTabActivate}
                      >
                        <span className="min-w-0 truncate">{menuTabOption ? optionLabel(menuTabOption) : 'Codex'}</span>
                        <ChevronDown className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform duration-200', agentMenuOpen && menuTabActive && 'rotate-180')} />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="center" className="min-w-48">
                      {menuHarnesses.map((option, index) => {
                        const prev = index > 0 ? menuHarnesses[index - 1] : null
                        const showSeparator = !!prev && isAcpProtocolHarness(prev.provider) !== isAcpProtocolHarness(option.provider)
                        const selected = activeKey === option.key
                        return (
                          <div key={option.key}>
                            {showSeparator && <DropdownMenuSeparator />}
                            <DropdownMenuItem
                              onClick={() => activateOption(option)}
                              className="gap-2 focus-visible:shadow-none"
                            >
                              <span className="min-w-0 flex-1 truncate">{optionLabel(option)}</span>
                              {selected && <Check className="size-4 shrink-0 text-primary" />}
                            </DropdownMenuItem>
                          </div>
                        )
                      })}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              ) : null}
            </TabsList>
          </Tabs>
        )}
      </div>

      {draft.editAutomation || projectOptions.length === 0 ? (
        <span className="flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm text-muted-foreground opacity-80">
          <FolderOpen className="size-4 shrink-0 text-muted-foreground" />
          <span className="truncate">{projectLabel}</span>
        </span>
      ) : (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm text-foreground transition-colors hover:bg-accent"
            >
              <FolderOpen className="size-4 shrink-0 text-muted-foreground" />
              <span className="truncate">{projectLabel}</span>
              <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="center" className="w-64 overflow-hidden">
            <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
              {t('chat.suggestions.selectProject')}
            </DropdownMenuLabel>
            <ScrollArea
              type="scroll"
              edgeFade
              className="max-h-48 min-h-0 [&_[data-slot=scroll-area-viewport]]:max-h-[inherit] [&_[data-slot=scroll-area-viewport]]:overscroll-contain [&_[data-slot=scroll-area-viewport]>div]:block!"
            >
              {projectOptions.map((option) => (
                <DropdownMenuItem
                  key={option.pathKey}
                  disabled={option.disabled}
                  onClick={() => setProjectPath(option.pathKey)}
                  className="flex items-center justify-between focus-visible:shadow-none"
                >
                  <div className="flex min-w-0 items-center gap-2 truncate">
                    <Folder className="size-4 shrink-0 text-muted-foreground" />
                    <span className={cn('truncate', option.disabled && 'text-muted-foreground line-through')}>
                      {option.name}
                    </span>
                  </div>
                  {option.pathKey === draft.projectPath && <Check className="size-4 shrink-0 text-primary" />}
                </DropdownMenuItem>
              ))}
            </ScrollArea>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  )
}

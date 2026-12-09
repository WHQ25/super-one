import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import { toast } from 'sonner'
import { useTranslation } from 'react-i18next'
import { isAcpProtocolHarness, isAntigravityAcpAgent } from '@superone/shared/acp-brand'
import type { HarnessId, PermissionMode, SandboxCapability, SandboxMode, SandboxProbeResult } from '@superone/shared/agent-types'
import { acpAgentDefaultsFor, acpAgentPreferencePatch } from '@superone/shared/harness/session-defaults'
import { HARNESS_LAUNCH_OPTIONS } from '@superone/shared/launch-options'
import { Popover, PopoverContent, PopoverTrigger } from '@superone/ui/components/ui/popover'
import { cn } from '@superone/ui/lib/utils'
import { useAppStore } from '@/stores/app'
import { modes as permissionModes } from '@/components/chat/PermissionModeSelector'
import { PermissionModeList } from '@/components/chat/PermissionModeList'
import { AcpPermissionModeList, acpPermissionModeOption } from '@/harness-ui/acp/AcpPermissionModeList'
import { noteAcpAutoFailClosed } from '@/lib/acp-auto-honesty'
import { PERMISSION_POPOVER_CLASS } from '@/components/chat/permissionPopoverStyles'
import { sandboxModes } from '@/components/chat/SandboxModeSelector'
import {
  CURSOR_PERMISSION_MODES,
  resolveCursorPermissionMode,
} from '@/harness-ui/cursor/cursor-permission-modes'
import {
  CursorPermissionModeList,
  cursorPermissionModeOption,
} from '@/harness-ui/cursor/CursorPermissionModeList'
import { SandboxStatusBlock } from '@/components/settings/preferences/SandboxStatusBlock'
import { SettingsRow, SettingsSection } from '@/components/settings/SettingsSection'
import { settingsSelectTriggerClassName } from '@/components/settings/select-trigger-class'
import { afterLocalSave, useAgentPreferenceSource } from './agent-preference-source'

/**
 * Permission mode (and sandbox, where the harness owns one) a new session on
 * `harnessId` starts in.
 *
 * One component for every harness rather than a copy per preferences page: the
 * rows differ only in which modes the harness declares, and that difference is
 * data (`HARNESS_LAUNCH_OPTIONS`), not markup. Codex is the one harness that
 * does not use this — it stores a preset, which its own page renders.
 */
export function SessionDefaultsSection({ harnessId, acpAgentId, autoEligibility, reload = 0 }: {
  harnessId: HarnessId
  acpAgentId?: string | null
  autoEligibility?: Parameters<typeof PermissionModeList>[0]['autoEligibility']
  /** Bumped by the page's retry to read the defaults again. */
  reload?: number
}) {
  const { t } = useTranslation()
  const source = useAgentPreferenceSource()
  const localSandboxCapability = useAppStore((s) => s.sandboxCapability)
  const localSandboxProbe = useAppStore((s) => s.sandboxProbe)
  const probeLocalSandbox = useAppStore((s) => s.probeSandbox)
  // A node's sandbox is its own platform's; this desktop's capability says nothing about it.
  const [nodeSandbox, setNodeSandbox] = useState<{ capability: SandboxCapability; probe: SandboxProbeResult } | null>(null)
  const sandboxCapability = source.connectionId ? nodeSandbox?.capability : localSandboxCapability
  const sandboxProbe = source.connectionId ? nodeSandbox?.probe ?? null : localSandboxProbe

  const [permissionMode, setPermissionMode] = useState<PermissionMode | ''>('')
  const [sandboxMode, setSandboxMode] = useState<SandboxMode | ''>('')
  const [loading, setLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const [saving, setSaving] = useState(false)
  const [permOpen, setPermOpen] = useState(false)
  const [sandboxOpen, setSandboxOpen] = useState(false)

  const isAcp = isAcpProtocolHarness(harnessId)
  const offeredModes = HARNESS_LAUNCH_OPTIONS[harnessId].permissionModes
  const offeredSandboxModes = HARNESS_LAUNCH_OPTIONS[harnessId].sandboxModes

  const [loadingFor, setLoadingFor] = useState({ harnessId, acpAgentId, source, reload })
  if (loadingFor.harnessId !== harnessId || loadingFor.acpAgentId !== acpAgentId || loadingFor.source !== source || loadingFor.reload !== reload) {
    setLoadingFor({ harnessId, acpAgentId, source, reload })
    setLoading(true)
    setLoadFailed(false)
  }

  useEffect(() => {
    let mounted = true
    source.load().then((agentPreference) => {
      if (!mounted) return
      if (isAcp) {
        const acpDefaults = acpAgentDefaultsFor(agentPreference, harnessId)
        setPermissionMode(acpDefaults.defaultPermissionMode)
        setSandboxMode('')
        return
      }
      const preference = agentPreference[harnessId] as {
        defaultPermissionMode?: PermissionMode | ''
        defaultSandboxMode?: SandboxMode | ''
      }
      setPermissionMode(preference?.defaultPermissionMode ?? '')
      setSandboxMode(preference?.defaultSandboxMode ?? '')
    }, () => { if (mounted) setLoadFailed(true) }).finally(() => { if (mounted) setLoading(false) })
    return () => { mounted = false }
  }, [harnessId, isAcp, acpAgentId, source, reload])

  const probeNodeSandbox = useCallback(() => {
    void source.probeSandbox().then(setNodeSandbox, () => setNodeSandbox(null))
  }, [source])
  useEffect(() => {
    if (source.connectionId) probeNodeSandbox()
  }, [source, probeNodeSandbox])

  async function save(
    patch: { defaultPermissionMode?: PermissionMode | ''; defaultSandboxMode?: SandboxMode | '' },
    successMessage: string,
  ) {
    if (saving) return
    setSaving(true)
    try {
      await source.save(isAcp
        ? acpAgentPreferencePatch(harnessId, { defaultPermissionMode: patch.defaultPermissionMode })
        : { [harnessId]: patch })
      if (patch.defaultPermissionMode !== undefined) setPermissionMode(patch.defaultPermissionMode)
      if (patch.defaultSandboxMode !== undefined) setSandboxMode(patch.defaultSandboxMode)
      void afterLocalSave(source)
      toast.success(successMessage)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setSaving(false)
    }
  }

  const disabled = loading || saving || loadFailed
  const sandboxSupportLevel = sandboxCapability?.supportLevel ?? 'always'
  const fallbackSandboxMode: SandboxMode = sandboxCapability?.defaultMode ?? 'on'
  const activePermMode = permissionMode || HARNESS_LAUNCH_OPTIONS[harnessId].defaultPermissionMode
  const activeSandboxMode = sandboxMode || fallbackSandboxMode
  const cursorOption = harnessId === 'cursor'
    ? cursorPermissionModeOption(resolveCursorPermissionMode(activePermMode))
    : null
  const acpOption = isAcp ? acpPermissionModeOption(activePermMode, acpAgentId) : null
  const currentPerm = acpOption
    ?? cursorOption
    ?? permissionModes.find((m) => m.id === activePermMode)
    ?? permissionModes[0]!
  const currentPermLabel = acpOption
    ? t(`chat.acpPermissionModes.${acpOption.labelKey}.label`)
    : cursorOption
      ? t(`chat.cursorPermissionModes.${cursorOption.labelKey}.label`)
      : t(`chat.permissionModes.${currentPerm.id}.label`)
  const currentSandbox = sandboxModes.find((m) => m.id === activeSandboxMode) ?? sandboxModes[1]!
  const sandboxOptionDisabled = (id: SandboxMode): boolean =>
    id !== 'off' && sandboxSupportLevel === 'unsupported'
  const sandboxTriggerDisabled = disabled || sandboxSupportLevel === 'unsupported'

  return (
    <>
      {offeredModes.length > 0 && (
      <SettingsRow
        label={t('settings.preferences.permissionMode.label')}
        description={t('settings.preferences.permissionMode.description')}
      >
        <Popover open={permOpen} onOpenChange={setPermOpen}>
          <PopoverTrigger asChild>
            <button
              disabled={disabled}
              className={cn(settingsSelectTriggerClassName, currentPerm.color, currentPerm.hoverBg)}
            >
              {currentPerm.icon}
              <span className="truncate">{currentPermLabel}</span>
              <ChevronDown className={cn('size-3.5 shrink-0 transition-transform duration-200', permOpen && 'rotate-180')} />
            </button>
          </PopoverTrigger>
          <PopoverContent align="end" side="bottom" className={cn(PERMISSION_POPOVER_CLASS, 'bg-card')}>
            {acpOption ? (
              <AcpPermissionModeList
                activeMode={acpOption.id}
                agentId={acpAgentId}
                onSelect={(mode) => {
                  setPermOpen(false)
                  if (mode === 'auto' && !isAntigravityAcpAgent(acpAgentId)) {
                    noteAcpAutoFailClosed(toast.info, t('chat.acpPermissionModes.autoFailClosedToast'))
                  }
                  void save({ defaultPermissionMode: mode }, t('settings.preferences.permissionMode.updated'))
                }}
              />
            ) : cursorOption ? (
              <CursorPermissionModeList
                activeMode={cursorOption.id}
                availableModes={CURSOR_PERMISSION_MODES}
                onSelect={(mode) => {
                  setPermOpen(false)
                  void save({ defaultPermissionMode: mode }, t('settings.preferences.permissionMode.updated'))
                }}
              />
            ) : (
              <PermissionModeList
                activeMode={activePermMode}
                availableModes={offeredModes}
                autoEligibility={autoEligibility}
                onSelect={(mode) => {
                  setPermOpen(false)
                  void save({ defaultPermissionMode: mode }, t('settings.preferences.permissionMode.updated'))
                }}
              />
            )}
          </PopoverContent>
        </Popover>
      </SettingsRow>
      )}

      {offeredSandboxModes.length > 0 && (
        <>
          <SettingsRow
            label={t('settings.preferences.sandbox.label')}
            description={t('settings.preferences.sandbox.description')}
          >
            <Popover open={sandboxOpen} onOpenChange={setSandboxOpen}>
              <PopoverTrigger asChild>
                <button
                  disabled={sandboxTriggerDisabled}
                  title={sandboxSupportLevel === 'unsupported' ? t('settings.preferences.sandbox.statusUnsupported') : undefined}
                  className={cn(settingsSelectTriggerClassName, currentSandbox.color, currentSandbox.hoverBg)}
                >
                  {currentSandbox.icon}
                  <span className="truncate">{t(`chat.sandboxModes.${currentSandbox.id}.label`)}</span>
                  <ChevronDown className={cn('size-3.5 shrink-0 transition-transform duration-200', sandboxOpen && 'rotate-180')} />
                </button>
              </PopoverTrigger>
              <PopoverContent align="end" side="bottom" className="w-56 border-border bg-card p-1">
                <div className="px-2 py-1.5 text-xs text-muted-foreground">{t('settings.preferences.sandbox.menuTitle')}</div>
                {sandboxModes
                  .filter((mode) => offeredSandboxModes.includes(mode.id))
                  .map((mode) => {
                    const isDisabled = sandboxOptionDisabled(mode.id)
                    return (
                      <button
                        key={mode.id}
                        disabled={isDisabled}
                        aria-disabled={isDisabled}
                        onClick={() => {
                          if (isDisabled) return
                          setSandboxOpen(false)
                          void save({ defaultSandboxMode: mode.id }, t('settings.preferences.sandbox.updated'))
                        }}
                        title={isDisabled ? t('settings.preferences.sandbox.statusUnsupported') : undefined}
                        className={`w-full rounded px-2 py-1.5 text-left text-xs transition-colors ${
                          mode.id === activeSandboxMode
                            ? 'bg-muted text-foreground'
                            : 'text-foreground hover:bg-muted/50'
                        } ${isDisabled ? 'cursor-not-allowed opacity-50 hover:bg-transparent' : ''}`}
                      >
                        <div className={`flex items-center gap-1.5 font-medium ${mode.color}`}>
                          {mode.icon}
                          {t(`chat.sandboxModes.${mode.id}.label`)}
                        </div>
                        <div className="mt-0.5 text-[10px] text-muted-foreground">{t(`chat.sandboxModes.${mode.id}.description`)}</div>
                      </button>
                    )
                  })}
              </PopoverContent>
            </Popover>
          </SettingsRow>
          {sandboxSupportLevel !== 'always' && (
            <SandboxStatusBlock
              supportLevel={sandboxSupportLevel}
              probe={sandboxProbe}
              capabilityReason={sandboxCapability?.unsupportedReason}
              onProbe={() => { if (source.connectionId) probeNodeSandbox(); else void probeLocalSandbox(true) }}
            />
          )}
        </>
      )}
    </>
  )
}

/**
 * Whole preferences page for a harness whose only app-level settings are these.
 * Claude and Codex have richer pages of their own and compose the section above
 * directly instead.
 */
export function HarnessPreferencesPage({ harnessId, acpAgentId, children }: {
  harnessId: HarnessId
  acpAgentId?: string | null
  children?: ReactNode
}) {
  const { t } = useTranslation()
  return (
    <SettingsSection title={t('settings.preferences.sections.user')}>
      <SessionDefaultsSection harnessId={harnessId} acpAgentId={acpAgentId} />
      {children}
    </SettingsSection>
  )
}

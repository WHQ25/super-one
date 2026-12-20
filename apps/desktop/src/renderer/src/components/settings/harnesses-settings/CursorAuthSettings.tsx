import { useEnvironmentServes } from '@/hooks/use-environment-serves'
import { callSession } from '@/lib/session-client'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@superone/ui/components/ui/button'
import { Switch } from '@superone/ui/components/ui/switch'
import { buildCatalogModelIndex, normalizeModelId } from '@superone/shared/platform-registry'
import { useModelCatalog } from '@/hooks/useModelCatalog'
import { useActiveSession, useChatStore } from '@/stores/chat'
import { ProviderModelsList } from '../providers/ProviderModelsList'
import { SettingsRow, SettingsSection } from '../SettingsSection'
import { SettingsSegmentedControl } from '../SettingsSegmentedControl'
import { CursorMcpAppsCompatSetting } from './CursorMcpAppsCompatSetting'
import { CursorCloudSection, type CloudAgentRow } from './CursorCloudSection'

type SettingSource = 'project' | 'user' | 'plugins'
type ToolPreset = 'default' | 'readonly' | 'no-shell' | 'custom'

export type CursorSettingsSection = 'preferences' | 'models' | 'cloud'

export function CursorAuthSettings({
  section = 'preferences',
}: {
  section?: CursorSettingsSection
}) {
  const { t } = useTranslation()
  const [saving, setSaving] = useState(false)
  const [authConfigured, setAuthConfigured] = useState(false)
  const [cloud, setCloud] = useState(false)
  const [autoCreatePR, setAutoCreatePR] = useState(false)
  const [workOnCurrentBranch, setWorkOnCurrentBranch] = useState(false)
  const [cloudEnvType, setCloudEnvType] = useState<'cloud' | 'pool' | 'machine'>('cloud')
  const [repoUrl, setRepoUrl] = useState('')
  const [repos, setRepos] = useState<Array<{ url: string }>>([])
  const [envVarsText, setEnvVarsText] = useState('')
  const [settingSources, setSettingSources] = useState<SettingSource[]>(['project', 'user'])
  const [disabledModelIds, setDisabledModelIds] = useState<string[]>([])
  const [modelsSaving, setModelsSaving] = useState(false)
  const [cloudAgents, setCloudAgents] = useState<CloudAgentRow[]>([])
  const [cloudAgentsLoading, setCloudAgentsLoading] = useState(false)
  const [forceRecovering, setForceRecovering] = useState(false)
  const [toolPreset, setToolPreset] = useState<ToolPreset>('default')
  const [mcpAppsCompatEnabled, setMcpAppsCompatEnabled] = useState(false)
  const initializeHarness = useChatStore((s) => s.initializeHarness)
  const activeProject = useChatStore((s) => s.activeProject)
  const setHarnessResources = useChatStore((s) => s.setHarnessResources)
  const activeSessionId = useActiveSession((s) => s._activeSessionId ?? s.session?.sessionId ?? null)
  const sessionProvider = useActiveSession((s) => s.sessionProvider ?? s.preferredProvider)
  const providerSessionId = useActiveSession((s) => s._providerSessionId)
  const cursorResources = useChatStore((s) => s.harnessResources.cursor)
  const catalogModels = cursorResources?.models
  const { catalog } = useModelCatalog()
  const catalogModelIndex = useMemo(
    () => (catalog ? buildCatalogModelIndex(catalog) : null),
    [catalog],
  )

  const activeCursorSessionId = useMemo(() => {
    if (activeSessionId && sessionProvider === 'cursor') return activeSessionId
    return null
  }, [activeSessionId, sessionProvider])

  const isCloudAgent = Boolean(providerSessionId?.startsWith('bc-'))
  const forceRecoverServed = useEnvironmentServes(activeProject, 'session.forceRecover')
  const canForceRecover = Boolean(activeCursorSessionId) && !isCloudAgent && forceRecoverServed

  const refreshAuthStatus = useCallback(
    () =>
      (async () => window.app.getCursorAuthStatus())().then(
        (status) => setAuthConfigured(Boolean(status?.configured)),
        () => setAuthConfigured(false),
      ),
    [],
  )

  const loadBaseConfig = useCallback(
    () =>
      (async () => window.app.getCursorBaseConfig())().then((config) => {
        setDisabledModelIds(config.disabledModelIds ?? [])
        setCloud(config.runtime === 'cloud')
        setMcpAppsCompatEnabled(config.mcpAppsCompatEnabled === true)
        setAutoCreatePR(Boolean(config.autoCreatePR))
        setWorkOnCurrentBranch(Boolean(config.workOnCurrentBranch))
        setCloudEnvType(config.cloudEnvType ?? 'cloud')
        setRepoUrl(config.repos?.[0]?.url ?? '')
        const sources = (config.settingSources ?? ['project', 'user']).filter(
          (s): s is SettingSource => s === 'project' || s === 'user' || s === 'plugins',
        )
        setSettingSources(sources.length ? sources : ['project', 'user'])
        const preset = config.toolPreset
        setToolPreset(
          preset === 'readonly' || preset === 'no-shell' || preset === 'custom' || preset === 'default'
            ? preset
            : 'default',
        )
        const env = config.cloudEnvVars ?? {}
        setEnvVarsText(
          Object.entries(env)
            .map(([k, v]) => `${k}=${v}`)
            .join('\n'),
        )
      }).catch(() => {
        setDisabledModelIds([])
      }),
    [],
  )

  const fetchCloudAgents = useCallback(
    () =>
      (async () => {
        const result = await window.app.cursorListAgents!({
          runtime: 'cloud',
          limit: 20,
          includeArchived: false,
        }) as { items?: CloudAgentRow[] } | CloudAgentRow[]
        return Array.isArray(result) ? result : (result.items ?? [])
      })()
        .then(setCloudAgents, () => setCloudAgents([]))
        .finally(() => setCloudAgentsLoading(false)),
    [],
  )

  const refreshCloudAgents = useCallback(() => {
    if (!window.app.cursorListAgents) return
    setCloudAgentsLoading(true)
    void fetchCloudAgents()
  }, [fetchCloudAgents])

  const wantCloudAgents = cloud && authConfigured
  const [cloudAgentsWanted, setCloudAgentsWanted] = useState(false)
  if (cloudAgentsWanted !== wantCloudAgents) {
    setCloudAgentsWanted(wantCloudAgents)
    if (wantCloudAgents && typeof window.app.cursorListAgents === 'function') setCloudAgentsLoading(true)
  }

  const storeDisabledModelIds = cursorResources?.disabledModelIds
  const [syncedDisabledModelIds, setSyncedDisabledModelIds] = useState<string[] | undefined>(undefined)
  if (syncedDisabledModelIds !== storeDisabledModelIds) {
    setSyncedDisabledModelIds(storeDisabledModelIds)
    if (storeDisabledModelIds) setDisabledModelIds(storeDisabledModelIds)
  }

  useEffect(() => {
    void refreshAuthStatus()
    void loadBaseConfig()
    void initializeHarness('cursor')
    void window.app.cursorListRepositories?.()
      .then((list) => setRepos(list))
      .catch(() => setRepos([]))
  }, [refreshAuthStatus, loadBaseConfig, initializeHarness])

  useEffect(() => {
    if (wantCloudAgents && typeof window.app.cursorListAgents === 'function') void fetchCloudAgents()
  }, [wantCloudAgents, fetchCloudAgents])

  const disabledSet = useMemo(() => new Set(disabledModelIds), [disabledModelIds])
  const modelListItems = useMemo(
    () =>
      (catalogModels ?? []).map((model) => ({
        id: model.id,
        name: model.name || model.id,
        enabled: !disabledSet.has(model.id),
        catalog: catalogModelIndex?.get(normalizeModelId(model.id)) ?? null,
      })),
    [catalogModels, catalogModelIndex, disabledSet],
  )

  function parseEnvVarsText(text: string): Record<string, string> {
    const out: Record<string, string> = {}
    for (const line of text.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#')) continue
      const eq = trimmed.indexOf('=')
      if (eq <= 0) continue
      const key = trimmed.slice(0, eq).trim()
      const value = trimmed.slice(eq + 1).trim()
      if (!key || key.startsWith('CURSOR_')) continue
      out[key] = value
    }
    return out
  }

  function toggleSettingSource(source: SettingSource, enabled: boolean) {
    setSettingSources((prev) => {
      if (enabled) return prev.includes(source) ? prev : [...prev, source]
      return prev.filter((s) => s !== source)
    })
  }

  async function persistDisabledModelIds(nextDisabled: string[]) {
    setModelsSaving(true)
    try {
      await window.app.updateCursorBaseConfig({ disabledModelIds: nextDisabled })
      setDisabledModelIds(nextDisabled)
      const current = useChatStore.getState().harnessResources.cursor
      if (current) {
        setHarnessResources('cursor', { ...current, disabledModelIds: nextDisabled })
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setModelsSaving(false)
    }
  }

  async function refreshCursorModels() {
    setModelsSaving(true)
    try {
      await initializeHarness('cursor', { force: true })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setModelsSaving(false)
    }
  }

  async function saveRuntime() {
    setSaving(true)
    try {
      await window.app.updateCursorBaseConfig({
        runtime: cloud ? 'cloud' : 'local',
        autoCreatePR: cloud ? autoCreatePR : false,
        workOnCurrentBranch: cloud ? workOnCurrentBranch : false,
        cloudEnvType: cloud ? cloudEnvType : 'cloud',
        settingSources,
        toolPreset,
        mcpAppsCompatEnabled,
        tools: undefined,
        disallowedTools: undefined,
        cloudEnvVars: cloud ? parseEnvVarsText(envVarsText) : {},
        ...(cloud && repoUrl.trim()
          ? { repos: [{ url: repoUrl.trim() }] }
          : { repos: [] }),
      })
      toast.success(
        cloud
          ? t('settings.harnesses.cursor.cloudEnabled')
          : t('settings.harnesses.cursor.localEnabled'),
      )
      void initializeHarness('cursor', { force: true })
      if (cloud) refreshCloudAgents()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setSaving(false)
    }
  }

  async function forceRecover() {
    if (isCloudAgent) {
      toast.error(t('settings.harnesses.cursor.forceRecoverLocalOnly'))
      return
    }
    if (!activeCursorSessionId || !activeProject) {
      toast.error(t('settings.harnesses.cursor.forceRecoverNeedSession'))
      return
    }
    setForceRecovering(true)
    try {
      await callSession(activeProject, activeCursorSessionId, 'session.forceRecover', { message: 'Continue.' })
      toast.success(t('settings.harnesses.cursor.forceRecoverDone'))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setForceRecovering(false)
    }
  }

  async function archiveAgent(agentId: string) {
    try {
      await window.app.cursorArchiveAgent?.(agentId)
      refreshCloudAgents()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
  }

  async function deleteAgent(agentId: string) {
    try {
      await window.app.cursorDeleteAgent?.(agentId)
      refreshCloudAgents()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
  }

  const showPreferences = section === 'preferences'
  const showModels = section === 'models'
  const showCloud = section === 'cloud'

  const saveRuntimeButton = (
    <div className="flex justify-end">
      <Button type="button" size="sm" variant="outline" className="h-7" disabled={saving} onClick={() => void saveRuntime()}>
        {t('settings.harnesses.cursor.saveRuntime')}
      </Button>
    </div>
  )

  return (
    <div className="space-y-5">
      {showPreferences ? <>
      <SettingsSection>
        <CursorMcpAppsCompatSetting enabled={mcpAppsCompatEnabled} onChange={setMcpAppsCompatEnabled} disabled={saving} />
        <SettingsRow
          label={t('settings.harnesses.cursor.toolPresetTitle')}
          description={t('settings.harnesses.cursor.toolPresetDescription')}
        >
          <SettingsSegmentedControl
            value={toolPreset}
            onChange={setToolPreset}
            disabled={saving}
            label={t('settings.harnesses.cursor.toolPresetTitle')}
            options={[
              { value: 'default', label: t('settings.harnesses.cursor.toolPresetDefault') },
              { value: 'readonly', label: t('settings.harnesses.cursor.toolPresetReadonly') },
              { value: 'no-shell', label: t('settings.harnesses.cursor.toolPresetNoShell') },
            ]}
          />
        </SettingsRow>
        <SettingsRow
          label={t('settings.harnesses.cursor.settingSourcesTitle')}
          description={t('settings.harnesses.cursor.settingSourcesDescription')}
          footer={(
            <div className="space-y-2">
              {([
                ['project', t('settings.harnesses.cursor.settingSourceProject')],
                ['user', t('settings.harnesses.cursor.settingSourceUser')],
                ['plugins', t('settings.harnesses.cursor.settingSourcePlugins')],
              ] as const).map(([id, label]) => (
                <div key={id} className="flex items-center justify-between gap-4">
                  <p className="text-xs text-muted-foreground">{label}</p>
                  <Switch
                    checked={settingSources.includes(id)}
                    onCheckedChange={(next) => toggleSettingSource(id, next)}
                    disabled={saving}
                  />
                </div>
              ))}
            </div>
          )}
        />
        <SettingsRow
          label={t('settings.harnesses.cursor.forceRecoverTitle')}
          description={t('settings.harnesses.cursor.forceRecoverDescription')}
        >
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7"
            disabled={forceRecovering || !canForceRecover}
            onClick={() => void forceRecover()}
          >
            {t('settings.harnesses.cursor.forceRecoverAction')}
          </Button>
        </SettingsRow>
      </SettingsSection>
      {saveRuntimeButton}
      </> : null}

      {showCloud ? (
        <>
          <CursorCloudSection
            cloud={cloud}
            saving={saving}
            cloudEnvType={cloudEnvType}
            repoUrl={repoUrl}
            repos={repos}
            autoCreatePR={autoCreatePR}
            workOnCurrentBranch={workOnCurrentBranch}
            envVarsText={envVarsText}
            cloudAgents={cloudAgents}
            cloudAgentsLoading={cloudAgentsLoading}
            onCloudChange={setCloud}
            onCloudEnvTypeChange={setCloudEnvType}
            onRepoUrlChange={setRepoUrl}
            onAutoCreatePRChange={setAutoCreatePR}
            onWorkOnCurrentBranchChange={setWorkOnCurrentBranch}
            onEnvVarsTextChange={setEnvVarsText}
            onRefreshCloudAgents={refreshCloudAgents}
            onArchiveAgent={(id) => void archiveAgent(id)}
            onDeleteAgent={(id) => void deleteAgent(id)}
          />
          {saveRuntimeButton}
        </>
      ) : null}

      {showModels ? (
      <div className="flex flex-col gap-3">
        <p className="text-xs text-muted-foreground">
          {t('settings.harnesses.cursor.modelsDescription')}
        </p>
        <ProviderModelsList
          items={modelListItems}
          providerBrand="cursor"
          emptyMessage={t('settings.harnesses.cursor.modelsEmpty')}
          refreshing={modelsSaving}
          onRefresh={() => void refreshCursorModels()}
          onToggle={(id, enabled) => {
            const nextDisabled = enabled
              ? disabledModelIds.filter((existing) => existing !== id)
              : [...new Set([...disabledModelIds, id])]
            void persistDisabledModelIds(nextDisabled)
          }}
        />
      </div>
      ) : null}
    </div>
  )
}

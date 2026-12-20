import { useTranslation } from 'react-i18next'
import { Input } from '@superone/ui/components/ui/input'
import { Button } from '@superone/ui/components/ui/button'
import { Switch } from '@superone/ui/components/ui/switch'
import { cn } from '@superone/ui/lib/utils'
import { SettingsRow, SettingsSection, settingsRowClassName } from '../SettingsSection'
import { SettingsSegmentedControl } from '../SettingsSegmentedControl'

export type CloudAgentRow = {
  agentId: string
  name?: string
  summary?: string
  status?: string
  archived?: boolean
  lastModified?: number
}

export function CursorCloudSection({
  cloud,
  saving,
  cloudEnvType,
  repoUrl,
  repos,
  autoCreatePR,
  workOnCurrentBranch,
  envVarsText,
  cloudAgents,
  cloudAgentsLoading,
  onCloudChange,
  onCloudEnvTypeChange,
  onRepoUrlChange,
  onAutoCreatePRChange,
  onWorkOnCurrentBranchChange,
  onEnvVarsTextChange,
  onRefreshCloudAgents,
  onArchiveAgent,
  onDeleteAgent,
}: {
  cloud: boolean
  saving: boolean
  cloudEnvType: 'cloud' | 'pool' | 'machine'
  repoUrl: string
  repos: Array<{ url: string }>
  autoCreatePR: boolean
  workOnCurrentBranch: boolean
  envVarsText: string
  cloudAgents: CloudAgentRow[]
  cloudAgentsLoading: boolean
  onCloudChange: (next: boolean) => void
  onCloudEnvTypeChange: (next: 'cloud' | 'pool' | 'machine') => void
  onRepoUrlChange: (next: string) => void
  onAutoCreatePRChange: (next: boolean) => void
  onWorkOnCurrentBranchChange: (next: boolean) => void
  onEnvVarsTextChange: (next: string) => void
  onRefreshCloudAgents: () => void
  onArchiveAgent: (agentId: string) => void
  onDeleteAgent: (agentId: string) => void
}) {
  const { t } = useTranslation()

  return (
    <>
      <SettingsSection>
        <SettingsRow
          label={t('settings.harnesses.cursor.cloudTitle')}
          description={t('settings.harnesses.cursor.cloudDescription')}
        >
          <Switch checked={cloud} onCheckedChange={onCloudChange} disabled={saving} />
        </SettingsRow>
        {cloud ? (
          <>
            <div className={cn(settingsRowClassName, 'space-y-2')}>
              <SettingsSegmentedControl
                value={cloudEnvType}
                onChange={onCloudEnvTypeChange}
                disabled={saving}
                label={t('settings.harnesses.cursor.cloudTitle')}
                options={(['cloud', 'pool', 'machine'] as const).map((env) => ({ value: env, label: env }))}
              />
              <Input
                value={repoUrl}
                onChange={(e) => onRepoUrlChange(e.target.value)}
                placeholder="https://github.com/org/repo"
                className="h-7 bg-background font-mono text-xs"
                list="cursor-repo-suggestions"
              />
              {repos.length > 0 ? (
                <datalist id="cursor-repo-suggestions">
                  {repos.map((r) => (
                    <option key={r.url} value={r.url} />
                  ))}
                </datalist>
              ) : null}
            </div>
            <SettingsRow label={t('settings.harnesses.cursor.autoCreatePr')}>
              <Switch checked={autoCreatePR} onCheckedChange={onAutoCreatePRChange} disabled={saving} />
            </SettingsRow>
            <SettingsRow label={t('settings.harnesses.cursor.workOnCurrentBranch')}>
              <Switch
                checked={workOnCurrentBranch}
                onCheckedChange={onWorkOnCurrentBranchChange}
                disabled={saving}
              />
            </SettingsRow>
            <SettingsRow
              label={t('settings.harnesses.cursor.envVarsTitle')}
              description={t('settings.harnesses.cursor.envVarsDescription')}
              footer={(
                <textarea
                  value={envVarsText}
                  onChange={(e) => onEnvVarsTextChange(e.target.value)}
                  placeholder={t('settings.harnesses.cursor.envVarsPlaceholder')}
                  rows={3}
                  className="w-full resize-y rounded-md border border-border bg-background px-2 py-1.5 font-mono text-xs"
                  disabled={saving}
                />
              )}
            />
          </>
        ) : null}
      </SettingsSection>

      {cloud ? (
        <SettingsSection
          title={t('settings.harnesses.cursor.cloudAgentsTitle')}
          actions={(
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7"
              disabled={cloudAgentsLoading || saving}
              onClick={onRefreshCloudAgents}
            >
              {t('settings.harnesses.cursor.cloudAgentsRefresh')}
            </Button>
          )}
        >
          {cloudAgents.length === 0 ? (
            <p className={cn(settingsRowClassName, 'text-xs text-muted-foreground')}>
              {cloudAgentsLoading ? '…' : t('settings.harnesses.cursor.cloudAgentsEmpty')}
            </p>
          ) : (
            cloudAgents.map((agent) => (
              <div
                key={agent.agentId}
                className={cn(settingsRowClassName, 'flex items-start justify-between gap-3')}
              >
                <div className="min-w-0">
                  <p className="truncate text-sm">{agent.name || agent.agentId}</p>
                  <p className="truncate font-mono text-[11px] text-muted-foreground">{agent.agentId}</p>
                  {agent.summary ? (
                    <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{agent.summary}</p>
                  ) : null}
                </div>
                <div className="flex shrink-0 gap-1">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-xs"
                    onClick={() => onArchiveAgent(agent.agentId)}
                  >
                    {t('settings.harnesses.cursor.cloudAgentsArchive')}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-xs text-destructive"
                    onClick={() => onDeleteAgent(agent.agentId)}
                  >
                    {t('settings.harnesses.cursor.cloudAgentsDelete')}
                  </Button>
                </div>
              </div>
            ))
          )}
        </SettingsSection>
      ) : null}
    </>
  )
}

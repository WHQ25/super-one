import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, Loader2, RefreshCw } from 'lucide-react'
import type { AgentProfileConfirmEditor, HarnessId, SessionAgentProfile } from '@superone/shared/agent-types'
import { botPermissionMode, type BotSpec } from '@superone/shared/bot'
import { HARNESS_LAUNCH_OPTIONS } from '@superone/shared/launch-options'
import { baseSessionProviderId } from '@superone/shared/session-provider-definitions'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { LaunchRuntimeEditor, type LaunchRuntimeDraft } from './LaunchRuntimeEditor'
import type { RemoteAgentCatalog } from '../../model-selector/useRemoteAgentCatalogs'

const P = 'chat.permission.bot'

function remoteProfileFor(
  profiles: readonly SessionAgentProfile[],
  harnessId: HarnessId,
  acpAgentId?: string,
): SessionAgentProfile | undefined {
  const id = baseSessionProviderId(harnessId, acpAgentId)
  return profiles.find((profile) => profile.id === id)
    ?? profiles.find((profile) => profile.harnessId === harnessId && (!acpAgentId || profile.acpAgentId === acpAgentId))
}

function editorFromProfile(profile: SessionAgentProfile, draft: LaunchRuntimeDraft): AgentProfileConfirmEditor {
  return {
    draft,
    agent: profile,
    catalog: {
      models: profile.models.map((model) => ({
        id: model.id,
        ...(model.supportedEffortLevels ? { supportedEffortLevels: model.supportedEffortLevels } : {}),
        ...(model.serviceTiers ? { serviceTiers: model.serviceTiers } : {}),
      })),
      ...(profile.efforts.length ? { efforts: profile.efforts } : {}),
    },
  }
}

export function BotConfirmRuntime({
  spec,
  initialSpec,
  initialEditor,
  edited,
  runtimeDraft,
  remoteCatalog,
  remoteMachineLabel,
  remoteRefreshing,
  onRetryRemote,
  onRefreshRemote,
  onChange,
}: {
  spec: BotSpec
  initialSpec?: BotSpec
  initialEditor?: AgentProfileConfirmEditor
  edited: boolean
  runtimeDraft: LaunchRuntimeDraft
  remoteCatalog?: RemoteAgentCatalog
  remoteMachineLabel?: string
  remoteRefreshing?: boolean
  onRetryRemote?: () => void
  onRefreshRemote?: () => void
  onChange: (patch: Partial<LaunchRuntimeDraft>) => void
}) {
  const { t } = useTranslation()

  const computerKind = spec.computer.kind
  const { harnessId, acpAgentId } = spec.runtime
  const initialComputerKind = initialSpec?.computer.kind
  const initialHarnessId = initialSpec?.runtime.harnessId
  const activeEditor = useMemo<AgentProfileConfirmEditor>(() => {
    if (computerKind === 'remote') {
      if (remoteCatalog?.status === 'ready') {
        const profile = remoteProfileFor(remoteCatalog.profiles, harnessId, acpAgentId)
        if (profile) return editorFromProfile(profile, runtimeDraft)
      }
      if (initialEditor && !edited && harnessId === initialHarnessId) return initialEditor
      return { draft: runtimeDraft, catalog: { models: [] } }
    }
    if (initialEditor && harnessId === initialHarnessId && computerKind === initialComputerKind) {
      return { ...initialEditor, draft: runtimeDraft }
    }
    return { draft: runtimeDraft, catalog: { models: [] } }
  }, [edited, initialEditor, initialComputerKind, initialHarnessId, remoteCatalog, runtimeDraft, computerKind, acpAgentId, harnessId])

  const mode = botPermissionMode(spec.runtime)
  const offerSandbox = HARNESS_LAUNCH_OPTIONS[spec.runtime.harnessId].sandboxModes.length > 0

  return (
    <div className="rounded-md border border-border/50 p-1.5">
      <div className="mb-1 flex items-center justify-between gap-2 px-0.5">
        <p className="text-2xs text-muted-foreground">{t(`${P}.runtime`)}</p>
        {mode === 'bypassPermissions' && spec.computer.kind === 'host' && (
          <span className="text-2xs text-amber-700 dark:text-amber-300">{t(`${P}.bypassWarning`)}</span>
        )}
      </div>
      {spec.computer.kind === 'remote' && remoteCatalog && remoteCatalog.status !== 'ready' && (
        <div className="mb-1.5 flex items-center gap-1.5 px-0.5 text-xs">
          {remoteCatalog.status === 'loading' && (
            <span className="inline-flex items-center gap-1 text-muted-foreground">
              <Loader2 className="size-3 animate-spin" />
              <span>{t('chat.sessionAgentsConfirm.remoteModelsLoading', { machine: remoteMachineLabel })}</span>
            </span>
          )}
          {remoteCatalog.status === 'error' && (
            <span className="inline-flex items-center gap-1 text-destructive" title={remoteCatalog.message}>
              <AlertTriangle className="size-3 shrink-0" />
              <span className="truncate">{t('chat.sessionAgentsConfirm.remoteModelsError', { machine: remoteMachineLabel })}</span>
              {onRetryRemote && (
                <IconButton size="sm" tooltip={t('chat.sessionAgentsConfirm.remoteModelsRetry')} onClick={onRetryRemote}>
                  <RefreshCw />
                </IconButton>
              )}
            </span>
          )}
          {remoteCatalog.status === 'unsupported' && (
            <span className="text-muted-foreground">{t('chat.sessionAgentsConfirm.remoteCatalogUnsupported', { machine: remoteMachineLabel })}</span>
          )}
        </div>
      )}
      <LaunchRuntimeEditor
        harnessId={spec.runtime.harnessId}
        acpAgentId={spec.runtime.acpAgentId}
        editor={activeEditor}
        draft={runtimeDraft}
        catalogMode={spec.computer.kind === 'host' ? 'local' : 'profile'}
        offerSandbox={offerSandbox}
        onRefreshModels={onRefreshRemote}
        modelsLoading={remoteRefreshing}
        onChange={onChange}
      />
    </div>
  )
}

import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2, RefreshCw } from 'lucide-react'
import type { MeshRemoteGrants } from '@superone/shared/mesh/devices-view'
import { Button } from '@superone/ui/components/ui/button'
import { MeshGrantsEditor, type GrantDraftItem } from './MeshGrantsEditor'

type LoadState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; data: MeshRemoteGrants }

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/**
 * What a connected member grants this desktop. Grants are kept by the member
 * that provides a capability, so this reads and writes them on that member.
 */
export function MeshRemoteGrantsPanel(props: {
  memberName: string
  memberFingerprint: string
  /** Harnesses on that member, offered as Agent scope. */
  harnessIds?: readonly string[]
  /** This desktop is an owner or admin, which implies Access on every member. */
  adminRole?: boolean
  busy: boolean
  load: (memberFingerprint: string) => Promise<MeshRemoteGrants>
  save: (memberFingerprint: string, grants: GrantDraftItem[]) => Promise<MeshRemoteGrants>
}) {
  const { t } = useTranslation()
  const { memberName, memberFingerprint, load, save } = props
  const [state, setState] = useState<LoadState>({ status: 'loading' })
  const [saving, setSaving] = useState(false)

  // The page re-creates its actions on every render; read again only for another member.
  const loadRef = useRef(load)
  useEffect(() => { loadRef.current = load }, [load])
  const read = useCallback(() => {
    let current = true
    Promise.resolve()
      .then(() => loadRef.current(memberFingerprint))
      .then((data) => { if (current) setState({ status: 'ready', data }) })
      .catch((err: unknown) => { if (current) setState({ status: 'error', message: errorMessage(err) }) })
    return () => { current = false }
  }, [memberFingerprint])

  // The panel is keyed by member, so it mounts already loading.
  useEffect(() => read(), [read])

  const retry = () => {
    setState({ status: 'loading' })
    read()
  }

  const onSave = (grants: GrantDraftItem[]) => {
    setSaving(true)
    Promise.resolve()
      .then(() => save(memberFingerprint, grants))
      .then((data) => setState({ status: 'ready', data }))
      .catch((err: unknown) => setState({ status: 'error', message: errorMessage(err) }))
      .finally(() => setSaving(false))
  }

  return (
    <div className="space-y-2" data-mesh-remote-grants={state.status}>
      <div className="space-y-0.5">
        <div className="text-xs font-medium">{t('settings.remote.mesh.inspector.remoteGrantsTitle', { name: memberName })}</div>
        <p className="text-[11px] text-muted-foreground">{t('settings.remote.mesh.inspector.remoteGrantsDescription', { name: memberName })}</p>
      </div>
      {state.status === 'loading' && (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" />
          {t('settings.remote.mesh.inspector.remoteGrantsLoading', { name: memberName })}
        </p>
      )}
      {state.status === 'error' && (
        <div className="space-y-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2">
          <p className="break-words text-xs text-destructive">
            {t('settings.remote.mesh.inspector.remoteGrantsError', { name: memberName, message: state.message })}
          </p>
          <Button size="sm" variant="outline" className="h-7 gap-1.5 text-xs" onClick={retry}>
            <RefreshCw className="size-3.5" />
            {t('settings.remote.mesh.inspector.remoteGrantsRetry')}
          </Button>
        </div>
      )}
      {state.status === 'ready' && (
        <MeshGrantsEditor
          memberName={memberName}
          memberFingerprint={memberFingerprint}
          grants={state.data.grants}
          passedOnGrants={[]}
          otherMembers={[]}
          allGrants={[]}
          harnessIds={props.harnessIds}
          adminRole={props.adminRole}
          busy={props.busy || saving}
          onSaveGrants={onSave}
          deviceDisabled={state.data.disabledCapabilities}
        />
      )}
    </div>
  )
}

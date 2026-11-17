import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { meshDevicesEn, meshDevicesZh } from '@superone/shared/i18n/mesh-devices'
import type { MeshDevice, MeshDevicesSnapshot, MeshGrantRow } from '@superone/shared/mesh/devices-view'
import { MeshDevicesScreen } from '@superone/ui/components/mesh/MeshDevicesScreen'

const EMPTY: MeshDevicesSnapshot = { inMesh: false, roster: [], grants: [], dictation: [] }

export function MeshDevicesSettingsPage() {
  const { i18n } = useTranslation()
  const copy = i18n.resolvedLanguage?.startsWith('zh') ? meshDevicesZh : meshDevicesEn
  const [view, setView] = useState<MeshDevicesSnapshot>(EMPTY)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selectedDictationId, setSelectedDictationId] = useState('local')

  useEffect(() => {
    let live = true
    void window.app.getMeshDevicesView().then((next) => {
      if (live) setView(next)
    }).catch(() => {})
    return () => { live = false }
  }, [])

  const runAction = useCallback(async (action: () => Promise<MeshDevicesSnapshot>) => {
    setBusy(true)
    setError(null)
    try {
      const next = await action()
      setView(next)
    } catch (err) {
      setError(err instanceof Error ? err.message : copy.admission.error)
    } finally {
      setBusy(false)
    }
  }, [copy.admission.error])

  const handleCreateMesh = useCallback(() => {
    void runAction(() => window.app.createMesh())
  }, [runAction])

  const handleLeaveMesh = useCallback(() => {
    void runAction(() => window.app.leaveMesh())
  }, [runAction])

  const handleRemoveDevice = useCallback((device: MeshDevice) => {
    if (!device.key) return
    void runAction(() => window.app.removeMeshMember(device.key!))
  }, [runAction])

  const handleRevokeGrant = useCallback((target: MeshGrantRow) => {
    if (!target.memberFingerprint) return
    const remaining = view.grants
      .filter((row) => row.memberFingerprint === target.memberFingerprint && !row.passedOn && row.capability !== target.capability)
      .map((row) => ({
        capability: row.capability,
        scope: row.scope ? JSON.parse(row.scope) as Record<string, unknown> : null,
      }))
    void runAction(() => window.app.setMeshGrants({
      memberFingerprint: target.memberFingerprint!,
      grants: remaining,
    }))
  }, [runAction, view.grants])

  return (
    <MeshDevicesScreen
      copy={copy}
      layout="desktop"
      inMesh={view.inMesh ?? view.roster.length > 0}
      canManageRoster={view.isOwner === true || view.isAdmin === true}
      busy={busy}
      roster={view.roster}
      grants={view.grants}
      dictation={view.dictation}
      selectedDictationId={selectedDictationId}
      activity={view.activity}
      admission={error ? { step: 'create', state: 'error', message: error } : undefined}
      onCreateMesh={handleCreateMesh}
      onLeaveMesh={handleLeaveMesh}
      onRemoveDevice={handleRemoveDevice}
      onRevokeGrant={handleRevokeGrant}
      onSelectDictation={setSelectedDictationId}
    />
  )
}

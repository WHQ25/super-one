import { useTranslation } from 'react-i18next'
import { ArrowLeftRight, Trash2 } from 'lucide-react'
import type { MeshProfileView } from '@superone/shared/mesh/devices-view'
import { Button } from '@superone/ui/components/ui/button'
import { DrawerSection } from './MeshInspectorShared'

/**
 * Meshes this device was in and can return to without a code.
 * Contract: docs/proposals/device-mesh.md §5.1.
 */
export function MeshProfilesSection(props: {
  profiles: readonly MeshProfileView[]
  busy: boolean
  onSwitch: (meshId: string) => void
  onForget: (meshId: string) => void
}) {
  const { t } = useTranslation()
  if (props.profiles.length === 0) return null
  return (
    <DrawerSection title={t('settings.remote.mesh.profiles.title')} description={t('settings.remote.mesh.profiles.description')}>
      <ul className="divide-y divide-border/40 rounded-lg border border-border/50 bg-muted/20" data-mesh-profiles="">
        {props.profiles.map((profile) => (
          <li key={profile.meshId} className="flex items-center justify-between gap-2 px-3 py-2" data-mesh-profile={profile.meshId}>
            <div className="min-w-0">
              <div className="truncate text-xs font-medium text-foreground">
                {t('settings.remote.mesh.profiles.ownedBy', { name: profile.ownerName || profile.meshId.slice(0, 8) })}
              </div>
              <p className="text-[11px] text-muted-foreground">
                {t('settings.remote.mesh.profiles.members', { count: profile.memberCount })}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <Button size="sm" variant="outline" className="h-7 gap-1 text-xs" disabled={props.busy} onClick={() => props.onSwitch(profile.meshId)}>
                <ArrowLeftRight className="size-3" />
                {t('settings.remote.mesh.profiles.switch')}
              </Button>
              <Button
                size="icon"
                variant="ghost"
                className="size-7 text-muted-foreground hover:text-destructive"
                aria-label={t('settings.remote.mesh.profiles.forget')}
                disabled={props.busy}
                onClick={() => props.onForget(profile.meshId)}
              >
                <Trash2 className="size-3.5" />
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </DrawerSection>
  )
}

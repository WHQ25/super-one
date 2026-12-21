import { cn } from '@superone/ui/lib/utils'
import { DefaultMiniAppIcon } from '@superone/ui/components/icons/default-mini-app-icon'
import { useMiniAppStore } from '@/stores/miniapp'
import automationsAppIcon from '@/assets/automations-app-icon.png'
import webhooksAppIcon from '@/assets/webhooks-app-icon.png'

const BUILT_IN_APP_ICONS: Record<string, string> = {
  'system-app:automations': automationsAppIcon,
  'system-app:webhooks': webhooksAppIcon,
}

interface MiniAppIconProps {
  appId: string
  className?: string
}

export function MiniAppIcon({ appId, className }: MiniAppIconProps) {
  const app = useMiniAppStore((s) => s.apps.find((a) => a.id === appId))
  const originHost = useMiniAppStore((s) => s.originHosts[appId])
  const isDev = app?.manifest.isDev
  const logo = app?.manifest.logo
  const rev = useMiniAppStore((s) => isDev ? s._iconRev : 0)
  const builtInSrc = BUILT_IN_APP_ICONS[appId]
  if (builtInSrc) {
    return (
      <img
        src={builtInSrc}
        alt=""
        draggable={false}
        className={cn('block rounded-[22%] object-cover', className)}
      />
    )
  }
  const classes = cn('block rounded-[22%] object-contain', className)
  if (!logo || !originHost) return <DefaultMiniAppIcon className={classes} />
  const src = `superone-app://${originHost}/${logo}${isDev ? `?v=${rev}` : ''}`
  return (
    <img
      src={src}
      alt=""
      draggable={false}
      className={classes}
    />
  )
}

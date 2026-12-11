import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { Laptop, Smartphone } from 'lucide-react'
import { ComposerStatusBanner } from './ComposerStatusBanner'

/** "Started from <device>" for a session another device runs on this computer. */
export function remoteControllerBadgeText(t: TFunction, label: string | null): string {
  return label ? t('chat.remoteController.badge', { label }) : t('chat.remoteController.badgeUnknown')
}

/**
 * Replaces the composer on whichever computer cannot drive the session right
 * now, as for a phone: it names the device that does. The session's host
 * offers Disconnect (take it back); a controller offers Reconnect, or Take
 * over from the host's window. A phone or another controller driving a
 * session elsewhere cannot be taken, so it offers nothing.
 */
export function RemoteControlBanner({ label, device = 'computer', action, busy = false, onAction }: {
  /** The device driving the session; null when it gave no name. */
  label: string | null
  device?: 'computer' | 'phone'
  action?: 'disconnect' | 'reconnect' | 'takeOver'
  busy?: boolean
  onAction?: () => void
}) {
  const { t } = useTranslation()
  const unknown = device === 'phone' ? t('chat.remoteController.controllingPhoneUnknown') : t('chat.remoteController.controllingUnknown')
  return (
    <ComposerStatusBanner
      icon={device === 'phone' ? Smartphone : Laptop}
      actions={action ? [{ label: t(`chat.remoteController.${action}`), busy, onClick: onAction }] : []}
    >
      {label ? t('chat.remoteController.controlling', { label }) : unknown}
    </ComposerStatusBanner>
  )
}

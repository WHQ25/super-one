import { useTranslation } from 'react-i18next'
import { LoaderCircle } from 'lucide-react'
import { ComposerStatusBanner, type ComposerStatusAction } from './ComposerStatusBanner'

/**
 * Replaces the composer while the session waits for its previous runtime
 * process to exit (`runtime_handoff`). Stop gives up the waiting send (the old
 * process still exits on its own); Force Quit, when the host serves it, ends
 * that process now.
 */
export function RuntimeHandoffBanner({ busy = false, onStop, onForceQuit }: {
  busy?: boolean
  /** Present while a send waits. */
  onStop?: () => void
  onForceQuit?: () => void
}) {
  const { t } = useTranslation()
  const actions: ComposerStatusAction[] = [
    ...(onStop ? [{ label: t('chat.runtimeHandoff.stop'), onClick: onStop }] : []),
    ...(onForceQuit ? [{ label: t('chat.runtimeHandoff.forceQuit'), title: t('chat.runtimeHandoff.forceQuitHint'), busy, onClick: onForceQuit }] : []),
  ]
  return (
    <ComposerStatusBanner icon={LoaderCircle} iconClassName="animate-spin motion-reduce:animate-none" actions={actions}>
      {t('chat.runtimeHandoff.waiting')}
    </ComposerStatusBanner>
  )
}

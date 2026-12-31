import { useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Forward } from 'lucide-react'
import { environmentIdForProjectKey } from '@superone/shared/session-location'
import { sessionLinkOn } from '@superone/shared/session-link'
import { SessionChip } from '@superone/chat-view/presenters/SessionChip'
import { useChatStore } from '@/stores/chat-store'
import { useSessionScope } from '@/stores/chat-store/session-scope'
import { useActiveSession } from '@/stores/chat-store/selectors'
import { useSessionTitle } from '@/hooks/useSessionTitle'
import { setSessionFlags } from '@/lib/session-client'
import { DesktopSessionLinkScope } from '@/lib/session-links'
import { ComposerStatusBanner } from './ComposerStatusBanner'
import { reclaimContinuation, useContinuationReclaimed } from './continuation-reclaim'

/**
 * Replaces the composer of a session already continued in a new one
 * (docs/features/session-continuation.md). The chip opens that session.
 * Unsettle means the person wants to keep working here.
 */
export function SessionContinuedNotice({
  projectPath,
  successorId,
  busy = false,
  onUnsettle,
}: {
  projectPath: string
  successorId: string
  busy?: boolean
  onUnsettle: () => void
}) {
  const { t } = useTranslation()
  const title = useSessionTitle(projectPath, successorId)
  const rawEnvironmentId = environmentIdForProjectKey(projectPath)
  const href = sessionLinkOn(successorId, rawEnvironmentId === 'local' ? null : rawEnvironmentId)
  return (
    <ComposerStatusBanner
      icon={Forward}
      actions={[{ label: t('sidebar.contextMenu.unsettle'), busy, onClick: onUnsettle }]}
    >
      <DesktopSessionLinkScope projectPath={projectPath}>
        <Trans
          i18nKey="chat.sessionContinuation.handedOffTo"
          components={{
            session: <SessionChip href={href} label={title} className="mx-0.5 translate-y-0 align-baseline" />,
          }}
        />
      </DesktopSessionLinkScope>
    </ComposerStatusBanner>
  )
}

/** The handed-off composer lock for the active session, until the person unsets it. */
export function SessionContinuationBanner() {
  const scope = useSessionScope()
  const projectPath = useChatStore((s) => scope?.projectPath ?? s.activeProject)
  const continuedIn = useActiveSession((s) => s._continuedIn ?? null)
  const sessionId = useActiveSession((s) => scope?.sessionId ?? s._activeSessionId)
  const reclaimed = useContinuationReclaimed(sessionId)
  const [busy, setBusy] = useState(false)
  if (!projectPath || !continuedIn || !sessionId || reclaimed) return null
  return (
    <SessionContinuedNotice
      projectPath={projectPath}
      successorId={continuedIn}
      busy={busy}
      onUnsettle={() => {
        setBusy(true)
        void setSessionFlags(projectPath, sessionId, { isSettled: false })
          .then(() => { reclaimContinuation(sessionId) })
          .catch((error: unknown) => {
            toast.error(error instanceof Error ? error.message : String(error))
            setBusy(false)
          })
      }}
    />
  )
}

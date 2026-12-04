import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { usePendingAction } from '@superone/ui/lib/use-pending-action'
import { useScopedSessionActions } from '@/stores/chat'

/**
 * The in-flight answer of a decision card, keyed by its request. A failed
 * answer re-enables the card and says so; the request stays for a retry.
 */
export function useDecisionAction<K extends string = string>(requestId: unknown) {
  const { t } = useTranslation()
  return usePendingAction<K>(requestId, (cause) => {
    if (cause) console.warn('[chat] decision response failed:', cause)
    toast.error(t('chat.decisionFailed'))
  })
}

export type DecisionAction = ReturnType<typeof useDecisionAction>

/**
 * A host-confirm card's answer through the permission channel. `formAnswers`
 * carries the card's content; `action` names the button that shows as sending
 * (default `approve` / `reject`, matching `ApproveRejectBar`).
 */
export function usePermissionDecision(requestId: string) {
  const { respondToPermission } = useScopedSessionActions()
  const { pending, run } = useDecisionAction(requestId)
  const respond = useCallback((
    allow: boolean,
    options: { alwaysAllow?: boolean; reason?: string; formAnswers?: Record<string, unknown>; action?: string } = {},
  ) => run(options.action ?? (allow ? 'approve' : 'reject'), () => respondToPermission(
    requestId,
    allow,
    options.alwaysAllow,
    options.reason,
    undefined,
    undefined,
    options.formAnswers,
  )), [requestId, respondToPermission, run])
  return { pending, respond }
}

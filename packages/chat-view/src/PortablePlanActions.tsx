import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, X } from 'lucide-react'
import { PENDING_BUTTON_CLASS, PendingLabel } from '@superone/ui/components/ui/pending-label'
import { cn } from '@superone/ui/lib/utils'
import { usePendingAction } from '@superone/ui/lib/use-pending-action'
import type { CodexPlanApprovalActions } from './presenters/CodexPlanBlock'

export function PortablePlanActions({ onApprove, onReject }: CodexPlanApprovalActions) {
  const { t } = useTranslation()
  const [feedback, setFeedback] = useState('')
  const [failed, setFailed] = useState(false)
  // The buttons stay, the chosen one sending, until the host records the verdict on the plan.
  const { pending, run } = usePendingAction<'approve' | 'reject'>(null, () => setFailed(true))
  const answer = (action: 'approve' | 'reject', respond: () => unknown) => {
    setFailed(false)
    void run(action, respond)
  }
  return (
    <div className="flex w-full flex-col gap-2">
      <input
        aria-label="Plan feedback"
        className="h-8 w-full rounded bg-muted px-2 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
        placeholder="Reject feedback (optional)"
        value={feedback}
        disabled={pending != null}
        onChange={(event) => setFeedback(event.target.value)}
      />
      <div className="flex gap-2">
        <button
          className={cn('flex h-8 flex-1 items-center justify-center gap-1 rounded bg-success px-3 text-xs font-medium text-success-foreground disabled:opacity-50', PENDING_BUTTON_CLASS)}
          type="button"
          disabled={pending != null}
          aria-busy={pending === 'approve' || undefined}
          onClick={() => answer('approve', onApprove)}
        >
          <PendingLabel pending={pending === 'approve'} label={t('chat.submitting')}><Check className="size-3.5" />Approve</PendingLabel>
        </button>
        <button
          className={cn('flex h-8 flex-1 items-center justify-center gap-1 rounded bg-destructive px-3 text-xs font-medium text-destructive-foreground disabled:opacity-50', PENDING_BUTTON_CLASS)}
          type="button"
          disabled={pending != null}
          aria-busy={pending === 'reject' || undefined}
          onClick={() => answer('reject', () => onReject(feedback.trim() || undefined))}
        >
          <PendingLabel pending={pending === 'reject'} label={t(feedback.trim() ? 'chat.sending' : 'chat.submitting')}><X className="size-3.5" />Reject</PendingLabel>
        </button>
      </div>
      {failed && <p role="alert" className="text-xs text-destructive">{t('chat.decisionFailed')}</p>}
    </div>
  )
}

import { forwardRef, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@superone/ui/components/ui/button'
import { Kbd } from '@superone/ui/components/ui/kbd'
import { PENDING_BUTTON_CLASS, PendingLabel } from '@superone/ui/components/ui/pending-label'
import { AutoResizeTextarea } from '@superone/ui/components/ui/auto-resize-textarea'
import { cn } from '@superone/ui/lib/utils'
import { PermissionActionsLayout } from './PermissionActionsLayout'

/**
 * The approve / reject / feedback vocabulary shared by every prompt that asks the user to
 * let something happen — tool permissions, elicitations, agent collaboration requests.
 * Tones are semantic, not decorative: `approve` is the success pair, `reject` the
 * destructive pair, `primary` the brand-coloured "and remember it" escalation.
 */
export type PermissionActionTone = 'approve' | 'reject' | 'primary' | 'neutral'

const TONE_CLASS: Record<PermissionActionTone, string> = {
  approve: 'bg-success text-success-foreground hover:bg-success/90 focus:ring-success',
  reject: 'bg-destructive text-destructive-foreground hover:bg-destructive/90 focus:ring-destructive',
  primary: 'bg-primary text-primary-foreground text-xs hover:bg-primary/90 focus:ring-ring',
  neutral: 'border border-border bg-background/70 text-muted-foreground hover:bg-accent hover:text-foreground focus:ring-ring',
}

const TONE_KBD_CLASS: Record<PermissionActionTone, string> = {
  approve: 'text-success-foreground/70',
  reject: 'text-destructive-foreground/70',
  primary: 'text-primary-foreground/80',
  neutral: 'text-muted-foreground',
}

export const PermissionActionButton = forwardRef<
  HTMLButtonElement,
  {
    tone: PermissionActionTone
    onClick: () => void
    children: ReactNode
    /** Shortcut hint rendered inside the button; omit to hide it. */
    kbd?: ReactNode
    disabled?: boolean
    /**
     * This button's answer is in flight: shows `pendingLabel` and disables it. The default is
     * `Submitting…`; an answer carrying text the user typed (feedback) reads `Sending…`.
     */
    pending?: boolean
    pendingLabel?: string
    className?: string
  }
>(function PermissionActionButton({ tone, onClick, children, kbd, disabled, pending = false, pendingLabel, className }, ref) {
  const { t } = useTranslation()
  return (
    <Button
      ref={ref}
      size="sm"
      disabled={disabled || pending}
      aria-busy={pending || undefined}
      onClick={onClick}
      className={cn(
        'h-7 cursor-pointer px-3 text-xs focus:ring-2 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50',
        PENDING_BUTTON_CLASS,
        TONE_CLASS[tone],
        className,
      )}
    >
      <PendingLabel pending={pending} label={pendingLabel ?? t('chat.submitting')}>
        {children}
        {kbd !== undefined && <Kbd variant="inline" className={cn('ml-1', TONE_KBD_CLASS[tone])}>{kbd}</Kbd>}
      </PendingLabel>
    </Button>
  )
})

/**
 * Free-text note accompanying a decision. Enter submits; composer modifiers insert a newline.
 */
export const PermissionFeedbackInput = forwardRef<
  HTMLTextAreaElement,
  {
    value: string
    onChange: (value: string) => void
    onFocusChange: (focused: boolean) => void
    placeholder: string
    onSubmit: () => void
    onEscape?: () => void
  }
>(function PermissionFeedbackInput({ value, onChange, onFocusChange, placeholder, onSubmit, onEscape }, ref) {
  return (
    <div className="relative w-full min-w-0">
      <AutoResizeTextarea
        ref={ref}
        data-feedback
        value={value}
        onValueChange={onChange}
        onSubmit={onSubmit}
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || !onEscape) return
          event.preventDefault()
          event.stopPropagation()
          onEscape()
        }}
        onFocus={() => onFocusChange(true)}
        onBlur={() => onFocusChange(false)}
        placeholder={placeholder}
        aria-label={placeholder}
        className="min-h-7 w-full rounded border-0 bg-muted px-2 py-1.5 text-xs leading-4 text-foreground shadow-none placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
      />
    </div>
  )
})

/**
 * The canonical decision actions, with feedback expanding above the buttons when needed. Enter approves unless
 * the reason box has focus or `enterApproves` is false, in which case it rejects — the
 * reject hint reflects that.
 */
export function ApproveRejectBar({
  onApprove,
  onReject,
  approveLabel,
  rejectLabel,
  approveDisabled,
  pending = null,
  approveTone = 'approve',
  rejectTone = 'reject',
  enterApproves = true,
  approveSuffix,
  extraActions,
  feedback,
  feedbackRef,
  approveRef,
  rejectRef,
}: {
  onApprove: () => void
  onReject: () => void
  approveLabel?: string
  rejectLabel?: string
  approveDisabled?: boolean
  /**
   * The action whose answer is in flight. Any value disables both buttons;
   * `approve` / `reject` also mark that button as sending.
   */
  pending?: string | null
  /** A remember-confirm step escalates with brand tone and cancels neutrally. */
  approveTone?: PermissionActionTone
  rejectTone?: PermissionActionTone
  /**
   * Whether a bare Enter approves. False when the harness flagged the ask as
   * `defaultToNo`: the approve button then carries no key hint and Enter rejects.
   */
  enterApproves?: boolean
  /** Extra content inside the approve button, e.g. a selected-suggestion count. */
  approveSuffix?: ReactNode
  /**
   * Buttons between approve and reject — the "and remember it" escalation, when a
   * prompt has one. Slotted rather than flagged because what "remember" means differs
   * per prompt (this session, this project, this site) and only the caller knows.
   */
  extraActions?: ReactNode
  feedback?: {
    value: string
    onChange: (value: string) => void
    focused: boolean
    onFocusChange: (focused: boolean) => void
    placeholder?: string
  }
  feedbackRef?: React.Ref<HTMLTextAreaElement>
  approveRef?: React.Ref<HTMLButtonElement>
  rejectRef?: React.Ref<HTMLButtonElement>
}) {
  const { t } = useTranslation()
  const focused = feedback?.focused ?? false
  const enterRejects = focused || !enterApproves

  const feedbackInput = feedback && (
    <PermissionFeedbackInput
      ref={feedbackRef}
      value={feedback.value}
      onChange={feedback.onChange}
      onFocusChange={feedback.onFocusChange}
      placeholder={feedback.placeholder ?? t('chat.permission.denyReasonPlaceholder')}
      onSubmit={onReject}
    />
  )
  const actions = (
    <>
      <PermissionActionButton
        ref={approveRef}
        tone={approveTone}
        disabled={approveDisabled || pending != null}
        pending={pending === 'approve'}
        onClick={onApprove}
        kbd={enterRejects ? undefined : '⏎'}
      >
        {approveLabel ?? t('chat.permission.allow')}
        {approveSuffix}
      </PermissionActionButton>
      {extraActions}
      <PermissionActionButton
        ref={rejectRef}
        tone={rejectTone}
        disabled={pending != null}
        pending={pending === 'reject'}
        pendingLabel={feedback?.value.trim() ? t('chat.sending') : undefined}
        onClick={onReject}
        kbd={enterRejects ? '↵' : 'esc'}
      >
        {rejectLabel ?? t('chat.permission.deny')}
      </PermissionActionButton>
    </>
  )
  return feedback ? (
    <PermissionActionsLayout feedback={feedbackInput} feedbackValue={feedback.value}>
      {actions}
    </PermissionActionsLayout>
  ) : (
    <div className="flex flex-wrap items-center gap-2">{actions}</div>
  )
}

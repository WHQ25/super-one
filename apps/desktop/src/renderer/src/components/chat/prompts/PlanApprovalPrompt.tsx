import { useRef, useState, useEffect, useLayoutEffect, useCallback, useMemo, useId, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@superone/ui/components/ui/button'
import { PENDING_BUTTON_CLASS, PendingLabel } from '@superone/ui/components/ui/pending-label'
import { useChatStore, useActiveSession, useSessionScope, selectClaudeModels, selectClaudeAccount, useScopedSessionActions } from '@/stores/chat'
import { PenLine, Check, X, FastForward, Zap, Circle, CheckCircle2 } from 'lucide-react'
import { PermissionFeedbackInput } from './PermissionActionBar'
import { PermissionActionsLayout } from './PermissionActionsLayout'
import { useDecisionAction } from './use-decision-action'
import { Kbd } from '@superone/ui/components/ui/kbd'
import { checkAutoModeEligibility } from '@/lib/auto-mode-eligibility'
import type { PermissionMode } from '@superone/shared/agent-types'
import { isAcpProtocolHarness } from '@superone/shared/acp-brand'
import {
  formatApprovedPlanReviewMessage,
  formatPlanFeedback,
  type PlanLineComment,
} from '../plan/plan-feedback'
import { PlanLineReview } from '../plan/PlanLineReview'
import { isFocusInChat, useChatRootRef } from '../is-focus-in-chat'
import { claimDecisionFocus, leaveDecisionField, setDecisionKeyboardPolicy, shouldSuppressDecisionShortcut } from '@/lib/composer/decision-composer-policy'

export function PlanApprovalPrompt() {
  const { t } = useTranslation()
  const pending = useActiveSession((s) => s.pendingPlanApproval)
  const sessionProvider = useActiveSession((s) => s.sessionProvider)
  const { respondToPlanApproval: respond } = useScopedSessionActions()
  const rawSendMessage = useChatStore((s) => s.sendMessage)
  const scope = useSessionScope()
  // The approved plan's feedback is a real turn. Unscoped it would be posted to
  // the project's active conversation — i.e. a side chat's plan feedback would
  // appear in, and be answered by, the chat it forked from.
  const sendMessage = useCallback(
    (content: string) => rawSendMessage(content, undefined, undefined, undefined, scope ?? undefined),
    [rawSendMessage, scope],
  )
  const account = useChatStore(selectClaudeAccount)
  const availableModels = useChatStore(selectClaudeModels)
  const selectedModel = useActiveSession((s) => s.selectedModel)
  const [freeform, setFreeform] = useState('')
  const [comments, setComments] = useState<PlanLineComment[]>([])
  const containerRef = useRef<HTMLDivElement>(null)
  const chatRootRef = useChatRootRef()
  const [isFeedbackFocused, setIsFeedbackFocused] = useState(false)
  const [switchAfterApproval, setSwitchAfterApproval] = useState(false)
  const requestId = pending?.requestId
  const decision = useDecisionAction<'approve' | 'reject'>(requestId)
  const { pending: sending, run: runDecision } = decision
  const idPrefix = useId()
  const planContent = pending?.planContent ?? ''
  const planFilePath = pending?.planFilePath ?? ''
  const allowedPrompts = pending?.allowedPrompts ?? []
  const fileName = planFilePath.split('/').pop() ?? ''

  /** Grok/ACP: approve may carry review comments via a follow-up user turn. Claude: reject only. */
  const approveCanCarryFeedback = isAcpProtocolHarness(sessionProvider)
  // A verdict carrying the user's own words reads as sent; a bare verdict as submitted.
  const typedFeedback = Boolean(freeform.trim()) || comments.length > 0
  const approveSendingLabel = t(approveCanCarryFeedback && typedFeedback ? 'chat.sending' : 'chat.submitting')
  const rejectSendingLabel = t(typedFeedback ? 'chat.sending' : 'chat.submitting')
  /** Claude-only post-approve permission switch. */
  const showPostApprovalModeToggle = sessionProvider === 'claude' || sessionProvider == null

  const fastModeTarget: PermissionMode = useMemo(() => {
    const modelInfo = availableModels.find((m) => m.id === selectedModel)
    const elig = checkAutoModeEligibility({
      subscriptionType: account?.subscriptionType,
      apiProvider: account?.apiProvider,
      modelSupportsAutoMode: modelInfo?.supportsAutoMode,
    })
    return elig.ok ? 'auto' : 'acceptEdits'
  }, [account, availableModels, selectedModel])
  const isAutoTarget = fastModeTarget === 'auto'

  // A new plan request starts from a clean review (reset during render, before it paints).
  const [reviewFor, setReviewFor] = useState(requestId)
  if (reviewFor !== requestId) {
    setReviewFor(requestId)
    setFreeform('')
    setComments([])
    setIsFeedbackFocused(false)
    setSwitchAfterApproval(false)
  }

  const composedFeedback = useCallback(
    () => formatPlanFeedback(planContent, comments, freeform),
    [planContent, comments, freeform],
  )

  const handleApprove = useCallback(() => {
    if (!requestId) return
    const feedback = composedFeedback()
    const postMode = showPostApprovalModeToggle && switchAfterApproval ? fastModeTarget : undefined
    void runDecision('approve', async () => {
      const ok = await respond(requestId, true, undefined, postMode)
      const msg = ok && approveCanCarryFeedback && feedback ? formatApprovedPlanReviewMessage(feedback) : null
      if (msg) void sendMessage(msg)
      return ok
    })
  }, [
    runDecision,
    requestId,
    composedFeedback,
    showPostApprovalModeToggle,
    switchAfterApproval,
    fastModeTarget,
    respond,
    approveCanCarryFeedback,
    sendMessage,
  ])

  const handleApproveFastMode = useCallback(() => {
    if (!requestId || !showPostApprovalModeToggle) {
      handleApprove()
      return
    }
    const feedback = composedFeedback()
    void runDecision('approve', async () => {
      const ok = await respond(requestId, true, undefined, fastModeTarget)
      const msg = ok && approveCanCarryFeedback && feedback ? formatApprovedPlanReviewMessage(feedback) : null
      if (msg) void sendMessage(msg)
      return ok
    })
  }, [
    runDecision,
    requestId,
    showPostApprovalModeToggle,
    handleApprove,
    composedFeedback,
    respond,
    fastModeTarget,
    approveCanCarryFeedback,
    sendMessage,
  ])

  const handleReject = useCallback(() => {
    if (!requestId) return
    const feedback = composedFeedback()
    void runDecision('reject', () => respond(requestId, false, feedback || undefined))
  }, [composedFeedback, requestId, respond, runDecision])

  useLayoutEffect(() => {
    const root = chatRootRef?.current ?? containerRef.current?.closest<HTMLElement>('[data-chat-root]')
    if (!root || !requestId) return
    return setDecisionKeyboardPolicy(root, `plan:${requestId}`)
  }, [chatRootRef, requestId])

  useEffect(() => {
    if (requestId) claimDecisionFocus(containerRef.current, chatRootRef?.current)
  }, [chatRootRef, requestId])

  const focusVisibleFeedbackInput = useCallback(() => {
    const inputs = containerRef.current?.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      'input[data-feedback], textarea[data-feedback]',
    )
    for (const input of inputs ?? []) {
      if (input.offsetParent !== null) {
        input.focus()
        return
      }
    }
  }, [])

  useEffect(() => {
    if (!requestId) return

    function onKeyDown(e: KeyboardEvent) {
      if (!isFocusInChat(document.activeElement, chatRootRef?.current)) return
      if (shouldSuppressDecisionShortcut(e, chatRootRef?.current)) return
      if (e.ctrlKey || e.metaKey || e.altKey) return

      const active = document.activeElement
      const inPrompt = !!(active && containerRef.current?.contains(active))
      const isTextField =
        active instanceof HTMLInputElement
        || active instanceof HTMLTextAreaElement
      const isFeedbackInputFocused =
        isTextField
        && inPrompt
        && (active as HTMLElement).dataset.feedback !== undefined
      const isDraftInputFocused =
        isTextField
        && inPrompt
        && (active as HTMLElement).dataset.planDraft !== undefined

      // Draft / line-review keys are handled by PlanLineReview (capture phase).
      if (isDraftInputFocused) return

      if (e.key === 'Escape') {
        e.preventDefault()
        if (isFeedbackInputFocused) {
          leaveDecisionField(active as HTMLElement)
          return
        }
        handleReject()
        return
      }

      if (e.key === 'Tab' && e.shiftKey && showPostApprovalModeToggle) {
        e.preventDefault()
        e.stopImmediatePropagation()
        handleApproveFastMode()
        return
      }

      if (e.key === 'Tab' && !e.shiftKey) {
        e.preventDefault()
        focusVisibleFeedbackInput()
        return
      }

      if (e.key === 'Enter' && !e.isComposing) {
        if (isFeedbackInputFocused) {
          e.preventDefault()
          handleReject()
          return
        }
        if (!isTextField) {
          e.preventDefault()
          handleApprove()
        }
        return
      }

      if (e.key === '1' && showPostApprovalModeToggle && !isTextField) {
        e.preventDefault()
        setSwitchAfterApproval((prev) => !prev)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    chatRootRef,
    focusVisibleFeedbackInput,
    handleApprove,
    handleApproveFastMode,
    handleReject,
    requestId,
    showPostApprovalModeToggle,
  ])

  if (!pending) return null

  const freeformPlaceholder = approveCanCarryFeedback
    ? t('chat.plan.feedbackPlaceholderBoth')
    : t('chat.plan.feedbackPlaceholder')

  return (
    <div ref={containerRef} tabIndex={-1} data-decision-focus="" data-testid="plan-approval" className="@container flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden outline-none">
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-2">
        <PenLine className="size-4 text-primary" />
        <span className="text-sm font-medium text-foreground">{t('chat.plan.review')}</span>
        {fileName && (
          <span className="text-sm text-muted-foreground">{fileName}</span>
        )}
        <span className="ml-auto text-xs text-muted-foreground">
          {t('chat.plan.commentHint')}
        </span>
      </div>

      <PlanLineReview
        planContent={planContent}
        comments={comments}
        onCommentsChange={setComments}
        idPrefix={idPrefix}
      />

      <div className="shrink-0 space-y-2 border-t border-border px-4 py-3">
        {allowedPrompts.length > 0 && (
          <div>
            <div className="mb-1 text-xs font-medium uppercase text-muted-foreground">
              {t('chat.plan.requestedPermissions')}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {allowedPrompts.map((p, i) => (
                <span
                  key={i}
                  className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground"
                >
                  <span className="font-medium">{p.tool}</span>
                  <span>{p.prompt}</span>
                </span>
              ))}
            </div>
          </div>
        )}

        <PermissionActionsLayout feedbackValue={freeform} minInlineWidth={640} feedback={
          <PermissionFeedbackInput
            value={freeform}
            onChange={setFreeform}
            onFocusChange={setIsFeedbackFocused}
            placeholder={freeformPlaceholder}
            onSubmit={handleReject}
          />
        }>
          <div className="hidden items-center gap-2 @xl:flex">
            <ApproveButton
              switchAfterApproval={switchAfterApproval && showPostApprovalModeToggle}
              isAutoTarget={isAutoTarget}
              showKbd={!isFeedbackFocused}
              sending={sending}
              sendingLabel={approveSendingLabel}
              onClick={handleApprove}
            />
            <RejectButton showKbd showEnterWhenFocused={isFeedbackFocused} sending={sending} sendingLabel={rejectSendingLabel} onClick={handleReject} />
          </div>

          <div className="flex w-full items-center gap-2 @xl:hidden">
            <ApproveButton
              className="flex-1"
              switchAfterApproval={switchAfterApproval && showPostApprovalModeToggle}
              isAutoTarget={isAutoTarget}
              showKbd={false}
              sending={sending}
              sendingLabel={approveSendingLabel}
              onClick={handleApprove}
            />
            <RejectButton className="flex-1" showKbd={false} sending={sending} sendingLabel={rejectSendingLabel} onClick={handleReject} />
          </div>
        </PermissionActionsLayout>

        {showPostApprovalModeToggle && (
          <button
            type="button"
            className={`flex h-7 w-full cursor-pointer items-center gap-1.5 rounded border px-2.5 text-xs transition-colors ${
              switchAfterApproval
                ? isAutoTarget
                  ? 'border-amber-500/50 bg-amber-500/10 text-amber-600 hover:bg-amber-500/20 dark:text-amber-500'
                  : 'border-purple-500/50 bg-purple-500/10 text-purple-600 hover:bg-purple-500/20 dark:text-purple-400'
                : isAutoTarget
                  ? 'border-border text-muted-foreground hover:bg-amber-500/10'
                  : 'border-border text-muted-foreground hover:bg-purple-500/10'
            }`}
            onClick={() => setSwitchAfterApproval((prev) => !prev)}
          >
            {switchAfterApproval
              ? <CheckCircle2 className={`size-3.5 shrink-0 ${isAutoTarget ? 'text-amber-600 dark:text-amber-400' : 'text-purple-600 dark:text-purple-400'}`} />
              : <Circle className="size-3.5 shrink-0 text-muted-foreground/40" />
            }
            <span className="flex min-w-0 items-center gap-1">
              <span>{t('chat.plan.switchTo')}</span>
              <span className={`inline-flex items-center gap-0.5 font-medium ${isAutoTarget ? 'text-amber-600 dark:text-amber-400' : 'text-purple-600 dark:text-purple-400'}`}>
                {isAutoTarget ? <Zap className="size-3" /> : <FastForward className="size-3" />}
                {t(isAutoTarget ? 'chat.plan.auto' : 'chat.plan.acceptEdits')}
              </span>
              <span>{t('chat.plan.afterApproval')}</span>
            </span>
            <Kbd variant="square" className="ml-auto">1</Kbd>
          </button>
        )}
      </div>
    </div>
  )
}

function ApproveButton({
  switchAfterApproval,
  isAutoTarget,
  showKbd,
  sending,
  sendingLabel,
  onClick,
  className = '',
}: {
  switchAfterApproval: boolean
  isAutoTarget: boolean
  showKbd: boolean
  /** The verdict in flight: disables the button; `approve` also marks it as sending. */
  sending: string | null
  sendingLabel: string
  onClick: () => void
  className?: string
}) {
  const { t } = useTranslation()
  const busy = sending === 'approve'
  const label = (content: ReactNode) => <PendingLabel pending={busy} label={sendingLabel}>{content}</PendingLabel>
  if (switchAfterApproval) {
    return (
      <Button
        size="sm"
        disabled={sending != null}
        aria-busy={busy || undefined}
        className={`h-7 cursor-pointer gap-1 px-3 text-xs text-white ${PENDING_BUTTON_CLASS} ${className} ${
          isAutoTarget
            ? 'bg-amber-600 hover:bg-amber-500'
            : 'bg-purple-600 hover:bg-purple-500'
        }`}
        onClick={onClick}
      >
        {label(<>
          {isAutoTarget ? <Zap className="size-3" /> : <FastForward className="size-3" />}
          {t(isAutoTarget ? 'chat.plan.approveAuto' : 'chat.plan.approveAccept')}
          {showKbd && (
            <Kbd
              variant="inline"
              className={`ml-1 ${isAutoTarget ? 'text-amber-200/80' : 'text-purple-200/80'}`}
            >↵</Kbd>
          )}
        </>)}
      </Button>
    )
  }
  return (
    <Button
      size="sm"
      disabled={sending != null}
      aria-busy={busy || undefined}
      className={`h-7 cursor-pointer gap-1 bg-success px-3 text-xs text-success-foreground hover:bg-success/90 ${PENDING_BUTTON_CLASS} ${className}`}
      onClick={onClick}
    >
      {label(<>
        <Check className="size-3" />
        {t('chat.plan.approve')}
        {showKbd && (
          <Kbd variant="inline" className="ml-1 text-success-foreground/70">↵</Kbd>
        )}
      </>)}
    </Button>
  )
}

function RejectButton({
  showKbd,
  showEnterWhenFocused = false,
  sending,
  sendingLabel,
  onClick,
  className = '',
}: {
  showKbd: boolean
  showEnterWhenFocused?: boolean
  sending: string | null
  sendingLabel: string
  onClick: () => void
  className?: string
}) {
  const { t } = useTranslation()
  const busy = sending === 'reject'
  return (
    <Button
      size="sm"
      disabled={sending != null}
      aria-busy={busy || undefined}
      className={`h-7 cursor-pointer gap-1 bg-destructive px-3 text-xs text-destructive-foreground hover:bg-destructive/90 ${PENDING_BUTTON_CLASS} ${className}`}
      onClick={onClick}
    >
      <PendingLabel pending={busy} label={sendingLabel}>
        <X className="size-3" />
        {t('chat.plan.reject')}
        {showKbd && (
          <Kbd variant="inline" className="ml-1 text-destructive-foreground/70">
            {showEnterWhenFocused ? '↵' : 'esc'}
          </Kbd>
        )}
      </PendingLabel>
    </Button>
  )
}

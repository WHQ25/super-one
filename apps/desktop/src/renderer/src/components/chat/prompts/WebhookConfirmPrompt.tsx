import { useCallback, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { KeyRound, Pencil, Plus, Trash2, Webhook } from 'lucide-react'
import type { PermissionRequest, WebhookConfirmPayload } from '@superone/shared/agent-types'
import { cn } from '@superone/ui/lib/utils'
import { ApproveRejectBar } from './PermissionActionBar'
import { usePermissionDecision } from './use-decision-action'

export function WebhookConfirmPrompt({
  payload,
  pending,
  onConfirm,
  onReject,
}: {
  payload: WebhookConfirmPayload
  pending?: string | null
  onConfirm: (secrets?: Record<string, string>) => void
  onReject: (feedback?: string) => void
}) {
  const { t } = useTranslation()
  const approveRef = useRef<HTMLButtonElement>(null)
  const rejectRef = useRef<HTMLButtonElement>(null)
  const feedbackRef = useRef<HTMLTextAreaElement>(null)
  const [feedback, setFeedback] = useState('')
  const [feedbackFocused, setFeedbackFocused] = useState(false)
  const [secrets, setSecrets] = useState<Record<string, string>>({})

  const op = payload.operation
  const items = payload.items ?? []
  const item = items[0]

  const Icon = op === 'delete' ? Trash2 : op === 'update' ? Pencil : Plus
  const iconClass = op === 'delete' ? 'text-destructive' : 'text-foreground'
  const title = op === 'delete'
    ? t('webhooks.confirm.deleteTitle', { count: items.length, defaultValue: `Delete ${items.length} webhook(s)` })
    : op === 'update'
      ? t('webhooks.confirm.updateTitle', { defaultValue: 'Update Webhook' })
      : t('webhooks.confirm.createTitle', { defaultValue: 'Create Webhook' })

  const handleConfirm = useCallback(() => {
    const filled = Object.fromEntries(
      Object.entries(secrets).filter(([, value]) => value.trim().length > 0),
    )
    onConfirm(Object.keys(filled).length > 0 ? filled : undefined)
  }, [onConfirm, secrets])

  return (
    <div className="mx-3 mb-1 flex min-h-0 flex-col">
      <div className="flex min-h-0 flex-col overflow-hidden rounded-lg border border-border bg-card p-3">
        <div className="mb-2 flex shrink-0 items-center gap-1.5 text-xs">
          <Icon className={cn('size-3.5 shrink-0', iconClass)} />
          <span className="font-medium text-foreground">{title}</span>
          {item?.hookId ? (
            <span className="ml-auto truncate font-mono text-[11px] text-muted-foreground">{item.hookId}</span>
          ) : null}
        </div>

        <div className="-mx-3 min-h-0 overflow-y-auto px-3">
          {op === 'delete' ? (
            <div className="mb-3 max-h-48 space-y-1 overflow-y-auto rounded border border-border/50 bg-muted/20 p-2">
              {items.map((entry, idx) => (
                <div key={entry.id ?? idx} className="flex items-center justify-between gap-2 text-xs">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <Webhook className="size-3 shrink-0 text-muted-foreground" />
                    <span className="truncate font-medium text-foreground">{entry.name}</span>
                  </span>
                  {entry.hookId ? (
                    <span className="shrink-0 font-mono text-[11px] text-muted-foreground">{entry.hookId}</span>
                  ) : null}
                </div>
              ))}
            </div>
          ) : item ? (
            <div className="mb-3 space-y-2 rounded-md border border-border/50 bg-muted/20 p-2.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-foreground">{item.name}</span>
                {item.methods?.length ? (
                  <span className="font-mono text-[11px] text-muted-foreground">{item.methods.join(', ')}</span>
                ) : null}
              </div>
              {item.description ? (
                <p className="text-[11px] text-muted-foreground">{item.description}</p>
              ) : null}
              {item.sourcePath ? (
                <div className="truncate font-mono text-[11px] text-muted-foreground" title={item.sourcePath}>
                  {item.sourcePath}
                </div>
              ) : null}
              {item.targets && item.targets.length > 0 ? (
                <div className="space-y-1 border-t border-border/40 pt-1.5">
                  <div className="text-[11px] text-muted-foreground">
                    {t('webhooks.targetsLabel', { defaultValue: 'Target Automations' })}
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {item.targets.map((target) => (
                      <span
                        key={target.key}
                        className="inline-flex items-center gap-1 rounded bg-background/80 px-1.5 py-0.5 text-[11px] text-foreground"
                      >
                        <code className="font-mono text-primary">{target.key}</code>
                        <span>→</span>
                        <span className="truncate">{target.automationName ?? target.automationId}</span>
                      </span>
                    ))}
                  </div>
                </div>
              ) : null}
              {item.script ? (
                <div className="space-y-1 border-t border-border/40 pt-1.5">
                  <div className="text-[11px] text-muted-foreground">
                    {t('webhooks.scriptLabel', { defaultValue: 'Handler Script (isolated worker thread)' })}
                  </div>
                  <pre className="max-h-48 overflow-auto rounded border border-border/50 bg-background/80 p-2 font-mono text-[11px] leading-relaxed text-foreground">
                    {item.script}
                  </pre>
                </div>
              ) : null}
              {item.secretNames && item.secretNames.length > 0 ? (
                <div className="space-y-1 border-t border-border/40 pt-1.5">
                  <div className="flex items-center gap-1 text-[11px] text-muted-foreground">
                    <KeyRound className="size-3 shrink-0" />
                    <span>{t('webhooks.confirm.secretsHint', { defaultValue: 'Secrets (optional, encrypted locally)' })}</span>
                  </div>
                  {item.secretNames.map((name) => (
                    <div key={name} className="flex items-center gap-2">
                      <span className="w-32 shrink-0 truncate font-mono text-[11px] text-muted-foreground">{name}</span>
                      <input
                        type="password"
                        autoComplete="off"
                        placeholder={t('webhooks.confirm.secretPlaceholder', { defaultValue: 'Leave blank if auto-generated or set later' })}
                        value={secrets[name] ?? ''}
                        onChange={(e) => setSecrets((prev) => ({ ...prev, [name]: e.target.value }))}
                        className="h-6 min-w-0 flex-1 rounded border border-border bg-background px-2 font-mono text-[11px] text-foreground placeholder:text-muted-foreground/60 focus:border-ring focus:outline-none"
                      />
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="shrink-0">
          <ApproveRejectBar
            approveRef={approveRef}
            rejectRef={rejectRef}
            feedbackRef={feedbackRef}
            pending={pending}
            onApprove={handleConfirm}
            onReject={() => onReject(feedback.trim() || undefined)}
            approveLabel={t('chat.permission.allow')}
            rejectLabel={t('chat.permission.deny')}
            feedback={{
              value: feedback,
              onChange: setFeedback,
              focused: feedbackFocused,
              onFocusChange: setFeedbackFocused,
            }}
          />
        </div>
      </div>
    </div>
  )
}

export function WebhookConfirmPromptContainer({ request }: { request: PermissionRequest }) {
  const { pending, respond } = usePermissionDecision(request.requestId)
  const payload = request.webhookConfirm

  const handleConfirm = useCallback((webhookSecrets?: Record<string, string>) => {
    const formAnswers: Record<string, unknown> = webhookSecrets ? { webhookSecrets } : {}
    void respond(true, { formAnswers })
  }, [respond])

  const handleReject = useCallback((feedback?: string) => {
    void respond(false, { reason: feedback, formAnswers: feedback ? { feedback } : {} })
  }, [respond])

  if (!payload) return null
  return (
    <WebhookConfirmPrompt
      payload={payload}
      pending={pending}
      onConfirm={handleConfirm}
      onReject={handleReject}
    />
  )
}

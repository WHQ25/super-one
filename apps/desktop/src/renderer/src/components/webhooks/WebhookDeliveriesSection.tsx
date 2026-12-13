import { useState } from 'react'
import { Activity, ChevronDown, ChevronRight } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { WebhookDeliveryRecord } from '@superone/shared/agent-types'
import { cn } from '@superone/ui/lib/utils'

function statusClass(status: WebhookDeliveryRecord['status']): string {
  switch (status) {
    case 'triggered':
    case 'ok':
      return 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
    case 'ignored':
    case 'deduplicated':
      return 'bg-muted text-muted-foreground'
    case 'throttled':
      return 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
    default:
      return 'bg-destructive/15 text-destructive'
  }
}

export function WebhookDeliveriesSection({
  deliveries,
}: {
  deliveries: WebhookDeliveryRecord[]
}) {
  const { t } = useTranslation()
  const [expandedId, setExpandedId] = useState<string | null>(null)

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <Activity className="size-3.5 shrink-0" />
        <span>{t('webhooks.deliveriesTitle', { defaultValue: 'Recent Deliveries' })}</span>
      </div>
      {deliveries.length === 0 ? (
        <div className="text-xs text-muted-foreground/70">
          {t('webhooks.noDeliveries', { defaultValue: 'No incoming deliveries recorded yet.' })}
        </div>
      ) : (
        <div className="space-y-1">
          {deliveries.map((entry) => {
            const open = expandedId === entry.deliveryId
            return (
              <div key={entry.deliveryId} className="rounded-md border border-border/50 bg-muted/20 text-xs">
                <button
                  type="button"
                  onClick={() => setExpandedId(open ? null : entry.deliveryId)}
                  className="flex w-full cursor-pointer items-center gap-2 px-2.5 py-1.5 text-left hover:bg-muted/40"
                >
                  {open ? <ChevronDown className="size-3 shrink-0 text-muted-foreground" /> : <ChevronRight className="size-3 shrink-0 text-muted-foreground" />}
                  <span className={cn('rounded px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase', statusClass(entry.status))}>
                    {entry.status}
                  </span>
                  <span className="font-mono text-[11px] text-foreground">{entry.method} {entry.httpStatus}</span>
                  <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">
                    {entry.summary ?? entry.reason ?? entry.deliveryId}
                  </span>
                  <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                    {entry.durationMs}ms
                  </span>
                </button>
                {open ? (
                  <div className="space-y-1.5 border-t border-border/40 px-2.5 py-2 text-[11px]">
                    <div className="flex items-center justify-between text-muted-foreground">
                      <span>ID: <code className="font-mono text-foreground">{entry.deliveryId}</code></span>
                      <span className="font-mono">{entry.receivedAt}</span>
                    </div>
                    {entry.reason ? (
                      <div className="text-muted-foreground">Reason: <span className="text-foreground">{entry.reason}</span></div>
                    ) : null}
                    {entry.triggeredTargets && entry.triggeredTargets.length > 0 ? (
                      <div className="flex flex-wrap gap-1">
                        {entry.triggeredTargets.map((target, idx) => (
                          <span key={idx} className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-foreground">
                            {target.targetKey ?? target.automationId}: {target.status}{target.reason ? ` (${target.reason})` : ''}
                          </span>
                        ))}
                      </div>
                    ) : null}
                    {entry.logs && entry.logs.length > 0 ? (
                      <pre className="max-h-28 overflow-auto whitespace-pre-wrap rounded bg-muted/60 p-2 font-mono text-[10px] text-foreground">
                        {entry.logs.join('\n')}
                      </pre>
                    ) : null}
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

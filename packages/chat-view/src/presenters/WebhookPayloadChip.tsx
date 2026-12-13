import { useMemo, useState } from 'react'
import { Check, Copy, Webhook } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { WebhookTriggerMessageMeta } from '@superone/shared/agent-types'
import { Popover, PopoverContent, PopoverTrigger } from '@superone/ui/components/ui/popover'

function formatPayload(payload: unknown): string | null {
  if (payload === undefined) return null
  if (typeof payload === 'string') return payload
  try {
    return JSON.stringify(payload, null, 2)
  } catch {
    return String(payload)
  }
}

export function WebhookPayloadChip({ trigger }: { trigger: WebhookTriggerMessageMeta }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [copied, setCopied] = useState(false)

  const formattedPayload = useMemo(() => formatPayload(trigger.payload), [trigger.payload])
  const chipLabel = trigger.summary?.trim() || t('chat.webhook.payloadChip')

  const copyPayload = () => {
    if (!formattedPayload) return
    void navigator.clipboard.writeText(formattedPayload).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    })
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="group inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-md bg-muted/40 px-2 py-1 text-sm text-foreground/85 whitespace-nowrap select-none transition-colors hover:bg-background/70 hover:text-foreground"
        >
          <Webhook className="size-3 shrink-0 text-primary/60 transition-colors group-hover:text-primary/90" />
          <span className="min-w-0 max-w-55 truncate">{chipLabel}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        className="w-[30rem] max-w-[calc(100vw-2rem)] p-3"
        onOpenAutoFocus={(e) => e.preventDefault()}
      >
        <div className="mb-2 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
            <Webhook className="size-3 text-primary/60" />
            <span>{t('chat.webhook.popoverTitle')}</span>
          </div>
          {formattedPayload ? (
            <button
              type="button"
              onClick={copyPayload}
              aria-label={t('common.copy')}
              className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
            </button>
          ) : null}
        </div>
        <div className="mb-2 space-y-1 rounded-md bg-muted/50 px-2.5 py-2 text-[11px]">
          {trigger.webhookName ? (
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted-foreground">Webhook</span>
              <span className="truncate font-medium text-foreground">{trigger.webhookName}</span>
            </div>
          ) : null}
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground">{t('chat.webhook.deliveryId')}</span>
            <code className="truncate font-mono text-foreground">{trigger.deliveryId}</code>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground">{t('chat.webhook.receivedAt')}</span>
            <span className="truncate font-mono text-foreground">{trigger.receivedAt}</span>
          </div>
          {trigger.summary ? (
            <div className="flex items-start justify-between gap-2">
              <span className="shrink-0 text-muted-foreground">{t('chat.webhook.summary')}</span>
              <span className="text-right text-foreground">{trigger.summary}</span>
            </div>
          ) : null}
        </div>
        <div className="text-[11px] font-medium text-muted-foreground mb-1">
          {t('chat.webhook.payload')}
        </div>
        {formattedPayload !== null ? (
          <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted p-2.5 font-mono text-xs leading-relaxed text-foreground">
            {formattedPayload}
          </pre>
        ) : (
          <div className="rounded-md bg-muted px-2.5 py-2 text-xs text-muted-foreground">
            {t('chat.webhook.emptyPayload')}
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}

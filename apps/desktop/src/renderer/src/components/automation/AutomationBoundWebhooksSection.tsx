import { ArrowUpRight, Webhook as WebhookIcon } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { Webhook } from '@superone/shared/agent-types'
import { useScrollEdgeFade } from '@superone/ui/lib/use-scroll-edge-fade'
import { openWebhooksTab } from '@/lib/activity/activity-panel-api'

export function AutomationBoundWebhooksSection({
  boundWebhooks,
  onOpenWebhooks,
}: {
  boundWebhooks: Webhook[]
  onOpenWebhooks: () => void
}) {
  const { t } = useTranslation()
  const listFade = useScrollEdgeFade<HTMLDivElement>()

  const handleOpenWebhook = (webhookId: string) => {
    onOpenWebhooks()
    openWebhooksTab(webhookId)
  }

  return (
    <div className="flex flex-col text-xs" data-testid="automation-bound-webhooks">
      <div
        ref={listFade}
        className="scroll-edge-fade-y max-h-55 overflow-y-auto overscroll-contain px-1.5 py-1.5"
        data-slot="webhook-list"
      >
        {boundWebhooks.length === 0 ? (
          <div className="px-2 py-2 text-xs text-muted-foreground">
            {t('webhooks.noBoundWebhooks', {
              defaultValue: 'No webhooks target this automation. Configure targets in the Webhooks panel.',
            })}
          </div>
        ) : (
          boundWebhooks.map((wh) => (
            <button
              key={wh.id}
              type="button"
              onClick={() => handleOpenWebhook(wh.id)}
              className="group/webhook-row flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent"
            >
              <WebhookIcon className="size-3 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate font-medium text-foreground">{wh.name}</span>
              <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                {wh.methods.join(', ')}
              </span>
              {!wh.enabled ? (
                <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground">
                  {t('resources.automation.enabledOff')}
                </span>
              ) : null}
              <ArrowUpRight className="size-3 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/webhook-row:opacity-100" />
            </button>
          ))
        )}
      </div>
    </div>
  )
}

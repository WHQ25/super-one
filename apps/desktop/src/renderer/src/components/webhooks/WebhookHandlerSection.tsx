import { Code2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { Automation, WebhookSource, WebhookTarget } from '@superone/shared/agent-types'
import { WebhookSourceFileCard } from './WebhookSourceFileCard'
import { WebhookTargetsSection } from './WebhookTargetsSection'

export function WebhookHandlerSection({
  hostConnectionId = 'local',
  script,
  deployedScript,
  dirty,
  source,
  targets,
  automations,
  onScriptChange,
  onTargetsChange,
}: {
  hostConnectionId?: string
  script: string
  deployedScript?: string
  dirty?: boolean
  source?: WebhookSource
  targets: WebhookTarget[]
  automations: Automation[]
  onScriptChange: (next: string) => void
  onTargetsChange: (next: WebhookTarget[]) => void
}) {
  const { t } = useTranslation()

  return (
    <div className="space-y-3 rounded-lg border border-border/60 bg-muted/20 p-3" data-testid="webhook-handler-section">
      <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <Code2 className="size-3.5 shrink-0" />
        <span>{t('webhooks.handlerTitle', { defaultValue: 'Request Handler' })}</span>
      </div>

      <div className="border-t border-border/50 pt-3">
        <WebhookTargetsSection
          hostConnectionId={hostConnectionId}
          targets={targets}
          automations={automations}
          onChange={onTargetsChange}
        />
      </div>

      <div className="space-y-1.5">
        <WebhookSourceFileCard
          testId="webhook-handler-row"
          filePath={source?.handlerFile}
          isLocal={hostConnectionId === 'local'}
          fallbackName="handler.mjs"
          script={script}
          deployedScript={deployedScript}
          dirty={dirty}
          onChange={onScriptChange}
          targets={targets}
          automations={automations}
          emptyText={t('webhooks.handlerEmpty', { defaultValue: 'Handler is empty.' })}
        />
        <p className="text-[11px] text-muted-foreground">
          {t('webhooks.fileHint', {
            defaultValue: 'Edit this file to change the handler. Save to deploy changes.',
          })}
        </p>
      </div>
    </div>
  )
}

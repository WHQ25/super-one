import { useTranslation } from 'react-i18next'
import { Webhook } from 'lucide-react'
import { cn } from '@superone/ui/lib/utils'
import { decode as toonDecode } from '@toon-format/toon'
import { ExpandableToolRow } from './ToolRow'

function WebhookGlyph({ className }: { className?: string }) {
  return <Webhook className={cn('size-3 shrink-0 text-muted-foreground', className)} />
}

export type WebhookToolName =
  | 'webhook_list'
  | 'webhook_apply'
  | 'webhook_delete'

export interface WebhookToolBlockPresenterProps {
  toolName: WebhookToolName
  params: Record<string, unknown>
  result?: string | null
  isStreaming?: boolean
  isError?: boolean
  isDenied?: boolean
  allowExpand?: boolean
  onOpenWebhook?: (webhook: Record<string, unknown>) => void
}

function tryParseJson(text: string | null | undefined): unknown {
  if (!text) return null
  const trimmed = text.trim()
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null
  try {
    return JSON.parse(trimmed)
  } catch {
    return null
  }
}

function tryParseToon(text: string | null | undefined): unknown {
  if (!text) return null
  try {
    return toonDecode(text)
  } catch {
    return null
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function parseResult(text: string | null | undefined): Record<string, unknown> | null {
  return asRecord(tryParseJson(text)) ?? asRecord(tryParseToon(text))
}

function resultTone(
  isDenied: boolean,
  isError: boolean,
  resultStatus?: string,
): 'default' | 'error' | 'warning' | 'denied' {
  if (isDenied) return 'denied'
  if (resultStatus === 'rejected' || resultStatus === 'cancelled') return 'denied'
  if (isError || resultStatus === 'error') return 'error'
  return 'default'
}

function FieldRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline gap-2">
      <span className="w-20 shrink-0 text-muted-foreground">{label}</span>
      <span className="min-w-0 flex-1 break-words text-foreground">{value}</span>
    </div>
  )
}

function formatMethods(value: unknown): string {
  const methods = asArray(value).filter((m): m is string => typeof m === 'string' && m.length > 0)
  return methods.join(', ')
}

function formatTargets(value: unknown): string {
  const targets = asArray(value)
    .map(asRecord)
    .filter((t): t is Record<string, unknown> => Boolean(t))
  if (targets.length === 0) return ''
  return targets
    .map((t) => {
      const key = typeof t.key === 'string' ? t.key : ''
      const autoName = typeof t.automationName === 'string' ? t.automationName : ''
      if (key && autoName) return `${key} → ${autoName}`
      return key || autoName || (typeof t.automationId === 'string' ? t.automationId : '')
    })
    .filter(Boolean)
    .join(', ')
}

function sourcePath(webhook: Record<string, unknown>): string {
  const source = asRecord(webhook.source)
  return typeof source?.path === 'string' ? source.path : ''
}

function WebhookChip({
  webhook,
  name,
  onOpenWebhook,
}: {
  webhook: Record<string, unknown>
  name: string
  onOpenWebhook?: (webhook: Record<string, unknown>) => void
}) {
  const content = (
    <>
      <Webhook className="size-3 shrink-0 text-primary" />
      <span className="truncate">{name}</span>
    </>
  )
  if (!onOpenWebhook) {
    return (
      <span className="inline-flex min-w-0 max-w-60 items-center gap-1 rounded-full border border-border/60 bg-muted/40 px-2 py-0.5 text-[11px] font-medium text-foreground">
        {content}
      </span>
    )
  }
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation()
        onOpenWebhook(webhook)
      }}
      className="inline-flex min-w-0 max-w-60 cursor-pointer items-center gap-1 rounded-full border border-border/60 bg-muted/40 px-2 py-0.5 text-[11px] font-medium text-foreground transition-colors hover:bg-muted/80"
    >
      {content}
    </button>
  )
}

export function WebhookToolBlockPresenter({
  toolName,
  params,
  result,
  isStreaming = false,
  isError = false,
  isDenied = false,
  allowExpand = true,
  onOpenWebhook,
}: WebhookToolBlockPresenterProps) {
  const { t } = useTranslation()
  const w = 'chat.toolBlock.webhook'
  const rec = parseResult(result)
  const resultStatus = typeof rec?.status === 'string' ? rec.status : ''
  const tone = resultTone(isDenied, isError, resultStatus)
  const canShowExpand = allowExpand !== false

  const fieldLabels = {
    name: t(`${w}.fields.name`),
    methods: t(`${w}.fields.methods`),
    path: t(`${w}.fields.path`),
    targets: t(`${w}.fields.targets`),
    status: t(`${w}.fields.status`),
    url: t(`${w}.fields.url`),
    enabled: t(`${w}.enabled`),
    disabled: t(`${w}.disabled`),
  }

  if (toolName === 'webhook_list') {
    const singleId = typeof params.id === 'string' && params.id.trim() ? params.id.trim() : undefined
    const detail = asRecord(rec?.webhook)
    const rows = asArray(rec?.webhooks)
      .map(asRecord)
      .filter((item): item is Record<string, unknown> => Boolean(item))

    if (singleId || detail) {
      const name = typeof detail?.name === 'string' ? detail.name : ''
      const methods = detail ? formatMethods(detail.methods) : ''
      const path = detail ? sourcePath(detail) : ''
      const targets = detail ? formatTargets(detail.targets) : ''
      const url = typeof detail?.webhookUrl === 'string' ? detail.webhookUrl : ''
      const label = isStreaming
        ? t(`${w}.readingWebhook`)
        : tone === 'default'
          ? t(`${w}.webhookDetail`)
          : t(`${w}.readWebhook`)
      const summary = tone === 'error' && typeof rec?.message === 'string'
        ? rec.message
        : name || singleId
      const expandable = canShowExpand && Boolean(detail)
      return (
        <ExpandableToolRow
          icon={<WebhookGlyph />}
          label={label}
          summary={summary}
          streaming={isStreaming}
          tone={tone}
          expandable={expandable}
        >
          {detail ? (
            <div className="space-y-1 text-xs">
              {name ? <FieldRow label={fieldLabels.name} value={name} /> : null}
              <FieldRow label={fieldLabels.status} value={detail.enabled === true ? fieldLabels.enabled : fieldLabels.disabled} />
              {methods ? <FieldRow label={fieldLabels.methods} value={methods} /> : null}
              {path ? <FieldRow label={fieldLabels.path} value={path} /> : null}
              {targets ? <FieldRow label={fieldLabels.targets} value={targets} /> : null}
              {url ? <FieldRow label={fieldLabels.url} value={url} /> : null}
            </div>
          ) : null}
        </ExpandableToolRow>
      )
    }

    const total = typeof rec?.total === 'number' ? rec.total : rows.length
    const label = isStreaming
      ? t(`${w}.listingWebhooks`)
      : tone === 'default'
        ? t(`${w}.webhooksListed`)
        : t(`${w}.listWebhooks`)
    const summary = isStreaming
      ? undefined
      : tone === 'error' && typeof rec?.message === 'string'
        ? rec.message
        : tone === 'default'
          ? total === 0 ? t(`${w}.empty`) : t(`${w}.webhookCount`, { count: total })
          : undefined
    const expandable = canShowExpand && rows.length > 0

    return (
      <ExpandableToolRow
        icon={<WebhookGlyph />}
        label={label}
        summary={summary}
        streaming={isStreaming}
        tone={tone}
        expandable={expandable}
      >
        <ul className="space-y-1.5">
          {rows.map((r, i) => {
            const name = typeof r.name === 'string' ? r.name : '—'
            const methods = formatMethods(r.methods)
            const path = sourcePath(r)
            const enabled = r.enabled === true
            return (
              <li key={typeof r.id === 'string' ? r.id : i} className="rounded bg-muted/30 px-2 py-1.5">
                <div className="font-medium text-foreground">{name}</div>
                <div className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                  <span>{enabled ? fieldLabels.enabled : fieldLabels.disabled}</span>
                  {methods ? <span>{methods}</span> : null}
                  {path ? <span>{path}</span> : null}
                </div>
              </li>
            )
          })}
        </ul>
      </ExpandableToolRow>
    )
  }

  if (toolName === 'webhook_apply') {
    const action = typeof params.action === 'string' ? params.action : String(rec?.action ?? 'create')
    const webhook = asRecord(rec?.webhook)
    const nameFromResult = typeof webhook?.name === 'string' ? webhook.name : ''
    const nameFromParams = typeof params.name === 'string' ? params.name : ''
    const pathFromParams = typeof params.path === 'string' ? params.path : ''
    const name = nameFromResult || nameFromParams || pathFromParams
    const enabledOnly =
      action === 'update'
      && typeof params.enabled === 'boolean'
      && params.name === undefined
      && params.description === undefined
      && params.methods === undefined
      && params.secretNames === undefined
      && params.targets === undefined
      && params.timeoutMs === undefined
      && params.cooldownSeconds === undefined
      && params.path === undefined
      && params.secrets === undefined
      && params.generateSecrets === undefined
      && params.rotateHookId === undefined

    const applyKind: 'create' | 'update' | 'enable' | 'disable' = enabledOnly
      ? (params.enabled === false ? 'disable' : 'enable')
      : action === 'update'
        ? 'update'
        : 'create'
    const actionLabelKey = {
      create: `${w}.createWebhook`,
      update: `${w}.updateWebhook`,
      enable: `${w}.enableWebhook`,
      disable: `${w}.disableWebhook`,
    }[applyKind]

    let label = action === 'update' ? t(`${w}.webhookUpdated`) : t(`${w}.webhookCreated`)
    let summary: string | undefined = name || undefined

    if (isDenied || resultStatus === 'rejected' || resultStatus === 'cancelled') {
      label = t(actionLabelKey)
    } else if (isStreaming) {
      if (enabledOnly) {
        label = params.enabled === false ? t(`${w}.confirmingDisable`) : t(`${w}.confirmingEnable`)
      } else {
        label = action === 'update' ? t(`${w}.confirmingUpdate`) : t(`${w}.confirmingCreate`)
      }
    } else if (isError || resultStatus === 'error') {
      label = t(actionLabelKey)
      summary = typeof rec?.message === 'string' ? rec.message : name || undefined
    } else if (enabledOnly) {
      const on = webhook?.enabled === true || params.enabled === true
      label = on ? t(`${w}.webhookEnabled`) : t(`${w}.webhookDisabled`)
    }

    const isSuccess = tone === 'default' && !isStreaming && !isError && !isDenied && !!webhook
    const chipNode = isSuccess && name
      ? <WebhookChip webhook={webhook} name={name} onOpenWebhook={onOpenWebhook} />
      : summary
    const methods = webhook ? formatMethods(webhook.methods) : ''
    const path = webhook ? sourcePath(webhook) : ''
    const targets = webhook ? formatTargets(webhook.targets) : ''
    const url = typeof webhook?.webhookUrl === 'string' ? webhook.webhookUrl : ''
    const expandable = canShowExpand && Boolean(webhook && (methods || path || targets || url))

    return (
      <ExpandableToolRow
        icon={<WebhookGlyph />}
        label={label}
        summary={chipNode}
        streaming={isStreaming}
        tone={tone}
        expandable={expandable}
      >
        {webhook ? (
          <div className="space-y-1 text-xs">
            {name ? <FieldRow label={fieldLabels.name} value={name} /> : null}
            {methods ? <FieldRow label={fieldLabels.methods} value={methods} /> : null}
            {path ? <FieldRow label={fieldLabels.path} value={path} /> : null}
            {targets ? <FieldRow label={fieldLabels.targets} value={targets} /> : null}
            {url ? <FieldRow label={fieldLabels.url} value={url} /> : null}
          </div>
        ) : null}
      </ExpandableToolRow>
    )
  }

  const deleted = asArray(rec?.deleted).map(asRecord).filter((d): d is Record<string, unknown> => Boolean(d))
  const notFound = asArray(rec?.notFound).filter((item): item is string => typeof item === 'string')
  const label = isStreaming
    ? t(`${w}.confirmingDelete`)
    : tone !== 'default'
      ? t(`${w}.deleteWebhooks`)
      : deleted.length === 0
        ? t(`${w}.nothingDeleted`)
        : notFound.length > 0
          ? t(`${w}.webhooksDeletedPartial`)
          : t(`${w}.webhooksDeleted`)
  const summary = isStreaming
    ? undefined
    : tone === 'error' && typeof rec?.message === 'string'
      ? rec.message
      : deleted.length > 0 && notFound.length > 0
        ? t(`${w}.partialDeleteSummary`, { deleted: deleted.length, failed: notFound.length })
        : deleted.length === 1 && typeof deleted[0]?.name === 'string'
          ? deleted[0].name
          : deleted.length > 1
            ? t(`${w}.webhookCount`, { count: deleted.length })
            : undefined
  const expandable = canShowExpand && (deleted.length > 0 || notFound.length > 0)

  return (
    <ExpandableToolRow
      icon={<WebhookGlyph />}
      label={label}
      summary={summary}
      streaming={isStreaming}
      tone={tone}
      expandable={expandable}
    >
      <div className="space-y-2">
        {deleted.length > 0 ? (
          <div>
            <div className="mb-1 text-xs font-medium text-muted-foreground">{t(`${w}.deletedSection`)}</div>
            <ul className="space-y-0.5">
              {deleted.map((d, i) => (
                <li key={typeof d.id === 'string' ? d.id : i} className="text-foreground">
                  {typeof d.name === 'string' ? d.name : typeof d.id === 'string' ? d.id : '—'}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {notFound.length > 0 ? (
          <div>
            <div className="mb-1 text-xs font-medium text-muted-foreground">{t(`${w}.failedSection`)}</div>
            <ul className="space-y-0.5">
              {notFound.map((id) => (
                <li key={id} className="font-mono text-xs text-warning">{id}</li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </ExpandableToolRow>
  )
}

export function isWebhookToolName(name: string): name is WebhookToolName {
  return (
    name === 'webhook_list'
    || name === 'webhook_apply'
    || name === 'webhook_delete'
  )
}

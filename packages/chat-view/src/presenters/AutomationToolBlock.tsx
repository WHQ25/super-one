/**
 * Chat tool UI for SuperOne automation MCP tools:
 * automation_list / automation_apply / automation_delete
 *
 * Label casing mirrors collab / archive:
 * - Streaming: sentence case + …
 * - Done primary: Title Case (EN)
 */

import { useTranslation } from 'react-i18next'
import {
  CalendarClock,
} from 'lucide-react'
import { cn } from '@superone/ui/lib/utils'
import { decode as toonDecode } from '@toon-format/toon'
import { ExpandableToolRow } from './ToolRow'

/** Product glyph for all automation tool rows (sidebar / confirm parity). */
function AutomationIcon({ className }: { className?: string }) {
  return <CalendarClock className={cn('size-3 shrink-0 text-muted-foreground', className)} />
}

export type AutomationToolName =
  | 'automation_list'
  | 'automation_apply'
  | 'automation_delete'
  | 'webhook_test'

export interface AutomationToolBlockPresenterProps {
  toolName: AutomationToolName
  params: Record<string, unknown>
  result?: string | null
  isStreaming?: boolean
  isError?: boolean
  isDenied?: boolean
  allowExpand?: boolean
  onOpenAutomation?: (automation: Record<string, unknown>) => void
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

function ListBody({
  rows,
  fields,
}: {
  rows: Array<Record<string, unknown>>
  fields: { name: string; schedule: string; status: string; enabled: string; disabled: string }
}) {
  if (rows.length === 0) return null
  return (
    <ul className="space-y-1.5">
      {rows.map((r, i) => {
        const name = typeof r.name === 'string' ? r.name : '—'
        const schedule = typeof r.schedule === 'string'
          ? r.schedule
          : typeof r.scheduleSummary === 'string'
            ? r.scheduleSummary
            : ''
        const enabled = r.enabled === true
        const status = typeof r.lastRunStatus === 'string' ? r.lastRunStatus : ''
        return (
          <li key={typeof r.id === 'string' ? r.id : i} className="rounded bg-muted/30 px-2 py-1.5">
            <div className="font-medium text-foreground">{name}</div>
            <div className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
              <span>{enabled ? fields.enabled : fields.disabled}</span>
              {schedule ? <span>{fields.schedule}: {schedule}</span> : null}
              {status ? <span>{fields.status}: {status}</span> : null}
            </div>
          </li>
        )
      })}
    </ul>
  )
}

export function AutomationToolBlockPresenter({
  toolName,
  params,
  result,
  isStreaming = false,
  isError = false,
  isDenied = false,
  allowExpand = true,
  onOpenAutomation,
}: AutomationToolBlockPresenterProps) {
  const { t } = useTranslation()
  const a = 'chat.toolBlock.automation'
  const rec = parseResult(result)
  const resultStatus = typeof rec?.status === 'string' ? rec.status : ''
  const tone = resultTone(isDenied, isError, resultStatus)
  const canShowExpand = allowExpand !== false

  const fieldLabels = {
    name: t(`${a}.fields.name`),
    schedule: t(`${a}.fields.schedule`),
    status: t(`${a}.fields.status`),
    enabled: t(`${a}.enabled`),
    disabled: t(`${a}.disabled`),
    prompt: t(`${a}.fields.prompt`),
    agent: t(`${a}.fields.agent`),
    runTarget: t(`${a}.fields.runTarget`),
  }
  const runTargetValue = (value: unknown) => t(value === 'home' ? `${a}.runTargetHome` : `${a}.runTargetIsolated`)

  // ---------- automation_list ----------
  if (toolName === 'automation_list') {
    const detail = asRecord(rec?.automation)
    const rows = detail
      ? [detail]
      : asArray(rec?.automations).map((r) => asRecord(r) ?? {})
    const count = typeof rec?.count === 'number'
      ? rec.count
      : typeof rec?.total === 'number'
        ? rec.total
        : rows.length
    const query = typeof params.query === 'string' ? params.query : ''
    const id = typeof params.id === 'string' ? params.id : ''

    let label = t(`${a}.automationsListed`)
    let summary: string | undefined

    if (isDenied || resultStatus === 'rejected' || resultStatus === 'cancelled') {
      label = id ? t(`${a}.readAutomation`) : t(`${a}.listAutomations`)
      summary = query ? `“${query}”` : undefined
    } else if (isStreaming) {
      label = id ? t(`${a}.readingAutomation`) : t(`${a}.listingAutomations`)
      if (query) summary = `“${query}”`
    } else if (isError || resultStatus === 'error') {
      label = id ? t(`${a}.readAutomation`) : t(`${a}.listAutomations`)
      summary = typeof rec?.message === 'string' ? rec.message : undefined
    } else if (detail) {
      label = t(`${a}.automationDetail`)
      summary = typeof detail.name === 'string' ? detail.name : undefined
    } else {
      label = t(`${a}.automationsListed`)
      summary = count === 0
        ? t(`${a}.empty`)
        : t(`${a}.automationCount`, { count })
    }

    const expandable = canShowExpand && tone === 'default' && rows.length > 0

    return (
      <ExpandableToolRow
        icon={<AutomationIcon />}
        label={label}
        summary={summary}
        streaming={isStreaming}
        tone={tone}
        expandable={expandable}
      >
        {detail ? (
          <div className="space-y-1">
            {typeof detail.name === 'string' ? <FieldRow label={fieldLabels.name} value={detail.name} /> : null}
            {typeof detail.scheduleSummary === 'string' || typeof detail.schedule === 'string' ? (
              <FieldRow
                label={fieldLabels.schedule}
                value={
                  typeof detail.scheduleSummary === 'string'
                    ? detail.scheduleSummary
                    : formatLooseSchedule(detail.schedule)
                }
              />
            ) : null}
            {asRecord(detail.agentConfig)?.type ? (
              <FieldRow label={fieldLabels.agent} value={String(asRecord(detail.agentConfig)!.type)} />
            ) : null}
            {typeof detail.botId === 'string' ? <FieldRow label={fieldLabels.runTarget} value={runTargetValue(detail.runTarget)} /> : null}
            {typeof detail.prompt === 'string' ? (
              <FieldRow
                label={fieldLabels.prompt}
                value={detail.prompt.length > 200 ? `${detail.prompt.slice(0, 200)}…` : detail.prompt}
              />
            ) : null}
          </div>
        ) : (
          <ListBody rows={rows} fields={fieldLabels} />
        )}
      </ExpandableToolRow>
    )
  }

  // ---------- automation_apply ----------
  if (toolName === 'automation_apply') {
    const action = typeof params.action === 'string' ? params.action : String(rec?.action ?? 'create')
    const auto = asRecord(rec?.automation)
    const nameFromResult = typeof auto?.name === 'string' ? auto.name : ''
    const nameFromParams = typeof params.name === 'string' ? params.name : ''
    const name = nameFromResult || nameFromParams
    const enabledOnly =
      action === 'update'
      && typeof params.enabled === 'boolean'
      && params.name === undefined
      && params.prompt === undefined
      && params.schedule === undefined
      && params.agentConfig === undefined

    /** create | update | enable | disable — drives Title Case done/reject labels. */
    const applyKind: 'create' | 'update' | 'enable' | 'disable' = enabledOnly
      ? (params.enabled === false ? 'disable' : 'enable')
      : action === 'update'
        ? 'update'
        : 'create'
    const actionLabelKey = {
      create: `${a}.createAutomation`,
      update: `${a}.updateAutomation`,
      enable: `${a}.enableAutomation`,
      disable: `${a}.disableAutomation`,
    }[applyKind]

    let label = action === 'update' ? t(`${a}.automationUpdated`) : t(`${a}.automationCreated`)
    let summary: string | undefined = name || undefined

    if (isDenied || resultStatus === 'rejected') {
      label = t(actionLabelKey)
      if (name) summary = name
    } else if (isStreaming) {
      // Full tool call includes HITL confirm — streaming = waiting for user or apply.
      if (enabledOnly) {
        label = params.enabled === false ? t(`${a}.confirmingDisable`) : t(`${a}.confirmingEnable`)
      } else {
        label = action === 'update' ? t(`${a}.confirmingUpdate`) : t(`${a}.confirmingCreate`)
      }
      if (name) summary = name
    } else if (isError || resultStatus === 'error') {
      label = t(actionLabelKey)
      summary = typeof rec?.message === 'string' ? rec.message : name || undefined
    } else if (resultStatus === 'cancelled') {
      label = t(actionLabelKey)
      if (name) summary = name
    } else if (enabledOnly) {
      const on = auto?.enabled === true || params.enabled === true
      label = on ? t(`${a}.automationEnabled`) : t(`${a}.automationDisabled`)
    }

    const isSuccess =
      tone === 'default'
      && !isStreaming
      && !isError
      && !isDenied
      && resultStatus !== 'rejected'
      && resultStatus !== 'cancelled'
      && !!auto

    const chipNode = isSuccess && name ? (
      onOpenAutomation ? (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation()
            onOpenAutomation(auto)
          }}
          className="inline-flex min-w-0 max-w-60 cursor-pointer items-center gap-1 rounded-full border border-border/60 bg-muted/40 px-2 py-0.5 text-[11px] font-medium text-foreground transition-colors hover:bg-muted/80"
        >
          <CalendarClock className="size-3 shrink-0 text-primary" />
          <span className="truncate">{name}</span>
        </button>
      ) : (
        <span className="inline-flex min-w-0 max-w-60 items-center gap-1 rounded-full border border-border/60 bg-muted/40 px-2 py-0.5 text-[11px] font-medium text-foreground">
          <CalendarClock className="size-3 shrink-0 text-primary" />
          <span className="truncate">{name}</span>
        </span>
      )
    ) : summary

    return (
      <ExpandableToolRow
        icon={<AutomationIcon />}
        label={label}
        summary={chipNode}
        streaming={isStreaming}
        tone={tone}
        expandable={false}
      />
    )
  }

  if (toolName === 'webhook_test') {
    const httpReply = asRecord(rec?.httpReply)
    const triggeredTargets = asArray(rec?.triggeredTargets)
    const logs = asArray(rec?.logs).filter((line): line is string => typeof line === 'string')
    const statusCode = typeof httpReply?.status === 'number' ? httpReply.status : undefined
    const durationMs = typeof rec?.durationMs === 'number' ? rec.durationMs : undefined
    const errorMsg = typeof rec?.error === 'string' ? rec.error : typeof rec?.message === 'string' ? rec.message : undefined

    const label = isStreaming ? 'Testing webhook script…' : 'Webhook Script Test'
    let summary: string | undefined
    if (isError || resultStatus === 'error') {
      summary = errorMsg ?? 'Script error'
    } else if (statusCode !== undefined) {
      summary = triggeredTargets.length > 0
        ? `HTTP ${statusCode} · ${triggeredTargets.length} trigger(s)`
        : `HTTP ${statusCode}`
    }

    const expandable = canShowExpand && Boolean(httpReply || errorMsg || logs.length > 0 || triggeredTargets.length > 0)
    return (
      <ExpandableToolRow
        icon={<AutomationIcon />}
        label={label}
        summary={summary}
        streaming={isStreaming}
        tone={tone}
        expandable={expandable}
      >
        <div className="space-y-1.5 text-xs">
          {statusCode !== undefined ? <FieldRow label="HTTP" value={String(statusCode)} /> : null}
          {triggeredTargets.length > 0 ? <FieldRow label="Triggers" value={String(triggeredTargets.length)} /> : null}
          {durationMs !== undefined ? <FieldRow label="Duration" value={`${durationMs}ms`} /> : null}
          {errorMsg ? <FieldRow label="Error" value={errorMsg} /> : null}
          {logs.length > 0 ? (
            <pre className="max-h-32 overflow-auto rounded bg-muted/50 p-1.5 font-mono text-[11px] text-foreground">
              {logs.join('\n')}
            </pre>
          ) : null}
        </div>
      </ExpandableToolRow>
    )
  }

  // ---------- automation_delete ----------
  const deleted = asArray(rec?.deleted).map((d) => asRecord(d) ?? {})
  const failed = asArray(rec?.failed).map((d) => asRecord(d) ?? {})
  const idCount = Array.isArray(params.ids) ? params.ids.length : 0

  let label = t(`${a}.automationsDeleted`)
  let summary: string | undefined

  if (isDenied) {
    label = t(`${a}.deleteAutomations`)
    if (idCount > 0) summary = t(`${a}.automationCount`, { count: idCount })
  } else if (isStreaming) {
    label = t(`${a}.confirmingDelete`)
    if (idCount > 0) summary = t(`${a}.automationCount`, { count: idCount })
  } else if (isError || resultStatus === 'error') {
    label = t(`${a}.deleteAutomations`)
    summary = typeof rec?.message === 'string'
      ? rec.message
      : failed.length > 0
        ? t(`${a}.automationCount`, { count: failed.length })
        : undefined
  } else if (resultStatus === 'cancelled' || resultStatus === 'rejected') {
    label = t(`${a}.deleteAutomations`)
  } else if (resultStatus === 'not_found') {
    label = t(`${a}.nothingDeleted`)
    summary = typeof rec?.message === 'string' ? rec.message : t(`${a}.empty`)
  } else if (resultStatus === 'partial') {
    label = t(`${a}.automationsDeletedPartial`)
    summary = t(`${a}.partialDeleteSummary`, {
      deleted: deleted.length,
      failed: failed.length,
    })
  } else {
    label = t(`${a}.automationsDeleted`)
    // Prefer actual deleted count — never fall back to requested ids (looks like success when none matched).
    summary = t(`${a}.automationCount`, { count: deleted.length })
  }

  const expandable =
    canShowExpand
    && tone === 'default'
    && (deleted.length > 0 || failed.length > 0)

  return (
    <ExpandableToolRow
      icon={<AutomationIcon />}
      label={label}
      summary={summary}
      streaming={isStreaming}
      tone={tone}
      expandable={expandable}
    >
      <div className="space-y-2">
        {deleted.length > 0 ? (
          <div>
            <div className="mb-1 text-xs font-medium text-muted-foreground">{t(`${a}.deletedSection`)}</div>
            <ul className="space-y-0.5">
              {deleted.map((d, i) => (
                <li key={typeof d.id === 'string' ? d.id : i} className="text-foreground">
                  {typeof d.name === 'string' ? d.name : typeof d.id === 'string' ? d.id : '—'}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {failed.length > 0 ? (
          <div>
            <div className="mb-1 text-xs font-medium text-muted-foreground">{t(`${a}.failedSection`)}</div>
            <ul className="space-y-0.5">
              {failed.map((d, i) => (
                <li key={typeof d.id === 'string' ? d.id : i} className="text-warning">
                  {typeof d.name === 'string' ? d.name : '—'}
                  {typeof d.error === 'string' ? ` — ${d.error}` : ''}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </ExpandableToolRow>
  )
}

function formatLooseSchedule(schedule: unknown): string {
  const rec = asRecord(schedule)
  if (!rec) return ''
  if (typeof rec.cron === 'string') return `cron ${rec.cron}`
  if (typeof rec.runAt === 'string') return `once @ ${rec.runAt}`
  if (typeof rec.preset === 'string') return rec.preset
  return typeof rec.type === 'string' ? rec.type : ''
}

export function isAutomationToolName(name: string): name is AutomationToolName {
  return (
    name === 'automation_list'
    || name === 'automation_apply'
    || name === 'automation_delete'
    || name === 'webhook_test'
  )
}

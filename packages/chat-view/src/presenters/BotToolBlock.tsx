/**
 * Chat tool UI for the main bot's tools: bot_list / bot_apply / bot_delete.
 * Same grammar as the automation rows: streaming sentence case, done Title
 * Case, denied/error keep the action label and let the badge speak.
 */

import { useTranslation } from 'react-i18next'
import { Bot, KeyRound, Waypoints, Wrench } from 'lucide-react'
import { decode as toonDecode } from '@toon-format/toon'
import { formatUnreadCount } from '@superone/shared/bot'
import { ExpandableToolRow, toolOutcomeLabel } from './ToolRow'

export type BotToolName = 'bot_list' | 'bot_apply' | 'bot_delete' | 'bot_tools_reload' | 'bot_request_secret' | 'bot_action' | 'bot_behavior'

export interface BotToolBlockPresenterProps {
  toolName: BotToolName
  params: Record<string, unknown>
  result?: string | null
  isStreaming?: boolean
  isError?: boolean
  isDenied?: boolean
  allowExpand?: boolean
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** JSON first, then TOON (the list table); null when neither parses. */
function parseResult(text: string | null | undefined): Record<string, unknown> | null {
  if (!text) return null
  const trimmed = text.trim()
  try {
    return asRecord(trimmed.startsWith('{') ? JSON.parse(trimmed) : toonDecode(text))
  } catch {
    return null
  }
}

function tone(isDenied: boolean, isError: boolean, status: string): 'default' | 'error' | 'denied' {
  if (isDenied || status === 'rejected' || status === 'cancelled') return 'denied'
  if (isError || status === 'error') return 'error'
  return 'default'
}

function Emoji({ bot }: { bot: Record<string, unknown> }) {
  const avatar = asRecord(bot.avatar)
  return <span aria-hidden className="shrink-0">{str(avatar?.emoji) || '🤖'}</span>
}

function FieldRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline gap-2">
      <span className="w-20 shrink-0 text-muted-foreground">{label}</span>
      <span className="min-w-0 flex-1 break-words text-foreground">{value}</span>
    </div>
  )
}

export function BotToolBlockPresenter({
  toolName,
  params,
  result,
  isStreaming = false,
  isError = false,
  isDenied = false,
  allowExpand = true,
}: BotToolBlockPresenterProps) {
  const { t } = useTranslation()
  const k = 'chat.toolBlock.bot'
  const rec = parseResult(result)
  const status = str(rec?.status)
  const rowTone = tone(isDenied, isError, status)
  const interrupted = rowTone !== 'default'
  const errorMessage = rowTone === 'error' ? str(rec?.message) || undefined : undefined
  const icon = <Bot className="size-3 shrink-0 text-muted-foreground" />

  if (toolName === 'bot_list') {
    const detail = asRecord(rec?.bot)
    const rows = asArray(rec?.bots).map((row) => asRecord(row) ?? {})
    const byId = !!str(params.id)
    const label = isStreaming
      ? t(byId ? `${k}.readingBot` : `${k}.listingBots`)
      : interrupted
        ? t(byId ? `${k}.readBot` : `${k}.listBots`)
        : t(detail ? `${k}.botRead` : `${k}.botsListed`)
    const summary = errorMessage ?? (detail ? str(detail.name) : !isStreaming && !interrupted && rec ? t(`${k}.botCount`, { count: rows.length }) : undefined)
    return (
      <ExpandableToolRow
        icon={icon}
        label={label}
        summary={summary || undefined}
        streaming={isStreaming}
        tone={rowTone}
        expandable={allowExpand && rowTone === 'default' && (rows.length > 0 || !!detail)}
      >
        {detail ? (
          <div className="space-y-1">
            <FieldRow label={t(`${k}.fields.harness`)} value={str(detail.harnessId)} />
            {str(detail.description) ? <FieldRow label={t(`${k}.fields.description`)} value={str(detail.description)} /> : null}
          </div>
        ) : (
          <ul className="space-y-1.5">
            {rows.map((row, index) => (
              <li key={str(row.id) || index} className="rounded bg-muted/30 px-2 py-1.5">
                <div className="flex min-w-0 items-center gap-1.5 font-medium text-foreground">
                  <Emoji bot={row} />
                  <span className="min-w-0 truncate">{str(row.name) || '—'}</span>
                  <span className="shrink-0 text-xs font-normal text-muted-foreground">
                    {str(row.harnessId)}{row.isMain === true ? ` · ${t(`${k}.main`)}` : ''}
                  </span>
                  {typeof row.unread === 'number' && row.unread > 0 ? (
                    <span className="ml-auto shrink-0 rounded-full bg-primary px-1.5 text-[10px] text-primary-foreground">{formatUnreadCount(row.unread)}</span>
                  ) : null}
                </div>
                {str(row.description) ? <div className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{str(row.description)}</div> : null}
              </li>
            ))}
          </ul>
        )}
      </ExpandableToolRow>
    )
  }

  if (toolName === 'bot_apply') {
    const isUpdate = (str(params.action) || str(rec?.action)) === 'update'
    const bot = asRecord(rec?.bot)
    const name = str(bot?.name) || str(params.name)
    const label = isStreaming
      ? t(isUpdate ? `${k}.confirmingUpdate` : `${k}.confirmingCreate`)
      : interrupted
        ? t(isUpdate ? `${k}.updateBot` : `${k}.createBot`)
        : t(isUpdate ? `${k}.botUpdated` : `${k}.botCreated`)
    const edited = asArray(rec?.editedByUser).filter((field): field is string => typeof field === 'string')
    return (
      <ExpandableToolRow
        icon={icon}
        label={label}
        summary={errorMessage ?? (name || undefined)}
        streaming={isStreaming}
        tone={rowTone}
        expandable={allowExpand && rowTone === 'default' && !!bot}
      >
        {bot ? (
          <div className="space-y-1">
            <FieldRow label={t(`${k}.fields.harness`)} value={str(bot.harnessId)} />
            {str(bot.description) ? <FieldRow label={t(`${k}.fields.description`)} value={str(bot.description)} /> : null}
            {edited.length ? <FieldRow label={t(`${k}.fields.editedByUser`)} value={edited.join(', ')} /> : null}
            {str(rec?.note) ? <p className="text-muted-foreground">{str(rec?.note)}</p> : null}
          </div>
        ) : null}
      </ExpandableToolRow>
    )
  }

  if (toolName === 'bot_tools_reload') {
    const reloadIcon = <Wrench className="size-3 shrink-0 text-muted-foreground" />
    const added = asArray(rec?.added).filter((entry): entry is string => typeof entry === 'string')
    const removed = asArray(rec?.removed).filter((entry): entry is string => typeof entry === 'string')
    const servers = asArray(rec?.servers).map((row) => asRecord(row) ?? {})
    const mode = str(rec?.mode)
    const modeNoticeKey = mode === 'next-turn' ? 'nextTurn' : (mode === 'instant' || mode === 'live' || mode === 'rebuild' ? mode : '')
    const modeLabel = modeNoticeKey ? t(`chat.botNotice.tools.mode.${modeNoticeKey}`) : mode
    const label = isStreaming
      ? t(`${k}.reloadingTools`)
      : interrupted
        ? t(`${k}.reloadTools`)
        : status === 'pending_reload'
          ? t(`${k}.toolsReloadPending`)
          : status === 'no_changes'
            ? t(`${k}.noToolChanges`)
            : t(`${k}.toolsReloaded`)
    const deltaParts = [
      ...added.map((entry) => `+${entry.replace(/^(server|skill|app):/, '')}`),
      ...removed.map((entry) => `−${entry.replace(/^(server|skill|app):/, '')}`),
    ]
    const summary = errorMessage
      ?? (isStreaming
        ? (str(params.scope) || undefined)
        : (deltaParts.join(', ') || modeLabel || undefined))
    const hasDetails = Boolean(modeLabel || added.length || removed.length || servers.length)
    return (
      <ExpandableToolRow
        icon={reloadIcon}
        label={label}
        summary={summary}
        streaming={isStreaming}
        tone={rowTone}
        expandable={allowExpand && rowTone === 'default' && hasDetails}
      >
        <div className="space-y-1">
          {modeLabel ? <FieldRow label={t(`${k}.fields.mode`)} value={modeLabel} /> : null}
          {added.length ? <FieldRow label={t(`${k}.fields.added`)} value={added.join(', ')} /> : null}
          {removed.length ? <FieldRow label={t(`${k}.fields.removed`)} value={removed.join(', ')} /> : null}
          {servers.length ? (
            <FieldRow
              label={t(`${k}.fields.servers`)}
              value={servers.map((server) => {
                const name = str(server.name)
                const st = str(server.status)
                const err = str(server.error)
                return err ? `${name} (${st}: ${err})` : `${name} (${st})`
              }).join(', ')}
            />
          ) : null}
        </div>
      </ExpandableToolRow>
    )
  }

  if (toolName === 'bot_request_secret') {
    const secretIcon = <KeyRound className="size-3 shrink-0 text-muted-foreground" />
    const subject = str(params.label) || str(params.name) || str(rec?.name) || undefined
    const label = isStreaming
      ? t(`${k}.requestingSecret`)
      : interrupted
        ? t(`${k}.requestSecret`)
        : status === 'already_exists'
          ? t(`${k}.secretExists`)
          : t(`${k}.secretSaved`)
    return (
      <ExpandableToolRow
        icon={secretIcon}
        label={label}
        summary={errorMessage ?? subject}
        streaming={isStreaming}
        tone={rowTone}
        expandable={false}
      />
    )
  }

  if (toolName === 'bot_action') {
    const actionIcon = <Wrench className="size-3 shrink-0 text-muted-foreground" />
    const action = str(params.action) || 'call'
    const name = str(params.name) || str(rec?.name)
    const label = isStreaming ? `Running bot action (${action})…` : `Bot Action · ${action}`
    const summary = errorMessage ?? (name || (Array.isArray(rec?.actions) ? `${rec.actions.length} actions` : undefined))
    return (
      <ExpandableToolRow
        icon={actionIcon}
        label={label}
        summary={summary}
        streaming={isStreaming}
        tone={rowTone}
        expandable={allowExpand && Boolean(rec)}
      >
        {rec ? (
          <pre className="max-h-48 overflow-auto rounded bg-muted/30 p-2 text-[11px] leading-snug text-foreground">
            {JSON.stringify(rec, null, 2)}
          </pre>
        ) : null}
      </ExpandableToolRow>
    )
  }

  if (toolName === 'bot_behavior') {
    const behaviorIcon = <Waypoints className="size-3 shrink-0 text-muted-foreground" />
    const rawAction = str(params.action) || str(rec?.action)
    const knownActions = ['status', 'logs', 'test', 'dry_run', 'commit', 'deploy', 'rollback', 'set_mode'] as const
    const actionKey = (knownActions as readonly string[]).includes(rawAction)
      ? (rawAction as (typeof knownActions)[number])
      : 'status'
    const effectiveTone = rowTone === 'default' && rec?.ok === false ? 'error' : rowTone
    const effectiveInterrupted = effectiveTone !== 'default'
    const label = toolOutcomeLabel({
      streaming: isStreaming,
      interrupted: effectiveInterrupted,
      streamingLabel: t(`${k}.behavior.${actionKey}.streaming`),
      actionLabel: t(`${k}.behavior.${actionKey}.action`),
      doneLabel: t(`${k}.behavior.${actionKey}.done`),
    })
    let summary: string | undefined = errorMessage
    if (!summary) {
      if (actionKey === 'test' && rec) {
        const directFiles = asArray(rec.files)
        const nestedBehaviors = asArray(asRecord(rec.behaviors)?.files)
        const nestedActions = asArray(asRecord(rec.actions)?.files)
        const allFiles = directFiles.length ? directFiles : [...nestedBehaviors, ...nestedActions]
        const failed = allFiles.filter((item) => asRecord(item)?.ok === false).length
        summary = failed > 0
          ? t(`${k}.behavior.failedCount`, { failed, total: allFiles.length })
          : allFiles.length > 0
            ? t(`${k}.behavior.passedCount`, { count: allFiles.length })
            : (str(params.target) || str(params.scope) || undefined)
      } else if (actionKey === 'dry_run') {
        const target = str(params.target) || str(rec?.file)
        const eventType = str(params.eventType) || str(rec?.eventType)
        summary = target || (eventType ? t(`${k}.behavior.pipelineLabel`, { eventType }) : undefined)
      } else if (actionKey === 'logs') {
        const count = typeof rec?.count === 'number' ? rec.count : null
        const target = str(params.target)
        const countText = count !== null ? t(`${k}.behavior.logCount`, { count }) : ''
        summary = [target, countText].filter(Boolean).join(' · ') || undefined
      } else if (actionKey === 'commit' || actionKey === 'deploy' || actionKey === 'rollback') {
        summary = str(rec?.label) || str(params.revision) || str(params.message) || undefined
      } else if (actionKey === 'set_mode') {
        summary = str(rec?.mode) || str(params.mode) || undefined
      } else if (actionKey === 'status' && rec) {
        const repo = asRecord(rec.repo)
        const mode = str(repo?.mode)
        const dirty = repo?.dirty === true ? 'draft' : ''
        summary = [mode, dirty].filter(Boolean).join(' · ') || undefined
      }
    }
    const rawErrorText = !rec && effectiveTone === 'error' && result ? result.replace(/^\[Error\]\s*/i, '').trim() : ''
    return (
      <ExpandableToolRow
        icon={behaviorIcon}
        label={label}
        summary={summary || (rawErrorText ? rawErrorText.slice(0, 80) : undefined)}
        streaming={isStreaming}
        tone={effectiveTone}
        expandable={allowExpand && Boolean(rec || rawErrorText)}
      >
        {rec ? (
          <pre className="max-h-48 overflow-auto rounded bg-muted/30 p-2 text-[11px] leading-snug text-foreground">
            {JSON.stringify(rec, null, 2)}
          </pre>
        ) : rawErrorText ? (
          <p className="break-words text-xs text-foreground">{rawErrorText}</p>
        ) : null}
      </ExpandableToolRow>
    )
  }

  const deleted = asArray(rec?.deleted).map((row) => asRecord(row) ?? {})
  const requested = asArray(params.ids).length
  const label = isStreaming ? t(`${k}.confirmingDelete`) : interrupted ? t(`${k}.deleteBots`) : t(`${k}.botsDeleted`)
  const summary = errorMessage
    ?? (isStreaming
      ? (requested ? t(`${k}.botCount`, { count: requested }) : undefined)
      : deleted.map((row) => str(row.name)).filter(Boolean).join(', ') || undefined)
  return <ExpandableToolRow icon={icon} label={label} summary={summary} streaming={isStreaming} tone={rowTone} expandable={false} />
}

export function isBotToolName(name: string): name is BotToolName {
  return name === 'bot_list'
    || name === 'bot_apply'
    || name === 'bot_delete'
    || name === 'bot_tools_reload'
    || name === 'bot_request_secret'
    || name === 'bot_action'
    || name === 'bot_behavior'
}

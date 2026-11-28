/**
 * Chat tool UI for the main bot's tools: bot_list / bot_apply / bot_delete.
 * Same grammar as the automation rows: streaming sentence case, done Title
 * Case, denied/error keep the action label and let the badge speak.
 */

import { useTranslation } from 'react-i18next'
import { Bot } from 'lucide-react'
import { decode as toonDecode } from '@toon-format/toon'
import { formatUnreadCount } from '@superone/shared/bot'
import { ExpandableToolRow } from './ToolRow'

export type BotToolName = 'bot_list' | 'bot_apply' | 'bot_delete'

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
  return name === 'bot_list' || name === 'bot_apply' || name === 'bot_delete'
}

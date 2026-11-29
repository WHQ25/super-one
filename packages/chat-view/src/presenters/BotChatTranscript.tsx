import type { ReactNode } from 'react'
import { Loader2 } from 'lucide-react'
import type { BotState } from '@superone/shared/bot'
import { cn } from '@superone/ui/lib/utils'
import { BotMascotAvatar, type BotMascotAvatarBot } from './BotMascotAvatar'

export interface MarkdownSegment {
  kind: 'prose' | 'standalone'
  text: string
}

const FENCE_OPEN_RE = /^\s*(`{3,}|~{3,})/
const TABLE_SEP_RE = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/

function isTableRow(line: string): boolean {
  const trimmed = line.trim()
  return trimmed.includes('|') && trimmed.length > 1
}

export function splitMarkdownProseSegments(markdown: string): MarkdownSegment[] {
  if (!markdown.trim()) return []
  const lines = markdown.split('\n')
  const segments: MarkdownSegment[] = []
  let proseLines: string[] = []

  const flushProse = () => {
    const text = proseLines.join('\n').trim()
    if (text) segments.push({ kind: 'prose', text })
    proseLines = []
  }

  let i = 0
  while (i < lines.length) {
    const line = lines[i]!
    const fenceMatch = FENCE_OPEN_RE.exec(line)
    if (fenceMatch) {
      flushProse()
      const fenceChar = fenceMatch[1]![0]!
      const fenceLen = fenceMatch[1]!.length
      const fenceCloseRe = new RegExp(`^\\s*${fenceChar}{${fenceLen},}\\s*$`)
      const blockLines = [line]
      i += 1
      while (i < lines.length) {
        const nextLine = lines[i]!
        blockLines.push(nextLine)
        i += 1
        if (fenceCloseRe.test(nextLine)) break
      }
      segments.push({ kind: 'standalone', text: blockLines.join('\n') })
      continue
    }

    if (i + 1 < lines.length && isTableRow(line) && TABLE_SEP_RE.test(lines[i + 1]!)) {
      flushProse()
      const tableLines = [line, lines[i + 1]!]
      i += 2
      while (i < lines.length && isTableRow(lines[i]!)) {
        tableLines.push(lines[i]!)
        i += 1
      }
      segments.push({ kind: 'standalone', text: tableLines.join('\n') })
      continue
    }

    proseLines.push(line)
    i += 1
  }

  flushProse()
  return segments
}

export function BotChatUserBubble({
  children,
  className,
}: {
  children: ReactNode
  className?: string
}) {
  return (
    <div className="flex justify-end" data-bot-chat-message="user">
      <div
        className={cn(
          'max-w-[85%] rounded-2xl rounded-br-sm bg-muted/80 px-3 py-1.5 text-sm text-foreground [&>*:first-child]:mt-0 [&>*:last-child]:mb-0',
          className,
        )}
      >
        {children}
      </div>
    </div>
  )
}

export function BotChatBotBubble({
  children,
  className,
}: {
  children: ReactNode
  className?: string
}) {
  return (
    <div
      data-bot-prose-bubble=""
      className={cn(
        'w-fit max-w-[85%] rounded-2xl rounded-bl-sm bg-muted/55 px-3 py-1.5 text-sm text-foreground',
        '[&>*:first-child]:!mt-0 [&>*:last-child]:!mb-0',
        '[&_.chat-md>*:first-child]:!mt-0 [&_.chat-md>*:last-child]:!mb-0',
        '[&_.chat-md_p:first-child]:!mt-0 [&_.chat-md_p:last-child]:!mb-0',
        '[&_.chat-md_ul:first-child]:!mt-0 [&_.chat-md_ul:last-child]:!mb-0',
        '[&_.chat-md_ol:first-child]:!mt-0 [&_.chat-md_ol:last-child]:!mb-0',
        '[&_.chat-md_[data-streamdown]:first-child]:!mt-0 [&_.chat-md_[data-streamdown]:last-child]:!mb-0',
        className,
      )}
    >
      {children}
    </div>
  )
}

export function BotChatMessageBubble({
  bot,
  state,
  hideAvatar = false,
  children,
  className,
}: {
  bot: BotMascotAvatarBot
  state?: BotState
  hideAvatar?: boolean
  children: ReactNode
  className?: string
}) {
  if (hideAvatar) {
    return (
      <div className={cn('min-w-0 text-sm text-foreground [&>*:first-child]:mt-0 [&_.prose>*:first-child]:mt-0', className)} data-bot-chat-message="bot">
        {children}
      </div>
    )
  }
  return (
    <div className={cn('flex min-w-0 items-start gap-2.5', className)} data-bot-chat-message="bot">
      <BotMascotAvatar bot={bot} size="md" state={state} className="mt-0.5" />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="text-xs font-medium leading-tight text-foreground/80">{bot.name}</div>
        <div className="min-w-0 text-sm text-foreground [&>*:first-child]:mt-0 [&_.prose>*:first-child]:mt-0">{children}</div>
      </div>
    </div>
  )
}

export function BotWorkingStatusBubble({
  bot,
  statusText,
}: {
  bot: BotMascotAvatarBot
  statusText: string
}) {
  return (
    <div className="flex min-w-0 items-start gap-2.5" role="status" data-bot-working-status>
      <BotMascotAvatar bot={bot} size="md" state="working" className="mt-0.5" />
      <div className="min-w-0 flex-1 space-y-1">
        <div className="text-xs font-medium text-foreground/80">{bot.name}</div>
        <div className="inline-flex max-w-full items-center gap-1.5 rounded-xl bg-muted/60 px-3 py-1.5 text-xs text-muted-foreground">
          <Loader2 className="size-3 shrink-0 animate-spin" />
          <span className="truncate">{statusText}</span>
        </div>
      </div>
    </div>
  )
}

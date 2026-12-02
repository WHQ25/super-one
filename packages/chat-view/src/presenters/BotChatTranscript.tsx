import type { ReactNode } from 'react'
import type { BotState } from '@superone/shared/bot'
import { cn } from '@superone/ui/lib/utils'
import { BotMascotAvatar, type BotMascotAvatarBot } from './BotMascotAvatar'

export interface MarkdownSegment {
  kind: 'prose' | 'standalone'
  text: string
}

const FENCE_OPEN_RE = /^\s*(`{3,}|~{3,})(.*)$/
const MERMAID_INFO_RE = /^mermaid(?:\s|$)/i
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
      const fenceChar = fenceMatch[1]![0]!
      const fenceLen = fenceMatch[1]!.length
      const isMermaid = MERMAID_INFO_RE.test(fenceMatch[2]!.trim())
      const fenceCloseRe = new RegExp(`^\\s*${fenceChar}{${fenceLen},}\\s*$`)
      const blockLines = [line]
      i += 1
      while (i < lines.length) {
        const nextLine = lines[i]!
        blockLines.push(nextLine)
        i += 1
        if (fenceCloseRe.test(nextLine)) break
      }
      if (isMermaid) {
        flushProse()
        segments.push({ kind: 'standalone', text: blockLines.join('\n') })
      } else {
        proseLines.push(...blockLines)
      }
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

const COMPACT_PROSE_SPACING_CLASSES = [
  '[&>*:first-child]:!mt-0 [&>*:last-child]:!mb-0',
  '[&_.chat-md]:!my-0',
  '[&_.chat-md>*:first-child]:!mt-0 [&_.chat-md>*:last-child]:!mb-0',
  '[&_.chat-md_p:first-child]:!mt-0 [&_.chat-md_p:last-child]:!mb-0',
  '[&_.chat-md_ul:first-child]:!mt-0 [&_.chat-md_ul:last-child]:!mb-0',
  '[&_.chat-md_ol:first-child]:!mt-0 [&_.chat-md_ol:last-child]:!mb-0',
  '[&_.chat-md_[data-streamdown]:first-child]:!mt-0 [&_.chat-md_[data-streamdown]:last-child]:!mb-0',
]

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
        data-bot-user-bubble=""
        className={cn(
          'min-w-0 max-w-[90%] rounded-2xl rounded-br-sm bg-muted/80 px-4 py-2.5 text-sm text-foreground',
          ...COMPACT_PROSE_SPACING_CLASSES,
          className,
        )}
      >
        {children}
      </div>
    </div>
  )
}

export function BotBubbleWithReactions({
  reactions,
  children,
  className,
}: {
  reactions?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <div className={cn('relative w-fit min-w-0 max-w-[90%]', className)}>
      {children}
      {reactions}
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
        'w-fit min-w-0 max-w-[90%] rounded-2xl rounded-bl-sm bg-muted/55 px-4 py-2.5 text-sm text-foreground',
        '[&_pre]:max-w-full [&_pre]:overflow-x-auto',
        ...COMPACT_PROSE_SPACING_CLASSES,
        className,
      )}
    >
      {children}
    </div>
  )
}

/** The corner mark on the avatar of a bot that is offline. */
export function BotOfflineDot() {
  return <span aria-hidden className="absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full border-2 border-background bg-muted-foreground/70" data-bot-offline-dot="" />
}

export function BotOfflineBadge({ label, className }: { label: string; className?: string }) {
  return (
    <span className={cn('shrink-0 rounded bg-muted px-1 py-px text-[10px] font-normal leading-tight text-muted-foreground', className)} data-bot-offline="">
      {label}
    </span>
  )
}

export function BotChatMessageBubble({
  bot,
  state,
  offlineLabel,
  hideAvatar = false,
  children,
  className,
}: {
  bot: BotMascotAvatarBot
  state?: BotState
  /** Set for a bot that starts no turn now: its avatar is marked and its name carries this label. */
  offlineLabel?: string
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
      {/* flex: the wrapper is exactly the avatar's size, so the dot sits on its corner. */}
      <div className="relative mt-0.5 flex shrink-0">
        <BotMascotAvatar bot={bot} size="md" state={offlineLabel ? 'paused' : state} />
        {offlineLabel && <BotOfflineDot />}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex min-w-0 items-center gap-1.5 text-xs font-medium leading-tight text-foreground/80">
          <span className="min-w-0 truncate">{bot.name}</span>
          {offlineLabel && <BotOfflineBadge label={offlineLabel} />}
        </div>
        <div className="min-w-0 text-sm text-foreground [&>*:first-child]:mt-0 [&_.prose>*:first-child]:mt-0">{children}</div>
      </div>
    </div>
  )
}

function WorkingDotsPill() {
  return (
    <div className="inline-flex items-center gap-1 rounded-2xl rounded-bl-sm bg-muted/55 px-3 py-2.5">
      {[0, 1, 2].map((index) => (
        <span
          key={index}
          aria-hidden="true"
          className="bot-working-dot size-1.5 rounded-full bg-muted-foreground/70"
          style={{ animationDelay: `${index * 160}ms` }}
        />
      ))}
    </div>
  )
}

export function BotWorkingStatusBubble({
  bot,
  hideAvatar = false,
  statusText,
}: {
  bot?: BotMascotAvatarBot
  hideAvatar?: boolean
  statusText?: string
}) {
  if (hideAvatar || !bot) {
    return (
      <div
        className="inline-flex"
        role="status"
        aria-label={statusText}
        data-bot-working-status=""
      >
        <WorkingDotsPill />
      </div>
    )
  }
  return (
    <div
      className="flex min-w-0 items-start gap-2.5"
      role="status"
      aria-label={statusText}
      data-bot-working-status=""
    >
      <BotMascotAvatar bot={bot} size="md" state="working" className="mt-0.5" />
      <div className="min-w-0 flex-1 space-y-1">
        <div className="text-xs font-medium text-foreground/80">{bot.name}</div>
        <WorkingDotsPill />
      </div>
    </div>
  )
}

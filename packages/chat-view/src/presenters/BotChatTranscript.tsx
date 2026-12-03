import type { ReactNode } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Check } from 'lucide-react'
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
const LINK_DEF_RE = /^\s{0,3}\[([^\]\n]+)\]:\s*\S/
const HTML_MEDIA_OPEN_RE = /^<(video|audio)(?=[\s/>]|$)/i

function isTableRow(line: string): boolean {
  const trimmed = line.trim()
  return trimmed.includes('|') && trimmed.length > 1
}

function scanBracketed(text: string, start: number): { content: string; end: number } | null {
  if (text[start] !== '[') return null
  let depth = 0
  for (let i = start; i < text.length; i++) {
    const ch = text[i]!
    if (ch === '\\') {
      i += 1
      continue
    }
    if (ch === '[') {
      depth += 1
    } else if (ch === ']') {
      depth -= 1
      if (depth === 0) {
        return { content: text.slice(start + 1, i), end: i }
      }
    }
  }
  return null
}

function isStandaloneInlineImage(trimmed: string): boolean {
  if (!trimmed.startsWith('![')) return false
  const alt = scanBracketed(trimmed, 1)
  if (!alt) return false
  let i = alt.end + 1
  if (trimmed[i] !== '(') return false
  i += 1
  while (i < trimmed.length && /\s/.test(trimmed[i]!)) i += 1
  if (i >= trimmed.length) return false

  if (trimmed[i] === '<') {
    i += 1
    while (i < trimmed.length && trimmed[i] !== '>') {
      if (trimmed[i] === '\\') i += 1
      i += 1
    }
    if (i >= trimmed.length || trimmed[i] !== '>') return false
    i += 1
  } else {
    let parenDepth = 0
    const urlStart = i
    while (i < trimmed.length) {
      const ch = trimmed[i]!
      if (ch === '\\') {
        i += 2
        continue
      }
      if (ch === '(') {
        parenDepth += 1
        i += 1
        continue
      }
      if (ch === ')') {
        if (parenDepth === 0) break
        parenDepth -= 1
        i += 1
        continue
      }
      if (/\s/.test(ch)) break
      i += 1
    }
    if (i === urlStart || parenDepth !== 0) return false
  }

  while (i < trimmed.length && /\s/.test(trimmed[i]!)) i += 1
  if (i < trimmed.length && (trimmed[i] === '"' || trimmed[i] === '\'')) {
    const quote = trimmed[i]!
    i += 1
    while (i < trimmed.length && trimmed[i] !== quote) {
      if (trimmed[i] === '\\') i += 1
      i += 1
    }
    if (i >= trimmed.length || trimmed[i] !== quote) return false
    i += 1
    while (i < trimmed.length && /\s/.test(trimmed[i]!)) i += 1
  }

  return i === trimmed.length - 1 && trimmed[i] === ')'
}

function matchStandaloneRefImage(trimmed: string): string | null {
  if (!trimmed.startsWith('![')) return null
  const alt = scanBracketed(trimmed, 1)
  if (!alt) return null
  const ref = scanBracketed(trimmed, alt.end + 1)
  if (!ref || ref.end !== trimmed.length - 1) return null
  const key = (ref.content.trim() || alt.content.trim()).toLowerCase()
  return key || null
}

function matchStandaloneHtmlMedia(lines: readonly string[], startIndex: number): { endIndex: number; text: string } | null {
  const firstTrimmed = lines[startIndex]!.trim()
  const openMatch = HTML_MEDIA_OPEN_RE.exec(firstTrimmed)
  if (!openMatch) return null
  const tag = openMatch[1]!.toLowerCase()
  const closeRe = new RegExp(`</${tag}>`, 'i')
  const closeEndRe = new RegExp(`</${tag}>\\s*$`, 'i')
  if (closeEndRe.test(firstTrimmed) || firstTrimmed.endsWith('/>')) {
    return { endIndex: startIndex, text: firstTrimmed }
  }
  if (closeRe.test(firstTrimmed)) return null
  for (let j = startIndex + 1; j < lines.length; j++) {
    const lineTrimmed = lines[j]!.trim()
    if (closeEndRe.test(lineTrimmed)) {
      return { endIndex: j, text: lines.slice(startIndex, j + 1).join('\n').trim() }
    }
    if (closeRe.test(lineTrimmed)) return null
  }
  return null
}

function scanFencedBlock(
  lines: readonly string[],
  startIndex: number,
): { nextIndex: number; isMermaid: boolean; blockLines: string[] } | null {
  const line = lines[startIndex]!
  const fenceMatch = FENCE_OPEN_RE.exec(line)
  if (!fenceMatch) return null
  const fenceChar = fenceMatch[1]![0]!
  const fenceLen = fenceMatch[1]!.length
  const isMermaid = MERMAID_INFO_RE.test(fenceMatch[2]!.trim())
  const fenceCloseRe = new RegExp(`^\\s*${fenceChar}{${fenceLen},}\\s*$`)
  const blockLines = [line]
  let i = startIndex + 1
  while (i < lines.length) {
    const nextLine = lines[i]!
    blockLines.push(nextLine)
    i += 1
    if (fenceCloseRe.test(nextLine)) break
  }
  return { nextIndex: i, isMermaid, blockLines }
}

export function splitMarkdownProseSegments(markdown: string): MarkdownSegment[] {
  if (!markdown.trim()) return []
  const lines = markdown.split('\n')
  const refDefs = new Map<string, { lineIndex: number; text: string }>()
  const defLineKeys = new Map<number, string>()

  let scanIndex = 0
  while (scanIndex < lines.length) {
    const fenced = scanFencedBlock(lines, scanIndex)
    if (fenced) {
      scanIndex = fenced.nextIndex
      continue
    }
    const line = lines[scanIndex]!
    const defMatch = LINK_DEF_RE.exec(line)
    if (defMatch) {
      const key = defMatch[1]!.trim().toLowerCase()
      if (!refDefs.has(key)) {
        refDefs.set(key, { lineIndex: scanIndex, text: line.trim() })
        defLineKeys.set(scanIndex, key)
      }
    }
    scanIndex += 1
  }

  const standaloneRefLineIndices = new Set<number>()
  const usedStandaloneDefKeys = new Set<string>()
  const proseReferencedKeys = new Set<string>()
  if (refDefs.size > 0) {
    let passIndex = 0
    while (passIndex < lines.length) {
      const fenced = scanFencedBlock(lines, passIndex)
      if (fenced) {
        passIndex = fenced.nextIndex
        continue
      }
      if (!defLineKeys.has(passIndex)) {
        const line = lines[passIndex]!
        const refKey = matchStandaloneRefImage(line.trim())
        if (refKey && refDefs.has(refKey)) {
          standaloneRefLineIndices.add(passIndex)
          usedStandaloneDefKeys.add(refKey)
        } else {
          for (const match of line.matchAll(/\[([^\]\n]+)\]/g)) {
            const candidate = match[1]!.trim().toLowerCase()
            if (refDefs.has(candidate)) proseReferencedKeys.add(candidate)
          }
        }
      }
      passIndex += 1
    }
  }

  const segments: MarkdownSegment[] = []
  let proseLines: string[] = []

  const flushProse = () => {
    const text = proseLines.join('\n').trim()
    if (text) segments.push({ kind: 'prose', text })
    proseLines = []
  }

  let i = 0
  while (i < lines.length) {
    const fenced = scanFencedBlock(lines, i)
    if (fenced) {
      if (fenced.isMermaid) {
        flushProse()
        segments.push({ kind: 'standalone', text: fenced.blockLines.join('\n') })
      } else {
        proseLines.push(...fenced.blockLines)
      }
      i = fenced.nextIndex
      continue
    }

    const line = lines[i]!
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

    const trimmed = line.trim()
    if (isStandaloneInlineImage(trimmed)) {
      flushProse()
      segments.push({ kind: 'standalone', text: trimmed })
      i += 1
      continue
    }

    if (standaloneRefLineIndices.has(i)) {
      const refKey = matchStandaloneRefImage(trimmed)!
      const def = refDefs.get(refKey)!
      flushProse()
      segments.push({ kind: 'standalone', text: `${trimmed}\n\n${def.text}` })
      i += 1
      continue
    }

    const defKey = defLineKeys.get(i)
    if (defKey !== undefined && usedStandaloneDefKeys.has(defKey) && !proseReferencedKeys.has(defKey)) {
      i += 1
      continue
    }

    const htmlMedia = matchStandaloneHtmlMedia(lines, i)
    if (htmlMedia) {
      flushProse()
      segments.push({ kind: 'standalone', text: htmlMedia.text })
      i = htmlMedia.endIndex + 1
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

export function BotSelectionCheckbox({
  visible,
  selected,
  label,
  onToggle,
}: {
  visible: boolean
  selected: boolean
  label: string
  onToggle: () => void
}) {
  return (
    <AnimatePresence initial={false}>
      {visible && (
        <motion.div
          initial={{ width: 0, opacity: 0, scale: 0.7 }}
          animate={{ width: 32, opacity: 1, scale: 1 }}
          exit={{ width: 0, opacity: 0, scale: 0.7 }}
          transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
          className="flex shrink-0 items-center justify-start overflow-hidden"
        >
          <button
            type="button"
            data-bot-select-checkbox=""
            aria-pressed={selected}
            aria-label={label}
            onClick={(e) => {
              e.stopPropagation()
              onToggle()
            }}
            className={cn(
              'flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-full border-[1.5px] transition-colors',
              selected
                ? 'border-primary bg-primary text-primary-foreground'
                : 'border-muted-foreground/45 bg-transparent hover:border-primary/70',
            )}
          >
            {selected && <Check className="size-2.5 stroke-[2.5]" />}
          </button>
        </motion.div>
      )}
    </AnimatePresence>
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

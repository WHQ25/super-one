import { createContext, useContext, useState, type ComponentPropsWithoutRef } from 'react'
import {
  Brush, ImageOff, MessageSquareText, Move, Palette, Pencil, RotateCw, Scaling, Scissors, SquareDashed, SquareDashedMousePointer, Trash2,
  type LucideIcon,
  type LucideProps,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ChatMessageContext } from '@superone/shared/agent-types'
import { imageEditContextKind, isBrowserAnnotationContext, isImageEditContext, type ImageEditChangeKind } from '@superone/shared/user-message-parts'
import { ChipHoverCard } from '@superone/ui/components/chat/chip-hover-card'
import { ContextAttachments } from '@superone/ui/components/chat/context-attachments'
import { Popover, PopoverContent, PopoverTrigger } from '@superone/ui/components/ui/popover'
import { deriveColors } from '@superone/ui/lib/chat/context-colors'
import { cn } from '@superone/ui/lib/utils'
import { MentionChipContent } from './MentionChipBody'
import { useUserBubblePorts } from './user-bubble-ports'

/** What a mini-app context hands the agent: its app, summary and content. */
export function ContextPreviewContent({ appName, summary, content }: { appName: string; summary: string; content: string }) {
  return (
    <>
      <div className="mb-2 flex items-center gap-1.5 text-xs font-medium text-foreground">
        <span>{appName}</span>
        {summary && <span className="text-muted-foreground">· {summary}</span>}
      </div>
      <pre className="max-h-40 overflow-y-auto whitespace-pre-wrap rounded-md bg-muted p-2.5 font-mono text-xs leading-relaxed text-muted-foreground">
        {content}
      </pre>
    </>
  )
}

function MiniAppContextChip({ ctx }: { ctx: ChatMessageContext }) {
  const { MentionIcon, useIsDark } = useUserBubblePorts()
  const [open, setOpen] = useState(false)
  const colors = deriveColors(ctx.color, useIsDark())
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs whitespace-nowrap cursor-pointer"
          style={{ background: `${colors.bg}cc`, border: `1px solid ${colors.bg}` }}
          onClick={() => setOpen(!open)}
        >
          <span className="flex size-3 shrink-0 [&>*]:size-full"><MentionIcon kind="miniapp" value={ctx.appId} label={ctx.appName} /></span>
          <span style={{ color: colors.color }} className="font-medium">{ctx.appName}</span>
          {ctx.summary && (
            <>
              <span style={{ color: colors.labelColor, fontSize: 10 }}>·</span>
              <span style={{ color: colors.labelColor, fontSize: 11 }}>{ctx.summary}</span>
            </>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="end"
        className="w-80 max-w-[calc(100vw-2rem)] p-3"
        onOpenAutoFocus={(e) => e.preventDefault()}
      >
        <ContextPreviewContent appName={ctx.appName} summary={ctx.summary} content={ctx.content} />
      </PopoverContent>
    </Popover>
  )
}

/** The browser annotations a message carried, as one chip like the composer's; the popover lists what the agent read. */
function BrowserAnnotationsChip({ annotations }: { annotations: ChatMessageContext[] }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const count = t('chat.browser.annotationCount', { count: annotations.length })
  const label = annotations.length > 1 ? count : annotations[0].summary || annotations[0].appName || count
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          onClick={() => setOpen(!open)}
          className="group inline-flex max-w-72 items-center gap-1.5 rounded-md bg-muted/40 px-2 py-1 text-sm whitespace-nowrap text-foreground/85 cursor-pointer select-none transition-colors hover:bg-background/70 hover:text-foreground"
        >
          <SquareDashedMousePointer className="size-3 shrink-0 text-primary/60 transition-colors group-hover:text-primary/80" />
          <span className="truncate">{label}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="end"
        className="w-80 max-w-[calc(100vw-2rem)] p-3"
        onOpenAutoFocus={(e) => e.preventDefault()}
      >
        <div className="flex max-h-72 flex-col gap-3 overflow-y-auto">
          {annotations.map((ctx) => (
            <div key={ctx.appId}>
              <ContextPreviewContent appName={ctx.appName} summary={ctx.summary} content={ctx.content} />
            </div>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  )
}

const IMAGE_EDIT_ICONS: Record<ImageEditChangeKind, LucideIcon> = {
  move: Move,
  resize: Scaling,
  rotate: RotateCw,
  transform: Move,
  recolor: Palette,
  describe: Pencil,
  remove: Trash2,
  extract: Scissors,
  target: SquareDashed,
  mask: Brush,
  removeBackground: ImageOff,
  instruction: MessageSquareText,
}

/** The icon of an image edit change; anything that is not an `ImageEditChangeKind` gets the generic edit icon. */
export function ImageEditIcon({ kind, ...props }: { kind: string } & LucideProps) {
  const Icon = IMAGE_EDIT_ICONS[kind as ImageEditChangeKind] ?? Pencil
  return <Icon {...props} />
}

/** An image edit context the bubble's text does not mention (an older message, or an edit left with only its original): a chip above the text whose popover shows what the agent read. */
function ImageEditChip({ kind, label, imageName, content }: { kind: string; label: string; imageName: string; content: string }) {
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          onClick={() => setOpen(!open)}
          className="group inline-flex max-w-[min(18rem,100%)] items-center gap-1.5 rounded-md bg-muted/40 px-2 py-1 text-sm whitespace-nowrap text-foreground/85 cursor-pointer select-none transition-colors hover:bg-background/70 hover:text-foreground"
        >
          <ImageEditIcon kind={kind} className="size-3 shrink-0 text-primary/60 transition-colors group-hover:text-primary/80" />
          <span className="truncate">{label}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="end"
        className="w-80 max-w-[calc(100vw-2rem)] p-3"
        onOpenAutoFocus={(e) => e.preventDefault()}
      >
        <ContextPreviewContent appName={imageName} summary={label} content={content} />
      </PopoverContent>
    </Popover>
  )
}

/**
 * A change from the AI image editor where a prompt mentions it (the image composer, the chat
 * input, a sent bubble): a mention chip, red for a removal and accented while `active`, with
 * what the request says for it on hover.
 */
export function ImageEditMentionChip({ kind, label, content, active = false, onActivate, className, style, ...rest }: {
  /** An `ImageEditChangeKind`; anything else draws the generic edit icon. */
  kind: string
  label: string
  content: string
  /** The mark is the one being edited on the stage. */
  active?: boolean
  /** Picks the mark on the stage. */
  onActivate?: () => void
} & Omit<ComponentPropsWithoutRef<'span'>, 'children' | 'onClick'>) {
  // Plain CSS colours a blended chip, so the tone goes inline to win over it.
  const tone = kind === 'remove' ? 'var(--destructive)' : active ? 'var(--primary)' : undefined
  return (
    <ChipHoverCard title={label} card={content ? <p className="whitespace-pre-wrap break-words text-muted-foreground">{content}</p> : undefined}>
      <MentionChipContent
        {...rest}
        kind="image-mark"
        role={onActivate ? 'button' : undefined}
        aria-pressed={onActivate ? active : undefined}
        icon={<ImageEditIcon kind={kind} />}
        label={label}
        onClick={onActivate}
        className={cn(onActivate && 'cursor-pointer', className)}
        style={tone ? { ...style, color: tone } : style}
      />
    </ChipHoverCard>
  )
}

const MessageContexts = createContext<readonly ChatMessageContext[]>([])
/** The contexts of the message whose text is being drawn, for the image edit chips inside it. */
export const MessageContextsProvider = MessageContexts.Provider

/** An image edit change a sent message mentions inline, drawn from the context that carried it. */
export function SentImageEditChip({ contextId, name, className }: { contextId: string; name: string; className?: string }) {
  const context = useContext(MessageContexts).find((item) => item.appId === contextId)
  const label = context?.summary || name
  return (
    <ImageEditMentionChip
      kind={imageEditContextKind({ appId: contextId })}
      label={label}
      content={context?.content ?? ''}
      className={className}
      data-copy-text={label}
    />
  )
}

/** The contexts a user message carried: MCP app contexts as attachments, browser annotations as one chip, image edits as one chip per change, mini-app contexts as coloured chips. */
export function MessageContextChips({ contexts }: { contexts: ChatMessageContext[] }) {
  const annotations = contexts.filter(isBrowserAnnotationContext)
  return (
    <div className="mb-1.5 flex flex-wrap gap-1">
      {annotations.length > 0 && <BrowserAnnotationsChip annotations={annotations} />}
      {contexts.map((ctx) => (
        isBrowserAnnotationContext(ctx) ? null
          : isImageEditContext(ctx)
          ? <ImageEditChip key={ctx.appId} kind={imageEditContextKind(ctx)} label={ctx.summary} imageName={ctx.appName} content={ctx.content} />
          : ctx.appId.startsWith('mcp:')
          ? <ContextAttachments key={ctx.appId} items={[{ id: ctx.appId, title: ctx.summary, source: ctx.appName, content: ctx.content, thumbnail: ctx.thumbnail }]} />
          : <MiniAppContextChip key={ctx.appId} ctx={ctx} />
      ))}
    </div>
  )
}

import { useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, Palette, Pencil, RotateCcw, Scissors, SquareX, Trash2, X } from 'lucide-react'
import { Button } from '@superone/ui/components/ui/button'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { Input } from '@superone/ui/components/ui/input'
import { Textarea } from '@superone/ui/components/ui/textarea'
import { cn } from '@superone/ui/lib/utils'
import { ImageEditIcon } from '@superone/chat-view/presenters/MessageContextChips'
import { EDITOR_COLORS } from '../image-editor/image-editor-model'
import {
  frameBounds,
  AI_MARK_COLOR,
  selectionTransform,
  setSelectionAction,
  uniformScale,
  type AiSelection,
  type AiSelectionAction,
} from './image-ai-editor-model'
import type { AiStageLayout } from './AiEditorStage'

const PANEL_WIDTH = 296
const GAP = 12
/** How far the rotate knob sticks out above the target, in CSS pixels. */
const ROTATE_REACH = 42

export interface AiSelectionPanelProps {
  selection: AiSelection
  index: number
  layout: AiStageLayout
  /** Stage size and the strip at its bottom the panel must stay clear of, in CSS pixels. */
  stage: { width: number; height: number; top: number; bottom: number }
  /** Text edits: applied without a history entry. */
  onEdit: (selection: AiSelection) => void
  /** Structural changes: one undo step each. */
  onChange: (selection: AiSelection) => void
  onRemove: () => void
  /** Put the caret in the name field, for a target that was just drawn. */
  autoFocusName: boolean
  /** The box was just dragged, resized or rotated: only Done and × are offered. */
  adjusted?: boolean
  /** Finish the target's task and let go of it. */
  onDone?: () => void
  /** Put the target back as it was before this round of adjustments, task included. */
  onCancelAdjust?: () => void
  /** Show only what the target asks for, as the prompt chip does; a click opens the menu. */
  summary?: { kind: string; label: string }
  onOpenMenu?: () => void
}

const HEX = /^#[0-9a-f]{6}$/i

interface ScreenBox { left: number; top: number; right: number; bottom: number }

/** The target's box on screen, with the rotate knob above it while it is edited. */
function panelReach(selection: AiSelection, layout: AiStageLayout, editing: boolean): ScreenBox {
  const { target } = selection
  const bounds = frameBounds(target)
  const xs = [bounds.x, bounds.x + bounds.width]
  const ys = [bounds.y, bounds.y + bounds.height]
  if (editing) {
    const reach = target.height / 2 + ROTATE_REACH / layout.scale
    xs.push(target.x + target.width / 2 + Math.sin(target.rotation) * reach)
    ys.push(target.y + target.height / 2 - Math.cos(target.rotation) * reach)
  }
  return {
    left: layout.left + Math.min(...xs) * layout.scale,
    right: layout.left + Math.max(...xs) * layout.scale,
    top: layout.top + Math.min(...ys) * layout.scale,
    bottom: layout.top + Math.max(...ys) * layout.scale,
  }
}

/**
 * Where the panel goes: under the box, else beside it, else over it, whichever
 * first fits the stage without covering the box. A box that fills the stage
 * gets the panel in the bottom-right corner.
 */
export function placePanel(
  box: ScreenBox,
  panel: { width: number; height: number },
  stage: { width: number; height: number; top: number; bottom: number },
): { left: number; top: number } {
  const minX = 8
  const maxX = Math.max(minX, stage.width - panel.width - 8)
  const minY = stage.top
  const maxY = Math.max(minY, stage.height - stage.bottom - panel.height)
  const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max)
  const centered = clamp((box.left + box.right - panel.width) / 2, minX, maxX)
  const aligned = clamp(box.top, minY, maxY)
  const spots = [
    { left: centered, top: box.bottom + GAP, fits: box.bottom + GAP <= maxY },
    { left: box.right + GAP, top: aligned, fits: box.right + GAP <= maxX },
    { left: box.left - GAP - panel.width, top: aligned, fits: box.left - GAP - panel.width >= minX },
    { left: centered, top: box.top - GAP - panel.height, fits: box.top - GAP - panel.height >= minY },
  ]
  const spot = spots.find((candidate) => candidate.fits)
  return spot ? { left: spot.left, top: spot.top } : { left: maxX, top: maxY }
}

function PanelAction({ id, icon: Icon, label, active, destructive, onClick }: {
  id: string
  icon: typeof Pencil
  label: string
  active: boolean
  destructive?: boolean
  onClick: () => void
}) {
  return (
    <IconButton
      size="lg"
      variant="ghost"
      tooltip={label}
      aria-label={label}
      aria-pressed={active}
      onClick={onClick}
      data-testid={`ai-selection-${id}`}
      className={cn(
        'h-11 w-full rounded-2xl border border-border/60 bg-background/95 shadow-lg backdrop-blur-md hover:bg-accent [&_svg]:size-5',
        active && (destructive
          ? 'border-destructive bg-destructive text-white hover:bg-destructive/90 hover:text-white'
          : 'border-foreground bg-foreground text-background hover:bg-foreground/90 hover:text-background'),
      )}
    >
      <Icon />
    </IconButton>
  )
}

/**
 * The selected target's task picker, name and the one task's input, floating next to its box;
 * after an adjustment, just Done; for a target picked again, a summary that opens the menu.
 */
export function AiSelectionPanel(props: AiSelectionPanelProps) {
  if (props.adjusted) return <AdjustedBar {...props} />
  return props.summary ? <SummaryChip {...props} summary={props.summary} /> : <SelectionMenu {...props} />
}

/** Where a floating element of the panel goes, re-placed as its own size changes. */
function usePanelPlacement(selection: AiSelection, layout: AiStageLayout, stage: AiSelectionPanelProps['stage'], width: number, initialHeight: number, editing: boolean) {
  const ref = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width, height: initialHeight })
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const measure = () => setSize({ width: element.offsetWidth, height: element.offsetHeight })
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  return { ref, ...placePanel(panelReach(selection, layout, editing), size, stage) }
}

function AdjustedBar({ selection, layout, stage, onDone, onCancelAdjust }: AiSelectionPanelProps) {
  const { t } = useTranslation()
  const { ref, left, top } = usePanelPlacement(selection, layout, stage, 132, 40, true)
  return (
    <div
      ref={ref}
      style={{ left, top }}
      className="absolute z-20 flex items-center gap-0.5 rounded-xl border border-border/60 bg-background/95 p-1 shadow-lg backdrop-blur-md"
      onPointerDown={(event) => event.stopPropagation()}
      data-testid="ai-selection-adjusted"
    >
      <Button type="button" size="sm" variant="ghost" onClick={onDone} className="h-8 px-3 text-sm font-medium" data-testid="ai-selection-done">
        {t('chat.imageAiEditor.done')}
      </Button>
      <IconButton
        size="sm" variant="ghost" tooltip={t('chat.imageAiEditor.cancelAdjust')} aria-label={t('chat.imageAiEditor.cancelAdjust')}
        onClick={onCancelAdjust} className="size-8" data-testid="ai-selection-cancel-adjust"
      >
        <X />
      </IconButton>
    </div>
  )
}

function SummaryChip({ selection, layout, stage, summary, onOpenMenu, onRemove }: AiSelectionPanelProps & { summary: { kind: string; label: string } }) {
  const { t } = useTranslation()
  const { ref, left, top } = usePanelPlacement(selection, layout, stage, 200, 40, false)
  // A removal reads in red, standing in for its chip on the stage.
  const removal = selection.action === 'delete'
  const onRed = removal && 'text-white hover:bg-white/15 hover:text-white'
  return (
    <div
      ref={ref}
      style={{ left, top }}
      className={cn(
        'absolute z-20 flex max-w-80 items-center gap-0.5 rounded-xl border p-1 shadow-lg backdrop-blur-md',
        removal ? 'border-destructive bg-destructive text-white' : 'border-border/60 bg-background/95',
      )}
      onPointerDown={(event) => event.stopPropagation()}
      data-testid="ai-selection-summary"
    >
      <Button type="button" size="sm" variant="ghost" title={t('chat.imageAiEditor.editTarget')} onClick={onOpenMenu}
        className={cn('h-8 min-w-0 gap-2 px-2.5 text-sm font-medium', onRed)} data-testid="ai-selection-open">
        <ImageEditIcon kind={summary.kind} className="size-4 shrink-0" />
        <span className="truncate">{summary.label}</span>
      </Button>
      <IconButton
        size="sm" variant="ghost" tooltip={t('chat.imageAiEditor.discardTarget')} aria-label={t('chat.imageAiEditor.discardTarget')}
        onClick={onRemove} className={cn('size-8 shrink-0', onRed)} data-testid="ai-selection-summary-discard"
      >
        <X />
      </IconButton>
    </div>
  )
}

function DoneButton({ onClick, className }: { onClick?: () => void; className?: string }) {
  const { t } = useTranslation()
  return (
    <IconButton
      size="md" tooltip={t('chat.imageAiEditor.done')} aria-label={t('chat.imageAiEditor.done')} onClick={onClick} data-testid="ai-selection-confirm"
      className={cn('shrink-0 rounded-full bg-primary text-primary-foreground shadow-sm hover:bg-primary/90 hover:text-primary-foreground', className)}
    >
      <Check />
    </IconButton>
  )
}

function SelectionMenu({ selection, index, layout, stage, onEdit, onChange, onRemove, autoFocusName, onDone }: AiSelectionPanelProps) {
  const { t } = useTranslation()
  const noteRef = useRef<HTMLTextAreaElement>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const [hexDraft, setHexDraft] = useState(selection.color ?? '')

  const { ref: panelRef, left, top } = usePanelPlacement(selection, layout, stage, PANEL_WIDTH, 150, true)

  const transform = selectionTransform(selection)
  const transformParts: string[] = []
  if (transform?.moved) transformParts.push(t('chat.imageAiEditor.transformMoved'))
  if (transform?.resized) {
    const uniform = uniformScale(transform)
    transformParts.push(
      uniform !== null
        ? `${Math.round(uniform * 100)}%`
        : `${Math.round(transform.scaleX * 100)}% × ${Math.round(transform.scaleY * 100)}%`,
    )
  }
  if (transform?.rotated) transformParts.push(`${Math.round(transform.rotation)}°`)

  const pick = (action: AiSelectionAction, focus?: { current: HTMLElement | null }) => {
    if (action !== selection.action) onChange(setSelectionAction(selection, action))
    if (action === 'color') setHexDraft('')
    if (focus) requestAnimationFrame(() => focus.current?.focus())
  }
  const setColor = (color: string) => {
    setHexDraft(color)
    onChange({ ...selection, color })
  }
  /** Enter finishes the task, except while an IME is composing. */
  const doneOnEnter = (event: ReactKeyboardEvent) => {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
    event.preventDefault()
    onDone?.()
  }

  const { action } = selection
  const card = 'rounded-2xl border border-border/60 bg-background/95 shadow-lg backdrop-blur-md'
  const name = selection.name.trim()

  return (
    <div
      ref={panelRef}
      style={{ left, top, width: PANEL_WIDTH }}
      className="absolute z-20 flex flex-col gap-2"
      onPointerDown={(event) => event.stopPropagation()}
      data-testid="ai-selection-panel"
    >
      <div className="grid grid-cols-4 gap-2" role="group">
        <PanelAction id="describe" icon={Pencil} label={t('chat.imageAiEditor.actionDescribe')} active={action === 'describe'} onClick={() => pick('describe', noteRef)} />
        <PanelAction id="color" icon={Palette} label={t('chat.imageAiEditor.actionColor')} active={action === 'color'} onClick={() => pick('color')} />
        <PanelAction id="extract" icon={Scissors} label={t('chat.imageAiEditor.actionExtract')} active={action === 'extract'} onClick={() => pick('extract', nameRef)} />
        <PanelAction
          id="delete" icon={Trash2} label={t('chat.imageAiEditor.actionDelete')} active={action === 'delete'} destructive
          onClick={() => {
            pick('delete')
            onDone?.()
          }}
        />
      </div>

      <div className={cn(card, 'flex items-center gap-1.5 p-1.5')}>
        <span
          className="flex size-5 shrink-0 items-center justify-center rounded-full text-xs font-semibold text-white"
          style={{ backgroundColor: AI_MARK_COLOR }}
        >
          {index + 1}
        </span>
        <Input
          ref={nameRef}
          value={selection.name}
          onChange={(event) => onEdit({ ...selection, name: event.target.value })}
          onKeyDown={action === 'extract' ? doneOnEnter : undefined}
          placeholder={t('chat.imageAiEditor.namePlaceholder')}
          aria-label={t('chat.imageAiEditor.namePlaceholder')}
          autoFocus={autoFocusName}
          className="h-7 flex-1 border-0 bg-transparent px-1.5 text-sm shadow-none focus-visible:ring-0 dark:bg-transparent"
          data-testid="ai-selection-name"
        />
        <IconButton size="sm" variant="ghost" tooltip={t('chat.imageAiEditor.discardTarget')} aria-label={t('chat.imageAiEditor.discardTarget')} onClick={onRemove} data-testid="ai-selection-discard">
          <SquareX />
        </IconButton>
        {action === 'extract' && <DoneButton onClick={onDone} />}
      </div>

      {action === 'color' && (
        <div className={cn(card, 'flex flex-wrap items-center gap-1.5 p-2')} data-testid="ai-selection-colors">
          {EDITOR_COLORS.map((swatch) => (
            <button
              key={swatch}
              type="button"
              aria-label={swatch}
              onClick={() => setColor(swatch)}
              className={cn(
                'size-5 shrink-0 rounded-full border transition-transform',
                swatch === '#ffffff' ? 'border-border' : 'border-black/15',
                selection.color?.toLowerCase() === swatch.toLowerCase() && 'scale-115 ring-2 ring-primary ring-offset-1 ring-offset-background',
              )}
              style={{ backgroundColor: swatch }}
            />
          ))}
          <label
            title={t('chat.imageEditor.customColor')}
            className="relative flex size-5 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-full border border-border bg-gradient-to-tr from-red-500 via-green-500 to-blue-500"
          >
            <input
              type="color"
              value={selection.color ?? '#ff0000'}
              // The system picker reports every step of a drag: follow it without an undo step each.
              onChange={(event) => {
                setHexDraft(event.target.value)
                onEdit({ ...selection, color: event.target.value })
              }}
              className="absolute inset-0 cursor-pointer opacity-0"
              aria-label={t('chat.imageEditor.customColor')}
            />
          </label>
          <Input
            value={hexDraft}
            onChange={(event) => {
              const value = event.target.value.trim()
              setHexDraft(value)
              const hex = value.startsWith('#') ? value : `#${value}`
              if (HEX.test(hex)) onChange({ ...selection, color: hex.toLowerCase() })
            }}
            onKeyDown={doneOnEnter}
            placeholder="#RRGGBB"
            aria-label={t('chat.imageAiEditor.colorValue')}
            spellCheck={false}
            className="h-6 w-24 px-1.5 font-mono text-xs uppercase"
            data-testid="ai-selection-hex"
          />
          <DoneButton onClick={onDone} className="ml-auto" />
        </div>
      )}

      {action === 'describe' && (
        <div className={cn(card, 'flex items-end gap-2 p-3 pr-2')}>
          <Textarea
            ref={noteRef}
            value={selection.note}
            onChange={(event) => onEdit({ ...selection, note: event.target.value })}
            onKeyDown={doneOnEnter}
            placeholder={name ? t('chat.imageAiEditor.notePlaceholderNamed', { name }) : t('chat.imageAiEditor.notePlaceholder')}
            aria-label={t('chat.imageAiEditor.notePlaceholder')}
            rows={2}
            className="min-h-12 flex-1 resize-none border-0 bg-transparent p-0 text-sm shadow-none focus-visible:ring-0 dark:bg-transparent"
            data-testid="ai-selection-note"
          />
          <DoneButton onClick={onDone} />
        </div>
      )}

      {action === 'transform' && (
        <div className={cn(card, 'flex items-center justify-between gap-2 p-1.5 pl-3')} data-testid="ai-selection-transform">
          <span className="min-w-0 truncate text-sm text-muted-foreground">{transformParts.join(' · ')}</span>
          <div className="flex shrink-0 items-center gap-1">
            <IconButton size="md" variant="ghost" tooltip={t('chat.imageAiEditor.resetTransform')} aria-label={t('chat.imageAiEditor.resetTransform')} onClick={() => pick('describe')}>
              <RotateCcw />
            </IconButton>
            <DoneButton onClick={onDone} />
          </div>
        </div>
      )}
    </div>
  )
}

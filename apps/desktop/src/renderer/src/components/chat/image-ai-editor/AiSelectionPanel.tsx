import { useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowRight, Palette, Pencil, RotateCcw, Scissors, SquareX, Trash2, X } from 'lucide-react'
import { Button } from '@superone/ui/components/ui/button'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { Input } from '@superone/ui/components/ui/input'
import { Textarea } from '@superone/ui/components/ui/textarea'
import { cn } from '@superone/ui/lib/utils'
import { EDITOR_COLORS } from '../image-editor/image-editor-model'
import {
  frameBounds,
  resetTarget,
  selectionColor,
  selectionTransform,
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
  /** Keep the adjustment and let go of the target. */
  onDone?: () => void
  /** Put the box back where it was before this round of adjustments. */
  onCancelAdjust?: () => void
}

const HEX = /^#[0-9a-f]{6}$/i

interface ScreenBox { left: number; top: number; right: number; bottom: number }

/** The target's box on screen, including the rotate knob above it. */
function panelReach(selection: AiSelection, layout: AiStageLayout): ScreenBox {
  const { target } = selection
  const bounds = frameBounds(target)
  const xs = [bounds.x, bounds.x + bounds.width]
  const ys = [bounds.y, bounds.y + bounds.height]
  if (selection.action === 'edit') {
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

/** Name, quick actions and note for the selected target, floating next to its box; after an adjustment, just Done. */
export function AiSelectionPanel(props: AiSelectionPanelProps) {
  return props.adjusted ? <AdjustedBar {...props} /> : <SelectionMenu {...props} />
}

/** Where a floating element of the panel goes, re-placed as its own size changes. */
function usePanelPlacement(selection: AiSelection, layout: AiStageLayout, stage: AiSelectionPanelProps['stage'], width: number, initialHeight: number) {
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
  return { ref, ...placePanel(panelReach(selection, layout), size, stage) }
}

function AdjustedBar({ selection, layout, stage, onDone, onCancelAdjust }: AiSelectionPanelProps) {
  const { t } = useTranslation()
  const { ref, left, top } = usePanelPlacement(selection, layout, stage, 132, 40)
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

function SelectionMenu({ selection, index, layout, stage, onEdit, onChange, onRemove, autoFocusName, onDone }: AiSelectionPanelProps) {
  const { t } = useTranslation()
  const noteRef = useRef<HTMLTextAreaElement>(null)
  const [colorOpen, setColorOpen] = useState(Boolean(selection.color))
  const [hexDraft, setHexDraft] = useState(selection.color ?? '')
  // Another target shows its own colour state.
  const [shownFor, setShownFor] = useState(selection.id)
  if (shownFor !== selection.id) {
    setShownFor(selection.id)
    setColorOpen(Boolean(selection.color))
    setHexDraft(selection.color ?? '')
  }

  const { ref: panelRef, left, top } = usePanelPlacement(selection, layout, stage, PANEL_WIDTH, 150)

  const transform = selection.action === 'edit' ? selectionTransform(selection) : null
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

  const setAction = (action: AiSelectionAction) => {
    // Removing or extracting a target leaves no room for a move; switching back keeps the plain box.
    onChange(action === 'edit' ? { ...selection, action } : { ...resetTarget(selection), action, color: undefined })
    if (action !== 'edit') setColorOpen(false)
  }
  const setColor = (color: string | undefined) => {
    setHexDraft(color ?? '')
    onChange({ ...selection, action: 'edit', color })
  }

  const editing = selection.action === 'edit'
  const describe = () => {
    if (!editing) setAction('edit')
    setColorOpen(false)
    requestAnimationFrame(() => noteRef.current?.focus())
  }
  const recolour = () => {
    if (!editing) setAction('edit')
    setColorOpen((open) => !open)
  }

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
      <div className={cn(card, 'flex items-center gap-1.5 p-1.5')}>
        <span
          className="flex size-5 shrink-0 items-center justify-center rounded-full text-xs font-semibold text-white"
          style={{ backgroundColor: selectionColor(index) }}
        >
          {index + 1}
        </span>
        <Input
          value={selection.name}
          onChange={(event) => onEdit({ ...selection, name: event.target.value })}
          placeholder={t('chat.imageAiEditor.namePlaceholder')}
          aria-label={t('chat.imageAiEditor.namePlaceholder')}
          autoFocus={autoFocusName}
          className="h-7 flex-1 border-0 bg-transparent px-1.5 text-sm shadow-none focus-visible:ring-0 dark:bg-transparent"
          data-testid="ai-selection-name"
        />
        <IconButton size="sm" variant="ghost" tooltip={t('chat.imageAiEditor.discardTarget')} aria-label={t('chat.imageAiEditor.discardTarget')} onClick={onRemove} data-testid="ai-selection-discard">
          <SquareX />
        </IconButton>
      </div>

      <div className="grid grid-cols-4 gap-2" role="group">
        <PanelAction id="describe" icon={Pencil} label={t('chat.imageAiEditor.actionDescribe')} active={editing && !colorOpen} onClick={describe} />
        <PanelAction id="color" icon={Palette} label={t('chat.imageAiEditor.actionColor')} active={editing && colorOpen} onClick={recolour} />
        <PanelAction
          id="extract" icon={Scissors} label={t('chat.imageAiEditor.actionExtract')} active={selection.action === 'extract'}
          onClick={() => setAction(selection.action === 'extract' ? 'edit' : 'extract')}
        />
        <PanelAction
          id="delete" icon={Trash2} label={t('chat.imageAiEditor.actionDelete')} active={selection.action === 'delete'} destructive
          onClick={() => setAction(selection.action === 'delete' ? 'edit' : 'delete')}
        />
      </div>

      {selection.action === 'edit' && colorOpen && (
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
                onEdit({ ...selection, action: 'edit', color: event.target.value })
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
              if (HEX.test(hex)) onChange({ ...selection, action: 'edit', color: hex.toLowerCase() })
            }}
            placeholder="#RRGGBB"
            aria-label={t('chat.imageAiEditor.colorValue')}
            spellCheck={false}
            className="h-6 w-24 px-1.5 font-mono text-xs uppercase"
            data-testid="ai-selection-hex"
          />
          {selection.color && (
            <IconButton size="xs" variant="ghost" tooltip={t('chat.imageAiEditor.clearColor')} aria-label={t('chat.imageAiEditor.clearColor')} onClick={() => setColor(undefined)}>
              <X />
            </IconButton>
          )}
        </div>
      )}

      <div className={cn(card, 'relative flex flex-col gap-1 p-3')}>
        {selection.action === 'edit' ? (
          <Textarea
            ref={noteRef}
            value={selection.note}
            onChange={(event) => onEdit({ ...selection, note: event.target.value })}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault()
                onDone?.()
              }
            }}
            placeholder={name ? t('chat.imageAiEditor.notePlaceholderNamed', { name }) : t('chat.imageAiEditor.notePlaceholder')}
            aria-label={t('chat.imageAiEditor.notePlaceholder')}
            rows={2}
            className="min-h-12 resize-none border-0 bg-transparent p-0 pr-7 text-sm shadow-none focus-visible:ring-0 dark:bg-transparent"
            data-testid="ai-selection-note"
          />
        ) : (
          <p className="pr-7 text-xs leading-relaxed text-muted-foreground">
            {t(selection.action === 'delete' ? 'chat.imageAiEditor.deleteHint' : 'chat.imageAiEditor.extractHint')}
          </p>
        )}
        <IconButton
          size="sm" variant="ghost" tooltip={t('chat.imageAiEditor.closeMenu')} aria-label={t('chat.imageAiEditor.closeMenu')}
          onClick={onDone} className="absolute right-1.5 top-1.5" data-testid="ai-selection-close"
        >
          <X />
        </IconButton>
        <div className="flex items-center justify-between gap-2">
          {transformParts.length > 0 ? (
            <div className="flex min-w-0 items-center gap-0.5 rounded-full bg-muted/60 py-0.5 pl-2.5 pr-0.5 text-xs text-muted-foreground" data-testid="ai-selection-transform">
              <span className="truncate">{transformParts.join(' · ')}</span>
              <IconButton size="xs" variant="ghost" tooltip={t('chat.imageAiEditor.resetTransform')} aria-label={t('chat.imageAiEditor.resetTransform')} onClick={() => onChange(resetTarget(selection))}>
                <RotateCcw />
              </IconButton>
            </div>
          ) : <span />}
          <IconButton
            size="sm" variant="ghost" tooltip={t('chat.imageAiEditor.done')} aria-label={t('chat.imageAiEditor.done')}
            onClick={onDone} className="rounded-full bg-muted/60" data-testid="ai-selection-confirm"
          >
            <ArrowRight />
          </IconButton>
        </div>
      </div>
    </div>
  )
}

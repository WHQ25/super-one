import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Brush, Eraser, ImageOff, Layers, Loader2, Redo2, ScanSearch, SquareDashedMousePointer, Trash2, Undo2, X } from 'lucide-react'
import { toast } from 'sonner'
import { CommandShortcut } from '@superone/ui/components/ui/command'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { cn } from '@superone/ui/lib/utils'
import type { SessionWriteTarget } from '@/stores/chat'
import type { ComposerValue } from '../composer/composer-slot/composer-stack'
import { ImageComposerBody, type PromptMarks } from '../composer/media-composer/ImageComposer'
import type { PromptChip } from '../composer/media-composer/ImagePromptField'
import type { ComposerReference } from '../composer/media-composer/MediaReferences'
import { toggleControl } from '../composer/media-composer/MediaSelectors'
import { holdMediaRun } from '../composer/media-composer/media-composer-runs'
import { prepareMediaTarget } from '../composer/media-composer/prepare-media-target'
import { resolvePromptTokens } from '../composer/media-composer/prompt-tokens'
import { useMediaComposer } from '../composer/media-composer/use-media-composer'
import { pushHistory, redoHistory, undoHistory } from '../image-editor/image-editor-model'
import { AiEditorStage, type AiStageLayout } from './AiEditorStage'
import { AiLayerPanel } from './AiLayerPanel'
import { AiSelectionPanel } from './AiSelectionPanel'
import { buildAiEditGeneration, imageOrdinal } from './image-ai-editor-handoff'
import { changeLabel } from './image-ai-editor-labels'
import { buildAiEditRequest, MASK_NAME, targetName } from './image-ai-editor-prompt'
import { MASK_MARK, applyPromptMarks, emptyRemovedMarks } from './image-ai-editor-mark-tokens'
import { buildAiEditResult, type AiEditResult } from './image-ai-editor-export'
import {
  EMPTY_AI_DOCUMENT,
  hasMask,
  isDocumentEmpty,
  removeSelection,
  selectionFromBox,
  updateSelection,
  type AiEditDocument,
  type AiEditHistory,
  type AiEditorTool,
  type AiSelection,
} from './image-ai-editor-model'
import { isSvgSource, svgDataUrl, svgRasterSize } from '@/lib/svg-source'
import { measureSvgLayer, parseSvgLayers, svgWithLayers, type SvgLayer } from './svg-layers'

const isWindows = window.app.platform === 'win32'

/** What the hand-over needs to know about the picture beyond the markup. */
export interface AiEditSubmission extends AiEditResult {
  /** True when the source is an SVG, which travels as a rendering of itself. */
  svg: boolean
  /** Labels of the SVG layers the user switched off. */
  hiddenLayers: string[]
  /** Pictures the user added in the composer, which travel after the original, guide and mask. */
  references: ComposerReference[]
  /** The composer's prompt with its marks and references as tokens, which the agent hand-over lays out inline. */
  prompt: string
}

export interface ImageAIEditorProps {
  /** URL the picture loads from. */
  src: string
  /** File name, shown to the model and used to name the derived pictures. */
  name: string
  /** Path on disk, a fallback when `src` cannot be read into a canvas, and what an image model gets as the original. */
  filePath?: string
  /** The session generated pictures go to; without one, only Send to Agent is offered. */
  session?: SessionWriteTarget
  /** Marks present when the editor opens, e.g. boxes proposed by a detector. */
  initialDocument?: AiEditDocument
  /** Stage the edit in the chat input. Resolves true when it went through and the editor can close. */
  onSendToAgent: (submission: AiEditSubmission) => Promise<boolean>
  onClose: () => void
}

interface LoadedImage {
  element: HTMLImageElement
  width: number
  height: number
  /** What the stage shows: the source itself, or the SVG with its layer switches applied. */
  displaySrc: string
}

const STAGE_INSET = { top: 64, side: 24 }
/** Space left under the composer, and above it for the selection panel. */
const COMPOSER_GAP = 16
const NO_SESSION: SessionWriteTarget = { projectPath: '', sessionId: '' }
/** Keys the image viewers act on (paging, panning, zoom), plus the editor's own brush-size keys. */
const VIEWER_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', '+', '=', '-', '_', '0', '[', ']'])

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    // A media-server picture read into a canvas must be CORS-clean, or export throws.
    if (!url.startsWith('data:') && !url.startsWith('blob:')) image.crossOrigin = 'anonymous'
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('Image failed to load'))
    image.src = url
  })
}

async function readSvgText(src: string, filePath?: string): Promise<string> {
  try {
    const response = await fetch(src)
    if (response.ok) return await response.text()
  } catch { /* fall through to the file */ }
  if (filePath) {
    const res = await window.app.readFileAsDataUri(filePath)
    if (res.ok) return await (await fetch(res.dataUri)).text()
  }
  throw new Error('SVG source is unavailable')
}

/** A key inside an open menu or popover (the composer's selectors) is its own, Escape included. */
function inPopup(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest('[data-radix-popper-content-wrapper]'))
}

function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  return Boolean(el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable))
}

/**
 * Marks up a picture for an image model: boxed targets that can be named,
 * moved, resized, rotated, recoloured, removed or extracted, plus a brushed
 * mask and an instruction. The picture itself is never changed here.
 */
export function ImageAIEditor({ src, name, filePath, session, initialDocument = EMPTY_AI_DOCUMENT, onSendToAgent, onClose }: ImageAIEditorProps) {
  const { t } = useTranslation()
  const svg = isSvgSource(src, name)
  const [svgText, setSvgText] = useState<string | null>(null)
  const [hiddenLayers, setHiddenLayers] = useState<ReadonlySet<number>>(new Set())
  const [layersOpen, setLayersOpen] = useState(true)
  const [image, setImage] = useState<LoadedImage | null>(null)
  const [loadError, setLoadError] = useState(false)

  const [history, setHistory] = useState<AiEditHistory>({ past: [], present: initialDocument, future: [] })
  const [draft, setDraft] = useState<AiEditDocument | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [freshId, setFreshId] = useState<string | null>(null)
  /** The target whose full menu is open, a fresh one included; any other picked target shows its summary first. Only it can be dragged. */
  const [menuId, setMenuId] = useState<string | null>(null)
  /** The selected target as it was before the user dragged, resized or rotated it; its panel shrinks to Done, and × restores it. */
  const [adjustedFrom, setAdjustedFrom] = useState<AiSelection | null>(null)
  const [tool, setTool] = useState<AiEditorTool>('select')
  const [brushRatio, setBrushRatio] = useState(0.05)
  const [includeGuide, setIncludeGuide] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [handoffError, setHandoffError] = useState('')
  /** Where the last generation went; preparing a remote draft can replace `session`. */
  const [resultTarget, setResultTarget] = useState<SessionWriteTarget | null>(null)
  const [composerValue, setComposerValue] = useState<ComposerValue>({})
  const [instanceId] = useState(() => crypto.randomUUID())
  // The run lives outside the composer slot, for as long as the editor is open.
  useEffect(() => holdMediaRun(instanceId), [instanceId])
  const media = useMediaComposer('image', { instanceId, session: session ?? NO_SESSION, value: composerValue, onValueChange: setComposerValue, active: true })
  /** The prompt with the marks and references it mentions as tokens; `resolveInstruction` gives what the request reads. */
  const prompt = media.form.prompt
  const agentMode = media.form.runMode === 'agent'
  const composerRef = useRef<HTMLDivElement>(null)
  const [composerHeight, setComposerHeight] = useState(140)
  const inset = useMemo(() => ({ ...STAGE_INSET, bottom: composerHeight + COMPOSER_GAP * 2 }), [composerHeight])
  const [layout, setLayout] = useState<AiStageLayout | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const [rootSize, setRootSize] = useState({ width: 0, height: 0 })

  const doc = draft ?? history.present
  const layers = useMemo(() => (svgText ? parseSvgLayers(svgText) : []), [svgText])

  useEffect(() => {
    if (!svg) return
    let cancelled = false
    readSvgText(src, filePath).then((text) => { if (!cancelled) setSvgText(text) }).catch(() => { if (!cancelled) setLoadError(true) })
    return () => { cancelled = true }
  }, [svg, src, filePath])

  useEffect(() => {
    if (svg && svgText === null) return
    let cancelled = false
    const displaySrc = svg ? svgDataUrl(hiddenLayers.size ? svgWithLayers(svgText!, (index) => !hiddenLayers.has(index)) : svgText!) : src
    const load = async () => {
      let element: HTMLImageElement
      let shown = displaySrc
      try {
        element = await loadImage(displaySrc)
      } catch (error) {
        if (svg || !filePath) throw error
        const res = await window.app.readFileAsDataUri(filePath)
        if (!res.ok) throw error
        shown = res.dataUri
        element = await loadImage(shown)
      }
      // An SVG has no pixels of its own; it is edited at the size it would be rendered for a model.
      const size = svg ? svgRasterSize(element.naturalWidth, element.naturalHeight) : { width: element.naturalWidth || 1, height: element.naturalHeight || 1 }
      return { element, ...size, displaySrc: shown }
    }
    load().then((loaded) => { if (!cancelled) setImage(loaded) }).catch(() => { if (!cancelled) setLoadError(true) })
    return () => { cancelled = true }
  }, [svg, svgText, hiddenLayers, src, filePath])

  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    const measure = () => setRootSize({ width: root.clientWidth, height: root.clientHeight })
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(root)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const composer = composerRef.current
    if (!composer) return
    const observer = new ResizeObserver(() => setComposerHeight(composer.offsetHeight))
    observer.observe(composer)
    return () => observer.disconnect()
  }, [])

  const commit = useCallback((next: AiEditDocument | null) => {
    setDraft(null)
    if (next) setHistory((state) => pushHistory(state, next))
  }, [])
  /** Typing in a field changes the present state without adding an undo step per keystroke. */
  const editSelection = useCallback((next: AiSelection) => {
    setHistory((state) => ({ ...state, present: updateSelection(state.present, next.id, () => next) }))
  }, [])
  const changeSelection = useCallback((next: AiSelection) => {
    setHistory((state) => pushHistory(state, updateSelection(state.present, next.id, () => next)))
  }, [])
  const discardSelection = useCallback((id: string) => {
    setHistory((state) => pushHistory(state, removeSelection(state.present, id)))
    setSelectedId((current) => (current === id ? null : current))
  }, [])
  const undo = useCallback(() => {
    setAdjustedFrom(null)
    setHistory(undoHistory)
  }, [])
  const redo = useCallback(() => {
    setAdjustedFrom(null)
    setHistory(redoHistory)
  }, [])
  const clearAll = useCallback(() => {
    setHistory((state) => (isDocumentEmpty(state.present) ? state : pushHistory(state, EMPTY_AI_DOCUMENT)))
    setSelectedId(null)
  }, [])

  const selectedIndex = doc.selections.findIndex((selection) => selection.id === selectedId)
  const selected = selectedIndex >= 0 ? doc.selections[selectedIndex]! : null
  // Each mark as the chip the chat input will show, by the id its prompt token carries.
  const markChanges = useMemo(() => {
    const changes = buildAiEditRequest({ document: doc, width: image?.width ?? 1, height: image?.height ?? 1, instruction: '', images: { original: JSON.stringify(name), mask: 'the mask' } }).changes
    return new Map(changes.flatMap((change) => {
      if (change.number !== undefined) return [[doc.selections[change.number - 1]!.id, change] as const]
      return change.kind === 'mask' ? [[MASK_MARK, change] as const] : []
    }))
  }, [doc, image?.width, image?.height, name])
  const markIds = useMemo(() => [...markChanges.keys()], [markChanges])
  const selectedChange = selected ? markChanges.get(selected.id) : undefined
  const selectedSummary = selectedChange && { kind: selectedChange.kind, label: changeLabel(selectedChange) }
  const references = media.form.references
  /** The prompt as the request reads it: marks by their target number, references as the receiver names them. */
  const resolveInstruction = useCallback((referenceName: (index: number) => string) => resolvePromptTokens(prompt, (id) => {
    if (id === MASK_MARK) return MASK_NAME
    const target = doc.selections.findIndex((selection) => selection.id === id)
    if (target >= 0) return targetName(target + 1)
    const index = references.findIndex((reference) => reference.id === id)
    return index >= 0 ? referenceName(index) : ''
  }), [prompt, doc.selections, references])
  const markChip = useCallback((id: string): PromptChip | undefined => {
    const change = markChanges.get(id)
    if (!change) return undefined
    const mask = id === MASK_MARK
    return {
      type: 'mark',
      kind: change.kind,
      content: change.text,
      label: changeLabel(change),
      active: mask ? tool !== 'select' : id === selectedId && tool === 'select',
      onActivate: () => {
        setFreshId(null)
        if (id !== selectedId) setMenuId(null)
        setSelectedId(mask ? null : id)
        setTool(mask ? 'brush' : 'select')
      },
    }
  }, [markChanges, selectedId, tool])
  /** Marks whose chips were deleted in the prompt, so the prompt's own undo can bring them back. */
  const promptRemoved = useRef(emptyRemovedMarks())
  /** A chip deleted in the prompt drops its mark, and one the prompt brings back restores it, as one undo step. */
  const marks = useMemo((): PromptMarks => ({
    ids: markIds,
    chip: markChip,
    onPromptEdit: (current, next) => {
      const present = applyPromptMarks(history.present, current, next, promptRemoved.current)
      if (present === history.present) return
      setHistory((state) => pushHistory(state, present))
      setSelectedId((selected) => (selected && !present.selections.some((selection) => selection.id === selected) ? null : selected))
    },
  }), [markIds, markChip, history.present])
  /** There is something to draw on a guide. */
  const marked = doc.selections.length > 0 || hasMask(doc)
  const hasRequest = !isDocumentEmpty(doc) || resolveInstruction(() => '').length > 0
  const canSubmit = Boolean(image) && !submitting && hasRequest && (agentMode ? !media.busy : media.ready && Boolean(session))

  /** Send to Agent stages the edit in the chat input; Generate runs it here with the chosen model. */
  const submit = useCallback(async () => {
    if (!image || !canSubmit) return
    setSubmitting(true)
    setHandoffError('')
    try {
      const result = buildAiEditResult(image.element, image, history.present, '', name, { guide: includeGuide })
      // A model gets the original, the guide and the mask before the references; the agent gets the prompt as it is.
      const before = 1 + (result.guide ? 1 : 0) + (result.mask ? 1 : 0)
      const submission: AiEditSubmission = {
        ...result,
        instruction: agentMode ? '' : resolveInstruction((index) => imageOrdinal(before + index)),
        prompt,
        svg,
        hiddenLayers: layers.filter((layer) => hiddenLayers.has(layer.index)).map((layer) => layer.label),
        references,
      }
      if (agentMode) {
        if (await onSendToAgent(submission)) onClose()
        return
      }
      const generation = await buildAiEditGeneration(submission, { path: filePath ?? '', name })
      // A remote draft is replaced by a real session on the first run; later runs go to that one.
      const target = await prepareMediaTarget(resultTarget ?? session!)
      if (!target) {
        setHandoffError(t('chat.imageAiEditor.noSession'))
        return
      }
      setResultTarget(target)
      media.generate({ prompt: generation.prompt, references: [...generation.references, ...submission.references.map(({ id: _id, ...reference }) => reference)], session: target })
    } catch (error) {
      toast.error(t('chat.imageAiEditor.handoffFailed', { error: error instanceof Error ? error.message : String(error) }))
    } finally {
      setSubmitting(false)
    }
  }, [image, canSubmit, history.present, resolveInstruction, prompt, references, name, includeGuide, svg, layers, hiddenLayers, agentMode, onSendToAgent, onClose, filePath, session, resultTarget, media, t])

  useEffect(() => {
    // The editor is the top layer. A key it uses, or one a viewer underneath would act on
    // (paging, zoom, add to chat), stops here; typing and focus moves are left alone.
    const onKeyDown = (event: KeyboardEvent) => {
      const mod = event.metaKey || event.ctrlKey
      const key = event.key.toLowerCase()
      // A selector of the composer is open: its arrows, Escape and typing are its own.
      if (inPopup(event.target)) return
      // So are a dialog's opened over the editor, like a reference picture's viewer.
      if (event.target instanceof Element && !rootRef.current?.contains(event.target) && event.target.closest('[role="dialog"]')) return
      const typing = isEditableTarget(event.target)
      const consume = () => {
        event.preventDefault()
        event.stopPropagation()
      }
      if (mod && event.key === 'Enter') {
        consume()
        void submit()
      } else if (event.key === 'Escape') {
        consume()
        if (typing) (event.target as HTMLElement).blur()
        else if (selectedId) setSelectedId(null)
        else onClose()
      } else if (VIEWER_KEYS.has(event.key)) {
        event.stopPropagation()
        if (typing || mod) return
        if (event.key === '[') setBrushRatio((ratio) => Math.max(0.01, ratio - 0.01))
        else if (event.key === ']') setBrushRatio((ratio) => Math.min(0.25, ratio + 0.01))
      } else if (typing) {
        return
      } else if (mod && key === 'z') {
        consume()
        if (event.shiftKey) redo()
        else undo()
      } else if (mod && key === 'y') {
        consume()
        redo()
      } else if (!mod && (event.key === 'Delete' || event.key === 'Backspace') && selectedId) {
        consume()
        discardSelection(selectedId)
      } else if (!mod && (key === 'v' || key === 'b' || key === 'e')) {
        consume()
        setTool(key === 'v' ? 'select' : key === 'b' ? 'brush' : 'eraser')
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [submit, selectedId, onClose, undo, redo, discardSelection])

  const markLayer = useCallback(async (layer: SvgLayer) => {
    if (!image || !svgText) return
    const box = await measureSvgLayer(svgText, layer.index, image.width, image.height).catch(() => null)
    if (!box) {
      toast.info(t('chat.imageAiEditor.layerEmpty'))
      return
    }
    const selection = selectionFromBox(crypto.randomUUID(), layer.label, box)
    setHistory((state) => pushHistory(state, { ...state.present, selections: [...state.present.selections, selection] }))
    setSelectedId(selection.id)
    setMenuId(selection.id)
    setTool('select')
  }, [image, svgText, t])

  const toolButtons: { id: AiEditorTool; icon: typeof Brush; label: string; shortcut: string }[] = [
    { id: 'select', icon: SquareDashedMousePointer, label: t('chat.imageAiEditor.toolSelect'), shortcut: 'V' },
    { id: 'brush', icon: Brush, label: t('chat.imageAiEditor.toolBrush'), shortcut: 'B' },
    { id: 'eraser', icon: Eraser, label: t('chat.imageAiEditor.toolEraser'), shortcut: 'E' },
  ]
  const undoShortcut = isWindows ? 'Ctrl+Z' : '⌘Z'
  const redoShortcut = isWindows ? 'Ctrl+Y' : '⌘⇧Z'
  const brushSize = image ? Math.max(4, Math.round(Math.max(image.width, image.height) * brushRatio)) : 4
  const toolbarButton = 'size-8 rounded-lg disabled:opacity-35'

  return (
    <div ref={rootRef} className="relative h-full w-full select-none overflow-hidden bg-background" data-testid="image-ai-editor">
      {image ? (
        <AiEditorStage
          src={image.displaySrc}
          alt={name}
          width={image.width}
          height={image.height}
          document={doc}
          selectedId={selectedId}
          editingId={selected && menuId === selected.id ? selected.id : null}
          tool={tool}
          brushSize={brushSize}
          inset={inset}
          onSelect={(id) => {
            if (id !== selectedId) {
              setAdjustedFrom(null)
              setMenuId(null)
            }
            setSelectedId(id)
            setFreshId(null)
          }}
          onDraft={setDraft}
          onCommit={(next) => {
            // A box that was just drawn asks for its name straight away.
            const added = next && next.selections.length > history.present.selections.length ? next.selections[next.selections.length - 1]! : null
            setFreshId(added?.id ?? null)
            if (added) setMenuId(added.id)
            // Moving the selected box turns its menu into Done; the first adjustment of a round is what × goes back to.
            const before = selected && !added ? history.present.selections.find((selection) => selection.id === selected.id) : undefined
            const after = before && next?.selections.find((selection) => selection.id === before.id)
            if (before && after && after.target !== before.target && adjustedFrom?.id !== before.id) setAdjustedFrom(before)
            commit(next)
          }}
          onLayout={setLayout}
        >
          {selected && layout && !draft && tool === 'select' && (
            <AiSelectionPanel
              key={selected.id}
              selection={selected}
              index={selectedIndex}
              layout={layout}
              stage={{ width: rootSize.width, height: rootSize.height, top: inset.top - 8, bottom: inset.bottom - COMPOSER_GAP }}
              onEdit={editSelection}
              onChange={changeSelection}
              onRemove={() => discardSelection(selected.id)}
              autoFocusName={freshId === selected.id}
              adjusted={adjustedFrom?.id === selected.id}
              summary={menuId === selected.id ? undefined : selectedSummary}
              onOpenMenu={() => setMenuId(selected.id)}
              onDone={() => {
                setAdjustedFrom(null)
                setSelectedId(null)
              }}
              onCancelAdjust={() => {
                if (adjustedFrom) changeSelection(adjustedFrom)
                setAdjustedFrom(null)
              }}
            />
          )}
        </AiEditorStage>
      ) : (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-sm text-muted-foreground" role="status">
          {loadError ? (
            <>
              <ImageOff className="size-6" />
              <span>{t('chat.imageAiEditor.loadFailed')}</span>
            </>
          ) : (
            <Loader2 className="size-5 animate-spin" aria-label={t('chat.imageAiEditor.loading')} />
          )}
        </div>
      )}

      {/* Top toolbar */}
      <div
        style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
        className="absolute left-1/2 top-3 z-30 flex max-w-[96%] -translate-x-1/2 flex-nowrap items-center gap-1 overflow-x-auto rounded-xl border border-border/60 bg-background/90 px-2 py-1.5 shadow-lg backdrop-blur-md [&>*]:shrink-0"
        data-testid="ai-editor-toolbar"
      >
        {toolButtons.map((item) => {
          const Icon = item.icon
          return (
            <IconButton
              key={item.id}
              size="sm"
              variant="ghost"
              aria-label={item.label}
              aria-pressed={tool === item.id}
              tooltip={<><span>{item.label}</span> <CommandShortcut>{item.shortcut}</CommandShortcut></>}
              tooltipSide="bottom"
              tooltipSideOffset={4}
              onClick={() => setTool(item.id)}
              data-testid={`ai-editor-tool-${item.id}`}
              className={cn(toolbarButton, tool === item.id && 'bg-primary/15 text-primary ring-1 ring-primary/30')}
            >
              <Icon className="size-4" />
            </IconButton>
          )
        })}

        {tool !== 'select' && (
          <label className="flex items-center gap-2 px-1.5 text-xs text-muted-foreground">
            <span className="sr-only">{t('chat.imageAiEditor.brushSize')}</span>
            <span className="rounded-full bg-current" style={{ width: 4 + brushRatio * 60, height: 4 + brushRatio * 60 }} />
            <input
              type="range"
              min={0.01}
              max={0.25}
              step={0.01}
              value={brushRatio}
              onChange={(event) => setBrushRatio(Number(event.target.value))}
              aria-label={t('chat.imageAiEditor.brushSize')}
              className="h-1 w-24 cursor-pointer accent-primary"
              data-testid="ai-editor-brush-size"
            />
          </label>
        )}

        <div className="mx-1 h-5 w-px bg-border/70" />

        <IconButton
          size="sm" variant="ghost" disabled={!history.past.length} aria-label={t('chat.imageEditor.undo')}
          tooltip={<><span>{t('chat.imageEditor.undo')}</span> <CommandShortcut>{undoShortcut}</CommandShortcut></>}
          tooltipSide="bottom" tooltipSideOffset={4} onClick={undo} className={toolbarButton} data-testid="ai-editor-undo"
        >
          <Undo2 className="size-4" />
        </IconButton>
        <IconButton
          size="sm" variant="ghost" disabled={!history.future.length} aria-label={t('chat.imageEditor.redo')}
          tooltip={<><span>{t('chat.imageEditor.redo')}</span> <CommandShortcut>{redoShortcut}</CommandShortcut></>}
          tooltipSide="bottom" tooltipSideOffset={4} onClick={redo} className={toolbarButton} data-testid="ai-editor-redo"
        >
          <Redo2 className="size-4" />
        </IconButton>
        <IconButton
          size="sm" variant="ghost" disabled={isDocumentEmpty(doc)} aria-label={t('chat.imageEditor.clearAll')}
          tooltip={t('chat.imageEditor.clearAll')} tooltipSide="bottom" tooltipSideOffset={4} onClick={clearAll}
          className={toolbarButton} data-testid="ai-editor-clear"
        >
          <Trash2 className="size-4" />
        </IconButton>

        {layers.length > 0 && (
          <>
            <div className="mx-1 h-5 w-px bg-border/70" />
            <IconButton
              size="sm" variant="ghost" aria-label={t('chat.imageAiEditor.layers')} aria-pressed={layersOpen}
              tooltip={t('chat.imageAiEditor.layers')} tooltipSide="bottom" tooltipSideOffset={4}
              onClick={() => setLayersOpen((open) => !open)} data-testid="ai-editor-layers"
              className={cn(toolbarButton, layersOpen && 'bg-primary/15 text-primary ring-1 ring-primary/30')}
            >
              <Layers className="size-4" />
            </IconButton>
          </>
        )}

        <div className="mx-1 h-5 w-px bg-border/70" />
        <IconButton
          size="sm" variant="ghost" aria-label={t('chat.imageAiEditor.close')}
          tooltip={<><span>{t('chat.imageAiEditor.close')}</span> <CommandShortcut>Esc</CommandShortcut></>}
          tooltipSide="bottom" tooltipSideOffset={4} onClick={onClose} className={toolbarButton} data-testid="ai-editor-close"
        >
          <X className="size-4" />
        </IconButton>
      </div>

      {layers.length > 0 && layersOpen && image && (
        <AiLayerPanel
          layers={layers}
          hidden={hiddenLayers}
          onToggle={(index) => setHiddenLayers((current) => {
            const next = new Set(current)
            if (!next.delete(index)) next.add(index)
            return next
          })}
          onMark={(layer) => void markLayer(layer)}
        />
      )}

      {/* The image composer; its prompt mentions each mark as a chip */}
      <div
        ref={composerRef}
        className="absolute bottom-4 left-1/2 z-30 w-[min(760px,calc(100%-24px))] -translate-x-1/2 rounded-2xl bg-background/95 pt-3 shadow-lg backdrop-blur-md"
        data-testid="ai-editor-instruction-bar"
      >
        <ImageComposerBody
          media={media}
          instanceId={instanceId}
          session={resultTarget ?? session ?? NO_SESSION}
          active={Boolean(image)}
          onUse={onClose}
          onReturn={onClose}
          canGenerate={canSubmit}
          onGenerate={() => void submit()}
          preparing={submitting}
          error={handoffError || (!session && !agentMode ? t('chat.imageAiEditor.noSession') : '')}
          marks={marks}
          placeholder={t('chat.imageAiEditor.instructionPlaceholder')}
          options={[
            toggleControl('removeBackground', t('chat.imageAiEditor.removeBackground'), ImageOff, doc.removeBackground,
              (removeBackground) => setHistory((state) => pushHistory(state, { ...state.present, removeBackground }))),
            ...(marked ? [toggleControl('attachGuide', t('chat.imageAiEditor.attachGuide'), ScanSearch, includeGuide, setIncludeGuide)] : []),
          ]}
        />
      </div>
    </div>
  )
}

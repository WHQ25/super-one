import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { Tabs, TabsList, TabsTrigger } from '@superone/ui/components/ui/tabs'
import { MOD_PALETTE_STYLE, ModBackdropView, ModPlacedRows, ModSite, ModSurfaceFrame, isDrawableModBackdrop, measureCell, modBackdropTint, modLiveSiteValue, modPaneBackground, parseModBackdropProps, parseModThemeStyle, pressModHotkey, useModBackdrop, useModThemeSite, useModUi, useModUiState, windowViewport, type ModLiveSite } from '@superone/chat-view/mod-ui'
import { PaneColorSchemeContext, useIsDark } from '@/hooks/use-is-dark'
import { MOD_ABOVE_PROMPT_INSTANCE, MOD_BESIDE_PROMPT_INSTANCE, type ModPane } from '@superone/shared/mod-ui'
import { useActivityPanelStore } from '@/stores/activity-panel'
import { useChatStore } from '@/stores/chat'
import { cn } from '@superone/ui/lib/utils'
import { closeModPaneTab, isModPaneTabOpen, listModPaneTabs, openModPaneTab } from '@/lib/activity/activity-panel-api'
import { publishModChrome } from './mod-chrome-tint'
import { forgetModTheme, getModThemeCache, recallModTheme, rememberModTheme, subscribeModThemeCache, type ModThemeKey, type ModThemeKind, type ModThemeValues } from './mod-theme-cache'

/** Rows a band may take before it scrolls (the terminal's own cap is similar). */
const BAND_MAX_ROWS = 8
/** How long Ctrl+X waits for its Tab, like the terminal's chord. */
const CHORD_MS = 1000

const PANE = '[data-mod-site="Pane"]'

function isComposer(el: EventTarget | null): el is HTMLElement {
  return el instanceof HTMLElement && el.closest('[data-chat-input-editor]') !== null
}

/** A dock tab's pane, marked with its session and pane id by the dock panel. */
function dockPaneSelector(sessionId: string, paneId?: string): string {
  return `[data-mod-pane-session="${CSS.escape(sessionId)}"]${paneId ? `[data-mod-pane-id="${CSS.escape(paneId)}"]` : ''} ${PANE}`
}

/** The pane this composer's Ctrl+X Tab moves into: inline above it, else its session's dock tab. */
function composerPane(root: HTMLElement, sessionId: string | null): HTMLElement | null {
  return root.querySelector<HTMLElement>(PANE) ?? (sessionId ? document.querySelector<HTMLElement>(dockPaneSelector(sessionId)) : null)
}

/** Whether `el` sits in one of this composer's panes (not another tile's). */
function inComposerPane(el: EventTarget | null, root: HTMLElement, sessionId: string | null): boolean {
  const pane = el instanceof HTMLElement ? el.closest(PANE) : null
  if (!pane) return false
  return root.contains(pane) || (!!sessionId && pane.closest(`[data-mod-pane-session="${CSS.escape(sessionId)}"]`) !== null)
}

function hasTextSelection(el: EventTarget | null): boolean {
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return el.selectionStart !== el.selectionEnd
  const selection = window.getSelection()
  return !!selection && !selection.isCollapsed
}

function consume(e: KeyboardEvent): void {
  e.preventDefault()
  // Capturing on window: nothing after this (the question form's digits, the
  // editor's Tab) sees a key a mod took.
  e.stopPropagation()
}

interface ComposerKeysScope {
  /** The composer's root element. */
  root: () => HTMLElement | null | undefined
  sessionId: string | null
  /** Whether the draft is empty (a prompt suggestion's ghost text does not count). */
  isEmpty: () => boolean
  returnKeyboard: () => void
}

/**
 * The composer's keys for mods, scoped to one composer: from an empty composer
 * a digit presses the band button with that hotkey, and Ctrl+X Tab moves the
 * keyboard into the shown pane (and from a pane, back). Ctrl+X is taken only
 * when there is a pane to move to, and off macOS never over a selection, where
 * it is Cut.
 */
function useModComposerKeys({ root, sessionId, isEmpty, returnKeyboard }: ComposerKeysScope) {
  useEffect(() => {
    let chordAt = 0
    const onKeyDown = (e: KeyboardEvent) => {
      const el = root()
      if (!el || e.isComposing) return
      const inComposer = isComposer(e.target) && el.contains(e.target as Node)
      const inPane = !inComposer && inComposerPane(e.target, el, sessionId)
      if (!inComposer && !inPane) return
      if (e.key === 'x' && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        chordAt = 0
        if (window.app.platform !== 'darwin' && hasTextSelection(e.target)) return
        if (inComposer && !composerPane(el, sessionId)) return
        chordAt = Date.now()
        consume(e)
        return
      }
      if (e.key === 'Tab' && Date.now() - chordAt < CHORD_MS) {
        chordAt = 0
        consume(e)
        if (inPane) return returnKeyboard()
        const pane = composerPane(el, sessionId)
        ;(pane?.querySelector<HTMLElement>('[data-mod-control]') ?? pane)?.focus()
        return
      }
      chordAt = 0
      if (!inComposer || e.metaKey || e.ctrlKey || e.altKey || !/^[0-9]$/.test(e.key) || !isEmpty()) return
      const button = [...el.querySelectorAll<HTMLElement>(`[data-mod-site="AbovePrompt"] [data-mod-control][data-mod-hotkey="${e.key}"]`)].at(-1)
      if (!button) return
      consume(e)
      pressModHotkey(button)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [root, sessionId, isEmpty, returnKeyboard])
}

function useReturnKeyboard() {
  return useCallback(() => useChatStore.getState().requestChatInputFocusRestore(), [])
}

/**
 * One pane's body, wherever it sits: a dock tab beside the transcript
 * (`dock`) or the framed region above the composer (`inline`).
 */
export function ModPaneBody({ paneId, placement, className, style, focusOnMount }: { paneId: string; placement: 'dock' | 'inline'; className?: string; style?: CSSProperties; focusOnMount?: boolean }) {
  const { t } = useTranslation()
  const ctx = useModUi()
  const { roster, view } = useModUiState()
  const returnKeyboard = useReturnKeyboard()
  const pane = roster.panes.find((p) => p.id === paneId)
  const props = useMemo(() => ({ title: pane?.title ?? paneId, placement, view }), [pane?.title, paneId, placement, view])
  const paneBg = modPaneBackground(pane?.backgroundColor)
  const mergedStyle = useMemo(
    () => (paneBg ? { backgroundColor: paneBg, ...style } : style),
    [paneBg, style],
  )
  if (!ctx || !pane) {
    return <div className="p-4 text-xs text-muted-foreground">{t('chat.mods.paneClosed')}</div>
  }
  const onEscape = () => {
    if (pane.closeOnEscape) void ctx.client.act('close', { id: pane.id, clientId: ctx.client.clientId })
    else {
      void ctx.client.act('paneFocus', { id: null, surface: ctx.client.surface, clientId: ctx.client.clientId })
      returnKeyboard()
    }
  }
  return (
    <ModSurfaceFrame
      component="Pane"
      instanceId={pane.id}
      plugin={pane.plugin}
      props={props}
      viewport={windowViewport(true)}
      onEscape={onEscape}
      focusOnMount={focusOnMount}
      className={className}
      style={mergedStyle}
    />
  )
}

const NO_STYLE: CSSProperties = {}

/** Mod themes leave the `--border` token to the app. */
/** Tints a shell element's surrounding surfaces; returns the cleanup. */
function markTintSurface(host: HTMLElement, scheme: string, tint: string): () => void {
  host.dataset.modTintSurface = scheme
  host.style.setProperty('--mod-backdrop-tint', tint)
  return () => {
    delete host.dataset.modTintSurface
    host.style.removeProperty('--mod-backdrop-tint')
  }
}

function withoutBorder(style: CSSProperties): CSSProperties {
  if (!('--border' in style)) return style
  const { '--border': _, ...rest } = style as Record<string, unknown>
  return rest as CSSProperties
}

/**
 * Paints the session's Claude mod theme (Theme colors and Backdrop picture)
 * behind one chat pane. The mod owns the choice and where it applies; this
 * draws what the session answers, and what it last showed until it answers.
 * A theme made for the other appearance stays hidden; the active session asks
 * the window to hold that appearance (see `mod-harness-scheme`).
 */
export function ModChatThemeLayer({
  projectPath,
  sessionId,
  enabled = true,
  sessionTheme = true,
  children,
}: {
  projectPath?: string | null
  sessionId?: string | null
  enabled?: boolean
  /** False on the new-session page: there is no session theme yet. */
  sessionTheme?: boolean
  children: ReactNode
}) {
  const windowScheme = useIsDark() ? 'dark' : 'light'
  const themeSessionId = sessionTheme ? sessionId ?? null : null
  const key = useMemo<ModThemeKey>(() => ({ sessionId: themeSessionId, projectPath }), [themeSessionId, projectPath])
  const cache = useSyncExternalStore(subscribeModThemeCache, getModThemeCache, getModThemeCache)
  const remembered = useMemo(() => recallModTheme(cache, key), [cache, key])
  const backdropSite = useModBackdrop(windowViewport(true))
  const themeSite = useModThemeSite()
  useRememberModTheme(enabled, key, 'backdrop', backdropSite.live)
  useRememberModTheme(enabled, key, 'theme', themeSite)

  const backdrop = enabled ? modLiveSiteValue(backdropSite.live, isDrawableModBackdrop(remembered.backdrop) ? remembered.backdrop : null) : null
  const themeProps = enabled ? modLiveSiteValue(themeSite, remembered.theme) : null
  const themeScheme = backdrop ? parseModBackdropProps(backdrop.result.props)?.colorScheme : undefined
  const scheme = themeScheme ?? windowScheme
  const themeStyle = themeProps ? withoutBorder(parseModThemeStyle(themeProps, scheme)) : NO_STYLE
  const painted = scheme === windowScheme && (!!backdrop || Object.keys(themeStyle).length > 0)
  const tint = painted ? modBackdropTint(backdrop) ?? '' : ''

  useEffect(() => {
    if (!sessionId) return
    publishModChrome(sessionId, { tint, scheme: themeScheme ?? '' })
    return () => publishModChrome(sessionId, null)
  }, [sessionId, tint, themeScheme])

  const layerRef = useRef<HTMLDivElement>(null)
  const [backdropHost, setBackdropHost] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    // The title bar sits above this layer and has no fill of its own. The
    // backdrop has to paint the whole chat shell, behind that title.
    setBackdropHost(layerRef.current?.closest<HTMLElement>('[data-tile-id], [data-main-area]') ?? null)
  }, [])
  // Surfaces around the chat in that shell (the bottom terminal, the title)
  // take their colors from the tint too. See `[data-mod-tint-surface]` in index.css.
  useEffect(() => {
    if (!backdropHost || !tint) return
    return markTintSurface(backdropHost, scheme, tint)
  }, [backdropHost, tint, scheme])
  const backdropView = painted && backdrop ? (
    <ModBackdropView backdrop={backdrop} measureRef={backdropSite.measureRef} glassEnabled={false} />
  ) : null
  return (
    <div
      ref={layerRef}
      data-mod-theme-layer={painted ? '' : undefined}
      data-mod-tint-surface={tint ? scheme : undefined}
      className={cn('relative flex min-h-0 w-full min-w-0 flex-1 flex-col', painted && themeScheme)}
      style={painted ? { ...(tint ? { '--mod-backdrop-tint': tint } : {}), ...themeStyle, ...(themeScheme ? { colorScheme: themeScheme } : {}) } as CSSProperties : undefined}
    >
      <PaneColorSchemeContext.Provider value={painted ? themeScheme ?? null : null}>
        {backdropView && backdropHost ? createPortal(backdropView, backdropHost) : backdropView}
        <div className="relative z-10 flex min-h-0 w-full min-w-0 flex-1 flex-col">
          {children}
        </div>
      </PaneColorSchemeContext.Provider>
    </div>
  )
}

/** Keeps the first-frame cache in step with what this session's mod shows. */
function useRememberModTheme<K extends ModThemeKind>(enabled: boolean, key: ModThemeKey, kind: K, live: ModLiveSite<ModThemeValues[K]>): void {
  useEffect(() => {
    if (!enabled) return
    if (live.kind === 'active') rememberModTheme(key, kind, live.value)
    else if (live.kind === 'cleared') forgetModTheme(key, kind, live.previous)
  }, [enabled, key, kind, live])
}

/**
 * Panes shown above the composer while the activity dock is hidden: one
 * framed region, tabs when several, at most a third of the window tall.
 */
export function ModInlinePanes({ panes, shownId }: { panes: ModPane[]; shownId: string | null }) {
  const { t } = useTranslation()
  const ctx = useModUi()
  const shown = panes.find((p) => p.id === shownId) ?? panes.at(-1)
  if (!ctx || !shown) return null
  const rows = shown.rows ?? 12
  return (
    <div className="flex flex-col overflow-hidden rounded-xl border border-border bg-background/60">
      <div className="flex h-8 items-center gap-1 border-b border-border/60 px-2">
        {panes.length > 1 ? (
          <Tabs value={shown.id} onValueChange={(id) => void ctx.client.act('paneShow', { id, surface: ctx.client.surface, clientId: ctx.client.clientId })}>
            <TabsList className="h-6">
              {panes.map((p) => (
                <TabsTrigger key={p.id} value={p.id} className="h-5 px-2 text-xs">{p.title}</TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        ) : (
          <span className="truncate text-xs font-medium">{shown.title}</span>
        )}
        <span className="ml-auto truncate text-2xs text-muted-foreground">{shown.plugin}</span>
        <IconButton
          size="xs"
          aria-label={t('chat.mods.closePane')}
          onClick={() => void ctx.client.act('close', { id: shown.id, clientId: ctx.client.clientId })}
        >
          <X />
        </IconButton>
      </div>
      <ModPaneBody
        key={shown.id}
        paneId={shown.id}
        placement="inline"
        className="px-3 py-2"
        // `rows` is the pane's own ask, capped at a third of the window.
        style={{ maxHeight: `min(calc(${rows} * var(--mod-row, 18px) + 1rem), 33vh)` }}
        focusOnMount={false}
      />
    </div>
  )
}

/**
 * Everything a mod draws above the composer: inline panes (when the dock is
 * hidden) and the band every mod shares. Collapses to nothing when no mod
 * draws there.
 */
export function ModAbovePrompt({ isWorking, sessionId, isComposerEmpty }: { isWorking: boolean; sessionId: string | null; isComposerEmpty: () => boolean }) {
  const ctx = useModUi()
  const { available, roster, view } = useModUiState()
  const dockShown = useActivityPanelStore((s) => s.showPanel)
  const [drawn, setDrawn] = useState(false)
  const returnKeyboard = useReturnKeyboard()
  const wrapper = useRef<HTMLDivElement>(null)
  const composerRoot = useCallback(() => wrapper.current?.parentElement, [])
  useModComposerKeys({ root: composerRoot, sessionId, isEmpty: isComposerEmpty, returnKeyboard })
  const props = useMemo(() => ({ hasSurvey: false, isWorking, maxRows: BAND_MAX_ROWS, view }), [isWorking, view])
  if (!ctx || !available) return null
  const inline = !dockShown && roster.panes.length > 0
  return (
    <div ref={wrapper} className={cn('mx-3 flex flex-col gap-1', (drawn || inline) && 'mb-1')}>
      {inline ? <ModInlinePanes panes={roster.panes} shownId={roster.shownId} /> : null}
      <ModSurfaceFrame
        component="AbovePrompt"
        instanceId={MOD_ABOVE_PROMPT_INSTANCE}
        props={props}
        viewport={windowViewport(true)}
        onDrawn={setDrawn}
        onEscape={returnKeyboard}
        // A row too wide for the band moves whole items to the next line
        // instead of breaking each text mid-word (a mod's own `flexWrap` wins).
        className={drawn ? 'max-h-[calc(8*var(--mod-row,18px))] rounded-lg px-1 [&_div]:flex-wrap' : 'max-h-0 overflow-hidden'}
      />
    </div>
  )
}

/** The room a `BesidePrompt` cell has, in cells of the code font. */
interface BesideRoom {
  maxColumns: number
  floatRows: number
  floatColumns: number
}

const NO_ROOM: BesideRoom = { maxColumns: 0, floatRows: 0, floatColumns: 0 }

/** The free gutter right of the composer column, up to the chat pane's edge. */
export function besidePromptRoom(column: DOMRect, pane: DOMRect, cell: { width: number; height: number }): BesideRoom {
  return {
    maxColumns: Math.max(0, Math.floor((pane.right - column.right) / cell.width) - 1),
    floatRows: Math.max(0, Math.floor((column.top - pane.top) / cell.height)),
    floatColumns: Math.max(0, Math.floor(pane.width / cell.width)),
  }
}

/**
 * The cells mods draw beside the composer (`BesidePrompt`): in the free gutter
 * right of the message box, standing on its foot, which gives the composer
 * nothing up. A floating box may rise over the transcript; the chat pane clips
 * it. Mount inside the composer column (its parent is measured).
 */
export function ModBesidePrompt({ isWorking }: { isWorking: boolean }) {
  const ctx = useModUi()
  const { available, view } = useModUiState()
  const ref = useRef<HTMLDivElement>(null)
  const [room, setRoom] = useState<BesideRoom>(NO_ROOM)
  const cell = measureCell()

  useLayoutEffect(() => {
    const column = ref.current?.parentElement
    const pane = column?.closest<HTMLElement>('[data-chat-root]')
    if (!column || !pane || typeof ResizeObserver === 'undefined') return
    const measure = () => {
      const next = besidePromptRoom(column.getBoundingClientRect(), pane.getBoundingClientRect(), cell)
      setRoom((prev) => (prev.maxColumns === next.maxColumns && prev.floatRows === next.floatRows && prev.floatColumns === next.floatColumns ? prev : next))
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(column)
    ro.observe(pane)
    return () => ro.disconnect()
  }, [cell])

  const props = useMemo(() => ({ ...room, isWorking, view }), [room, isWorking, view])
  if (!ctx || !available) return <div ref={ref} hidden />
  return (
    <div
      ref={ref}
      data-mod-site="BesidePrompt"
      aria-hidden="true"
      // Every Box draws monospaced here; blank parts let the pointer through.
      className="pointer-events-none absolute bottom-1 left-full flex select-none items-end font-mono text-xs leading-[var(--mod-row)]"
      style={{ ...MOD_PALETTE_STYLE, width: `${room.maxColumns}ch`, ['--mod-row' as string]: `${cell.height}px` }}
    >
      <ModSite component="BesidePrompt" instanceId={MOD_BESIDE_PROMPT_INSTANCE} props={props} clip={false} />
    </div>
  )
}

/**
 * Keeps the activity dock's mod tabs in step with the foreground session's
 * pane roster: a tab per placed pane, the shown one active, gone when the
 * pane closes. A pane opened with `focus` brings the dock up; others join it
 * only while it is visible (otherwise they draw inline above the composer).
 */
export function ModPaneDockSync({ projectPath, sessionId }: { projectPath: string; sessionId: string }) {
  const ctx = useModUi()
  const { available, roster } = useModUiState()
  const dockShown = useActivityPanelStore((s) => s.showPanel)
  const draft = useChatStore((s) => s.projectSessions[projectPath]?._sessions[sessionId]?.draftText ?? '')
  const idle = useChatStore((s) => s.projectSessions[projectPath]?._sessions[sessionId]?.status === 'idle')
  const judged = useRef<{ sessionId: string; paneId: string } | null>(null)

  useEffect(() => {
    // No client (mods turned off) closes every tab, as an unavailable session does.
    const panes = ctx && available ? roster.panes : []
    const live = new Set(panes.map((p) => p.id))
    for (const id of listModPaneTabs(sessionId)) if (!live.has(id)) closeModPaneTab(sessionId, id)
    for (const pane of panes) {
      const wantsFocus = roster.focusRequestedId === pane.id
      if (!dockShown && !wantsFocus && !isModPaneTabOpen(sessionId, pane.id)) continue
      openModPaneTab({ projectPath, sessionId, paneId: pane.id, title: pane.title, activate: pane.id === roster.shownId, reveal: wantsFocus })
    }
  }, [ctx, available, roster, dockShown, projectPath, sessionId])

  // A standing `$.ui.open({ focus: true })` is ours to judge: honoured only while
  // the composer is empty and idle, so a pane never steals someone's typing.
  useEffect(() => {
    const requested = roster.focusRequestedId
    if (!ctx || !requested) return
    if (judged.current?.sessionId === sessionId && judged.current.paneId === requested) return
    judged.current = { sessionId, paneId: requested }
    const honour = draft.length === 0 && idle
    void ctx.client.act('paneFocus', { id: honour ? requested : null, surface: ctx.client.surface, clientId: ctx.client.clientId })
    if (honour) {
      requestAnimationFrame(() => document.querySelector<HTMLElement>(`${dockPaneSelector(sessionId, requested)} [data-mod-control]`)?.focus())
    }
  }, [ctx, roster.focusRequestedId, draft, idle, sessionId])

  return null
}

export function ModPlacedComposer({ onDismiss }: { onDismiss?: () => void }) {
  const { available, placed } = useModUiState()
  const composerPlaced = useMemo(() => placed.filter((r) => !r.afterUuid), [placed])

  useEffect(() => {
    if (!available || composerPlaced.length === 0 || !onDismiss) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      onDismiss()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [available, composerPlaced.length, onDismiss])

  if (!available || composerPlaced.length === 0) return null

  return (
    <div
      data-mod-placed-composer=""
      data-composer-popup=""
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto overflow-x-hidden"
    >
      <ModPlacedRows rows={composerPlaced} />
    </div>
  )
}

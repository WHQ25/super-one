import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import { browserPartitionForProfile, DEFAULT_BROWSER_PROFILE_ID } from '@superone/shared/agent-types'
import { useBrowserStore } from '@/stores/browser'
import { useBrowserProfilesStore } from '@/stores/browser-profiles'
import { useBrowserDownloadsStore } from '@/stores/browser-downloads'
import { useActivityDropStore } from '@/stores/activity-drop'
import { useActivityPanelStore } from '@/stores/activity-panel'
import { panelCornersForSlot } from '@/components/activity/activity-panel-corners'
import { useActivityPanelOnScreen } from '@/hooks/useActivityPanelOnScreen'
import { useAppStore } from '@/stores/app'
import { useSashResizing } from '@/hooks/useSashResizing'
import { useGlobalDragging } from '@/hooks/useGlobalDragging'
import { useFullscreen } from '@/hooks/useFullscreen'
import { registerBrowserWebview, browserExecJs, pushBrowserConsole, clearBrowserConsole, browserIdByWebContentsId } from './browser-host-api'
import { useBrowserAutomationHost } from './browser-automation-runtime'
import { buildSessionScript, handleAnnotationMessage, watchAnnotationMarks } from './browser-annotate-flow'
import { ANNOTATE_CANCEL_SCRIPT, ANNOTATE_CTX_TRACKER_SCRIPT, ANNOTATE_MSG_PREFIX } from './browser-annotate-script'
import { isBlankUrl, sameOrigin } from '@/lib/browser/browser-url'
import { BROWSER_CANVAS_PROBE, BROWSER_LIGHT_CANVAS, browserCanvasColor, isBrowserCanvasProbe } from '@/lib/browser/browser-canvas'
import { useBrowserContextMenu } from './browser-context-menu'
import { openBrowserTab } from '@/lib/activity/activity-panel-api'
import { ACTIVITY_PANEL_TRANSITION } from '@/lib/layout-constants'
import { Z } from '@/lib/z-layers'
import { BrowserPictureInPicture } from './BrowserPictureInPicture'
import { BROWSER_FALLBACK_VIEWPORT, resolveBrowserPipViewport } from './browser-pip-layout'
import { selectViewfinderTarget, useAgentViewfinderStore } from '@/stores/agent-viewfinder'

export function BrowserHostLayer() {
  const ids = useBrowserStore(useShallow((s) => Object.keys(s.tabs)))
  const sashResizing = useSashResizing()
  const globalDragging = useGlobalDragging()
  const resizing = sashResizing || globalDragging
  const overlayOpen = useBrowserStore((s) => s.expandedBrowserId != null)
  useBrowserAutomationHost()

  useEffect(() => {
    return window.app.onBrowserAnnotateShortcut((webContentsId) => {
      const id = browserIdByWebContentsId(webContentsId)
      if (!id) return
      const store = useBrowserStore.getState()
      if (store.annotatingId === id) store.stopAnnotate()
      else store.startAnnotate(id)
    })
  }, [])

  useEffect(() => {
    void useBrowserProfilesStore.getState().load()
  }, [])

  useEffect(() => {
    return window.app.onBrowserOpenTab(({ webContentsId, url, background }) => {
      // Inherit the source tab's owner so a Cmd/Ctrl+click'd tab lands in the same
      // session's activity panel instead of leaking into the current one.
      const sourceId = browserIdByWebContentsId(webContentsId)
      const sourceTab = sourceId ? useBrowserStore.getState().tabs[sourceId] : undefined
      const owner = sourceTab?.owner ?? null
      // A page's own links and popups stay on the machine the page came from.
      openBrowserTab(url, undefined, owner, { background, profileId: sourceTab?.profileId, loopbackConnectionId: sourceTab?.loopbackConnectionId ?? null })
    })
  }, [])

  useEffect(() => {
    return window.app.onBrowserCertError(({ webContentsId, url, error }) => {
      const id = browserIdByWebContentsId(webContentsId)
      if (!id) return
      useBrowserStore.getState().patch(id, { certError: { url, error }, loading: false })
    })
  }, [])

  useEffect(() => {
    return window.app.onBrowserAudioState(({ webContentsId, audible }) => {
      const id = browserIdByWebContentsId(webContentsId)
      if (!id) return
      useBrowserStore.getState().patch(id, { audible })
    })
  }, [])

  useEffect(() => {
    void useBrowserDownloadsStore.getState().load()
    return window.app.onBrowserDownloadState((item) => {
      useBrowserDownloadsStore.getState().upsert(item)
    })
  }, [])

  const baseZIndex = overlayOpen ? Z.HOST_BROWSER_EXPANDED : Z.HOST_BROWSER

  return (
    <>
      {ids.map((id) => (
        <PersistentBrowser key={id} browserId={id} resizing={resizing} baseZIndex={baseZIndex} />
      ))}
      <div style={{ position: 'fixed', inset: 0, pointerEvents: 'none', zIndex: baseZIndex }}>
        <BrowserPictureInPicture />
      </div>
    </>
  )
}

function PersistentBrowser({ browserId, resizing, baseZIndex }: { browserId: string; resizing: boolean; baseZIndex: number }) {
  const isFloatingDrag = useActivityDropStore((s) => s.floatingPanelId === browserId)
  const panelSlot = useBrowserStore((s) => s.slots[browserId])
  const pipSlot = useBrowserStore((s) => s.pipSlots[browserId])
  const overlaySlot = useBrowserStore((s) => s.overlaySlots[browserId])
  const owner = useBrowserStore((s) => s.tabs[browserId]?.owner ?? null)
  const exactAutomationPreviewReady = useBrowserStore((s) => s.automationPreviewReady?.[browserId] === true)
  const activeTarget = useAgentViewfinderStore((state) => selectViewfinderTarget(state, owner))
  const automationPreview = activeTarget?.kind === 'browser'
    && activeTarget.targetId === browserId
    && exactAutomationPreviewReady
  const previewExpanded = useBrowserStore((s) => s.expandedBrowserId === browserId)
  const previewPinned = useBrowserStore((s) => s.pinnedPipBrowserId === browserId)
  const previewHidden = useBrowserStore((s) => s.hiddenPreviewBrowserId === browserId)
  const emulation = useBrowserStore((s) => s.emulations[browserId])
  const capturing = useBrowserStore((s) => (s.captureRefs[browserId] ?? 0) > 0)
  const fullResolutionCapturing = useBrowserStore((s) => (s.fullResolutionCaptureRefs[browserId] ?? 0) > 0)
  const activityShown = useActivityPanelOnScreen()
  const activitySide = useActivityPanelStore((s) => s.side)
  // Match the main card corners: fullscreen drops outer radii on screen edges.
  const isFullscreen = useFullscreen()
  const showSidebar = useAppStore((s) => s.showSidebar)
  const roundLeft = !isFullscreen || showSidebar
  const roundRight = !isFullscreen
  const panelBounds = useActivityPanelStore((s) => s.bounds)
  const annotating = useBrowserStore((s) => s.annotatingId === browserId)
  const home = useBrowserStore((s) => {
    const tab = s.tabs[browserId]
    return isBlankUrl(tab?.url ?? '') && !tab?.hasCustomBlankContent
  })
  const certErrored = useBrowserStore((s) => s.tabs[browserId]?.certError != null)
  const canvas = useBrowserStore((s) => s.tabs[browserId]?.canvas ?? BROWSER_LIGHT_CANVAS)
  const profileId = useBrowserStore((s) => s.tabs[browserId]?.profileId ?? DEFAULT_BROWSER_PROFILE_ID)
  const loopbackConnectionId = useBrowserStore((s) => s.tabs[browserId]?.loopbackConnectionId ?? null)
  const partition = browserPartitionForProfile(profileId, loopbackConnectionId)
  // A node's partition loads nothing until its loopback route is in place:
  // before that, `localhost` would still be this machine.
  const [routedPartition, setRoutedPartition] = useState<string | null>(null)
  const routeReady = !loopbackConnectionId || routedPartition === partition
  useEffect(() => {
    if (!loopbackConnectionId) return
    let cancelled = false
    void window.app.ensureBrowserProfileSession(profileId, loopbackConnectionId).then(
      () => { if (!cancelled) setRoutedPartition(partition) },
      // Never fall back to a direct load: the tab stays empty rather than show this machine's port.
      (err) => console.warn('[browser] loopback route unavailable', err),
    )
    return () => { cancelled = true }
  }, [profileId, loopbackConnectionId, partition])
  const webviewRef = useRef<Electron.WebviewTag>(null)
  const hostRef = useRef<HTMLDivElement>(null)
  const zoomLevelRef = useRef(0)
  const lastRecordedUrl = useRef<string | null>(null)
  // Read once per partition: a tab moved to another machine reloads where it was.
  const [initialSrc, setInitialSrc] = useState(() => ({ partition, src: useBrowserStore.getState().tabs[browserId]?.url || 'about:blank' }))
  if (initialSrc.partition !== partition) {
    setInitialSrc({ partition, src: useBrowserStore.getState().tabs[browserId]?.url || 'about:blank' })
  }
  const { t } = useTranslation()
  const { handleContextMenu, menuNode } = useBrowserContextMenu(browserId)
  const onWebviewContextMenu = useEffectEvent((wv: Electron.WebviewTag, e: Electron.ContextMenuEvent) => handleContextMenu(wv, e))

  useEffect(() => {
    if (!annotating) return
    const wv = webviewRef.current
    if (!wv) { useBrowserStore.getState().stopAnnotate(); return }
    let done = false
    const onConsole = (e: Electron.ConsoleMessageEvent) => {
      if (!e.message.startsWith(ANNOTATE_MSG_PREFIX)) return
      try {
        const payload = JSON.parse(e.message.slice(ANNOTATE_MSG_PREFIX.length))
        void handleAnnotationMessage(browserId, payload)
        if (payload?.op === 'commit' && useBrowserStore.getState().annotateQuick) {
          useBrowserStore.getState().stopAnnotate()
        }
      } catch {
        // malformed payload — ignore
      }
    }
    wv.addEventListener('console-message', onConsole)
    const stopMarks = watchAnnotationMarks(browserId)
    const script = buildSessionScript({
      placeholder: t('chat.browser.annotatePlaceholder'),
      confirm: t('chat.browser.annotateConfirm'),
      cancel: t('chat.browser.annotateCancel'),
      screenshot: t('chat.browser.annotateScreenshot'),
      sColor: t('chat.browser.styleColor'),
      sBg: t('chat.browser.styleBackground'),
      sSize: t('chat.browser.styleSize'),
      sWeight: t('chat.browser.styleWeight'),
      sRadius: t('chat.browser.styleRadius'),
      sPadding: t('chat.browser.stylePadding'),
    }, useBrowserStore.getState().annotateQuick)
    void browserExecJs(browserId, script).catch(() => {}).finally(() => {
      if (done) return
      done = true
      wv.removeEventListener('console-message', onConsole)
      stopMarks()
      useBrowserStore.getState().stopAnnotate()
    })
    return () => {
      done = true
      wv.removeEventListener('console-message', onConsole)
      stopMarks()
      void browserExecJs(browserId, ANNOTATE_CANCEL_SCRIPT)
    }
  }, [annotating, browserId, t])

  useEffect(() => {
    const wv = webviewRef.current
    if (!wv) return
    const unregister = registerBrowserWebview(browserId, wv)
    const patch = useBrowserStore.getState().patch

    const recordVisit = () => {
      const u = wv.getURL()
      if (u && u !== lastRecordedUrl.current) {
        lastRecordedUrl.current = u
        void window.app.recordBrowserHistory(u, wv.getTitle())
      }
    }
    const syncNav = () => {
      const url = wv.getURL()
      const prev = useBrowserStore.getState().tabs[browserId]
      // On a cross-origin nav (incl. back/forward) the old favicon/title no longer
      // apply — clear them so the tab follows the address instead of showing a stale
      // icon while the new page (or the origin cache) resolves.
      const reset = isBlankUrl(url)
        ? { favicon: null, title: '' }
        : prev && !sameOrigin(prev.url, url)
          ? { favicon: null }
          : {}
      patch(browserId, { url, canGoBack: wv.canGoBack(), canGoForward: wv.canGoForward(), ...reset })
    }
    const onStart = () => patch(browserId, { loading: true })
    // Chromium's canvas colour depends on the document's used colour-scheme, so it
    // is re-read per navigation: at dom-ready for the common case, and again once
    // loading settles for a page whose scheme arrives with a late stylesheet.
    const syncCanvas = () => {
      void browserExecJs(browserId, BROWSER_CANVAS_PROBE)
        .then((probe) => {
          // Patch only on a real change: `tabs` is a shared object, so rewriting it
          // per navigation would re-render every tab subscriber for nothing.
          const next = browserCanvasColor(isBrowserCanvasProbe(probe) ? probe : null)
          if (useBrowserStore.getState().tabs[browserId]?.canvas !== next) patch(browserId, { canvas: next })
        })
        .catch(() => {
          // webview mid-teardown, or a page that refuses script evaluation: keep the
          // canvas we last resolved rather than flashing a different one
        })
    }
    const onStop = () => {
      syncCanvas()
      patch(browserId, { loading: false })
      useBrowserStore.getState().markAutomationPreviewReady(browserId)
      syncNav()
      recordVisit()
    }
    const onTitle = (e: Electron.PageTitleUpdatedEvent) => { patch(browserId, { title: e.title }); void window.app.recordBrowserHistory(wv.getURL(), e.title, true) }
    const onFavicon = (e: Electron.PageFaviconUpdatedEvent) => {
      const favicon = e.favicons[0] ?? null
      patch(browserId, { favicon })
      // Prime the shared origin-keyed favicon cache so chat markdown links and
      // bookmarks reuse the exact icon just captured, without re-resolving.
      if (favicon) void window.app.cacheFavicon(wv.getURL(), favicon, document.documentElement.classList.contains('dark'))
    }
    const onNavigate = () => { syncNav(); recordVisit() }
    const onFail = (e: Electron.DidFailLoadEvent) => { if (e.errorCode !== -3) patch(browserId, { loading: false }) }
    const onConsole = (e: Electron.ConsoleMessageEvent) => pushBrowserConsole(browserId, e.level, e.message)
    const onNavigateClearConsole = (e: Electron.DidStartNavigationEvent) => {
      clearBrowserConsole(browserId)
      if (e.isMainFrame) patch(browserId, { hasCustomBlankContent: false })
      if (e.isMainFrame && useBrowserStore.getState().tabs[browserId]?.certError) patch(browserId, { certError: null })
    }
    const onContextMenu = (e: Electron.ContextMenuEvent) => onWebviewContextMenu(wv, e)
    const onDomReady = () => {
      void browserExecJs(browserId, ANNOTATE_CTX_TRACKER_SCRIPT).catch(() => {})
      syncCanvas()
    }

    onDomReady()
    wv.addEventListener('dom-ready', onDomReady)
    wv.addEventListener('console-message', onConsole)
    wv.addEventListener('context-menu', onContextMenu)
    wv.addEventListener('did-start-navigation', onNavigateClearConsole)
    wv.addEventListener('did-start-loading', onStart)
    wv.addEventListener('did-stop-loading', onStop)
    wv.addEventListener('page-title-updated', onTitle)
    wv.addEventListener('page-favicon-updated', onFavicon)
    wv.addEventListener('did-navigate', onNavigate)
    wv.addEventListener('did-navigate-in-page', onNavigate)
    wv.addEventListener('did-fail-load', onFail)
    return () => {
      unregister()
      clearBrowserConsole(browserId)
      wv.removeEventListener('dom-ready', onDomReady)
      wv.removeEventListener('console-message', onConsole)
      wv.removeEventListener('context-menu', onContextMenu)
      wv.removeEventListener('did-start-navigation', onNavigateClearConsole)
      wv.removeEventListener('did-start-loading', onStart)
      wv.removeEventListener('did-stop-loading', onStop)
      wv.removeEventListener('page-title-updated', onTitle)
      wv.removeEventListener('page-favicon-updated', onFavicon)
      wv.removeEventListener('did-navigate', onNavigate)
      wv.removeEventListener('did-navigate-in-page', onNavigate)
      wv.removeEventListener('did-fail-load', onFail)
    }
  }, [browserId, partition, routeReady])

  const pipVisible = !previewHidden && (automationPreview || previewPinned)
  const slot = activityShown
    ? panelSlot
    : previewExpanded
      ? overlaySlot
      : pipVisible
        ? pipSlot
        : undefined
  const restingSlot = slot ?? panelSlot ?? overlaySlot ?? pipSlot
  const hasSlot = restingSlot != null && restingSlot.width > 0 && restingSlot.height > 0
  const panelCorners = panelCornersForSlot(slot, panelBounds)
  const mounted = hasSlot
  const visible = slot != null && slot.width > 0 && slot.height > 0 && !home && !certErrored
  // A screenshot transiently pulls a hidden/background tab into the viewport and
  // masks it with opacity:0 — Chromium won't rasterize a layer parked off-screen,
  // so capturePage would hang otherwise. Outside capture, hidden tabs keep their
  // cheap resting state (off-screen if slotted, so live pages don't reload during
  // mosaic/collapse; display:none if slotless) rather than always compositing,
  // which would cost GPU + un-throttled CPU for every background tab.
  const inViewport = visible || capturing
  const clipPath = visible || capturing
    ? 'inset(0 0 0 0)'
    : activitySide === 'left'
      ? 'inset(0 100% 0 0)'
      : 'inset(0 0 0 100%)'
  const width = hasSlot ? restingSlot!.width : BROWSER_FALLBACK_VIEWPORT.width
  const height = hasSlot ? restingSlot!.height : BROWSER_FALLBACK_VIEWPORT.height
  const pipViewport = resolveBrowserPipViewport(emulation, window.screen, window.app.platform)
  const capturingPip = fullResolutionCapturing && slot?.mode === 'pip'
  const hostWidth = capturingPip ? pipViewport.width : width
  const hostHeight = capturingPip ? pipViewport.height : height
  const webviewStyle = slot?.mode === 'pip' && !fullResolutionCapturing
    ? {
        width: pipViewport.width,
        height: pipViewport.height,
        transform: `scale(${slot.width / pipViewport.width})`,
        transformOrigin: 'left top',
      }
    : emulation
      ? { width: emulation.width, height: emulation.height }
      : { width: '100%', height: '100%' }

  // ⌘+/-/0 zooms the page under the pointer. Hover is what picks the target here,
  // the same way the chat transcript and the file preview claim these keys — and it
  // has to be the host layer that answers, not the panel content, because the
  // webview is overlaid on top of that content and takes the hover itself. The keys
  // arrive whether the host window or the guest holds focus (browser-popup-redirect).
  useEffect(() => {
    return window.app.onContentZoom((action) => {
      const wv = webviewRef.current
      if (!wv || !hostRef.current?.matches(':hover')) return
      // Electron zoom levels are exponential (factor = 1.2^level), so a half step is
      // ~10% per press — Chrome's own rhythm — and the clamp lands near 40%–250%.
      const next = action === 'reset'
        ? 0
        : action === 'in'
          ? Math.min(zoomLevelRef.current + 0.5, 5)
          : Math.max(zoomLevelRef.current - 0.5, -5)
      zoomLevelRef.current = next
      try {
        wv.setZoomLevel(next)
      } catch {
        // webview may be mid-teardown
      }
    })
  }, [])

  // Agent (and guest-page) focus must never stick on a webview the user is not
  // looking at — otherwise a background session's type/click steals the caret.
  // Visible panels keep normal click-to-focus; isolation still covers steals
  // while automation runs on a visible tab.
  useEffect(() => {
    if (visible) return
    const wv = webviewRef.current
    if (!wv) return
    const rejectFocus = () => {
      try {
        wv.blur()
      } catch {
        // webview may be mid-teardown
      }
    }
    wv.addEventListener('focus', rejectFocus)
    return () => wv.removeEventListener('focus', rejectFocus)
  }, [visible, browserId, partition, routeReady])

  return (
    <>
    <div
      ref={hostRef}
      data-browser-host=""
      data-browser-id={browserId}
      data-browser-presentation={slot?.mode ?? restingSlot?.mode}
      style={{
        position: 'fixed',
        zIndex: isFloatingDrag ? Z.DRAG_GHOST + 1 : baseZIndex,
        left: inViewport ? (capturingPip ? 0 : (slot?.left ?? 0)) : -99999,
        top: inViewport ? (capturingPip ? 0 : (slot?.top ?? 0)) : 0,
        width: hostWidth,
        height: hostHeight,
        display: mounted || capturing ? 'block' : 'none',
        opacity: visible && !capturingPip ? (isFloatingDrag ? 0.96 : 1) : 0,
        clipPath,
        transition: capturing || isFloatingDrag
          ? 'none'
          : `clip-path ${ACTIVITY_PANEL_TRANSITION.durationMs}ms ${ACTIVITY_PANEL_TRANSITION.easing}`,
        pointerEvents: visible && slot?.mode !== 'pip' && !resizing ? 'auto' : 'none',
        overflow: 'hidden',
        backgroundColor: home ? undefined : canvas,
        borderTopLeftRadius: slot?.mode === 'pip' ? 'var(--radius-xl)' : undefined,
        borderTopRightRadius: slot?.mode === 'pip' ? 'var(--radius-xl)' : undefined,
        borderBottomLeftRadius: isFloatingDrag || slot?.mode === 'pip' || (slot?.mode === 'panel' && roundLeft && activitySide === 'left' && panelCorners.bottomLeft) ? 'var(--radius-xl)' : undefined,
        borderBottomRightRadius: isFloatingDrag || slot?.mode === 'pip' || (slot?.mode === 'panel' && roundRight && activitySide === 'right' && panelCorners.bottomRight) ? 'var(--radius-xl)' : undefined,
      }}
    >
      {routeReady && (
        <webview
          key={`${browserId}:${partition}`}
          ref={webviewRef}
          src={initialSrc.src}
          partition={partition}
          {...({ allowpopups: 'true' } as Record<string, string>)}
          style={webviewStyle}
        />
      )}
    </div>
    {menuNode}
    </>
  )
}

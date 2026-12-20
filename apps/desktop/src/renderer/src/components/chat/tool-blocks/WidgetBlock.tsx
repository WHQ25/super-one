import { useRef, useState, useMemo, useLayoutEffect, useEffect, useCallback } from 'react'
import { useTranslation } from 'react-i18next'
import { useTranscriptState } from '@superone/ui/lib/chat/transcript-state'
import {
  buildWidgetSrcdoc,
  buildWidgetStreamShellSrcdoc,
  WIDGET_FRAME_WIDTH,
} from '@superone/shared/generative-ui/widget-srcdoc'
import {
  extractFinalWidgetParts,
  prepareWidgetStreamPreview,
} from '@superone/shared/generative-ui/widget-stream-preview'
import type { WidgetData } from '@superone/shared/generative-ui/types'
import { Download, Bookmark } from 'lucide-react'
import { WidgetLayoutFrame } from '@superone/chat-view/WidgetLayoutFrame'
import { WidgetCspControl } from '@superone/chat-view/WidgetCspControl'
import {
  useHostWidgetTheme,
  useWidgetAllowedOrigins,
  useWidgetCspViolations,
  useWidgetPersistedState,
} from '@superone/chat-view/widget-host'
import { useChatStore } from '@/stores/chat'
import { WidgetSaveDialog } from './WidgetSaveDialog'
import { ToolIcon } from '@superone/chat-view/presenters/ToolIcon'
import { EmbeddedToolBody, EmbeddedToolView } from '@superone/ui/components/chat/embedded-tool-view'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { ComposerViewBridge, type ComposerViewPorts } from '@superone/shared/composer-view-bridge'

const THROTTLE_MS = 150
const READY_FALLBACK_MS = 250

function useThrottledValue<T>(value: T, ms: number): T {
  const [snapshot, setSnapshot] = useState({ value, at: 0 })

  if (ms <= 0) {
    if (snapshot.value !== value) setSnapshot({ value, at: snapshot.at })
    return value
  }

  if (snapshot.value === value) return value
  // eslint-disable-next-line react-hooks/purity -- time-based throttling samples Date.now() to pace streaming patches
  const now = Date.now()
  if (now - snapshot.at < ms) return snapshot.value
  setSnapshot({ value, at: now })
  return value
}

function AutoIframe({
  srcdoc,
  title,
  fallbackHeight,
  hidden,
  themeVars,
  savedState,
  streamMode,
  streaming,
  streamCode,
  finalCode,
  onReady,
  onFallbackSrcdoc,
  onRequestInput,
  onStateChange,
  onCspViolation,
  composerPorts,
}: {
  srcdoc: string
  title: string
  fallbackHeight: number
  hidden?: boolean
  themeVars: Record<string, string>
  savedState?: unknown
  streamMode: boolean
  streaming: boolean
  streamCode: string
  finalCode: string
  onReady?: () => void
  onFallbackSrcdoc?: () => void
  onRequestInput?: (spec: unknown) => Promise<void>
  onStateChange?: (state: unknown) => void
  onCspViolation?: (directive: unknown, blockedUri: unknown) => void
  composerPorts?: ComposerViewPorts
}) {
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const [height, setHeight] = useState(fallbackHeight)
  const loadedRef = useRef(false)
  const resizedRef = useRef(false)
  const readySentRef = useRef(false)
  const shellReadyRef = useRef(false)
  const finalizedRef = useRef(false)
  const readyTimerRef = useRef<number | null>(null)
  const savedStateRef = useRef<unknown>(savedState)
  useEffect(() => { savedStateRef.current = savedState }, [savedState])

  const composer = useMemo(() => new ComposerViewBridge(composerPorts ?? {
    open: async () => { throw new Error('Input requests are unavailable in this view.') }, release: () => {},
  }), [composerPorts])

  const clearReadyTimer = useCallback(() => {
    if (readyTimerRef.current !== null) {
      window.clearTimeout(readyTimerRef.current)
      readyTimerRef.current = null
    }
  }, [])

  const notifyReady = useCallback(() => {
    if (readySentRef.current) return
    readySentRef.current = true
    clearReadyTimer()
    onReady?.()
  }, [clearReadyTimer, onReady])

  useLayoutEffect(() => {
    loadedRef.current = false
    resizedRef.current = false
    readySentRef.current = false
    shellReadyRef.current = false
    finalizedRef.current = false
    clearReadyTimer()
    composer.reset()
    return () => {
      clearReadyTimer()
      composer.dispose()
    }
  }, [composer, srcdoc, clearReadyTimer])

  const postTheme = useCallback(() => {
    iframeRef.current?.contentWindow?.postMessage(
      { type: 'widget-theme', dark: document.documentElement.classList.contains('dark'), vars: themeVars },
      '*',
    )
  }, [themeVars])

  const flushStream = useCallback(() => {
    if (!streamMode || !shellReadyRef.current) return
    const target = iframeRef.current?.contentWindow
    if (!target) return
    if (streaming) {
      target.postMessage({ type: 'widget-stream-patch', html: prepareWidgetStreamPreview(streamCode) }, '*')
      return
    }
    if (finalizedRef.current) return
    const parts = extractFinalWidgetParts(finalCode)
    if (parts.fallbackToSrcdoc) {
      onFallbackSrcdoc?.()
      return
    }
    finalizedRef.current = true
    target.postMessage({ type: 'widget-stream-finalize', html: parts.markup, scripts: parts.scripts }, '*')
  }, [streamMode, streaming, streamCode, finalCode, onFallbackSrcdoc])

  useEffect(() => { postTheme() }, [postTheme])
  useEffect(() => { flushStream() }, [flushStream])

  useLayoutEffect(() => {
    const handler = (e: MessageEvent) => {
      if (e.source !== iframeRef.current?.contentWindow) return
      const { data } = e
      if (!data?.type) return
      const source = iframeRef.current?.contentWindow
      if (typeof data.type === 'string' && composer.handle(data.type.replace(/^widget-/, ''), data, result => {
        source?.postMessage({ ...result, type: 'widget-composer-result' }, '*')
      })) return
      switch (data.type) {
        case 'widget-ready':
          composer.reset()
          postTheme()
          if (savedStateRef.current !== undefined) {
            source?.postMessage({ type: 'widget-state-restore', state: savedStateRef.current }, '*')
          }
          if (streamMode) {
            shellReadyRef.current = true
            flushStream()
          }
          break
        case 'widget-stream-finalized':
          notifyReady()
          break
        case 'widget-resize':
          if (typeof data.height === 'number' && data.height > 0) {
            setHeight(data.height)
            resizedRef.current = true
            if (!streamMode && loadedRef.current) notifyReady()
          }
          break
        case 'widget-state-set':
          onStateChange?.(data.state)
          break
        case 'widget-csp-violation':
          onCspViolation?.(data.directive, data.blockedUri)
          break
        case 'widget-sendPrompt':
          if (typeof data.text === 'string') useChatStore.getState().setDraftText(data.text)
          break
        case 'widget-requestInput': {
          if (typeof data.requestId !== 'string' || data.requestId.length > 128) break
          const requestId = data.requestId
          void (async () => {
            try {
              if (!onRequestInput) throw new Error('Input requests are unavailable in this view.')
              await onRequestInput(data.spec)
              source?.postMessage({ type: 'widget-input-result', requestId }, '*')
            } catch (error) { source?.postMessage({ type: 'widget-input-result', requestId, error: error instanceof Error ? error.message : String(error) }, '*') }
          })()
          break
        }
        case 'widget-openLink':
          if (typeof data.url === 'string') window.open(data.url, '_blank')
          break
        case 'widget-wheel':
          iframeRef.current?.dispatchEvent(new WheelEvent('wheel', { deltaX: data.deltaX, deltaY: data.deltaY, deltaMode: data.deltaMode, bubbles: true }))
          break
      }
    }
    window.addEventListener('message', handler)
    return () => window.removeEventListener('message', handler)
  }, [postTheme, onRequestInput, onStateChange, onCspViolation, composer, notifyReady, streamMode, flushStream])

  const handleLoad = useCallback(() => {
    loadedRef.current = true
    if (streamMode) {
      shellReadyRef.current = true
      flushStream()
      return
    }
    if (resizedRef.current) {
      notifyReady()
      return
    }
    clearReadyTimer()
    readyTimerRef.current = window.setTimeout(notifyReady, READY_FALLBACK_MS)
  }, [clearReadyTimer, notifyReady, streamMode, flushStream])

  return (
    <iframe
      ref={iframeRef}
      srcDoc={srcdoc}
      onLoad={handleLoad}
      sandbox="allow-scripts"
      className="border-0 rounded-md"
      style={hidden
        ? { width: WIDGET_FRAME_WIDTH, height, visibility: 'hidden' as const, position: 'absolute' as const, inset: 0 }
        : { width: WIDGET_FRAME_WIDTH, height }}
      title={title}
    />
  )
}

interface WidgetBlockProps {
  data: WidgetData
  toolUseId?: string
  streaming?: boolean
  onRequestInput?: (spec: unknown) => Promise<void>
  composerPorts?: ComposerViewPorts
}

function downloadWidget(srcdoc: string, title: string, e: { stopPropagation(): void }) {
  e.stopPropagation()
  const blob = new Blob([srcdoc], { type: 'text/html;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${title}.html`
  a.click()
  URL.revokeObjectURL(url)
}

export function WidgetBlock({ data, toolUseId, streaming = false, onRequestInput, composerPorts }: WidgetBlockProps) {
  const { t } = useTranslation()
  const stateKey = toolUseId || data.title
  const [root, setRoot] = useState<HTMLElement | null>(null)
  const [themeRevision, setThemeRevision] = useState(0)
  const themeVars = useHostWidgetTheme(root, themeRevision)
  const { initialState, savedState, persistState } = useWidgetPersistedState(`widget-state-${stateKey}`)
  const { userAllowedOrigins, effectiveAllowedOrigins, allowOrigins, revokeOrigin } = useWidgetAllowedOrigins(stateKey, data.allowedOrigins)
  const { violations, recordViolation, removeOrigins, resetViolations } = useWidgetCspViolations()
  const [startedStreaming] = useState(() => streaming)
  const [fallbackToFullSrcdoc, setFallbackToFullSrcdoc] = useState(false)
  const useStreamShell = startedStreaming && !fallbackToFullSrcdoc
  const displayCode = useThrottledValue(data.widget_code, streaming ? THROTTLE_MS : 0)
  const finalSrcdoc = useMemo(
    () => buildWidgetSrcdoc(data.widget_code, data.isSVG, { initialState, allowedOrigins: effectiveAllowedOrigins }),
    [data.widget_code, data.isSVG, effectiveAllowedOrigins, initialState],
  )
  const shellSrcdoc = useMemo(
    () => buildWidgetStreamShellSrcdoc(data.isSVG, { initialState, allowedOrigins: effectiveAllowedOrigins }),
    [data.isSVG, effectiveAllowedOrigins, initialState],
  )
  const [iframeReady, setIframeReady] = useState(false)
  const [saveOpen, setSaveOpen] = useState(false)
  const [collapsed, setCollapsed] = useTranscriptState(`widget-collapsed-${stateKey}`, false)
  const gateNotifiedRef = useRef(false)

  useEffect(() => {
    const observer = new MutationObserver(() => setThemeRevision(v => v + 1))
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] })
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (streaming) return
    window.app.trace?.('widget.ui', 'mount_iframe', { title: data.title })
  }, [streaming, data.title])

  const handleIframeReady = useCallback(() => {
    setIframeReady(true)
    if (!gateNotifiedRef.current) {
      gateNotifiedRef.current = true
      window.app.trace?.('widget.ui', 'iframe_ready', { title: data.title })
      window.app.widgetIframeReady(data.title)
    }
  }, [data.title])

  const handleFallbackSrcdoc = useCallback(() => {
    setFallbackToFullSrcdoc(true)
  }, [])

  const handleAllowOrigins = useCallback((origins: string[]) => {
    allowOrigins(origins)
    removeOrigins(origins)
    if (useStreamShell && !streaming) setFallbackToFullSrcdoc(true)
  }, [allowOrigins, removeOrigins, useStreamShell, streaming])

  const handleRevokeOrigin = useCallback((origin: string) => {
    revokeOrigin(origin)
    resetViolations()
    if (useStreamShell && !streaming) setFallbackToFullSrcdoc(true)
  }, [revokeOrigin, resetViolations, useStreamShell, streaming])

  const displayTitle = data.title.replace(/_/g, ' ')

  return (
    <EmbeddedToolView title={displayTitle} icon={<ToolIcon icon="widget" className="size-3 shrink-0" />}
      collapsed={collapsed} onToggleCollapsed={() => setCollapsed(value => !value)}
      expandLabel={t('tooltips.expandView')} collapseLabel={t('tooltips.collapseView')}
      actions={(
        <>
          <WidgetCspControl
            violations={violations}
            allowedOrigins={userAllowedOrigins}
            onAllowOrigins={handleAllowOrigins}
            onRevokeOrigin={handleRevokeOrigin}
          />
          {!streaming && iframeReady && (
            <>
              <IconButton size="xs" variant="ghost"
                onClick={(e) => downloadWidget(finalSrcdoc, displayTitle, e)}
                tooltip={t('tooltips.saveAsHtml')}
              >
                <Download className="size-3" />
              </IconButton>
              <IconButton size="xs" variant="ghost"
                onClick={(e) => { e.stopPropagation(); setSaveOpen(true) }}
                tooltip={data.templateId ? t('widget.save.updateTitle') : t('widget.save.title')}
              >
                <Bookmark className="size-3" />
              </IconButton>
            </>
          )}
        </>
      )}>
      <EmbeddedToolBody collapsed={collapsed}>
        <WidgetLayoutFrame layout={data.layout}>
          <div ref={setRoot} className="relative" style={useStreamShell || iframeReady ? undefined : { minHeight: data.height }}>
            <AutoIframe
              key={effectiveAllowedOrigins.join(',')}
              onRequestInput={onRequestInput}
              onStateChange={persistState}
              onCspViolation={recordViolation}
              onFallbackSrcdoc={handleFallbackSrcdoc}
              composerPorts={composerPorts}
              srcdoc={useStreamShell ? shellSrcdoc : finalSrcdoc}
              title={displayTitle}
              fallbackHeight={data.height}
              hidden={!useStreamShell && !iframeReady}
              themeVars={themeVars}
              savedState={savedState}
              streamMode={useStreamShell}
              streaming={streaming}
              streamCode={displayCode}
              finalCode={data.widget_code}
              onReady={handleIframeReady}
            />
          </div>
        </WidgetLayoutFrame>
      </EmbeddedToolBody>
      {saveOpen && <WidgetSaveDialog data={data} open={saveOpen} onOpenChange={setSaveOpen} />}
    </EmbeddedToolView>
  )
}

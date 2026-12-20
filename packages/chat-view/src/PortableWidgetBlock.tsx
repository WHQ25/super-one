import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Bookmark, Check, Loader2 } from 'lucide-react'
import type { WidgetData } from '@superone/shared/generative-ui/types'
import { buildWidgetSrcdoc, WIDGET_FRAME_WIDTH } from '@superone/shared/generative-ui/widget-srcdoc'
import { requestNative, requestNativeAsync, openNativeComposer, releaseNativeComposer } from './bridge'
import { ComposerViewBridge } from '@superone/shared/composer-view-bridge'
import { PortableTurnContext, TurnMessageIdContext } from './portable-turn-context'
import { WidgetLayoutFrame } from './WidgetLayoutFrame'
import { WidgetCspControl } from './WidgetCspControl'
import {
  useHostWidgetTheme,
  useWidgetAllowedOrigins,
  useWidgetCspViolations,
  useWidgetPersistedState,
} from './widget-host'
import { useWidgetFrameLease, widgetEvictionPriority } from './widget-frame-pool'
import { EmbeddedToolBody, EmbeddedToolView } from '@superone/ui/components/chat/embedded-tool-view'
import { useTranscriptState } from '@superone/ui/lib/chat/transcript-state'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { ToolIcon } from './presenters/ToolIcon'

/**
 * A code widget on the phone.
 *
 * The desktop mounts `WidgetBlock`; the phone mounts this, and both run the agent's
 * HTML through the same `buildWidgetSrcdoc`. The chat surface here is already a
 * WebView, so the widget lives in an iframe *inside* it — the sandbox attribute is
 * what keeps agent-authored code off the chat document, exactly as on the desktop.
 *
 * Two things differ, and both come from being on a phone:
 *
 *  - **Scrolling.** The widget document sets `overflow:hidden` and reports its height,
 *    so the iframe is always as tall as its content and never scrolls internally. On a
 *    desktop that leaves the wheel bridge to move the page; on a phone a drag inside
 *    the frame would simply do nothing, stranding the transcript. `touchScroll` forwards
 *    non-interactive vertical drags so the chat keeps scrolling under the widget.
 *  - **Links, prompts and saving** cross the native bridge: opening a browser tab is not
 *    possible from this document, there is no chat store to write a draft into, and the
 *    template store lives on the host's disk rather than the phone's.
 */
const MIN_HEIGHT = 80

type SaveState =
  | { kind: 'idle' }
  | { kind: 'editing' }
  | { kind: 'saving' }
  | { kind: 'saved' }
  | { kind: 'failed'; message: string }

function SaveForm({ data, onDone }: { data: WidgetData; onDone: (state: SaveState) => void }) {
  const { t } = useTranslation()
  const { projectPath } = useContext(PortableTurnContext)
  const [title, setTitle] = useState(data.title.replace(/_/g, ' '))
  const [description, setDescription] = useState(data.reusable?.description ?? '')
  const [scope, setScope] = useState<'project' | 'user'>(projectPath ? 'project' : 'user')
  const [busy, setBusy] = useState(false)

  const submit = useCallback(async () => {
    setBusy(true)
    onDone({ kind: 'saving' })
    try {
      await requestNativeAsync('saveWidgetTemplate', {
        id: data.templateId ?? data.reusable?.id ?? title,
        title,
        code: data.widget_code,
        description: description || undefined,
        inputSchema: data.reusable?.inputSchema,
        layout: data.layout,
        scope,
      })
      onDone({ kind: 'saved' })
    } catch (error) {
      onDone({ kind: 'failed', message: error instanceof Error ? error.message : String(error) })
    } finally {
      setBusy(false)
    }
  }, [data, title, description, scope, onDone])

  const scopeButton = (value: 'project' | 'user', label: string, disabled?: boolean) => (
    <button
      type="button"
      disabled={disabled}
      onClick={() => setScope(value)}
      className={`flex-1 rounded px-2 py-1.5 text-xs ${scope === value
        ? 'bg-primary text-primary-foreground'
        : 'bg-muted text-muted-foreground'} disabled:opacity-40`}
    >
      {label}
    </button>
  )

  return (
    <div className="mt-1.5 flex flex-col gap-2 rounded-md bg-muted/40 p-2.5">
      <input
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        placeholder={t('widget.save.namePlaceholder')}
        aria-label={t('widget.save.namePlaceholder')}
        className="rounded border border-border bg-background px-2 py-1.5 text-sm text-foreground"
      />
      <input
        value={description}
        onChange={(event) => setDescription(event.target.value)}
        placeholder={t('widget.save.descriptionPlaceholder')}
        aria-label={t('widget.save.descriptionPlaceholder')}
        className="rounded border border-border bg-background px-2 py-1.5 text-sm text-foreground"
      />
      <div className="flex gap-2">
        {/* A live phone session always has a project, but a transcript replayed without
            one must not offer a scope the host would reject. */}
        {scopeButton('project', t('widget.save.scopeProject'), !projectPath)}
        {scopeButton('user', t('widget.save.scopeUser'))}
      </div>
      <div className="flex justify-end gap-2">
        <button
          type="button"
          onClick={() => onDone({ kind: 'idle' })}
          className="rounded px-3 py-1.5 text-xs text-muted-foreground"
        >
          {t('common.cancel')}
        </button>
        <button
          type="button"
          disabled={busy || !title.trim()}
          onClick={() => { void submit() }}
          className="rounded bg-primary px-3 py-1.5 text-xs text-primary-foreground disabled:opacity-40"
        >
          {t('widget.save.confirm')}
        </button>
      </div>
    </div>
  )
}

export function PortableWidgetBlock({ data, toolUseId }: { data: WidgetData; toolUseId?: string }) {
  const { t } = useTranslation()
  const { scheme } = useContext(PortableTurnContext)
  const messageId = useContext(TurnMessageIdContext)
  const composer = useMemo(() => new ComposerViewBridge({
    open: request => {
      if (!messageId) return Promise.reject(new Error('This widget has no active message.'))
      return openNativeComposer({ ...request, messageId })
    },
    release: releaseNativeComposer,
  }), [messageId])
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const [height, setHeight] = useState(Math.max(MIN_HEIGHT, data.height))
  const [save, setSave] = useState<SaveState>({ kind: 'idle' })
  const stateKey = toolUseId || data.title
  const [collapsed, setCollapsed] = useTranscriptState(`widget-collapsed-${stateKey}`, false)
  const { initialState, savedState, persistState } = useWidgetPersistedState(`widget-state-${stateKey}`)
  const { userAllowedOrigins, effectiveAllowedOrigins, allowOrigins, revokeOrigin } = useWidgetAllowedOrigins(stateKey, data.allowedOrigins)
  const { violations, recordViolation, removeOrigins, resetViolations } = useWidgetCspViolations()
  const savedStateRef = useRef<unknown>(savedState)
  useEffect(() => { savedStateRef.current = savedState }, [savedState])
  const [initialScheme] = useState(() => scheme)
  const srcdoc = useMemo(
    () => buildWidgetSrcdoc(data.widget_code, data.isSVG, {
      touchScroll: true,
      colorScheme: initialScheme,
      initialState,
      allowedOrigins: effectiveAllowedOrigins,
    }),
    [data.widget_code, data.isSVG, effectiveAllowedOrigins, initialScheme, initialState],
  )
  const [root, setRoot] = useState<HTMLElement | null>(null)
  const vars = useHostWidgetTheme(root, scheme)
  const leaseId = `${messageId ?? 'turn'}:${stateKey}`
  const evictionPriority = widgetEvictionPriority({
    isSVG: data.isSVG,
    widgetCode: data.widget_code,
    hasPersistedState: savedState !== undefined,
  })
  const { active: frameActive, resume: resumeFrame } = useWidgetFrameLease(leaseId, root, evictionPriority)

  const postTheme = useCallback(() => {
    iframeRef.current?.contentWindow?.postMessage(
      { type: 'widget-theme', dark: scheme === 'dark', colorScheme: scheme, vars },
      '*',
    )
  }, [scheme, vars])

  useEffect(() => { postTheme() }, [postTheme])

  useLayoutEffect(() => {
    composer.reset()
    return () => composer.dispose()
  }, [composer, srcdoc])

  useLayoutEffect(() => {
    const handler = (event: MessageEvent) => {
      // The chat document's own host bridge listens on this same window, so a widget
      // frame must be identified by source rather than by message shape.
      if (event.source !== iframeRef.current?.contentWindow) return
      const message = event.data as { type?: string; height?: number; text?: string; url?: string; deltaY?: number; requestId?: string; spec?: unknown; state?: unknown; directive?: unknown; blockedUri?: unknown }
      const source = iframeRef.current?.contentWindow
      if (typeof message?.type === 'string' && composer.handle(message.type.replace(/^widget-/, ''), message as Record<string, unknown>, result => {
        source?.postMessage({ ...result, type: 'widget-composer-result' }, '*')
      })) return
      switch (message?.type) {
        case 'widget-ready':
          composer.reset()
          postTheme()
          if (savedStateRef.current !== undefined) {
            source?.postMessage({ type: 'widget-state-restore', state: savedStateRef.current }, '*')
          }
          break
        case 'widget-resize':
          if (typeof message.height === 'number' && message.height > 0) {
            setHeight(Math.max(MIN_HEIGHT, message.height))
          }
          break
        case 'widget-sendPrompt':
          if (typeof message.text === 'string') requestNative('setDraft', { text: message.text })
          break
        case 'widget-requestInput': {
          if (typeof message.requestId !== 'string' || message.requestId.length > 128) break
          const source = iframeRef.current?.contentWindow
          const requestId = message.requestId
          void (async () => {
            try {
              if (!messageId) throw new Error('This widget has no active message.')
              await requestNativeAsync('requestInput', { messageId, spec: message.spec })
              source?.postMessage({ type: 'widget-input-result', requestId }, '*')
            } catch (error) { source?.postMessage({ type: 'widget-input-result', requestId, error: error instanceof Error ? error.message : String(error) }, '*') }
          })()
          break
        }
        case 'widget-state-set':
          persistState(message.state)
          break
        case 'widget-csp-violation':
          recordViolation(message.directive, message.blockedUri)
          break
        case 'widget-openLink':
          if (typeof message.url === 'string') requestNative('openLink', { url: message.url })
          break
        case 'widget-touch-scroll':
          if (typeof message.deltaY === 'number') {
            // The delta is in the widget's own pixels; a `fixed` widget drawn scaled down
            // moved the finger only a fraction of that across the transcript.
            const frame = iframeRef.current
            const scale = frame && frame.offsetWidth ? frame.getBoundingClientRect().width / frame.offsetWidth : 1
            globalThis.scrollBy(0, message.deltaY * scale)
          }
          break
      }
    }
    globalThis.addEventListener('message', handler)
    return () => globalThis.removeEventListener('message', handler)
  }, [postTheme, messageId, composer, persistState, recordViolation])

  const handleAllowOrigins = useCallback((origins: string[]) => {
    allowOrigins(origins)
    removeOrigins(origins)
  }, [allowOrigins, removeOrigins])

  const handleRevokeOrigin = useCallback((origin: string) => {
    revokeOrigin(origin)
    resetViolations()
  }, [revokeOrigin, resetViolations])

  const displayTitle = data.title.replace(/_/g, ' ')
  const saveLabel = data.templateId ? t('widget.save.updateTitle') : t('widget.save.title')

  return (
    // The horizontal inset is the block's own: the transcript's padding stops here, and
    // a frame running to the screen edge is part of what made a widget read as a panel
    // dropped into the conversation rather than as part of the reply.
    <div ref={setRoot} className="w-full px-1" data-widget-title={data.title}>
      <EmbeddedToolView
        title={displayTitle}
        icon={<ToolIcon icon="widget" className="size-3 shrink-0" />}
        collapsed={collapsed}
        onToggleCollapsed={() => setCollapsed((value) => !value)}
        expandLabel={t('tooltips.expandView')}
        collapseLabel={t('tooltips.collapseView')}
        actions={(
          <div className="flex items-center gap-1">
            <WidgetCspControl
              violations={violations}
              allowedOrigins={userAllowedOrigins}
              onAllowOrigins={handleAllowOrigins}
              onRevokeOrigin={handleRevokeOrigin}
            />
            {save.kind === 'saving' ? (
              <Loader2 className="size-3 shrink-0 animate-spin" aria-label={saveLabel} />
            ) : save.kind === 'saved' ? (
              <Check className="size-3 shrink-0 text-success" aria-label={t('widget.save.confirm')} />
            ) : (
              <IconButton
                size="xs"
                variant="ghost"
                tooltip={saveLabel}
                aria-expanded={save.kind === 'editing'}
                onClick={() => setSave(save.kind === 'editing' ? { kind: 'idle' } : { kind: 'editing' })}
              >
                <Bookmark className={`size-3 ${data.templateId ? 'fill-current' : ''}`} />
              </IconButton>
            )}
          </div>
        )}
      >
        <EmbeddedToolBody collapsed={collapsed}>
          <WidgetLayoutFrame layout={data.layout}>
            {frameActive ? (
              <iframe
                key={effectiveAllowedOrigins.join(',')}
                ref={iframeRef}
                title={displayTitle}
                srcDoc={srcdoc}
                onLoad={postTheme}
                sandbox="allow-scripts"
                className="rounded-md border-0"
                style={{ width: WIDGET_FRAME_WIDTH, height }}
              />
            ) : (
              <button
                type="button"
                data-widget-suspended
                onClick={resumeFrame}
                className="flex w-full items-center justify-center rounded-md border border-border/40 bg-muted/30 text-xs text-muted-foreground"
                style={{ height }}
              >
                {displayTitle} · Tap to restore
              </button>
            )}
          </WidgetLayoutFrame>
          {save.kind === 'editing' ? <SaveForm data={data} onDone={setSave} /> : null}
          {save.kind === 'failed' ? (
            <p className="mt-1 px-0.5 text-xs text-error">{t('widget.save.failed', { error: save.message })}</p>
          ) : null}
        </EmbeddedToolBody>
      </EmbeddedToolView>
    </div>
  )
}

import { useEffect, useRef, useCallback, useImperativeHandle, useMemo, forwardRef } from 'react'
import { useTranslation } from 'react-i18next'
import { useIsDark } from '@/hooks/use-is-dark'
import { onThemeChange, readThemeVars } from './miniapp-theme'
import { handleMiniAppMessage, type MiniAppOverlayCallbacks } from '@/hooks/miniapp-message-handler'
import { subscribeMiniAppContextConsumed } from '@/hooks/useContextConsumedEvent'
import { useMiniAppStore } from '@/stores/miniapp'
import { useMiniAppMediaStore } from '@/stores/miniapp-media'
import { buildMiniAppUrlHost } from '@superone/shared/miniapp-url'
import { miniAppPanelTargetId } from '@superone/shared/miniapp-automation-target'
import { MiniAppWebview, type MiniAppWebviewHandle } from './MiniAppWebview'

export interface MiniAppWebviewPanelHandle {
  reload: () => void
  openDevTools: () => void
}

interface MiniAppWebviewPanelProps {
  instanceKey: string
  appId: string
  projectDir: string
  className?: string
  overlay?: MiniAppOverlayCallbacks
}

export const MiniAppWebviewPanel = forwardRef<MiniAppWebviewPanelHandle, MiniAppWebviewPanelProps>(
  function MiniAppWebviewPanel({ instanceKey, appId, projectDir, className, overlay }, ref) {
    const webviewRef = useRef<MiniAppWebviewHandle>(null)
    const isDark = useIsDark()
    const isDarkRef = useRef(isDark)
    isDarkRef.current = isDark
    const { i18n } = useTranslation()
    const locale = i18n.language
    const initialLocaleRef = useRef(locale)
    const readyRef = useRef(false)
    const open = useMiniAppStore((s) => s.openApps[instanceKey])
    const projectId = open?.projectId ?? null
    const environmentId = open?.environmentId
    const clientId = open?.clientId
    const originHost = open?.originHost
    const partition = open?.partition
    const appName = open?.entry.manifest.name ?? appId
    const connectionState = useMiniAppStore((s) => (environmentId ? s.connectionStates[environmentId] : 'connected'))
    const automation = useMemo(
      () => (projectDir ? { targetId: miniAppPanelTargetId(appId), projectDir, kind: 'panel' as const, title: appName } : undefined),
      [appId, appName, projectDir],
    )
    const src = useMemo(() => {
      const host = originHost ?? buildMiniAppUrlHost(appId, projectId)
      const params = new URLSearchParams({ _locale: initialLocaleRef.current })
      if (environmentId) {
        params.set('_envId', environmentId)
        params.set('_envLocal', '0')
      }
      return `superone-app://${host}/index.html?${params.toString()}`
    }, [appId, environmentId, originHost, projectId])

    const msgCtx = useMemo(
      () => ({ environmentId, projectId, clientId }),
      [clientId, environmentId, projectId],
    )

    useEffect(() => {
      return () => useMiniAppMediaStore.getState().clearApp(appId)
    }, [appId])

    const reload = useCallback(() => webviewRef.current?.reload(), [])
    const openDevTools = useCallback(() => webviewRef.current?.openDevTools(), [])
    useImperativeHandle(ref, () => ({ reload, openDevTools }), [reload, openDevTools])

    const sendToWebview = useCallback((msg: unknown) => {
      webviewRef.current?.send(msg)
    }, [])

    const handleIpcMessage = useCallback(
      (channel: string, data: Record<string, unknown>, send: (message: unknown) => void) => {
        if (handleMiniAppMessage(channel, data, appId, projectDir, send, overlay, msgCtx)) return
        if (channel === 'miniapp-ready') {
          readyRef.current = true
          send({ type: 'miniapp-theme', vars: readThemeVars(), isDark: isDarkRef.current })
        }
      },
      [appId, msgCtx, overlay, projectDir],
    )

    useEffect(() => {
      if (!readyRef.current) return
      sendToWebview({ type: 'miniapp-theme', vars: readThemeVars(), isDark })
    }, [isDark, sendToWebview])

    useEffect(() => {
      return onThemeChange(() => {
        if (!readyRef.current) return
        sendToWebview({ type: 'miniapp-theme', vars: readThemeVars(), isDark: isDarkRef.current })
      })
    }, [sendToWebview])

    useEffect(() => {
      if (!readyRef.current) return
      sendToWebview({ type: 'miniapp-locale', locale })
    }, [locale, sendToWebview])

    useEffect(() => {
      if (!readyRef.current || !connectionState) return
      sendToWebview({ type: 'miniapp-backend-state', state: connectionState })
    }, [connectionState, sendToWebview])

    useEffect(() => {
      return subscribeMiniAppContextConsumed((appIds) => {
        if (appIds.includes(appId)) sendToWebview({ type: 'miniapp-agent-context-consumed' })
      })
    }, [appId, sendToWebview])

    useEffect(() => {
      if (!window.miniapp.onEnvEvent) return
      return window.miniapp.onEnvEvent((delivery) => {
        if (delivery.appId !== appId) return
        if (environmentId && delivery.environmentId !== environmentId) return
        if (delivery.projectId !== projectId) return
        const evt = delivery.event
        if (evt.targetClientId && clientId && evt.targetClientId !== clientId) return
        sendToWebview({ type: 'miniapp-backend-event', event: evt.event, payload: evt.payload })
      })
    }, [appId, clientId, environmentId, projectId, sendToWebview])

    return (
      <div className={className} style={{ position: 'relative', minWidth: 0 }}>
        <MiniAppWebview
          ref={webviewRef}
          appId={appId}
          environmentId={environmentId}
          partition={partition}
          projectDir={projectDir}
          src={src}
          onMessage={handleIpcMessage}
          automation={automation}
          style={{ position: 'absolute', inset: 0, border: 'none', width: '100%', height: '100%' }}
        />
      </div>
    )
  },
)

import { useEffect } from 'react'
import { useMiniAppStore } from '@/stores/miniapp'
import { useToolUiPreviewStore } from '@/stores/miniapp-tool-preview'

export function useMiniAppRemoteActions(): void {
  useEffect(() => {
    if (!window.miniapp?.onRemoteUiAction) return
    return window.miniapp.onRemoteUiAction((req) => {
      const args = req.args ?? {}
      const environmentId = typeof args.environmentId === 'string' && args.environmentId.length > 0 ? args.environmentId : undefined
      const projectId = typeof args.projectId === 'string' ? args.projectId : null
      const appId = typeof args.appId === 'string' ? args.appId : ''
      if (!appId) return

      if (req.toolName === 'miniapp_open') {
        void (async () => {
          const store = useMiniAppStore.getState()
          let entry = store.apps.find((a) => a.id === appId)
          if (!entry && environmentId && window.miniapp.envList) {
            const apps = await window.miniapp.envList(environmentId, projectId).catch(() => [])
            entry = apps.find((a) => a.id === appId)
          }
          if (!entry) return
          await store.openAppInPanel(entry, '', {
            sessionId: req.sessionId,
            environmentId,
            reveal: true,
          })
        })()
        return
      }

      if (req.toolName === 'miniapp_dev_reload') {
        const open = Object.values(useMiniAppStore.getState().openApps).find(
          (item) => item.entry.id === appId && (!environmentId || item.environmentId === environmentId),
        )
        if (open) useMiniAppStore.getState().devControls[open.instanceKey]?.reload()
        return
      }

      if (req.toolName === 'miniapp_dev_preview') {
        const templatePath = typeof args.templatePath === 'string' ? args.templatePath : 'index.html'
        const tool = typeof args.tool === 'string' ? args.tool : 'preview'
        const phase = args.phase === 'intercept' || args.phase === 'standalone' ? args.phase : 'result'
        useToolUiPreviewStore.getState().show({
          appId,
          appName: typeof args.appName === 'string' ? args.appName : appId,
          projectDir: '',
          projectId,
          ...(environmentId ? { environmentId } : {}),
          tool,
          toolLabel: typeof args.toolLabel === 'string' ? args.toolLabel : tool,
          phase,
          templatePath,
          input: (args.input as Record<string, unknown> | undefined) ?? {},
          ...(args.result !== undefined ? { result: args.result } : {}),
          running: args.running === true,
          ...(typeof args.width === 'number' ? { width: args.width } : {}),
        })
      }
    })
  }, [])
}

import { toast } from 'sonner'
import { useChatStore, type SessionWriteTarget } from '@/stores/chat'
import { useMiniAppMediaStore } from '@/stores/miniapp-media'
import { useMiniAppStore } from '@/stores/miniapp'
import { requestOpenExternalLink } from '@/lib/external-link'
import { requestClipboardRead, requestClipboardWrite } from '@/lib/miniapp-clipboard'
import type { LayoutActRequest, LayoutControlCaller } from '@superone/shared/layout-control'
import type {
  MiniAppContextMenuRequest,
  MiniAppMediaKind,
  MiniAppPopoverShowRequest,
  MiniAppTooltipRequest,
} from '@superone/shared/miniapp-types'

export interface MiniAppOverlayCallbacks {
  onTooltip?: (req: MiniAppTooltipRequest | null) => void
  onContextMenu?: (req: MiniAppContextMenuRequest, respond: (itemId: string | null) => void) => void
  onPopoverShow?: (req: MiniAppPopoverShowRequest, send: (msg: unknown) => void) => void
  onPopoverMsg?: (data: unknown) => void
  onPopoverClose?: () => void
}

export interface MiniAppMessageContext {
  environmentId?: string
  projectId?: string | null
  clientId?: string
  sessionId?: string
}

const TOASTS: Record<string, (message: string) => void> = {
  success: toast.success,
  error: toast.error,
  warning: toast.warning,
  info: toast.info,
}

function resolveSessionTarget(appId: string, projectDir: string, ctx?: MiniAppMessageContext): SessionWriteTarget | undefined {
  if (ctx?.sessionId && projectDir) return { projectPath: projectDir, sessionId: ctx.sessionId }
  if (!projectDir) return undefined
  const open = Object.values(useMiniAppStore.getState().openApps)
    .find((a) => a.entry.id === appId && a.projectDir === projectDir)
  if (!open || open.holderSessions.size === 0) return undefined
  const active = useChatStore.getState().projectSessions[projectDir]?._activeSessionId
  if (active && open.holderSessions.has(active)) return { projectPath: projectDir, sessionId: active }
  const first = open.holderSessions.values().next().value as string | undefined
  return first ? { projectPath: projectDir, sessionId: first } : undefined
}

function replyResult(
  send: (msg: unknown) => void,
  resType: string,
  id: number | string | undefined,
  result?: unknown,
  error?: string,
): void {
  send(error ? { type: resType, id, error } : { type: resType, id, result })
}

async function runHostAction(
  type: string,
  data: Record<string, unknown>,
  appId: string,
  projectDir: string,
  ctx?: MiniAppMessageContext,
): Promise<unknown> {
  switch (type) {
    case 'miniapp-host-toast': {
      const message = String(data.message ?? '')
      if (message) (TOASTS[String(data.toastType ?? data.type)] ?? toast.info)(message)
      return undefined
    }
    case 'miniapp-host-open-external': {
      if (typeof data.url !== 'string') throw new Error('openExternal: url must be a string')
      requestOpenExternalLink(data.url)
      return undefined
    }
    case 'miniapp-host-clipboard-read':
      return requestClipboardRead(appId)
    case 'miniapp-host-clipboard-write': {
      if (typeof data.text !== 'string') throw new Error('clipboard.write: text must be a string')
      requestClipboardWrite(appId, data.text)
      return undefined
    }
    case 'miniapp-host-reveal-in-folder': {
      if (typeof data.path !== 'string') throw new Error('revealInFolder: path must be a string')
      window.miniapp.showItemInFolder(projectDir, appId, data.path)
      return undefined
    }
    case 'miniapp-host-download-file': {
      if (typeof data.path !== 'string') throw new Error('downloadFile: path must be a string')
      return window.miniapp.downloadFile({
        environmentId: ctx?.environmentId,
        projectId: ctx?.projectId ?? null,
        appId,
        path: data.path,
        suggestedName: typeof data.suggestedName === 'string' ? data.suggestedName : undefined,
      })
    }
    default:
      return undefined
  }
}

async function runAgentAction(
  type: string,
  data: Record<string, unknown>,
  appId: string,
  projectDir: string,
  ctx?: MiniAppMessageContext,
): Promise<unknown> {
  const target = resolveSessionTarget(appId, projectDir, ctx)
  switch (type) {
    case 'miniapp-agent-send-prompt': {
      if (typeof data.text !== 'string') throw new Error('sendPrompt: text must be a string')
      useChatStore.getState().setDraftText(data.text, target)
      return undefined
    }
    case 'miniapp-agent-set-context': {
      const app = useMiniAppStore.getState().apps.find((a) => a.id === appId)
      useChatStore.getState().setMiniAppContext(appId, {
        appName: app?.manifest.name ?? appId,
        summary: String(data.summary ?? ''),
        content: String(data.content ?? ''),
        mode: data.mode === 'suggest' ? 'suggest' : 'inject',
        color: typeof data.color === 'string' ? data.color : undefined,
      }, target)
      return undefined
    }
    case 'miniapp-agent-clear-context':
      useChatStore.getState().clearMiniAppContext(appId, target)
      return undefined
    default:
      return undefined
  }
}

async function runLayoutAction(
  type: string,
  data: Record<string, unknown>,
  appId: string,
  projectDir: string,
  ctx?: MiniAppMessageContext,
): Promise<unknown> {
  const args = (data.request ?? data) as Record<string, unknown>
  if (args.target !== undefined || args.sessionEnvironmentId !== undefined || args.action === 'focus_session') {
    throw new Error('layout: mini-apps may only arrange their holder session.')
  }
  const target = resolveSessionTarget(appId, projectDir, ctx)
  if (!target) throw new Error('layout: no session holds this mini-app; open it beside a chat first.')
  const instanceKey = Object.values(useMiniAppStore.getState().openApps)
    .find((a) => a.entry.id === appId && a.projectDir === projectDir)?.instanceKey
  const caller: LayoutControlCaller = {
    sessionId: target.sessionId,
    opener: { kind: 'miniapp', appId, ...(instanceKey ? { instanceKey } : {}) },
  }
  const { layoutAct } = await import('@/lib/layout-control')
  const { readLayoutSnapshot, withLayoutActionState } = await import('@/lib/layout-action-results')
  if (type === 'miniapp-layout-snapshot') {
    const { sessionLayoutSnapshot } = await import('@/lib/layout-mosaic')
    return { ...(await readLayoutSnapshot(caller)), layout: await sessionLayoutSnapshot() }
  }
  const request = args as unknown as LayoutActRequest
  const result = await layoutAct(caller, request)
  const { MOSAIC_ACTIONS } = await import('@/lib/layout-mosaic')
  return MOSAIC_ACTIONS.has(request.action) ? result : withLayoutActionState(caller, request, result)
}

export function handleMiniAppMessage(
  type: string,
  data: Record<string, unknown>,
  appId: string,
  projectDir: string,
  send: (msg: unknown) => void,
  overlay?: MiniAppOverlayCallbacks,
  ctx?: MiniAppMessageContext,
): boolean {
  if (type === 'miniapp-backend-call') {
    const id = data.id as string | number
    const invocationId = String(id)
    void window.miniapp.envRpc({
      environmentId: ctx?.environmentId,
      projectId: ctx?.projectId ?? null,
      appId,
      clientId: ctx?.clientId ?? 'desktop',
      sessionId: ctx?.sessionId,
      invocationId,
      method: String(data.method ?? ''),
      params: data.params,
    }).then(
      (result) => replyResult(send, 'miniapp-backend-result', id, result),
      (err: unknown) => replyResult(send, 'miniapp-backend-result', id, undefined, err instanceof Error ? err.message : String(err)),
    )
    return true
  }
  if (type === 'miniapp-backend-cancel') {
    void window.miniapp.envRpcCancel({
      environmentId: ctx?.environmentId,
      projectId: ctx?.projectId ?? null,
      appId,
      invocationId: String(data.id ?? ''),
    }).catch(() => {})
    return true
  }
  if (type.startsWith('miniapp-host-')) {
    const id = data.id as number | undefined
    void runHostAction(type, data, appId, projectDir, ctx).then(
      (result) => { if (id !== undefined) replyResult(send, 'miniapp-host-result', id, result) },
      (err: unknown) => { if (id !== undefined) replyResult(send, 'miniapp-host-result', id, undefined, err instanceof Error ? err.message : String(err)) },
    )
    return true
  }
  if (type.startsWith('miniapp-agent-')) {
    const id = data.id as number | undefined
    void runAgentAction(type, data, appId, projectDir, ctx).then(
      (result) => { if (id !== undefined) replyResult(send, 'miniapp-agent-result', id, result) },
      (err: unknown) => { if (id !== undefined) replyResult(send, 'miniapp-agent-result', id, undefined, err instanceof Error ? err.message : String(err)) },
    )
    return true
  }
  if (type === 'miniapp-layout-snapshot' || type === 'miniapp-layout-act') {
    const id = data.id as number | undefined
    void runLayoutAction(type, data, appId, projectDir, ctx).then(
      (result) => { if (id !== undefined) replyResult(send, 'miniapp-layout-result', id, result) },
      (err: unknown) => { if (id !== undefined) replyResult(send, 'miniapp-layout-result', id, undefined, err instanceof Error ? err.message : String(err)) },
    )
    return true
  }
  switch (type) {
    case 'miniapp-ui-start-drag':
      if (Array.isArray(data.paths)) {
        const iconOpts = data.iconPng
          ? { png: data.iconPng as ArrayBuffer, scaleFactor: (data.scaleFactor as number) ?? 1 }
          : undefined
        window.miniapp.startDrag(projectDir, appId, data.paths as string[], iconOpts)
      }
      return true
    case 'miniapp-ui-tooltip-show':
      overlay?.onTooltip?.({
        anchorRect: data.anchorRect as MiniAppTooltipRequest['anchorRect'],
        text: data.text as string,
        side: data.side as MiniAppTooltipRequest['side'],
      })
      return true
    case 'miniapp-ui-tooltip-hide':
      overlay?.onTooltip?.(null)
      return true
    case 'miniapp-ui-contextmenu': {
      const reqId = data.id as number
      if (overlay?.onContextMenu) {
        overlay.onContextMenu(
          { position: data.position as MiniAppContextMenuRequest['position'], items: data.items as MiniAppContextMenuRequest['items'] },
          (itemId) => send({ type: 'miniapp-ui-contextmenu-result', id: reqId, itemId }),
        )
      } else {
        send({ type: 'miniapp-ui-contextmenu-result', id: reqId, itemId: null })
      }
      return true
    }
    case 'miniapp-popover-show':
      overlay?.onPopoverShow?.(
        {
          template: data.template as string,
          data: data.data,
          anchorRect: data.anchorRect as MiniAppPopoverShowRequest['anchorRect'],
          side: data.side as MiniAppPopoverShowRequest['side'],
          align: data.align as MiniAppPopoverShowRequest['align'],
          width: data.width as number | undefined,
          maxHeight: data.maxHeight as number | undefined,
        },
        send,
      )
      return true
    case 'miniapp-popover-msg':
      overlay?.onPopoverMsg?.(data.data)
      return true
    case 'miniapp-popover-close':
      overlay?.onPopoverClose?.()
      return true
    case 'miniapp-media-started': {
      const kinds = (data.kinds as string[] | undefined)?.filter((k): k is MiniAppMediaKind => k === 'microphone' || k === 'camera') ?? []
      if (kinds.length > 0) useMiniAppMediaStore.getState().start(appId, kinds)
      return true
    }
    case 'miniapp-media-track-ended': {
      const kind = data.kind as string
      if (kind === 'microphone' || kind === 'camera') useMiniAppMediaStore.getState().endTrack(appId, kind)
      return true
    }
    default:
      return false
  }
}

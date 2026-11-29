import { createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { toast } from 'sonner'
import i18n from 'i18next'
import type { SessionRef } from '@superone/shared/environment/refs'
import { unwrapIpcInvokeError } from '@superone/shared/ipc-error'
import { SessionLinkContext, type SessionLinkPorts } from '@superone/chat-view/presenters/SessionChip'
import { createSessionLinkCache } from '@superone/chat-view/presenters/session-link-cache'
import { openBotSessionTab } from '@/components/activity/activity-panel-api'
import { useSessionScope } from '@/stores/chat-store/session-scope'
import { useAppStore } from '@/stores/app'
import { useChatStore } from '@/stores/chat'
import { assertLayoutEnvironmentEnabled, navigateToSession } from './session-navigation'

export async function openSessionLink(ref: SessionRef): Promise<void> {
  await navigateToSession(ref)
}

export async function openSessionLinkInBotPanel(ref: SessionRef): Promise<void> {
  const target = await window.environment.sessionLinkTarget(ref)
  assertLayoutEnvironmentEnabled(target.projectPath)
  const session = await window.environment.getSession(target.connectionId ?? 'local', ref.sessionId)
  if (!session) throw new Error('Session could not be restored')
  assertLayoutEnvironmentEnabled(target.projectPath)
  const cachedTitle = useChatStore
    .getState()
    .projectSessions[target.projectPath]?.sessions?.find((s) => s.sessionId === ref.sessionId)?.title
  const title = target.title?.trim() || cachedTitle?.trim() || ref.sessionId
  openBotSessionTab(target.projectPath, ref.sessionId, title)
}

export const desktopSessionLinkPorts: SessionLinkPorts = {
  cache: createSessionLinkCache(refs => window.environment.sessionLinkMetadata(refs)),
  open: openSessionLink,
  onError: error => {
    const message = unwrapIpcInvokeError(error instanceof Error ? error.message : 'Could not open session')
    toast.error(/^health probe failed\b/i.test(message) ? i18n.t('chat.send.remoteUnavailable') : message)
    if (message.includes('Unknown session environment')) {
      useAppStore.getState().setSettingsTab('remote')
      useAppStore.getState().navigateTo('settings')
    }
  },
}

export const botPanelSessionLinkPorts: SessionLinkPorts = {
  cache: desktopSessionLinkPorts.cache,
  open: openSessionLinkInBotPanel,
  onError: desktopSessionLinkPorts.onError,
}

const ports = desktopSessionLinkPorts
const sourceIds = new Map<string, Promise<string | null>>()
let consumers = 0
let dispose: (() => void) | undefined
function retainRoutes() {
  if (consumers++ === 0) {
    const invalidate = () => { sourceIds.clear(); ports.cache.clear() }
    const unsubscribers = [window.environment?.onStatusEvent?.(invalidate), window.app?.onSessionChanged?.(invalidate)]
    dispose = () => { unsubscribers.forEach(unsubscribe => unsubscribe?.()) }
  }
  return () => { if (--consumers === 0) { dispose?.(); dispose = undefined } }
}
export function sessionLinkSource(projectPath: string): Promise<string | null> {
  let pending = sourceIds.get(projectPath)
  if (!pending) {
    pending = window.environment.sessionSource(projectPath).catch(() => { sourceIds.delete(projectPath); return null })
    sourceIds.set(projectPath, pending)
    if (sourceIds.size > 256) sourceIds.delete(sourceIds.keys().next().value!)
  }
  return pending
}

const PreferBotPanelSessionLinkContext = createContext(false)

export function BotPanelSessionLinkProvider({ enabled = true, children }: { enabled?: boolean; children: ReactNode }) {
  const inherited = useContext(PreferBotPanelSessionLinkContext)
  return (
    <PreferBotPanelSessionLinkContext.Provider value={inherited || enabled}>
      {children}
    </PreferBotPanelSessionLinkContext.Provider>
  )
}

export function usePreferBotPanelSessionLink(): boolean {
  return useContext(PreferBotPanelSessionLinkContext)
}

export function DesktopSessionLinkScope({ projectPath, children }: { projectPath?: string | null; children: ReactNode }) {
  useEffect(retainRoutes, [])
  const preferBotPanel = useContext(PreferBotPanelSessionLinkContext)
  const activePorts = preferBotPanel ? botPanelSessionLinkPorts : ports
  const routeVersion = useSyncExternalStore(activePorts.cache.subscribe, activePorts.cache.getSnapshot, activePorts.cache.getSnapshot)
  const scope = useSessionScope()
  const sourcePath = scope?.projectPath ?? projectPath
  const [source, setSource] = useState<{ path: string; environmentId: string | null } | null>(null)
  useEffect(() => {
    if (!sourcePath || !window.environment?.sessionSource) return
    let retired = false
    void sessionLinkSource(sourcePath).then(environmentId => { if (!retired) setSource({ path: sourcePath, environmentId }) }).catch(() => {})
    return () => { retired = true }
  }, [sourcePath, routeVersion])
  return <SessionLinkContext.Provider value={{ sourceEnvironmentId: source && source.path === sourcePath ? source.environmentId : null, ports: activePorts }}>{children}</SessionLinkContext.Provider>
}

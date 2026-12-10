import { useEffect } from 'react'
import { useChatStore } from '@/stores/chat'
import { useAppStore, startProjectMirror } from '@/stores/app'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import { useAgentEvents } from './useAgentEvents'
import { useTheme } from './useTheme'
import { useHarnessTheme } from './useHarnessTheme'

export function useStandaloneSessionBoot(projectPath: string, sessionId: string): void {
  useTheme()
  useHarnessTheme()
  useAgentEvents()

  const focusProject = useChatStore((s) => s.focusProject)
  const switchSession = useChatStore((s) => s.switchSession)

  useEffect(() => {
    startProjectMirror(useChatStore)
    useAppStore.setState({ view: 'main' })
    useAppStore.getState().loadRemoteConfig()
    useAppStore.getState().loadBrandHues()

    let cancelled = false
    void (async () => {
      try {
        const startupData = await window.app.getStartupData()
        if (cancelled) return
        if (startupData.cached.claude) useChatStore.getState().setHarnessResources('claude', startupData.cached.claude)
        if (startupData.cached.codex) useChatStore.getState().setHarnessResources('codex', startupData.cached.codex)
        if (startupData.cached.opencode) useChatStore.getState().setHarnessResources('opencode', startupData.cached.opencode)
        if (startupData.cached.cursor) useChatStore.getState().setHarnessResources('cursor', startupData.cached.cursor)
        if (startupData.cached['acp-grok']) useChatStore.getState().setHarnessResources('acp-grok', startupData.cached['acp-grok'])
        if (startupData.cached['acp-antigravity']) useChatStore.getState().setHarnessResources('acp-antigravity', startupData.cached['acp-antigravity'])
        const legacyAcp = (startupData.cached as { acp?: typeof startupData.cached['acp-grok'] }).acp
        if (!startupData.cached['acp-grok'] && !startupData.cached['acp-antigravity'] && legacyAcp) {
          useChatStore.getState().setHarnessResources('acp-grok', legacyAcp)
        }
        void useChatStore.getState().initializeHarness('claude')
        void useChatStore.getState().initializeHarness('codex')

        await useChatStore.getState().syncLiveSnapshots()
        if (cancelled) return

        const remote = parseRemoteProjectKey(projectPath)
        if (remote) {
          const selected = await useAppStore.getState().selectProject(projectPath, {
            connectionId: remote.connectionId,
            targetSessionId: sessionId,
          })
          if (!selected) throw new Error('Session project could not be opened')
        } else {
          await focusProject(projectPath, { targetSessionId: sessionId })
        }
        if (cancelled) return
        await switchSession(sessionId, 'standalone')
        if (cancelled) return
        // Mount also fills persisted history/title for sessions that arrived via
        // live message events rather than a complete snapshot.
        await useChatStore.getState().mountSession(projectPath, sessionId)
      } catch (err) {
        console.warn('[session-boot] init failed', err)
      }
    })()
    return () => { cancelled = true }
  }, [projectPath, sessionId, focusProject, switchSession])
}

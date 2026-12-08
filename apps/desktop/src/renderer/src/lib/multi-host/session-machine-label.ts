import { useTranslation } from 'react-i18next'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import { useChatStore, useSessionScope } from '@/stores/chat'
import { useMultiHostSidebarStore } from '@/stores/multi-host-sidebar'

/**
 * Name of the machine the open session runs on: a node's catalog label for a
 * node session, else this desktop's ("This Mac" / "This PC" before the catalog
 * loads). Null for a node the catalog does not list.
 */
export function useSessionMachineLabel(): string | null {
  const { t } = useTranslation()
  const scope = useSessionScope()
  const activeProject = useChatStore((s) => s.activeProject)
  const connectionId = parseRemoteProjectKey(scope?.projectPath ?? activeProject ?? '')?.connectionId ?? 'local'
  const label = useMultiHostSidebarStore((state) => state.environments.find((env) => env.connectionId === connectionId)?.label)
  if (label) return label
  if (connectionId !== 'local') return null
  const isMac = typeof window !== 'undefined' && window.app?.platform === 'darwin'
  return t(isMac ? 'sidebar.thisMac' : 'sidebar.thisPc')
}

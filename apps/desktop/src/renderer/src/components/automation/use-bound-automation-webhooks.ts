import { useEffect, useState } from 'react'
import type { Webhook } from '@superone/shared/agent-types'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import { listWebhooksForConnection, onConnectionWebhooksChanged } from '@/lib/webhook-client'

export function useBoundAutomationWebhooks(
  automationId: string | undefined,
  projectPath: string | undefined,
): Webhook[] {
  const [webhooks, setWebhooks] = useState<Webhook[]>([])
  const connectionId = projectPath ? parseRemoteProjectKey(projectPath)?.connectionId ?? 'local' : 'local'
  const active = Boolean(automationId)

  useEffect(() => {
    if (!active) return
    let revision = 0
    const refresh = async () => {
      const current = ++revision
      const list = await listWebhooksForConnection(connectionId)
      if (current === revision) setWebhooks(Array.isArray(list) ? list : [])
    }
    void refresh()
    const unsubscribeLocal = connectionId === 'local' ? window.app?.onWebhooksChanged?.(refresh) : undefined
    const unsubscribeRemote = onConnectionWebhooksChanged(({ connectionId: changedConn }) => {
      if (changedConn === connectionId) void refresh()
    })
    return () => {
      revision++
      unsubscribeLocal?.()
      unsubscribeRemote()
    }
  }, [active, connectionId])

  return active ? webhooks.filter((wh) => wh.targets.some((t) => t.automationId === automationId)) : []
}

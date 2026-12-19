import { useEffect, useState } from 'react'
import type { Webhook } from '@superone/shared/agent-types'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'

export function useBoundAutomationWebhooks(
  automationId: string | undefined,
  projectPath: string | undefined,
): Webhook[] {
  const [webhooks, setWebhooks] = useState<Webhook[]>([])
  const isLocal = Boolean(automationId) && !parseRemoteProjectKey(projectPath ?? '')

  useEffect(() => {
    if (!isLocal || !window.app?.listWebhooks) return
    let revision = 0
    const refresh = async () => {
      const current = ++revision
      const list = await window.app.listWebhooks().catch(() => [])
      if (current === revision) setWebhooks(Array.isArray(list) ? list : [])
    }
    void refresh()
    const unsubscribe = window.app.onWebhooksChanged?.(refresh)
    return () => {
      revision++
      unsubscribe?.()
    }
  }, [isLocal])

  return isLocal ? webhooks.filter((wh) => wh.targets.some((t) => t.automationId === automationId)) : []
}

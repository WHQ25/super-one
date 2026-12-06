import { useEffect, useState } from 'react'
import type { RelayClient } from '@superone/relay-client'
import type { RemoteHarnessOption } from '@superone/shared/agent-types'
import { harnessOptionsForEnvironment } from '../environment-harness-options'

type Resolved = { client: RelayClient; environmentId?: string; hostOptions: RemoteHarnessOption[]; options: RemoteHarnessOption[] }

/**
 * The harnesses the given device can start. The desktop's list stands in until
 * the device's own arrives; `ready` says the list is the device's.
 */
export function useEnvironmentHarnessOptions(
  client: RelayClient | null,
  environmentId: string | undefined,
  hostOptions: RemoteHarnessOption[],
): { options: RemoteHarnessOption[]; ready: boolean } {
  const [resolved, setResolved] = useState<Resolved | null>(null)
  useEffect(() => {
    if (!client) return
    let live = true
    void harnessOptionsForEnvironment(client, environmentId, hostOptions)
      .then((options) => { if (live) setResolved({ client, environmentId, hostOptions, options }) })
    return () => { live = false }
  }, [client, environmentId, hostOptions])
  const ready = !!resolved && resolved.client === client && resolved.environmentId === environmentId && resolved.hostOptions === hostOptions
  return { options: ready ? resolved.options : hostOptions, ready }
}

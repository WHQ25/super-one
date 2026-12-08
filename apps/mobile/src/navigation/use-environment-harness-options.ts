import { useEffect, useState } from 'react'
import type { RelayClient } from '@superone/relay-client'
import type { RemoteHarnessOption } from '@superone/shared/agent-types'
import { harnessOptionsForEnvironment, knownHarnessOptions, type HarnessEnvironment } from '../environment-harness-options'

type Resolved = { client: RelayClient; environmentId: string; options: RemoteHarnessOption[] }

/**
 * The harnesses the given device can start; `ready` says the list is the
 * device's. The desktop's own and a described node's are known at once. A node
 * the environment list does not describe is empty until it answers: the
 * desktop's list would offer harnesses that device may not have.
 */
export function useEnvironmentHarnessOptions(
  client: RelayClient | null,
  environment: HarnessEnvironment,
  hostOptions: RemoteHarnessOption[],
): { options: RemoteHarnessOption[]; ready: boolean } {
  const [resolved, setResolved] = useState<Resolved | null>(null)
  const known = client ? knownHarnessOptions(client, environment, hostOptions) : hostOptions
  const environmentId = environment?.environmentId
  useEffect(() => {
    if (!client || known || !environmentId) return
    let live = true
    void harnessOptionsForEnvironment(client, { environmentId }, hostOptions)
      .then((options) => { if (live) setResolved({ client, environmentId, options }) })
    return () => { live = false }
  }, [client, environmentId, hostOptions, known])
  if (known) return { options: known, ready: !!client }
  // A reloaded desktop list does not hide the device's own while it is read again.
  const ready = resolved?.client === client && resolved.environmentId === environmentId
  return { options: ready ? resolved.options : [], ready }
}

import type { RelayClient } from '@superone/relay-client'
import type { ListHarnessOptionsResponse, RemoteHarnessOption } from '@superone/shared/agent-types'
import { isUnservedMethod } from '@superone/shared/environment/transcript-window'

const reads = new WeakMap<RelayClient, Map<string, Promise<RemoteHarnessOption[] | null>>>()

/**
 * The harnesses a node reached through the paired desktop can start, in its
 * suggestion order. Read once per connection, as the desktop's own list is;
 * a failed read is tried again next time. Null when the node predates
 * `harness.options` or the read failed.
 */
function readEnvironmentHarnessOptions(client: RelayClient, environmentId: string): Promise<RemoteHarnessOption[] | null> {
  let byEnvironment = reads.get(client)
  if (!byEnvironment) reads.set(client, byEnvironment = new Map())
  let read = byEnvironment.get(environmentId)
  if (!read) {
    read = client.rpc<ListHarnessOptionsResponse | null>('harness.options', {}, { environmentId })
      .then(response => response && !('error' in response) && Array.isArray(response.options) ? response.options : null)
      .catch((error: unknown) => {
        if (!isUnservedMethod(error)) byEnvironment.delete(environmentId)
        return null
      })
    byEnvironment.set(environmentId, read)
  }
  return read
}

/**
 * Harness options for a project's environment: the paired desktop's own list
 * unless the project lives on another node. An older node keeps the desktop's
 * list, as before it served one.
 */
export async function harnessOptionsForEnvironment(
  client: RelayClient,
  environmentId: string | undefined,
  hostOptions: RemoteHarnessOption[],
): Promise<RemoteHarnessOption[]> {
  if (!environmentId || !client.environmentId || environmentId === client.environmentId) return hostOptions
  return (await readEnvironmentHarnessOptions(client, environmentId)) ?? hostOptions
}

/** The harness a draft moves to when its device cannot start the selected one; null when it can. */
export function harnessFallbackFor(options: readonly RemoteHarnessOption[], selectedProvider: string): RemoteHarnessOption | null {
  return options.some((option) => option.provider === selectedProvider) ? null : options[0] ?? null
}

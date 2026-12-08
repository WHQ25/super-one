import type { RelayClient } from '@superone/relay-client'
import type { ListHarnessOptionsResponse, RemoteHarnessOption } from '@superone/shared/agent-types'
import { isUnservedMethod } from '@superone/shared/environment/transcript-window'
import type { MobileEnvironmentBucket } from './multi-device-state'

/** The device whose harnesses are asked for; absent means the paired desktop. */
export type HarnessEnvironment = Pick<MobileEnvironmentBucket, 'environmentId' | 'harnessOptions'> | null | undefined

const reads = new WeakMap<RelayClient, Map<string, Promise<RemoteHarnessOption[] | null>>>()

/**
 * The harnesses a node reached through the paired desktop can start, in its
 * suggestion order, for a node the environment list does not describe. Read
 * once per connection; a failed read is tried again next time. Null when the
 * node predates `harness.options` or the read failed.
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

/** Whether the environment is the paired desktop itself, whose list the workspace already holds. */
export function isHostHarnessEnvironment(client: RelayClient, environment: HarnessEnvironment): boolean {
  return !environment || !client.environmentId || environment.environmentId === client.environmentId
}

/**
 * The harness options a device already lists without a read: the desktop's
 * own, or what a node's descriptor advertises. Undefined when only a read can tell.
 */
export function knownHarnessOptions(
  client: RelayClient,
  environment: HarnessEnvironment,
  hostOptions: RemoteHarnessOption[],
): RemoteHarnessOption[] | undefined {
  return isHostHarnessEnvironment(client, environment) ? hostOptions : environment?.harnessOptions
}

/**
 * Harness options for a project's environment: the paired desktop's own list
 * unless the project lives on another node. An older node keeps the desktop's
 * list, as before it served one.
 */
export async function harnessOptionsForEnvironment(
  client: RelayClient,
  environment: HarnessEnvironment,
  hostOptions: RemoteHarnessOption[],
): Promise<RemoteHarnessOption[]> {
  return knownHarnessOptions(client, environment, hostOptions)
    ?? (await readEnvironmentHarnessOptions(client, environment!.environmentId)) ?? hostOptions
}

/** Starts the reads the environment list cannot answer, so a pick shows that device's list at once. */
export function prefetchEnvironmentHarnessOptions(client: RelayClient, environments: readonly NonNullable<HarnessEnvironment>[]): void {
  for (const environment of environments) {
    if (!knownHarnessOptions(client, environment, [])) void readEnvironmentHarnessOptions(client, environment.environmentId)
  }
}

/** The harness a draft moves to when its device cannot start the selected one; null when it can. */
export function harnessFallbackFor(options: readonly RemoteHarnessOption[], selectedProvider: string): RemoteHarnessOption | null {
  return options.some((option) => option.provider === selectedProvider) ? null : options[0] ?? null
}

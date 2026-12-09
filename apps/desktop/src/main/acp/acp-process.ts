import {
  spawnAcpProcess as spawnPackageAcpProcess,
  type AcpProcessHandle,
  type SpawnAcpProcessOptions,
} from '@superone/acp/process'
import log from '../logger'
import type { ResolvedAcpLaunch } from '@superone/acp/agent-catalog'

export type { AcpProcessHandle, SpawnAcpProcessOptions }

/** Desktop binding: spawn through `@superone/acp/process` with the main-process logger. */
export function spawnAcpProcess(
  launch: ResolvedAcpLaunch,
  options?: SpawnAcpProcessOptions,
): AcpProcessHandle {
  return spawnPackageAcpProcess(launch, { log, ...options })
}

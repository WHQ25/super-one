/**
 * Keep installed managed runtimes at the version this host pins.
 *
 * A host upgrade moves the pin but not the catalog row, which still launches
 * the version installed by the last enable. Only runtimes SuperOne downloaded
 * (`<home>/<id>/versions/…`) are aligned: an env, PATH, SDK-bundled or offline
 * artifact runtime is the user's choice.
 */

import { isAbsolute, relative, sep } from 'node:path'
import { recordInstalledRuntime } from './enable'
import type { HarnessManager } from './manager'
import { managedVersionsDir, sanitizeRuntimeVersionForPath } from './managed-layout'
import { managedHarnessPrefix } from './managed-official'
import type { ManagedHarnessId } from './managed-release'
import { managedPackagePins } from './managed-tarball-installer'
import { probeHarnessReadiness } from './runtime-ready'
import type { HarnessKernelDeps } from './types'

/** Pin state of a downloaded runtime, or null when `command` is not one. */
export function managedRuntimePin(
  id: ManagedHarnessId,
  command: string | null | undefined,
  homeRoot: string,
): { required: string; outdated: boolean } | null {
  if (!command) return null
  const path = relative(managedVersionsDir(managedHarnessPrefix(homeRoot, id)), command)
  const [version, ...rest] = path.split(sep)
  // Absolute when the two are on different Windows drives.
  if (isAbsolute(path) || !version || version === '..' || rest.length === 0) return null
  const required = managedPackagePins(id).runtimeVersion
  return { required, outdated: version !== sanitizeRuntimeVersionForPath(required) }
}

/**
 * Install the pin for every enabled runtime that is behind it. The row keeps
 * its current runtime until the new one is on disk, so sessions can run during
 * the download and after a failed one.
 */
export async function alignManagedHarnesses(
  manager: HarnessManager,
  deps: HarnessKernelDeps,
  log: { info?: (msg: string) => void; warn?: (msg: string) => void } = {},
): Promise<void> {
  for (const id of ['claude', 'codex'] as const) {
    const before = manager.get(id)
    if (!before.enabled || !managedRuntimePin(id, before.command, deps.home.root)?.outdated) continue
    try {
      const installed = await deps.installer.install(id, deps.home)
      const current = manager.get(id)
      // Disabled or switched to another runtime during the download.
      if (!current.enabled || current.command !== before.command) continue
      recordInstalledRuntime(manager, id, installed, { keepReady: true })
      probeHarnessReadiness(manager, id, { resolver: deps.resolver, auth: deps.auth })
      log.info?.(`[harness] aligned ${id} to ${installed.runtimeVersion}`)
    } catch (err) {
      log.warn?.(
        `[harness] align ${id} failed, keeping the installed runtime: ${err instanceof Error ? err.message : String(err)}`,
      )
    }
  }
}

/**
 * Static machine facts for `descriptor.machine`: OS, CPU, memory and GPUs.
 * Collected once per process — a node restart or upgrade refreshes it — and
 * never fabricated: a fact the host cannot read is omitted.
 */

import { readFileSync } from 'node:fs'
import { cpus, platform, release, totalmem, version as kernelVersion } from 'node:os'
import type { EnvironmentMachine } from '@superone/shared/environment'
import { lines, runCommand, type RunCommand } from './command'
import { readGpus } from './gpu'

/** `PRETTY_NAME` from `/etc/os-release`. */
export function parseOsRelease(text: string): string | undefined {
  const match = /^PRETTY_NAME=(.*)$/m.exec(text)
  const value = match?.[1].trim().replace(/^(["'])(.*)\1$/, '$2').trim()
  return value || undefined
}

async function readOs(run: RunCommand): Promise<string> {
  switch (platform()) {
    case 'darwin': {
      const version = lines(await run('sw_vers', ['-productVersion']))[0]
      return version ? `macOS ${version}` : `macOS (Darwin ${release()})`
    }
    case 'win32':
      return `${kernelVersion()} ${release()}`
    default: {
      let pretty: string | undefined
      try {
        pretty = parseOsRelease(readFileSync('/etc/os-release', 'utf8'))
      } catch {
        /* not every distro ships os-release */
      }
      return pretty ?? `Linux ${release()}`
    }
  }
}

/** Collect machine facts now. Never rejects; unreadable facts are omitted. */
export async function collectMachineInfo(run: RunCommand = runCommand): Promise<EnvironmentMachine> {
  const cpuList = cpus()
  const [os, gpus] = await Promise.all([readOs(run), readGpus(run).catch(() => [])])
  const cpuModel = cpuList[0]?.model.replace(/\s+/g, ' ').trim()
  return {
    os,
    ...(cpuModel ? { cpuModel } : {}),
    cpuCores: cpuList.length,
    memoryBytes: totalmem(),
    ...(gpus.length ? { gpus: gpus.map((gpu) => gpu.name), gpuDetails: gpus } : {}),
  }
}

let cached: Promise<EnvironmentMachine> | null = null

/**
 * Process-lifetime machine facts. Call early to warm it: the first descriptor
 * read otherwise waits for the probes (around a second on macOS).
 */
export function getMachineInfo(): Promise<EnvironmentMachine> {
  cached ??= collectMachineInfo()
  return cached
}

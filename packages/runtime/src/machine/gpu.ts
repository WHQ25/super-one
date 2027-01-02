/**
 * GPUs of this machine: what they are (static) and how busy they are (on demand).
 * Live load comes from `ioreg` on macOS and `nvidia-smi` elsewhere, neither of
 * which needs elevated rights. Other GPUs are named without a load.
 */

import { platform } from 'node:os'
import type { EnvironmentGpu, EnvironmentGpuLoad } from '@superone/shared/environment'
import { findOnPath, lines, runCommand, type RunCommand } from './command'

const MIB = 1024 ** 2

/** GPUs from `system_profiler SPDisplaysDataType -json`. Apple GPUs report a core count. */
export function parseMacDisplays(json: string): EnvironmentGpu[] {
  try {
    const items = (JSON.parse(json) as { SPDisplaysDataType?: Array<{ sppci_model?: unknown; sppci_cores?: unknown }> }).SPDisplaysDataType ?? []
    return items.flatMap((item) => {
      const name = typeof item.sppci_model === 'string' ? item.sppci_model.trim() : ''
      if (!name) return []
      const cores = Number(item.sppci_cores)
      return [{
        name,
        ...(Number.isInteger(cores) && cores > 0 ? { cores } : {}),
      }]
    })
  } catch {
    return []
  }
}

/** Display controllers from plain `lspci` output. */
export function parseLspci(output: string): EnvironmentGpu[] {
  const out: EnvironmentGpu[] = []
  for (const line of output.split('\n')) {
    const match = /^\S+\s+(?:VGA compatible controller|3D controller|Display controller):\s*(.+)$/.exec(line.trim())
    if (match) out.push({ name: match[1].replace(/\s*\(rev [0-9a-f]+\)$/i, '').trim() })
  }
  return out
}

const NVIDIA_SMI_ARGS = ['--query-gpu=name,memory.total,memory.used,utilization.gpu', '--format=csv,noheader,nounits']

/** Rows of `nvidia-smi` with {@link NVIDIA_SMI_ARGS}. A value the GPU does not report (`[N/A]`) is left out. */
export function parseNvidiaSmi(output: string | null): Array<{ gpu: EnvironmentGpu; load: EnvironmentGpuLoad }> {
  return lines(output).flatMap((line) => {
    const cells = line.split(',').map((cell) => cell.trim())
    if (cells.length !== 4 || !cells[0]) return []
    const [total, used, percent] = cells.slice(1).map((cell) => (/^\d+$/.test(cell) ? Number(cell) : null))
    const name = cells[0]
    return [{
      gpu: { name, ...(total ? { memoryBytes: total * MIB } : {}) },
      load: { name, ...(percent != null ? { percent: Math.min(100, percent) } : {}), ...(used != null ? { usedMemoryBytes: used * MIB } : {}) },
    }]
  })
}

/** GPU load from `ioreg -r -d 1 -w 0 -c IOAccelerator`, one entry per accelerator that names its model. */
export function parseIoAccelerators(output: string): EnvironmentGpuLoad[] {
  return output.split(/^\+-o /m).flatMap((block) => {
    const name = /"model" = <?"([^"]+)"/.exec(block)?.[1].trim()
    const percent = /"Device Utilization %"=(\d+)/.exec(block)?.[1]
    return name && percent ? [{ name, percent: Math.min(100, Number(percent)) }] : []
  })
}

async function readNvidia(run: RunCommand): Promise<ReturnType<typeof parseNvidiaSmi>> {
  return findOnPath('nvidia-smi') ? parseNvidiaSmi(await run('nvidia-smi', NVIDIA_SMI_ARGS)) : []
}

/** `nvidia-smi` names a GPU better than the PCI list and knows its memory, so its rows replace the NVIDIA ones there. */
export function mergeNvidia(listed: EnvironmentGpu[], nvidia: EnvironmentGpu[]): EnvironmentGpu[] {
  return nvidia.length ? [...nvidia, ...listed.filter((gpu) => !/nvidia/i.test(gpu.name))] : listed
}

export async function readGpus(run: RunCommand): Promise<EnvironmentGpu[]> {
  if (platform() === 'darwin') {
    return parseMacDisplays((await run('system_profiler', ['SPDisplaysDataType', '-json'])) ?? '')
  }
  const listed = platform() === 'win32'
    ? run('powershell', [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        'Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name',
      ]).then((output) => lines(output).map((name) => ({ name })))
    : findOnPath('lspci') ? run('lspci', []).then((output) => parseLspci(output ?? '')) : []
  const [gpus, nvidia] = await Promise.all([listed, readNvidia(run)])
  return mergeNvidia(gpus, nvidia.map((row) => row.gpu))
}

let pending: Promise<EnvironmentGpuLoad[]> | null = null

/** GPU load now. Empty when this machine cannot report it. Callers at the same time share one read. */
export function sampleGpuLoad(run: RunCommand = runCommand): Promise<EnvironmentGpuLoad[]> {
  pending ??= (platform() === 'darwin'
    ? run('ioreg', ['-r', '-d', '1', '-w', '0', '-c', 'IOAccelerator']).then((output) => parseIoAccelerators(output ?? ''))
    : readNvidia(run).then((rows) => rows.map((row) => row.load))
  ).catch(() => []).finally(() => { pending = null })
  return pending
}

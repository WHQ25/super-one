import { describe, expect, it } from 'vitest'
import { platform } from 'node:os'
import type { RunCommand } from './command'
import { collectMachineInfo, parseOsRelease } from './machine-info'

describe('machine info parsers', () => {
  it('reads PRETTY_NAME from os-release', () => {
    expect(parseOsRelease('NAME="Ubuntu"\nPRETTY_NAME="Ubuntu 24.04.1 LTS"\nID=ubuntu\n')).toBe('Ubuntu 24.04.1 LTS')
    expect(parseOsRelease('NAME=Alpine')).toBeUndefined()
  })
})

describe('collectMachineInfo', () => {
  it('omits facts whose probes fail instead of inventing them', async () => {
    const failing: RunCommand = async () => null
    const info = await collectMachineInfo(failing)
    expect(info.cpuCores).toBeGreaterThan(0)
    expect(info.memoryBytes).toBeGreaterThan(0)
    expect(info).not.toHaveProperty('gpus')
    expect(info.os.length).toBeGreaterThan(0)
  })

  it.runIf(platform() === 'darwin')('names macOS from sw_vers and GPUs from system_profiler', async () => {
    const run: RunCommand = async (file) => {
      if (file === 'sw_vers') return '26.0\n'
      if (file === 'system_profiler') return JSON.stringify({ SPDisplaysDataType: [{ sppci_model: 'Apple M3 Max', sppci_cores: '40' }] })
      return null
    }
    const info = await collectMachineInfo(run)
    expect(info.os).toBe('macOS 26.0')
    expect(info.gpus).toEqual(['Apple M3 Max'])
    expect(info.gpuDetails).toEqual([{ name: 'Apple M3 Max', cores: 40 }])
  })
})

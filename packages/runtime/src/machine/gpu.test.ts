import { describe, expect, it, vi } from 'vitest'
import { mergeNvidia, parseIoAccelerators, parseLspci, parseMacDisplays, parseNvidiaSmi } from './gpu'

const MIB = 1024 ** 2

describe('GPU facts', () => {
  it('reads models and Apple core counts from system_profiler JSON', () => {
    const json = JSON.stringify({ SPDisplaysDataType: [{ sppci_model: 'Apple M3 Max', sppci_cores: '40' }, { _name: 'no model' }, { sppci_model: 'AMD Radeon Pro 5500M' }] })
    expect(parseMacDisplays(json)).toEqual([{ name: 'Apple M3 Max', cores: 40 }, { name: 'AMD Radeon Pro 5500M' }])
    expect(parseMacDisplays('not json')).toEqual([])
  })

  it('reads display controllers from lspci', () => {
    const output = [
      '00:02.0 VGA compatible controller: Intel Corporation UHD Graphics 630 (rev 02)',
      '00:1f.3 Audio device: Intel Corporation Cannon Lake PCH cAVS (rev 10)',
      '01:00.0 3D controller: NVIDIA Corporation GA102 [GeForce RTX 3090] (rev a1)',
    ].join('\n')
    expect(parseLspci(output)).toEqual([{ name: 'Intel Corporation UHD Graphics 630' }, { name: 'NVIDIA Corporation GA102 [GeForce RTX 3090]' }])
  })

  it('reads memory and load from nvidia-smi, leaving out what a GPU does not report', () => {
    expect(parseNvidiaSmi('NVIDIA GeForce RTX 3090, 24576, 1024, 37\nNVIDIA GH200 480GB, [N/A], [N/A], 0\n\n')).toEqual([
      { gpu: { name: 'NVIDIA GeForce RTX 3090', memoryBytes: 24576 * MIB }, load: { name: 'NVIDIA GeForce RTX 3090', percent: 37, usedMemoryBytes: 1024 * MIB } },
      { gpu: { name: 'NVIDIA GH200 480GB' }, load: { name: 'NVIDIA GH200 480GB', percent: 0 } },
    ])
    expect(parseNvidiaSmi(null)).toEqual([])
  })

  it('lists an NVIDIA GPU once, under the name its load uses', () => {
    const listed = [{ name: 'Intel Corporation UHD Graphics 630' }, { name: 'NVIDIA Corporation GA102 [GeForce RTX 3090]' }]
    const smi = [{ name: 'NVIDIA GeForce RTX 3090', memoryBytes: 24576 * MIB }]
    expect(mergeNvidia(listed, smi)).toEqual([smi[0], listed[0]])
    expect(mergeNvidia(listed, [])).toEqual(listed)
  })

  it('reads GPU load from ioreg', () => {
    const output = [
      '+-o AGXAcceleratorG16X  <class AGXAcceleratorG16X, id 0x100000a1b, registered, matched, active, busy 0 (0 ms), retain 190>',
      '    {',
      '      "model" = "Apple M4"',
      '      "gpu-core-count" = 10',
      '      "PerformanceStatistics" = {"In use system memory (driver)"=0,"Alloc system memory"=9000,"Tiler Utilization %"=3,"Renderer Utilization %"=11,"Device Utilization %"=12,"In use system memory"=1288490188}',
      '    }',
      '',
      '+-o Unnamed  <class IOAccelerator>',
      '    {',
      '      "PerformanceStatistics" = {"Device Utilization %"=50}',
      '    }',
    ].join('\n')
    expect(parseIoAccelerators(output)).toEqual([{ name: 'Apple M4', percent: 12 }])
    expect(parseIoAccelerators('')).toEqual([])
  })
})

describe('sampleGpuLoad', () => {
  it.runIf(process.platform === 'darwin')('shares one read between callers', async () => {
    const { sampleGpuLoad } = await import('./gpu')
    const run = vi.fn(async () => '+-o A\n "model" = "Apple M4"\n "Device Utilization %"=5\n')
    await expect(Promise.all([sampleGpuLoad(run), sampleGpuLoad(run)])).resolves.toEqual([[{ name: 'Apple M4', percent: 5 }], [{ name: 'Apple M4', percent: 5 }]])
    expect(run).toHaveBeenCalledTimes(1)
  })
})

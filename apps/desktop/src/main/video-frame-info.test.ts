import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { computeFrameFromTiming, getVideoFrameInfo } from './video-frame-info'

function makeBox(type: string, payload: Buffer): Buffer {
  const header = Buffer.alloc(8)
  header.writeUInt32BE(8 + payload.length, 0)
  header.write(type, 4, 'ascii')
  return Buffer.concat([header, payload])
}

function makeSyntheticMp4(timescale: number, entries: Array<{ count: number; delta: number }>): Buffer {
  const ftyp = makeBox('ftyp', Buffer.from('isom\0\0\x02\0isom'))
  const mdat = makeBox('mdat', Buffer.alloc(64))

  const hdlrPayload = Buffer.alloc(24)
  hdlrPayload.write('vide', 8, 'ascii')
  const hdlr = makeBox('hdlr', hdlrPayload)

  const mdhdPayload = Buffer.alloc(24)
  mdhdPayload.writeUInt32BE(timescale, 12)
  const mdhd = makeBox('mdhd', mdhdPayload)

  const sttsPayload = Buffer.alloc(8 + entries.length * 8)
  sttsPayload.writeUInt32BE(entries.length, 4)
  entries.forEach((entry, i) => {
    sttsPayload.writeUInt32BE(entry.count, 8 + i * 8)
    sttsPayload.writeUInt32BE(entry.delta, 12 + i * 8)
  })
  const stts = makeBox('stts', sttsPayload)
  const stbl = makeBox('stbl', stts)
  const minf = makeBox('minf', stbl)
  const mdia = makeBox('mdia', Buffer.concat([mdhd, hdlr, minf]))
  const trak = makeBox('trak', mdia)
  const moov = makeBox('moov', trak)

  return Buffer.concat([ftyp, mdat, moov])
}

describe('video-frame-info', () => {
  const dirs: string[] = []

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('computes exact frame numbers for CFR and VFR stts tables', () => {
    expect(computeFrameFromTiming({ timescale: 30000, entries: [{ count: 300, delta: 1000 }] }, 0)).toEqual({
      frameNumber: 1,
      totalFrames: 300,
      fps: 30,
    })
    expect(computeFrameFromTiming({ timescale: 30000, entries: [{ count: 300, delta: 1000 }] }, 5)).toEqual({
      frameNumber: 151,
      totalFrames: 300,
      fps: 30,
    })
    expect(computeFrameFromTiming({ timescale: 30000, entries: [{ count: 300, delta: 1000 }] }, 12)).toEqual({
      frameNumber: 300,
      totalFrames: 300,
      fps: 30,
    })
    expect(
      computeFrameFromTiming(
        { timescale: 1000, entries: [{ count: 10, delta: 100 }, { count: 20, delta: 50 }] },
        1.25,
      ),
    ).toEqual({
      frameNumber: 16,
      totalFrames: 30,
      fps: 15,
    })
  })

  it('reads moov/stts metadata from an mp4 file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'video-frame-info-'))
    dirs.push(dir)
    const mp4Path = join(dir, 'clip.mp4')
    writeFileSync(mp4Path, makeSyntheticMp4(30000, [{ count: 1950, delta: 1000 }]))

    const info = await getVideoFrameInfo(mp4Path, 12.34)
    expect(info).toEqual({
      frameNumber: 371,
      totalFrames: 1950,
      fps: 30,
    })
  })

  it('returns null for missing or non-absolute paths', async () => {
    expect(await getVideoFrameInfo('relative/clip.mp4', 1)).toBeNull()
    expect(await getVideoFrameInfo('/nonexistent/clip.mp4', 1)).toBeNull()
  })
})

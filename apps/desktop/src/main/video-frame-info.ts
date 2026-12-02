import { execFile } from 'node:child_process'
import { access, open } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const MAX_MOOV_BYTES = 64 * 1024 * 1024
const CONTAINER_BOXES = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl'])

export interface VideoFrameInfo {
  frameNumber: number
  totalFrames: number | null
  fps: number | null
}

interface SttsEntry {
  count: number
  delta: number
}

interface VideoTrackTiming {
  timescale: number
  entries: SttsEntry[]
}

function readBoxHeader(buf: Buffer, offset: number, end: number): { type: string; size: number; headerSize: number } | null {
  if (offset + 8 > end) return null
  const rawSize = buf.readUInt32BE(offset)
  const type = buf.toString('ascii', offset + 4, offset + 8)
  if (rawSize === 1) {
    if (offset + 16 > end) return null
    const ext = Number(buf.readBigUInt64BE(offset + 8))
    if (!Number.isFinite(ext) || ext < 16) return null
    return { type, size: ext, headerSize: 16 }
  }
  if (rawSize === 0) {
    return { type, size: end - offset, headerSize: 8 }
  }
  if (rawSize < 8) return null
  return { type, size: rawSize, headerSize: 8 }
}

function parseStts(payload: Buffer): SttsEntry[] {
  if (payload.length < 8) return []
  const entryCount = payload.readUInt32BE(4)
  const maxEntries = Math.floor((payload.length - 8) / 8)
  const count = Math.min(entryCount, maxEntries)
  const entries: SttsEntry[] = []
  for (let i = 0; i < count; i++) {
    const pos = 8 + i * 8
    const sampleCount = payload.readUInt32BE(pos)
    const sampleDelta = payload.readUInt32BE(pos + 4)
    if (sampleCount > 0 && sampleDelta > 0) {
      entries.push({ count: sampleCount, delta: sampleDelta })
    }
  }
  return entries
}

function parseMdhdTimescale(payload: Buffer): number {
  if (payload.length < 20) return 0
  const version = payload[0]
  if (version === 0) return payload.readUInt32BE(12)
  if (version === 1 && payload.length >= 28) return payload.readUInt32BE(20)
  return 0
}

function findVideoTrackInMoov(moovPayload: Buffer): VideoTrackTiming | null {
  let offset = 0
  while (offset < moovPayload.length) {
    const box = readBoxHeader(moovPayload, offset, moovPayload.length)
    if (!box) break
    const boxEnd = Math.min(offset + box.size, moovPayload.length)
    if (box.type === 'trak') {
      let handlerType = ''
      let timescale = 0
      let entries: SttsEntry[] = []

      const walk = (start: number, end: number) => {
        let pos = start
        while (pos < end) {
          const child = readBoxHeader(moovPayload, pos, end)
          if (!child) break
          const childEnd = Math.min(pos + child.size, end)
          const payload = moovPayload.subarray(pos + child.headerSize, childEnd)
          if (child.type === 'hdlr' && payload.length >= 12) {
            handlerType = payload.toString('ascii', 8, 12)
          } else if (child.type === 'mdhd') {
            timescale = parseMdhdTimescale(payload)
          } else if (child.type === 'stts') {
            entries = parseStts(payload)
          } else if (CONTAINER_BOXES.has(child.type)) {
            walk(pos + child.headerSize, childEnd)
          }
          pos = childEnd
        }
      }

      walk(offset + box.headerSize, boxEnd)
      if (handlerType === 'vide' && timescale > 0 && entries.length > 0) {
        return { timescale, entries }
      }
    }
    offset = boxEnd
  }
  return null
}

export function computeFrameFromTiming(timing: VideoTrackTiming, currentTime: number): VideoFrameInfo {
  const { timescale, entries } = timing
  let totalFrames = 0
  let totalTicks = 0
  for (const entry of entries) {
    totalFrames += entry.count
    totalTicks += entry.count * entry.delta
  }

  const totalDuration = totalTicks / timescale
  const fps = totalDuration > 0 ? totalFrames / totalDuration : null
  const targetTicks = Math.max(0, currentTime) * timescale

  let elapsedTicks = 0
  let elapsedFrames = 0
  let frameNumber = totalFrames

  for (const entry of entries) {
    const runTicks = entry.count * entry.delta
    if (targetTicks < elapsedTicks + runTicks) {
      const offsetInRun = Math.min(entry.count - 1, Math.floor((targetTicks - elapsedTicks) / entry.delta))
      frameNumber = elapsedFrames + offsetInRun + 1
      break
    }
    elapsedTicks += runTicks
    elapsedFrames += entry.count
  }

  return {
    frameNumber: Math.max(1, frameNumber),
    totalFrames,
    fps,
  }
}

async function readMp4VideoTiming(filePath: string): Promise<VideoTrackTiming | null> {
  const fh = await open(filePath, 'r')
  try {
    const { size: fileSize } = await fh.stat()
    const headerBuf = Buffer.alloc(16)
    let offset = 0

    while (offset + 8 <= fileSize) {
      const { bytesRead } = await fh.read(headerBuf, 0, Math.min(16, fileSize - offset), offset)
      if (bytesRead < 8) break
      const box = readBoxHeader(headerBuf, 0, bytesRead)
      if (!box) break
      const boxSize = box.size
      if (box.type === 'moov') {
        const payloadSize = boxSize - box.headerSize
        if (payloadSize <= 0 || payloadSize > MAX_MOOV_BYTES) return null
        const moovBuf = Buffer.alloc(payloadSize)
        const res = await fh.read(moovBuf, 0, payloadSize, offset + box.headerSize)
        return findVideoTrackInMoov(moovBuf.subarray(0, res.bytesRead))
      }
      offset += boxSize
    }
    return null
  } finally {
    await fh.close()
  }
}

function parseRateFraction(rate: unknown): number | null {
  if (typeof rate !== 'string') return null
  const [numStr, denStr] = rate.split('/')
  const num = Number(numStr)
  const den = denStr ? Number(denStr) : 1
  if (!Number.isFinite(num) || !Number.isFinite(den) || num <= 0 || den <= 0) return null
  return num / den
}

async function probeVideoWithFfprobe(filePath: string, currentTime: number): Promise<VideoFrameInfo | null> {
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      [
        '-v', 'error',
        '-select_streams', 'v:0',
        '-show_entries', 'stream=r_frame_rate,avg_frame_rate,nb_frames,duration',
        '-of', 'json',
        filePath,
      ],
      { timeout: 2000 },
    )
    const parsed = JSON.parse(stdout) as {
      streams?: Array<{
        r_frame_rate?: string
        avg_frame_rate?: string
        nb_frames?: string
        duration?: string
      }>
    }
    const stream = parsed.streams?.[0]
    if (!stream) return null
    const fps = parseRateFraction(stream.avg_frame_rate) ?? parseRateFraction(stream.r_frame_rate)
    if (!fps) return null
    const rawTotal = stream.nb_frames ? Number(stream.nb_frames) : NaN
    const duration = stream.duration ? Number(stream.duration) : NaN
    const totalFrames = Number.isFinite(rawTotal) && rawTotal > 0
      ? Math.round(rawTotal)
      : (Number.isFinite(duration) && duration > 0 ? Math.round(duration * fps) : null)
    const rawFrame = Math.floor(Math.max(0, currentTime) * fps) + 1
    const frameNumber = totalFrames ? Math.min(totalFrames, rawFrame) : rawFrame
    return {
      frameNumber: Math.max(1, frameNumber),
      totalFrames,
      fps,
    }
  } catch {
    return null
  }
}

export async function getVideoFrameInfo(filePath: string, currentTime: number): Promise<VideoFrameInfo | null> {
  if (typeof filePath !== 'string' || !isAbsolute(filePath)) return null
  if (!Number.isFinite(currentTime) || currentTime < 0) return null
  try {
    await access(filePath)
  } catch {
    return null
  }
  const mp4Timing = await readMp4VideoTiming(filePath).catch(() => null)
  if (mp4Timing) {
    return computeFrameFromTiming(mp4Timing, currentTime)
  }
  return probeVideoWithFfprobe(filePath, currentTime)
}

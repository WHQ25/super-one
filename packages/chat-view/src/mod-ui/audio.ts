import type { ModAudioFrame } from '@superone/shared/mod-ui'

/** One playing sound; `stop` is idempotent. */
export interface ModAudioPlayback {
  stop(): void
}

/** Where a view's clips are heard (Web Audio by default). */
export interface ModAudioOutput {
  play(bytes: Uint8Array, options: { gain: number; loop: boolean }): Promise<ModAudioPlayback>
}

/** The CLI keeps the last 8 clips it sent; a view keeps as many. */
const MAX_CLIPS = 8
/** A clip is at most 1 MiB (CLI rule); anything larger is refused before assembly. */
const MAX_CLIP_BYTES = 1024 * 1024
/** A one-shot that arrives this much past its length is not played late. */
const LATE_GRACE_MS = 500
/** Pieces not all in by then: the next `start` of the clip asks again. */
const ASSEMBLY_TIMEOUT_MS = 15_000

interface Assembly {
  askedAt: number
  bytes: number
  of: number | null
  parts: string[]
  received: number
}

interface Play {
  playId: string
  clipId: string
  gain: number
  loop: boolean
  /** When a one-shot stops being worth starting. */
  until: number
  playback: ModAudioPlayback | null
  stopped: boolean
}

export interface ModAudioPlayerOptions {
  output: ModAudioOutput
  /** Asks the CLI to stream a clip's pieces (the `Theme` site under `modAudioClipInstance`). */
  fetchClip: (clipId: string) => Promise<unknown>
  now?: () => number
  onError?: (err: unknown) => void
}

/**
 * Plays the clips a session's plugins send (`mod_audio`). A `start` whose clip
 * this view lacks asks the CLI for it once; the pieces, sent to every client,
 * are assembled in order and checked against the clip's byte count before a
 * note of it is played.
 */
export class ModAudioPlayer {
  private readonly clips = new Map<string, Uint8Array>()
  private readonly assembling = new Map<string, Assembly>()
  private readonly plays = new Map<string, Play>()
  private disposed = false

  constructor(private readonly opts: ModAudioPlayerOptions) {}

  handle(frame: ModAudioFrame): void {
    if (this.disposed) return
    switch (frame.op) {
      case 'start':
        return this.start(frame)
      case 'stop':
        return this.stopPlay(frame.playId)
      case 'piece':
        return this.piece(frame)
    }
  }

  /** Stops every sound and forgets pending ones (the session stopped drawing mods). */
  stopAll(): void {
    for (const id of [...this.plays.keys()]) this.stopPlay(id)
    this.assembling.clear()
  }

  dispose(): void {
    this.stopAll()
    this.clips.clear()
    this.disposed = true
  }

  private now(): number {
    return this.opts.now?.() ?? Date.now()
  }

  private start(frame: Extract<ModAudioFrame, { op: 'start' }>): void {
    if (frame.bytes <= 0 || frame.bytes > MAX_CLIP_BYTES || this.plays.has(frame.playId)) return
    const play: Play = {
      playId: frame.playId,
      clipId: frame.clipId,
      gain: Math.min(1, Math.max(0, frame.gain)),
      loop: frame.loop,
      until: this.now() + frame.durationMs + LATE_GRACE_MS,
      playback: null,
      stopped: false,
    }
    this.plays.set(play.playId, play)
    const clip = this.clips.get(frame.clipId)
    if (clip) {
      void this.begin(play, clip)
      return
    }
    const asked = this.assembling.get(frame.clipId)
    if (asked && this.now() - asked.askedAt < ASSEMBLY_TIMEOUT_MS) return
    const assembly: Assembly = { askedAt: this.now(), bytes: frame.bytes, of: null, parts: [], received: 0 }
    this.assembling.set(frame.clipId, assembly)
    this.opts.fetchClip(frame.clipId).catch((err: unknown) => {
      if (this.assembling.get(frame.clipId) === assembly) this.dropClip(frame.clipId)
      this.opts.onError?.(err)
    })
  }

  /** Forgets a clip that cannot be had, and the plays waiting on it. */
  private dropClip(clipId: string): void {
    this.assembling.delete(clipId)
    for (const play of [...this.plays.values()]) if (play.clipId === clipId && !play.playback) this.plays.delete(play.playId)
  }

  private piece(frame: Extract<ModAudioFrame, { op: 'piece' }>): void {
    const assembly = this.assembling.get(frame.clipId)
    // Pieces another client asked for, of a clip this view does not wait on.
    if (!assembly || frame.of <= 0 || frame.index >= frame.of) return
    if (assembly.of === null) assembly.of = frame.of
    if (assembly.of !== frame.of || assembly.parts[frame.index] !== undefined) return
    assembly.parts[frame.index] = frame.data
    assembly.received++
    if (assembly.received < assembly.of) return
    this.assembling.delete(frame.clipId)
    const bytes = decodeBase64(assembly.parts)
    if (!bytes || bytes.length !== assembly.bytes) {
      this.dropClip(frame.clipId)
      this.opts.onError?.(new Error(`mod audio clip ${frame.clipId}: ${bytes?.length ?? 'unreadable'} bytes, expected ${assembly.bytes}`))
      return
    }
    this.keep(frame.clipId, bytes)
    for (const play of [...this.plays.values()]) {
      if (play.clipId === frame.clipId && !play.playback) void this.begin(play, bytes)
    }
  }

  private keep(clipId: string, bytes: Uint8Array): void {
    this.clips.delete(clipId)
    this.clips.set(clipId, bytes)
    while (this.clips.size > MAX_CLIPS) this.clips.delete(this.clips.keys().next().value!)
  }

  private async begin(play: Play, clip: Uint8Array): Promise<void> {
    if (play.stopped || (!play.loop && this.now() > play.until)) {
      this.plays.delete(play.playId)
      return
    }
    try {
      const playback = await this.opts.output.play(clip, { gain: play.gain, loop: play.loop })
      if (play.stopped || this.disposed) {
        playback.stop()
        return
      }
      play.playback = playback
    } catch (err) {
      this.plays.delete(play.playId)
      this.opts.onError?.(err)
    }
  }

  private stopPlay(playId: string): void {
    const play = this.plays.get(playId)
    if (!play) return
    play.stopped = true
    play.playback?.stop()
    this.plays.delete(playId)
  }
}

function decodeBase64(parts: string[]): Uint8Array | null {
  try {
    const chunks = parts.map((part) => {
      const bin = atob(part)
      const out = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
      return out
    })
    const total = chunks.reduce((n, c) => n + c.length, 0)
    const bytes = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      bytes.set(chunk, offset)
      offset += chunk.length
    }
    return bytes
  } catch {
    return null
  }
}

/**
 * Plays clips through one shared Web Audio context (desktop renderer, phone
 * WebView). A one-shot frees its source when it ends; a loop runs until stopped.
 */
export function webAudioOutput(): ModAudioOutput {
  let context: AudioContext | null = null
  const ctx = (): AudioContext => {
    if (!context) {
      const Ctor = globalThis.AudioContext ?? (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      if (!Ctor) throw new Error('Web Audio is not available')
      context = new Ctor()
    }
    return context
  }
  return {
    async play(bytes, { gain, loop }) {
      const audio = ctx()
      if (audio.state === 'suspended') await audio.resume().catch(() => {})
      // decodeAudioData detaches its buffer; the cached clip keeps its own copy.
      const buffer = await audio.decodeAudioData(bytes.slice().buffer)
      const source = audio.createBufferSource()
      source.buffer = buffer
      source.loop = loop
      const level = audio.createGain()
      level.gain.value = gain
      source.connect(level).connect(audio.destination)
      let stopped = false
      const stop = () => {
        if (stopped) return
        stopped = true
        try { source.stop() } catch { /* already ended */ }
        source.disconnect()
        level.disconnect()
      }
      source.onended = stop
      source.start()
      return { stop }
    },
  }
}

import type {
  SuperOneComposerOpenOptions,
  SuperOneComposerOutcome,
  SuperOneComposerSpec,
} from '../composer-api'
import type { SuperOneComposerApi } from '../miniapp-author-api'
import type { MiniAppGuestTransport } from './transport'

export const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|svg|avif|heic|ico|tiff?)$/i

const DRAG_FILE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="rgb(220,220,220)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/></svg>'

let cachedDragFileIcon: HTMLImageElement | null = null

function getDragFileIcon(): HTMLImageElement | null {
  if (cachedDragFileIcon) return cachedDragFileIcon
  if (typeof document === 'undefined' || typeof Image === 'undefined') return null
  try {
    const img = new Image()
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(DRAG_FILE_SVG)
    cachedDragFileIcon = img
    return img
  } catch {
    return null
  }
}

export function dragBasename(path: string): string {
  const normalized = String(path).replace(/[/\\]+$/, '')
  const idx = Math.max(normalized.lastIndexOf('/'), normalized.lastIndexOf('\\'))
  return idx >= 0 ? normalized.slice(idx + 1) : normalized
}

export function buildFilenamePillPng(name: string): { buffer: ArrayBuffer; scaleFactor: number } | null {
  if (typeof document === 'undefined') return null
  const iconEl = getDragFileIcon()
  const icon = iconEl && iconEl.complete && iconEl.naturalWidth > 0 ? iconEl : null
  const ICON = 18
  const PADX = 12
  const PADY = 8
  const GAP = 6
  const FONT = '13px -apple-system, system-ui, sans-serif'
  const MAXW = 220
  const dpr = Math.max(1, (typeof window !== 'undefined' && window.devicePixelRatio) || 1)
  const measureCtx = document.createElement('canvas').getContext('2d')
  if (!measureCtx) return null
  measureCtx.font = FONT
  let label = String(name)
  let textWidth = measureCtx.measureText(label).width
  if (textWidth > MAXW) {
    while (measureCtx.measureText(label + '…').width > MAXW && label.length > 1) {
      label = label.slice(0, -1)
    }
    label += '…'
    textWidth = measureCtx.measureText(label).width
  }
  const iconW = icon ? ICON + GAP : 0
  const width = PADX * 2 + iconW + Math.ceil(textWidth)
  const height = PADY * 2 + ICON
  const canvas = document.createElement('canvas')
  canvas.width = Math.ceil(width * dpr)
  canvas.height = Math.ceil(height * dpr)
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.scale(dpr, dpr)
  ctx.fillStyle = 'rgba(40,40,40,0.92)'
  const r = 6
  ctx.beginPath()
  ctx.moveTo(r, 0)
  ctx.arcTo(width, 0, width, height, r)
  ctx.arcTo(width, height, 0, height, r)
  ctx.arcTo(0, height, 0, 0, r)
  ctx.arcTo(0, 0, width, 0, r)
  ctx.closePath()
  ctx.fill()
  if (icon) ctx.drawImage(icon, PADX, (height - ICON) / 2, ICON, ICON)
  ctx.fillStyle = 'rgb(245,245,245)'
  ctx.font = FONT
  ctx.textBaseline = 'middle'
  ctx.fillText(label, PADX + iconW, height / 2)
  try {
    const base64 = canvas.toDataURL('image/png').split(',')[1]
    if (!base64) return null
    const bin = atob(base64)
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    return { buffer: bytes.buffer, scaleFactor: dpr }
  } catch {
    return null
  }
}

export interface EmitterList<T> {
  subscribe(callback: (value: T) => void): () => void
  emit(value: T): void
  clear(): void
}

export function createEmitterList<T>(): EmitterList<T> {
  const listeners: Array<(value: T) => void> = []
  return {
    subscribe(callback: (value: T) => void): () => void {
      listeners.push(callback)
      return () => {
        const idx = listeners.indexOf(callback)
        if (idx >= 0) listeners.splice(idx, 1)
      }
    },
    emit(value: T): void {
      for (const cb of [...listeners]) cb(value)
    },
    clear(): void {
      listeners.length = 0
    },
  }
}

export function createGuestComposerApi(
  transport: Pick<MiniAppGuestTransport, 'send' | 'on'>,
): SuperOneComposerApi {
  const calls = new Map<string, { resolve(value: SuperOneComposerOutcome): void; reject(err: Error): void }>()
  const prefix = typeof globalThis.crypto?.randomUUID === 'function'
    ? globalThis.crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  let sequence = 0
  let disposed = false

  transport.on('composer-result', (data) => {
    const id = typeof data.id === 'string' ? data.id : ''
    const call = calls.get(id)
    if (!call) return
    calls.delete(id)
    if (data.error) {
      call.reject(new Error(String(data.error)))
      return
    }
    const outcome = data.outcome as SuperOneComposerOutcome | undefined
    if (outcome && (outcome.status === 'submitted' || outcome.status === 'cancelled')) {
      call.resolve(outcome)
      return
    }
    call.reject(new Error('Invalid composer result'))
  })

  if (typeof globalThis.addEventListener === 'function') {
    globalThis.addEventListener('pagehide', () => {
      disposed = true
      if (calls.size > 0) {
        try {
          transport.send('composer-dispose', { ids: Array.from(calls.keys()) })
        } catch { /* owner frame is already gone */ }
      }
      for (const call of calls.values()) {
        call.resolve({ status: 'cancelled', reason: 'owner_disposed' })
      }
      calls.clear()
    }, { once: true })
  }

  return {
    open(spec: SuperOneComposerSpec, options: SuperOneComposerOpenOptions = {}): Promise<SuperOneComposerOutcome> {
      if (disposed) return Promise.resolve({ status: 'cancelled', reason: 'owner_disposed' })
      if (
        !options
        || typeof options !== 'object'
        || Array.isArray(options)
        || Object.keys(options).some((key) => key !== 'output')
      ) {
        return Promise.reject(new Error('Invalid composer options'))
      }
      const output = options.output === undefined ? 'caller' : options.output
      if (output !== 'caller' && output !== 'agent') {
        return Promise.reject(new Error('Invalid composer output'))
      }
      if (calls.size >= 32) {
        return Promise.reject(new Error('Too many pending input requests'))
      }
      const id = `${prefix}:${String(++sequence)}`
      return new Promise<SuperOneComposerOutcome>((resolve, reject) => {
        calls.set(id, { resolve, reject })
        try {
          transport.send('composer-open', { id, spec, output })
        } catch (error) {
          calls.delete(id)
          reject(error instanceof Error ? error : new Error(String(error)))
        }
      })
    },
  }
}

export function startSuperoneResize(transport: Pick<MiniAppGuestTransport, 'send'>): void {
  const start = (): void => {
    if (typeof document === 'undefined' || !document.body || typeof ResizeObserver === 'undefined') return
    let lastHeight = 0
    let pending = false
    new ResizeObserver(() => {
      if (pending) return
      pending = true
      requestAnimationFrame(() => {
        pending = false
        const height = document.body.offsetHeight
        if (height > 0 && height !== lastHeight) {
          lastHeight = height
          transport.send('miniapp-resize', { height })
        }
      })
    }).observe(document.body)
  }
  if (typeof document === 'undefined') return
  if (document.body) start()
  else document.addEventListener('DOMContentLoaded', start)
}

export function startSuperoneReady(transport: Pick<MiniAppGuestTransport, 'send'>): void {
  const fire = (): void => {
    transport.send('miniapp-ready', {})
  }
  if (typeof document === 'undefined' || document.readyState === 'complete' || document.readyState === 'interactive') {
    fire()
  } else {
    document.addEventListener('DOMContentLoaded', fire)
  }
}

export function installSuperoneMediaProbe(transport: Pick<MiniAppGuestTransport, 'send'>): void {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) return
  const mediaDevices = navigator.mediaDevices

  const notify = (type: string, data: Record<string, unknown>): void => {
    const bridge = typeof window !== 'undefined'
      ? (window as unknown as { __superoneIpcToHost?: (t: string, d: Record<string, unknown>) => void }).__superoneIpcToHost
      : undefined
    if (typeof bridge === 'function') {
      try {
        bridge(type, data)
        return
      } catch { /* page bridge is already gone */ }
    }
    transport.send(type, data)
  }

  const instrument = (stream: MediaStream, kindOf: (track: MediaStreamTrack) => string): void => {
    const tracks = stream.getTracks()
    notify('miniapp-media-started', { kinds: tracks.map(kindOf) })
    for (const track of tracks) {
      const kind = kindOf(track)
      let fired = false
      const onEnded = (): void => {
        if (fired) return
        fired = true
        notify('miniapp-media-track-ended', { kind })
        track.removeEventListener('ended', onEnded)
      }
      track.addEventListener('ended', onEnded)
      const realStop = track.stop.bind(track)
      track.stop = () => {
        realStop()
        onEnded()
      }
    }
  }

  const realGetUserMedia = mediaDevices.getUserMedia.bind(mediaDevices)
  mediaDevices.getUserMedia = (constraints: MediaStreamConstraints) =>
    realGetUserMedia(constraints).then((stream) => {
      instrument(stream, (track) => (
        track.kind === 'audio' ? 'microphone' : track.kind === 'video' ? 'camera' : track.kind
      ))
      return stream
    })
}

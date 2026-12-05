import { open, readFile, stat } from 'fs/promises'
import { watch as fsWatch, type FSWatcher } from 'fs'
import type { BrowserWindow } from 'electron'
import log from './logger'
import { AgentIpcChannels, type BashOutputEvent } from '@superone/shared/agent-types'

const DEFAULT_TAIL_LINES = 50
const STABLE_TIMEOUT_MS = 5000
const POLL_INTERVAL_MS = 500
const EMIT_THROTTLE_MS = 200
const MAX_TAIL_BYTES = 64 * 1024
const MAX_READ_TAIL_BYTES = 256 * 1024

interface WatchEntry {
  filePath: string
  tailLines: number
  watcher: FSWatcher | null
  lastSize: number
  lastContent: string | null
  lastEmitAt: number
  reading: boolean
  dirty: boolean
  finished: boolean
  throttleTimer: ReturnType<typeof setTimeout> | null
  stableTimer: ReturnType<typeof setTimeout> | null
  pollTimer: ReturnType<typeof setInterval> | null
}

const watchers = new Map<string, WatchEntry>()
const filePaths = new Map<string, string>()
let win: BrowserWindow | null = null

export function setBashOutputWindow(mainWindow: BrowserWindow): void {
  win = mainWindow
}

export function tailLines(text: string, maxLines: number): string {
  if (maxLines <= 0 || text.length === 0) return text
  let pos = text.length
  for (let remaining = maxLines; remaining > 0; remaining--) {
    if (pos <= 0) return text
    const idx = text.lastIndexOf('\n', pos - 1)
    if (idx === -1) return text
    pos = idx
  }
  return text.slice(pos + 1)
}

async function readFileTailText(filePath: string, size: number, maxBytes: number): Promise<string> {
  if (size <= 0) return ''
  if (size <= maxBytes) return readFile(filePath, 'utf-8')
  const start = size - maxBytes
  const handle = await open(filePath, 'r')
  try {
    const buffer = Buffer.allocUnsafe(maxBytes)
    const { bytesRead } = await handle.read(buffer, 0, maxBytes, start)
    const raw = buffer.subarray(0, bytesRead).toString('utf-8')
    const firstNewline = raw.indexOf('\n')
    return firstNewline >= 0 ? raw.slice(firstNewline + 1) : raw
  } finally {
    await handle.close()
  }
}

function tailWindowBytes(lines: number): number {
  return Math.min(MAX_READ_TAIL_BYTES, Math.max(MAX_TAIL_BYTES, lines * 2048))
}

export function watchBashOutput(toolUseId: string, filePath: string, tailLinesCount: number = DEFAULT_TAIL_LINES): void {
  unwatchBashOutput(toolUseId)

  const entry: WatchEntry = {
    filePath,
    tailLines: tailLinesCount,
    watcher: null,
    lastSize: -1,
    lastContent: null,
    lastEmitAt: 0,
    reading: false,
    dirty: false,
    finished: false,
    throttleTimer: null,
    stableTimer: null,
    pollTimer: null,
  }

  const stopPolling = (): void => {
    if (!entry.pollTimer) return
    clearInterval(entry.pollTimer)
    entry.pollTimer = null
  }

  const startPolling = (): void => {
    if (entry.pollTimer || !watchers.has(toolUseId)) return
    entry.pollTimer = setInterval(() => { scheduleRead(true) }, POLL_INTERVAL_MS)
  }

  const scheduleRead = (immediate = false): void => {
    if (!watchers.has(toolUseId)) return
    if (entry.reading) {
      entry.dirty = true
      return
    }
    if (immediate) {
      if (entry.throttleTimer) {
        clearTimeout(entry.throttleTimer)
        entry.throttleTimer = null
      }
      void readAndEmit()
      return
    }
    const wait = EMIT_THROTTLE_MS - (Date.now() - entry.lastEmitAt)
    if (wait <= 0) {
      if (entry.throttleTimer) {
        clearTimeout(entry.throttleTimer)
        entry.throttleTimer = null
      }
      void readAndEmit()
      return
    }
    if (!entry.throttleTimer) {
      entry.throttleTimer = setTimeout(() => {
        entry.throttleTimer = null
        void readAndEmit()
      }, wait)
    }
  }

  const ensureWatcher = (): boolean => {
    if (entry.watcher) {
      stopPolling()
      return true
    }
    try {
      const watcher = fsWatch(filePath, (eventType) => {
        if (eventType === 'rename' && watchers.has(toolUseId) && entry.watcher === watcher) {
          watcher.close()
          entry.watcher = null
          startPolling()
          scheduleRead(true)
          return
        }
        scheduleRead(false)
      })
      entry.watcher = watcher
      watcher.on('error', (err) => {
        if (!watchers.has(toolUseId) || entry.watcher !== watcher) return
        log.warn('[bash-output] file watcher failed, falling back to polling:', err)
        watcher.close()
        entry.watcher = null
        startPolling()
      })
      stopPolling()
      return true
    } catch {
      return false
    }
  }

  const readAndEmit = async (): Promise<void> => {
    if (!watchers.has(toolUseId) || entry.reading) return
    entry.reading = true
    entry.dirty = false
    try {
      const info = await stat(filePath)
      if (!watchers.has(toolUseId)) return
      ensureWatcher()
      if (info.size === entry.lastSize) return
      entry.lastSize = info.size
      const raw = await readFileTailText(filePath, info.size, tailWindowBytes(entry.tailLines))
      if (!watchers.has(toolUseId)) return
      const content = tailLines(raw, entry.tailLines)
      entry.lastEmitAt = Date.now()
      entry.finished = false
      if (content !== entry.lastContent) {
        entry.lastContent = content
        send(toolUseId, content, false)
      }
      if (entry.stableTimer) clearTimeout(entry.stableTimer)
      entry.stableTimer = setTimeout(() => {
        if (!watchers.has(toolUseId)) return
        if (entry.finished) return
        entry.finished = true
        send(toolUseId, entry.lastContent ?? content, true)
      }, STABLE_TIMEOUT_MS)
    } catch {
      startPolling()
    } finally {
      entry.reading = false
      if (entry.dirty && watchers.has(toolUseId)) {
        entry.dirty = false
        scheduleRead(false)
      }
    }
  }

  watchers.set(toolUseId, entry)
  filePaths.set(toolUseId, filePath)
  if (!ensureWatcher()) startPolling()
  scheduleRead(true)

  log.debug(`[bash-output-watcher] watching ${filePath} for ${toolUseId}`)
}

export function unwatchBashOutput(toolUseId: string): void {
  const entry = watchers.get(toolUseId)
  if (!entry) return
  entry.watcher?.close()
  if (entry.pollTimer) clearInterval(entry.pollTimer)
  if (entry.throttleTimer) clearTimeout(entry.throttleTimer)
  if (entry.stableTimer) clearTimeout(entry.stableTimer)
  watchers.delete(toolUseId)
  filePaths.delete(toolUseId)
}

export function unwatchAll(): void {
  for (const id of [...watchers.keys()]) unwatchBashOutput(id)
  filePaths.clear()
}

export function getWatchedFilePath(toolUseId: string): string | undefined {
  return filePaths.get(toolUseId)
}

export async function readBashOutputTail(filePath: string, lines: number): Promise<string> {
  try {
    const info = await stat(filePath)
    const raw = await readFileTailText(filePath, info.size, tailWindowBytes(lines))
    return tailLines(raw, lines)
  } catch {
    return ''
  }
}

function send(toolUseId: string, content: string, finished: boolean, outputPath?: string): void {
  if (!win || win.isDestroyed()) return
  const event: BashOutputEvent = { toolUseId, content, finished, ...(outputPath ? { outputPath } : {}) }
  win.webContents.send(AgentIpcChannels.BASH_OUTPUT_EVENT, event)
}

export function pushBashOutput(toolUseId: string, content: string, finished: boolean, outputPath?: string): void {
  send(toolUseId, content, finished, outputPath)
}

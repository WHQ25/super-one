import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { createServer, type Server, type ServerResponse } from 'node:http'
import { dialog, type BrowserWindow } from 'electron'
import type { MiniAppsGateway } from '@superone/shared/environment/miniapp-rpc'
import log from '../logger'

const DOWNLOAD_CHUNK_BYTES = 512 * 1024

export async function downloadMiniAppAllowedFile(input: {
  gateway: MiniAppsGateway
  projectId: string | null
  appId: string
  path: string
  suggestedName?: string
  parentWindow?: BrowserWindow | null
}): Promise<{ savedPath: string | null; cancelled: boolean }> {
  const first = await input.gateway.readAllowedFile({
    projectId: input.projectId,
    appId: input.appId,
    path: input.path,
    offset: 0,
    length: DOWNLOAD_CHUNK_BYTES,
  })
  const defaultPath = input.suggestedName || first.fileName || 'download'
  const result = input.parentWindow
    ? await dialog.showSaveDialog(input.parentWindow, { defaultPath })
    : await dialog.showSaveDialog({ defaultPath })
  if (result.canceled || !result.filePath) {
    return { savedPath: null, cancelled: true }
  }
  const writer = createWriteStream(result.filePath)
  try {
    let chunk = first
    let offset = first.offset
    for (;;) {
      const buf = Buffer.from(chunk.chunkBase64, 'base64')
      if (buf.byteLength > 0) {
        await new Promise<void>((resolve, reject) => {
          writer.write(buf, (err) => (err ? reject(err) : resolve()))
        })
      }
      offset += buf.byteLength
      if (chunk.eof || buf.byteLength === 0) break
      chunk = await input.gateway.readAllowedFile({
        projectId: input.projectId,
        appId: input.appId,
        path: input.path,
        offset,
        length: DOWNLOAD_CHUNK_BYTES,
      })
    }
    await new Promise<void>((resolve, reject) => {
      writer.end((err?: Error | null) => (err ? reject(err) : resolve()))
    })
    return { savedPath: result.filePath, cancelled: false }
  } catch (err) {
    writer.destroy()
    throw err
  }
}

export interface MiniAppDragDownloadEntry {
  gateway: MiniAppsGateway
  projectId: string | null
  appId: string
  path: string
}

let dragBasePromise: Promise<string> | null = null
const dragEntries = new Map<string, MiniAppDragDownloadEntry>()

async function serveDragDownload(entry: MiniAppDragDownloadEntry, res: ServerResponse): Promise<void> {
  const first = await entry.gateway.readAllowedFile({
    projectId: entry.projectId,
    appId: entry.appId,
    path: entry.path,
    offset: 0,
    length: DOWNLOAD_CHUNK_BYTES,
  })
  res.writeHead(200, {
    'Content-Type': first.contentType || 'application/octet-stream',
    'Content-Length': String(first.size),
    'Content-Disposition': `attachment; filename="${first.fileName.replace(/["\\\r\n]/g, '_')}"`,
  })
  let chunk = first
  let offset = first.offset
  for (;;) {
    const buf = Buffer.from(chunk.chunkBase64, 'base64')
    if (buf.byteLength > 0 && !res.write(buf)) {
      await new Promise<void>((resolve) => res.once('drain', resolve))
    }
    offset += buf.byteLength
    if (chunk.eof || buf.byteLength === 0 || res.destroyed) break
    chunk = await entry.gateway.readAllowedFile({
      projectId: entry.projectId,
      appId: entry.appId,
      path: entry.path,
      offset,
      length: DOWNLOAD_CHUNK_BYTES,
    })
  }
  res.end()
}

export function miniAppRemoteDragDownloadBase(): Promise<string> {
  dragBasePromise ??= new Promise<string>((resolve, reject) => {
    const secret = randomBytes(32).toString('base64url')
    const expected = Buffer.from(`/${secret}`)
    const server: Server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      const pathBuf = Buffer.from(url.pathname)
      const token = url.searchParams.get('token')
      const entry = token ? dragEntries.get(token) : undefined
      if (
        req.method !== 'GET'
        || pathBuf.length !== expected.length
        || !timingSafeEqual(pathBuf, expected)
        || !entry
      ) {
        res.writeHead(404).end()
        return
      }
      void serveDragDownload(entry, res).catch((err) => {
        log.warn('[miniapp-drag-download] failed:', String(err))
        if (res.headersSent) res.destroy()
        else res.writeHead(502).end()
      })
    })
    server.once('error', (err) => {
      dragBasePromise = null
      reject(err)
    })
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') {
        dragBasePromise = null
        reject(new Error('no loopback port'))
        return
      }
      resolve(`http://127.0.0.1:${address.port}/${secret}`)
    })
  })
  return dragBasePromise
}

export async function registerMiniAppDragDownloadUrl(entry: MiniAppDragDownloadEntry): Promise<{
  downloadUrl: string
  fileName: string
  contentType: string
}> {
  const base = await miniAppRemoteDragDownloadBase()
  const meta = await entry.gateway.readAllowedFile({
    projectId: entry.projectId,
    appId: entry.appId,
    path: entry.path,
    offset: 0,
    length: 1,
  })
  const token = randomBytes(24).toString('base64url')
  dragEntries.set(token, entry)
  const timer = setTimeout(() => dragEntries.delete(token), 5 * 60_000)
  timer.unref?.()
  return {
    downloadUrl: `${base}?token=${encodeURIComponent(token)}`,
    fileName: meta.fileName,
    contentType: meta.contentType || 'application/octet-stream',
  }
}

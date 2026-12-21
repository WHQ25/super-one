import { createHash } from 'node:crypto'
import { open, readFile, stat } from 'node:fs/promises'
import { realpathSync } from 'node:fs'
import { basename, isAbsolute, join, resolve, sep } from 'node:path'
import { MINIAPP_ASSET_CHUNK_MAX_BYTES, type MiniAppReadAllowedFileResult } from '@superone/shared/environment/miniapp-rpc'
import type { MiniAppAssetResponse, MiniAppManifest } from '@superone/shared/miniapp-types'
import { devServerSocketOrigin, fetchFromDevServer, portFromOrigin, readLoopbackDevServerOrigin } from './dev-server'
import type { MiniAppDevRegistry } from './dev-registry'

const MINIAPP_MIME: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8',
  wasm: 'application/wasm',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  ico: 'image/x-icon',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  mp4: 'video/mp4',
  webm: 'video/webm',
  pdf: 'application/pdf',
  txt: 'text/plain; charset=utf-8',
}

export function mimeForPath(filePath: string): string {
  const ext = filePath.split('.').pop()?.toLowerCase() ?? ''
  return MINIAPP_MIME[ext] ?? 'application/octet-stream'
}

export function generateCSP(manifest: MiniAppManifest, hmrSocket?: string): string {
  const networkEntries = manifest.permissions?.network ?? []
  const domains = networkEntries.map((entry) => (entry.domain.includes('://') ? entry.domain : `https://${entry.domain}`))
  const connectSrc = ["'self'", 'superone-app:', ...domains, ...(hmrSocket ? [hmrSocket] : [])].join(' ')
  const scriptSrc = ["'self'", "'unsafe-inline'", ...domains].join(' ')
  const styleSrc = ["'self'", "'unsafe-inline'", ...domains].join(' ')
  return [
    "default-src 'none'",
    `script-src ${scriptSrc}`,
    `style-src ${styleSrc}`,
    `img-src 'self' superone-app: data: blob: ${domains.join(' ')}`.trim(),
    `connect-src ${connectSrc}`,
    `font-src 'self' ${domains.join(' ')}`.trim(),
    `media-src 'self' superone-app: blob:`,
    `frame-src ${["'self'", ...domains].join(' ')}`,
  ].join('; ')
}

export function validatePath(basePath: string, requestedPath: string): string | null {
  if (requestedPath.includes('\0')) return null
  const normalizedBase = resolve(basePath)
  const relativePart = requestedPath.replace(/^[/\\]+/, '')
  const resolved = resolve(normalizedBase, relativePart)
  const prefix = normalizedBase.endsWith(sep) ? normalizedBase : `${normalizedBase}${sep}`
  if (!resolved.startsWith(prefix) && resolved !== normalizedBase) return null
  return resolved
}

export function validateRealPath(basePath: string, requestedPath: string): string | null {
  const lexical = validatePath(basePath, requestedPath)
  if (!lexical) return null
  try {
    const realBase = realpathSync(basePath)
    const realTarget = realpathSync(lexical)
    const prefix = realBase.endsWith(sep) ? realBase : `${realBase}${sep}`
    if (!realTarget.startsWith(prefix) && realTarget !== realBase) return null
    return realTarget
  } catch {
    return null
  }
}

export function validatePathInRoots(roots: readonly string[], targetPath: string): string | null {
  if (!targetPath || targetPath.includes('\0') || !isAbsolute(targetPath)) return null
  let realTarget: string
  try {
    realTarget = realpathSync(targetPath)
  } catch {
    return null
  }
  for (const root of roots) {
    if (!root) continue
    try {
      const realRoot = realpathSync(root)
      const prefix = realRoot.endsWith(sep) ? realRoot : `${realRoot}${sep}`
      if (realTarget === realRoot || realTarget.startsWith(prefix)) {
        return realTarget
      }
    } catch {
      continue
    }
  }
  return null
}

function etagForBytes(bytes: Buffer): string {
  return `"${createHash('sha256').update(bytes).digest('hex').slice(0, 32)}"`
}

function clampLength(requested: number | undefined, available: number): number {
  const cap = Math.min(available, MINIAPP_ASSET_CHUNK_MAX_BYTES)
  if (requested === undefined || requested <= 0) return cap
  return Math.min(requested, cap)
}

export async function readMiniAppAsset(opts: {
  appId: string
  assetDir: string
  manifest: MiniAppManifest
  requestedPath: string
  ifNoneMatch?: string
  offset?: number
  length?: number
  devRegistry: MiniAppDevRegistry
}): Promise<MiniAppAssetResponse> {
  const cleanPath = opts.requestedPath || '/index.html'
  const devOrigin = await readLoopbackDevServerOrigin(opts.devRegistry, opts.appId, opts.assetDir)
  if (devOrigin) {
    const upstream = await fetchFromDevServer(devOrigin, cleanPath)
    if (upstream) {
      const devServerPort = portFromOrigin(devOrigin)
      const buf = Buffer.from(await upstream.arrayBuffer())
      const etag = upstream.headers.get('etag') ?? etagForBytes(buf)
      if (opts.ifNoneMatch && opts.ifNoneMatch === etag) {
        return { status: 304, etag, devServerPort }
      }
      const contentType = upstream.headers.get('content-type') ?? mimeForPath(cleanPath)
      const csp = contentType.startsWith('text/html')
        ? generateCSP(opts.manifest, devServerSocketOrigin(devOrigin))
        : undefined
      const total = buf.byteLength
      const start = Math.max(0, Math.min(opts.offset ?? 0, total))
      const sliceLen = clampLength(opts.length, total - start)
      const slice = buf.subarray(start, start + sliceLen)
      const hasRange = opts.offset !== undefined || (opts.length !== undefined && sliceLen < total)
      return {
        status: 200,
        contentType,
        ...(csp ? { csp } : {}),
        etag,
        bodyBase64: slice.toString('base64'),
        totalBytes: total,
        ...(hasRange ? { range: { start, end: start + slice.byteLength - 1, total } } : {}),
        devServerPort,
      }
    }
  }

  const normalized = cleanPath.split('?')[0] === '/' ? '/index.html' : cleanPath.split('?')[0]
  const resolved = validateRealPath(opts.assetDir, normalized)
  if (!resolved) {
    throw new Error('Asset path escapes mini-app directory or does not exist')
  }
  const info = await stat(resolved)
  if (!info.isFile()) {
    throw new Error('Asset path is not a file')
  }
  const data = await readFile(resolved)
  const etag = etagForBytes(data)
  if (opts.ifNoneMatch && opts.ifNoneMatch === etag) {
    return { status: 304, etag }
  }
  const contentType = mimeForPath(resolved)
  const isHtml = resolved.endsWith('.html') || resolved.endsWith('.htm')
  const csp = isHtml ? generateCSP(opts.manifest) : undefined
  const total = data.byteLength
  const start = Math.max(0, Math.min(opts.offset ?? 0, total))
  const sliceLen = clampLength(opts.length, total - start)
  const slice = data.subarray(start, start + sliceLen)
  const hasRange = opts.offset !== undefined || (opts.length !== undefined && sliceLen < total)
  return {
    status: 200,
    contentType,
    ...(csp ? { csp } : {}),
    etag,
    bodyBase64: slice.toString('base64'),
    totalBytes: total,
    ...(hasRange ? { range: { start, end: start + slice.byteLength - 1, total } } : {}),
  }
}

export async function readAllowedMiniAppFile(opts: {
  allowedRoots: readonly string[]
  filePath: string
  offset?: number
  length?: number
}): Promise<MiniAppReadAllowedFileResult> {
  const resolved = validatePathInRoots(opts.allowedRoots, opts.filePath)
  if (!resolved) {
    throw new Error('File path is outside allowed mini-app roots')
  }
  const info = await stat(resolved)
  if (!info.isFile()) {
    throw new Error('Path is not a file')
  }
  const total = info.size
  const start = Math.max(0, Math.min(opts.offset ?? 0, total))
  const readLen = clampLength(opts.length, Math.max(0, total - start))
  const buffer = Buffer.alloc(readLen)
  if (readLen > 0) {
    const handle = await open(resolved, 'r')
    try {
      await handle.read(buffer, 0, readLen, start)
    } finally {
      await handle.close()
    }
  }
  return {
    fileName: basename(resolved),
    contentType: mimeForPath(resolved),
    size: total,
    offset: start,
    chunkBase64: buffer.toString('base64'),
    eof: start + readLen >= total,
  }
}

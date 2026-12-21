import { MEDIA_MIME, STREAMED_MEDIA_EXTS } from '../media/media-mime'
import type { Protocol } from 'electron'
import { createReadStream, statSync } from 'fs'
import { readFile } from 'fs/promises'
import { Readable } from 'stream'
import { resolveRealPath } from '@superone/runtime/fs'
import { MINIAPP_ASSET_CHUNK_MAX_BYTES, type MiniAppsGateway } from '@superone/shared/environment/miniapp-rpc'
import { isMediaPathReadable } from '../media/media-readable-roots'
import { trace } from '../agent/event-trace'
import log from '../logger'
import { urlPathnameToFilePath } from '@superone/shared/path-display'
import { isMcpAppUrl } from '../mcp-apps/protocol'
import { MiniAppAssetCache, sharedMiniAppAssetCache } from './miniapp-asset-cache'
import { resolveMiniAppOrigin, type RegisteredMiniAppOrigin } from './miniapp-origin-registry'

const LOCAL_FILE_MIME: Record<string, string> = {
  pdf: 'application/pdf',
  html: 'text/html', htm: 'text/html',
  css: 'text/css',
  js: 'text/javascript', mjs: 'text/javascript',
  json: 'application/json',
  wasm: 'application/wasm',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf',
}

export interface MiniAppProtocolDeps {
  resolveOrigin?: (originHost: string) => RegisteredMiniAppOrigin | null
  resolveGateway?: (environmentId: string) => MiniAppsGateway | null | Promise<MiniAppsGateway | null>
  cache?: MiniAppAssetCache
}

async function defaultResolveGateway(environmentId: string): Promise<MiniAppsGateway | null> {
  try {
    const { getEnvironmentHost } = await import('../environment')
    const host = getEnvironmentHost()
    return host.getGateway(environmentId)?.miniapps ?? null
  } catch {
    return null
  }
}

function parseByteRange(rangeHeader: string | null, total: number): { start: number; end: number } | null {
  if (!rangeHeader) return null
  const match = rangeHeader.match(/bytes=(\d+)-(\d*)/)
  if (!match) return null
  const start = Number.parseInt(match[1], 10)
  const end = match[2] ? Math.min(total - 1, Number.parseInt(match[2], 10)) : total - 1
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= total) {
    return null
  }
  return { start, end }
}

async function fetchFullAssetFromGateway(
  gateway: MiniAppsGateway,
  origin: RegisteredMiniAppOrigin,
  assetPath: string,
  cache: MiniAppAssetCache,
): Promise<{ contentType: string; csp?: string; etag?: string; body: Uint8Array } | null> {
  const cacheKey = MiniAppAssetCache.key(origin.environmentId, origin.projectId, origin.appId, assetPath)
  const cached = cache.get(cacheKey)
  const first = await gateway.readAsset({
    projectId: origin.projectId,
    appId: origin.appId,
    path: assetPath,
    ...(cached ? { ifNoneMatch: cached.etag } : {}),
    offset: 0,
    length: MINIAPP_ASSET_CHUNK_MAX_BYTES,
  })
  if (first.status === 304) {
    if (!cached) return null
    return {
      contentType: cached.contentType,
      csp: cached.csp,
      etag: cached.etag,
      body: cached.body,
    }
  }
  if (!first.bodyBase64) return null
  const chunks: Buffer[] = [Buffer.from(first.bodyBase64, 'base64')]
  let received = chunks[0].byteLength
  const totalBytes = first.totalBytes ?? received
  while (received < totalBytes) {
    const next = await gateway.readAsset({
      projectId: origin.projectId,
      appId: origin.appId,
      path: assetPath,
      offset: received,
      length: MINIAPP_ASSET_CHUNK_MAX_BYTES,
    })
    if (next.status === 304 || !next.bodyBase64) break
    const buf = Buffer.from(next.bodyBase64, 'base64')
    if (buf.byteLength === 0) break
    chunks.push(buf)
    received += buf.byteLength
  }
  const merged = chunks.length === 1 ? new Uint8Array(chunks[0]) : new Uint8Array(Buffer.concat(chunks))
  if (first.etag && !origin.isDev) {
    cache.set(cacheKey, {
      etag: first.etag,
      contentType: first.contentType,
      ...(first.csp ? { csp: first.csp } : {}),
      body: merged,
    })
  }
  return {
    contentType: first.contentType,
    ...(first.csp ? { csp: first.csp } : {}),
    ...(first.etag ? { etag: first.etag } : {}),
    body: merged,
  }
}

export async function handleSuperoneAppRequest(
  request: Request,
  deps: MiniAppProtocolDeps = {},
): Promise<Response> {
  try {
    const url = new URL(request.url)
    const fullHost = url.hostname
    const originHeader = request.headers.get('origin') || ''
    if (isMcpAppUrl(originHeader) || isMcpAppUrl(request.headers.get('referer') ?? '')) {
      return new Response('MCP App access forbidden', { status: 403 })
    }
    if (originHeader.startsWith('superone-app://') && originHeader !== `superone-app://${fullHost}`) {
      return new Response('Cross-app access forbidden', { status: 403 })
    }

    const resolveOrigin = deps.resolveOrigin ?? resolveMiniAppOrigin
    const registered = resolveOrigin(fullHost)
    if (!registered) {
      log.warn('[superone-app] unregistered origin rejected: %s', fullHost)
      return new Response('Forbidden', { status: 403 })
    }

    const resolveGateway = deps.resolveGateway ?? defaultResolveGateway
    const gateway = await resolveGateway(registered.environmentId)
    if (!gateway) {
      return new Response('Environment unavailable', { status: 503 })
    }

    const rawPath = decodeURIComponent(url.pathname || '/index.html')
    const assetPath = rawPath === '/' ? '/index.html' : rawPath
    const cache = deps.cache ?? sharedMiniAppAssetCache
    const rangeHeader = request.headers.get('Range')

    const asset = await fetchFullAssetFromGateway(gateway, registered, assetPath, cache)
    if (!asset) return new Response('Not found', { status: 404 })

    const headers = new Headers({
      'Content-Type': asset.contentType,
      'Cache-Control': registered.isDev ? 'no-store' : 'private, max-age=0',
      'Accept-Ranges': 'bytes',
    })
    if (asset.etag) headers.set('ETag', asset.etag)
    if (asset.csp) headers.set('Content-Security-Policy', asset.csp)

    if (asset.contentType.startsWith('text/html') && url.searchParams.get('_standalone')) {
      trace('miniapp.standalone', 'protocol-serve-html', {
        appId: registered.appId,
        environmentId: registered.environmentId,
        filePath: assetPath,
        callId: url.searchParams.get('_toolCallId') || '',
        toolName: url.searchParams.get('_toolName') || '',
        htmlBytes: asset.body.byteLength,
      })
    }

    const range = parseByteRange(rangeHeader, asset.body.byteLength)
    if (range) {
      const slice = asset.body.subarray(range.start, range.end + 1)
      headers.set('Content-Range', `bytes ${range.start}-${range.end}/${asset.body.byteLength}`)
      headers.set('Content-Length', String(slice.byteLength))
      return new Response(Buffer.from(slice), { status: 206, headers })
    }

    headers.set('Content-Length', String(asset.body.byteLength))
    return new Response(Buffer.from(asset.body), { status: 200, headers })
  } catch (err) {
    const code = (err as { code?: string } | null)?.code
    if (code === 'permission_denied' || code === 'forbidden') {
      return new Response('Forbidden', { status: 403 })
    }
    if (code === 'not_found') {
      return new Response('Not found', { status: 404 })
    }
    log.error('[superone-app] failed:', err)
    return new Response('Not found', { status: 404 })
  }
}

export function registerMiniAppProtocolHandlers(proto: Protocol, deps: MiniAppProtocolDeps = {}): void {
  proto.handle('local-file', async (request) => {
    try {
      const origin = request.headers.get('origin') || ''
      if (origin.startsWith('superone-app://') || isMcpAppUrl(origin) || isMcpAppUrl(request.headers.get('referer') ?? '')) {
        return new Response('Forbidden', { status: 403 })
      }
      const filePath = urlPathnameToFilePath(new URL(request.url).pathname)
      const resolved = resolveRealPath(filePath)
      if (!isMediaPathReadable(resolved)) {
        log.warn('[local-file] blocked path outside project folders:', resolved)
        return new Response('Forbidden', { status: 403 })
      }
      const ext = resolved.split('.').pop()?.toLowerCase() ?? ''
      const contentType = MEDIA_MIME[`.${ext}`] ?? LOCAL_FILE_MIME[ext] ?? 'application/octet-stream'
      const range = request.headers.get('Range')

      if (STREAMED_MEDIA_EXTS.has(ext)) {
        let fileSize: number
        try { fileSize = statSync(resolved).size } catch {
          return new Response('Not found', { status: 404 })
        }
        if (range) {
          const match = range.match(/bytes=(\d+)-(\d*)/)
          const start = match ? parseInt(match[1], 10) : 0
          const end = match?.[2] ? parseInt(match[2], 10) : fileSize - 1
          const stream = createReadStream(resolved, { start, end })
          return new Response(Readable.toWeb(stream) as ReadableStream, {
            status: 206,
            headers: {
              'Content-Type': contentType,
              'Content-Range': `bytes ${start}-${end}/${fileSize}`,
              'Content-Length': String(end - start + 1),
              'Accept-Ranges': 'bytes',
              'Access-Control-Allow-Origin': '*',
            },
          })
        }
        return new Response(Readable.toWeb(createReadStream(resolved)) as ReadableStream, {
          headers: {
            'Content-Type': contentType,
            'Content-Length': String(fileSize),
            'Accept-Ranges': 'bytes',
            'Access-Control-Allow-Origin': '*',
          },
        })
      }

      const data = await readFile(resolved)
      const total = data.byteLength

      if (range) {
        const match = range.match(/bytes=(\d+)-(\d*)/)
        const start = match ? parseInt(match[1]) : 0
        const end = match?.[2] ? parseInt(match[2]) : total - 1
        return new Response(data.subarray(start, end + 1), {
          status: 206,
          headers: {
            'Content-Type': contentType,
            'Content-Range': `bytes ${start}-${end}/${total}`,
            'Content-Length': String(end - start + 1),
            'Accept-Ranges': 'bytes',
            'Access-Control-Allow-Origin': '*',
          },
        })
      }

      return new Response(data, {
        headers: {
          'Content-Type': contentType,
          'Content-Length': String(total),
          'Accept-Ranges': 'bytes',
          'Access-Control-Allow-Origin': '*',
        },
      })
    } catch (err) {
      log.error('[local-file] failed:', err)
      return new Response('Not found', { status: 404 })
    }
  })

  proto.handle('superone-app', (request) => handleSuperoneAppRequest(request, deps))
}

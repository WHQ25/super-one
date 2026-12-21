import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Protocol } from 'electron'
import type { MiniAppsGateway } from '@superone/shared/environment/miniapp-rpc'
import { MiniAppAssetCache } from './miniapp-asset-cache'
import { registerMiniAppOrigin, resetMiniAppOriginRegistry } from './miniapp-origin-registry'
import { registerMiniAppProtocolHandlers } from './miniapp-protocol'

vi.mock('../agent/event-trace', () => ({ trace: vi.fn() }))
vi.mock('../logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../media/media-readable-roots', () => ({ isMediaPathReadable: () => false }))

function createHandlers(gateway: MiniAppsGateway, cache = new MiniAppAssetCache()) {
  const handlers: Record<string, (req: Request) => Promise<Response>> = {}
  const proto = { handle: (scheme: string, fn: (req: Request) => Promise<Response>) => { handlers[scheme] = fn } }
  registerMiniAppProtocolHandlers(proto as unknown as Protocol, {
    resolveGateway: () => gateway,
    cache,
  })
  return { handlers, cache }
}

beforeEach(() => {
  resetMiniAppOriginRegistry()
})

describe('miniapp protocol v2', () => {
  it('rejects unregistered origins with 403', async () => {
    const gateway = { readAsset: vi.fn() } as unknown as MiniAppsGateway
    const { handlers } = createHandlers(gateway)
    const res = await handlers['superone-app'](new Request('superone-app://unknown.0000000000000000/index.html'))
    expect(res.status).toBe(403)
    expect(gateway.readAsset).not.toHaveBeenCalled()
  })

  it('rejects cross-app origin headers with 403', async () => {
    const registered = registerMiniAppOrigin({ environmentId: 'env-1', projectId: 'p1', appId: 'demo' })
    const gateway = { readAsset: vi.fn() } as unknown as MiniAppsGateway
    const { handlers } = createHandlers(gateway)
    const res = await handlers['superone-app'](new Request(`superone-app://${registered.originHost}/index.html`, {
      headers: { origin: 'superone-app://other.1111111111111111' },
    }))
    expect(res.status).toBe(403)
    expect(gateway.readAsset).not.toHaveBeenCalled()
  })

  it('refuses MCP App origin and referer', async () => {
    const gateway = { readAsset: vi.fn() } as unknown as MiniAppsGateway
    const { handlers } = createHandlers(gateway)
    const r1 = await handlers['superone-app'](new Request('superone-app://demo.abc/index.html', {
      headers: { origin: 'superone-mcp-app://view.1' },
    }))
    const r2 = await handlers['superone-app'](new Request('superone-app://demo.abc/index.html', {
      headers: { referer: 'superone-mcp-app://view.1/frame' },
    }))
    expect(r1.status).toBe(403)
    expect(r2.status).toBe(403)
  })

  it('serves registered asset with CSP, ETag cache 304 hit, and Range 206 support', async () => {
    const registered = registerMiniAppOrigin({ environmentId: 'env-1', projectId: 'p1', appId: 'demo' })
    const body = Buffer.from('0123456789abcdef', 'utf-8')
    const readAsset = vi.fn()
      .mockResolvedValueOnce({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        csp: "default-src 'self'",
        etag: '"v1"',
        bodyBase64: body.toString('base64'),
        totalBytes: body.byteLength,
      })
      .mockResolvedValueOnce({
        status: 304,
        etag: '"v1"',
      })
    const { handlers, cache } = createHandlers({ readAsset } as unknown as MiniAppsGateway)

    const first = await handlers['superone-app'](new Request(`superone-app://${registered.originHost}/index.html`))
    expect(first.status).toBe(200)
    expect(first.headers.get('Content-Security-Policy')).toBe("default-src 'self'")
    expect(first.headers.get('ETag')).toBe('"v1"')
    expect(await first.text()).toBe('0123456789abcdef')
    expect(cache.size).toBe(1)

    const second = await handlers['superone-app'](new Request(`superone-app://${registered.originHost}/index.html`, {
      headers: { Range: 'bytes=2-5' },
    }))
    expect(second.status).toBe(206)
    expect(second.headers.get('Content-Range')).toBe(`bytes 2-5/${body.byteLength}`)
    expect(await second.text()).toBe('2345')
    expect(readAsset).toHaveBeenLastCalledWith(expect.objectContaining({ ifNoneMatch: '"v1"' }))
  })

  it('serves dev assets with no-store and skips persistent cache', async () => {
    const registered = registerMiniAppOrigin({ environmentId: 'env-1', projectId: 'p1', appId: 'demo', isDev: true })
    const readAsset = vi.fn().mockResolvedValue({
      status: 200,
      contentType: 'text/javascript',
      etag: '"dev-1"',
      bodyBase64: Buffer.from('export const x = 1').toString('base64'),
      totalBytes: 18,
    })
    const { handlers, cache } = createHandlers({ readAsset } as unknown as MiniAppsGateway)
    const res = await handlers['superone-app'](new Request(`superone-app://${registered.originHost}/main.js`))
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect(cache.size).toBe(0)
  })
})

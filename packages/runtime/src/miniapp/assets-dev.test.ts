import { createServer, type Server } from 'node:http'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { MINIAPP_DEV_SERVER_FILE } from '@superone/shared/miniapp-types'
import { readAllowedMiniAppFile, readMiniAppAsset, validateRealPath } from './assets'
import { MiniAppDevRegistry } from './dev-registry'
import { probeDevServer, readLoopbackDevServerOrigin } from './dev-server'
import { generateHostDts, generateReactFiles, generateSuperoneDts, generateVanillaFiles } from './templates'

const tempDirs: string[] = []
const servers: Server[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))))
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('miniapp asset containment and dev server proxy', () => {
  it('blocks path traversal and symlink escapes in readMiniAppAsset and readAllowedMiniAppFile', async () => {
    const root = await makeTempDir('s1-assets-')
    const appDir = join(root, 'app')
    const secretDir = join(root, 'secret')
    await mkdir(appDir, { recursive: true })
    await mkdir(secretDir, { recursive: true })
    await writeFile(join(appDir, 'index.html'), '<h1>Hello</h1>')
    await writeFile(join(secretDir, 'secret.txt'), 'top-secret')
    await symlink(join(secretDir, 'secret.txt'), join(appDir, 'leak.txt'))

    expect(validateRealPath(appDir, '../secret/secret.txt')).toBeNull()
    expect(validateRealPath(appDir, 'leak.txt')).toBeNull()
    expect(validateRealPath(appDir, 'index.html')).toBeTruthy()

    const devRegistry = new MiniAppDevRegistry(join(root, 'home'))
    const manifest = { appId: 'a1', name: 'A1', main: 'node.js', apiVersion: 2 as const }

    const first = await readMiniAppAsset({
      appId: 'a1',
      assetDir: appDir,
      manifest,
      requestedPath: '/index.html',
      devRegistry,
    })
    expect(first.status).toBe(200)
    if (first.status === 200) {
      expect(Buffer.from(first.bodyBase64, 'base64').toString('utf-8')).toBe('<h1>Hello</h1>')
      expect(first.csp).toContain("default-src 'none'")
      const second = await readMiniAppAsset({
        appId: 'a1',
        assetDir: appDir,
        manifest,
        requestedPath: '/index.html',
        ifNoneMatch: first.etag,
        devRegistry,
      })
      expect(second).toEqual({ status: 304, etag: first.etag })
    }

    const ranged = await readMiniAppAsset({
      appId: 'a1',
      assetDir: appDir,
      manifest,
      requestedPath: '/index.html',
      offset: 4,
      length: 5,
      devRegistry,
    })
    expect(ranged.status).toBe(200)
    if (ranged.status === 200) {
      expect(Buffer.from(ranged.bodyBase64, 'base64').toString('utf-8')).toBe('Hello')
      expect(ranged.range).toEqual({ start: 4, end: 8, total: 14 })
    }

    await expect(readMiniAppAsset({
      appId: 'a1',
      assetDir: appDir,
      manifest,
      requestedPath: '/leak.txt',
      devRegistry,
    })).rejects.toThrow(/escapes/)

    await expect(readAllowedMiniAppFile({
      allowedRoots: [appDir],
      filePath: join(appDir, 'leak.txt'),
    })).rejects.toThrow(/outside allowed/)

    const allowed = await readAllowedMiniAppFile({
      allowedRoots: [appDir],
      filePath: join(appDir, 'index.html'),
      offset: 0,
      length: 4,
    })
    expect(allowed.eof).toBe(false)
    expect(Buffer.from(allowed.chunkBase64, 'base64').toString('utf-8')).toBe('<h1>')
  })

  it('proxies only loopback dev servers and includes HMR socket origin in CSP', async () => {
    const root = await makeTempDir('s1-dev-')
    const srcDir = join(root, 'src')
    const distDir = join(root, 'dist')
    await mkdir(srcDir, { recursive: true })
    await mkdir(distDir, { recursive: true })
    const devRegistry = new MiniAppDevRegistry(join(root, 'home'))
    await devRegistry.upsertEntry({ appId: 'devapp', sourceDir: srcDir, distDir, name: 'Dev App' })

    await writeFile(join(srcDir, MINIAPP_DEV_SERVER_FILE), JSON.stringify({ url: 'https://evil.example:5173' }))
    expect(await readLoopbackDevServerOrigin(devRegistry, 'devapp', distDir)).toBeNull()

    const server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end('<h1>From Vite</h1>')
    })
    servers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const addr = server.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0
    await writeFile(join(srcDir, MINIAPP_DEV_SERVER_FILE), JSON.stringify({ url: `http://127.0.0.1:${port}` }))

    const status = await probeDevServer(devRegistry, 'devapp', distDir)
    expect(status).toEqual({ active: true, url: `http://127.0.0.1:${port}`, port, reachable: true })

    const res = await readMiniAppAsset({
      appId: 'devapp',
      assetDir: distDir,
      manifest: { appId: 'devapp', name: 'Dev App', main: 'node.js', apiVersion: 2 },
      requestedPath: '/',
      devRegistry,
    })
    expect(res.status).toBe(200)
    if (res.status === 200) {
      expect(Buffer.from(res.bodyBase64, 'base64').toString('utf-8')).toBe('<h1>From Vite</h1>')
      expect(res.devServerPort).toBe(port)
      expect(res.csp).toContain(`ws://127.0.0.1:${port}`)
    }
  })
})

describe('v2 templates', () => {
  it('emits v2 backend and frontend templates without legacy APIs', () => {
    const manifest = { appId: 'tpl', name: 'Tpl', main: 'node.js' }
    const vanilla = generateVanillaFiles({ name: 'Tpl', manifest })
    expect(JSON.parse(vanilla[0]!.content).apiVersion).toBe(2)
    expect(vanilla[1]!.content).toContain('window.superone')
    expect(vanilla[2]!.content).toContain('context.rpc.handle')
    expect(vanilla[2]!.content).not.toContain('context.webview')

    const react = generateReactFiles({ name: 'Tpl', manifest })
    const appTsx = react.find((f) => f.path === 'src/App.tsx')!.content
    const nodeTs = react.find((f) => f.path === 'src/node.ts')!.content
    expect(appTsx).toContain('window.superone.backend')
    expect(nodeTs).toContain('context.rpc.handle')
    expect(generateSuperoneDts()).toContain('backend: SuperOneBackendBridge')
    expect(generateSuperoneDts()).not.toContain('SuperOneNodeBridge')
    expect(generateHostDts()).toContain('rpc: SuperOneMiniAppRpc')
    expect(generateHostDts()).not.toContain('webview:')
  })
})

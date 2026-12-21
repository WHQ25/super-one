import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { MiniAppHostManager } from './host-manager'
import { parseManifest } from './schema'
import { MiniAppStateStore } from './state'

const EXAMPLES_DIR = resolve(fileURLToPath(import.meta.url), '../../../../../apps/desktop/examples/miniapp')

const tempDirs: string[] = []

afterEach(async () => {
  await new Promise((r) => setTimeout(r, 80))
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('v2 example mini-apps', () => {
  const cases = [
    { name: 'hello', manifestPath: join(EXAMPLES_DIR, 'hello/manifest.json'), entry: join(EXAMPLES_DIR, 'hello/node.js'), rpc: 'get-workspace-root' },
    { name: 'world', manifestPath: join(EXAMPLES_DIR, 'world/manifest.json'), entry: join(EXAMPLES_DIR, 'world/node.js'), rpc: 'list-files' },
    { name: 'standalone-demo', manifestPath: join(EXAMPLES_DIR, 'standalone-demo/manifest.json'), entry: join(EXAMPLES_DIR, 'standalone-demo/node.js'), rpc: 'get-state' },
    { name: 'api-showcase', manifestPath: join(EXAMPLES_DIR, 'api-showcase/public/manifest.json'), entry: null, rpc: null },
  ]

  for (const item of cases) {
    it(`${item.name} parses as a valid apiVersion 2 manifest`, () => {
      const raw = JSON.parse(readFileSync(item.manifestPath, 'utf8')) as unknown
      const parsed = parseManifest(raw)
      if (!parsed.ok) throw new Error(`${item.name}: ${parsed.errors.join('; ')}`)
      expect(parsed.manifest.apiVersion).toBe(2)
    })
  }

  it('activates hello, world, and standalone-demo backends in MiniAppHostManager without v1 traps', async () => {
    const home = mkdtempSync(join(tmpdir(), 'miniapp-examples-home-'))
    const project = mkdtempSync(join(tmpdir(), 'miniapp-examples-proj-'))
    tempDirs.push(home, project)
    const stateStore = new MiniAppStateStore(home)
    const manager = new MiniAppHostManager({
      environmentId: 'env-smoke',
      version: '1.0.0',
      stateStore,
    })

    try {
      for (const item of cases.filter((c) => c.entry && c.rpc)) {
        const raw = JSON.parse(readFileSync(item.manifestPath, 'utf8')) as { appId: string; name: string }
        const storage = await stateStore.resolveStoragePaths(project, raw.appId)
        manager.startHost({
          environmentId: 'env-smoke',
          projectId: 'proj-1',
          projectDir: project,
          appId: raw.appId,
          name: raw.name,
          appPath: join(EXAMPLES_DIR, item.name),
          entryPath: item.entry!,
          background: false,
          devLogs: true,
          ...storage,
        })
        const result = await manager.callRpc({
          projectId: 'proj-1',
          appId: raw.appId,
          clientId: 'client-1',
          invocationId: `inv-${item.name}`,
          method: item.rpc!,
        })
        expect(result).toBeDefined()
      }
    } finally {
      manager.stopAll()
      stateStore.closeAll()
    }
  })
})

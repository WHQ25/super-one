import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  executeMiniappDevPack,
  executeMiniappDevPreview,
  executeMiniappDevRegister,
  executeMiniappDevReload,
  executeMiniappDevSetup,
  executeMiniappDevUpdateTypes,
} from './dev-tools'
import { MiniAppRuntime } from './runtime'

const dirs: string[] = []
const runtimes: MiniAppRuntime[] = []

afterEach(async () => {
  for (const rt of runtimes.splice(0)) rt.dispose()
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('miniapp dev tool executors', () => {
  it('runs setup, register, updateTypes, pack, reload, and preview locally with headless fallback', async () => {
    const root = await mkdtemp(join(tmpdir(), 's1-dev-tools-'))
    const home = join(root, 'home')
    const projectDir = join(root, 'proj')
    const outDir = join(root, 'out')
    dirs.push(root)

    const runtime = new MiniAppRuntime({
      environmentId: 'env-d',
      superoneHome: home,
      version: '2.0.0',
      resolveProjectDir: (id) => (id === 'p1' ? projectDir : null),
      listProjectDirs: () => [projectDir],
    })
    runtimes.push(runtime)
    const ctx = { sessionId: 's1', projectId: 'p1' }

    const setup = await executeMiniappDevSetup(ctx, {
      name: 'Board',
      slug: 'board',
      directory: join(projectDir, 'board'),
      template: 'vanilla',
    }, { runtime })
    expect(setup.isError).toBeUndefined()
    const setupData = JSON.parse(setup.content[0]!.text) as { appId: string; sourceDir: string }
    expect(setupData.appId).toBe('board')

    await writeFile(join(setupData.sourceDir, 'manifest.json'), JSON.stringify({
      appId: 'board',
      name: 'Board',
      main: 'node.js',
      apiVersion: 2,
      version: '1.0.0',
      isDev: true,
      templates: { card: 'index.html' },
      tools: [{
        name: 'show',
        description: 'Show board',
        inputSchema: { type: 'object' },
        renderer: { result: { template: 'card' } },
      }],
    }))

    const reg = await executeMiniappDevRegister(ctx, { directory: setupData.sourceDir, installScope: 'project' }, { runtime })
    expect(reg.isError).toBeUndefined()

    const types = await executeMiniappDevUpdateTypes({ appDir: setupData.sourceDir }, { runtime })
    expect(types.isError).toBeUndefined()

    const packed = await executeMiniappDevPack({ appDir: setupData.sourceDir, outputDir: outDir }, { runtime })
    expect(packed.isError).toBeUndefined()

    const reloaded = await executeMiniappDevReload(ctx, { appId: 'board' }, { runtime })
    expect(JSON.parse(reloaded.content[0]!.text)).toMatchObject({ status: 'headless', appId: 'board' })

    const previewHeadless = await executeMiniappDevPreview(ctx, {
      appId: 'board',
      tool: 'show',
      phase: 'result',
    }, { runtime })
    expect(JSON.parse(previewHeadless.content[0]!.text)).toMatchObject({ status: 'headless', appId: 'board', tool: 'show' })

    const previewOk = await executeMiniappDevPreview(ctx, {
      appId: 'board',
      tool: 'show',
      phase: 'result',
    }, { runtime, previewControllerView: async () => ({ opened: true }) })
    expect(JSON.parse(previewOk.content[0]!.text)).toMatchObject({ status: 'opened', appId: 'board', tool: 'show' })
  })
})

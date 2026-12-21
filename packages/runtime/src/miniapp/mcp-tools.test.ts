import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { executeMiniappCall, executeMiniappList, executeMiniappOpen } from './mcp-tools'
import { MiniAppRuntime } from './runtime'

const dirs: string[] = []
const runtimes: MiniAppRuntime[] = []

afterEach(async () => {
  for (const rt of runtimes.splice(0)) rt.dispose()
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function setup() {
  const root = await mkdtemp(join(tmpdir(), 's1-mcp-tools-'))
  const home = join(root, 'home')
  const projectDir = join(root, 'proj')
  const appDir = join(projectDir, '.superone', 'apps', 'calc')
  dirs.push(root)
  await mkdir(appDir, { recursive: true })
  await writeFile(join(appDir, 'manifest.json'), JSON.stringify({
    appId: 'calc',
    name: 'Calc',
    main: 'node.mjs',
    apiVersion: 2,
    background: true,
    templates: {
      edit: 'edit.html',
      view: 'view.html',
    },
    tools: [
      {
        name: 'add',
        description: 'Add two numbers',
        inputSchema: {
          type: 'object',
          required: ['a', 'b'],
          properties: { a: { type: 'number' }, b: { type: 'number' } },
        },
        standalone: true,
        renderer: { result: { template: 'view', autoExpand: true } },
      },
      {
        name: 'adjust',
        description: 'Adjust value with intercept',
        inputSchema: {
          type: 'object',
          required: ['value'],
          properties: { value: { type: 'number' }, note: { type: 'string' } },
        },
        renderer: {
          intercept: { template: 'edit', inputMerge: 'shallow-merge', onCancel: 'reject' },
        },
      },
      {
        name: 'adjust_empty',
        description: 'Adjust allowing cancel empty',
        inputSchema: {
          type: 'object',
          properties: { value: { type: 'number' } },
        },
        renderer: {
          intercept: { template: 'edit', inputMerge: 'replace', onCancel: 'resolve-empty' },
        },
      },
    ],
  }))
  await writeFile(join(appDir, 'index.html'), '<h1>Calc</h1>')
  await writeFile(join(appDir, 'edit.html'), '<h1>Edit</h1>')
  await writeFile(join(appDir, 'view.html'), '<h1>View</h1>')
  await writeFile(join(appDir, 'node.mjs'), `
    export function activate(context) {
      context.tools.handle('add', async (args) => ({ sum: args.a + args.b }))
      context.tools.handle('adjust', async (args) => ({ received: args }))
      context.tools.handle('adjust_empty', async (args) => ({ received: args }))
    }
  `)
  const runtime = new MiniAppRuntime({
    environmentId: 'env-t',
    superoneHome: home,
    version: '2.0.0',
    resolveProjectDir: (id) => (id === 'p1' ? projectDir : null),
    listProjectDirs: () => [projectDir],
  })
  runtimes.push(runtime)
  return { runtime, ctx: { sessionId: 's1', projectId: 'p1' } }
}

describe('miniapp MCP tool executors', () => {
  it('lists apps, validates input, persists alwaysAllow, returns standalone metadata, and handles intercepts', async () => {
    const { runtime, ctx } = await setup()
    const listReply = await executeMiniappList(ctx, { includeSchema: true }, { runtime })
    expect(listReply.isError).toBeUndefined()
    expect(JSON.parse(listReply.content[0]!.text).apps[0].appId).toBe('calc')

    const bad = await executeMiniappCall(ctx, { appId: 'calc', tool: 'add', input: { a: 'oops' } }, {
      runtime,
      confirmToolCall: async () => ({ action: 'accept' }),
    })
    expect(bad.isError).toBe(true)
    expect(bad.content[0]!.text).toContain('Invalid input')

    const denied = await executeMiniappCall(ctx, { appId: 'calc', tool: 'add', input: { a: 1, b: 2 } }, {
      runtime,
      confirmToolCall: async () => ({ action: 'decline' }),
    })
    expect(denied.isError).toBe(true)

    const confirm = vi.fn(async () => ({ action: 'accept' as const, alwaysAllow: true }))
    const ok = await executeMiniappCall(ctx, { appId: 'calc', tool: 'add', input: { a: 2, b: 3 } }, {
      runtime,
      confirmToolCall: confirm,
    })
    expect(ok.isError).toBeUndefined()
    expect(JSON.parse(ok.content[0]!.text)).toEqual({ sum: 5 })
    expect((ok.structuredContent?.miniapp as { phase: string }).phase).toBe('standalone')

    const okAgain = await executeMiniappCall(ctx, { appId: 'calc', tool: 'add', input: { a: 10, b: 1 } }, {
      runtime,
      confirmToolCall: confirm,
    })
    expect(JSON.parse(okAgain.content[0]!.text)).toEqual({ sum: 11 })
    expect(confirm).toHaveBeenCalledTimes(1)

    const merged = await executeMiniappCall(ctx, { appId: 'calc', tool: 'adjust', input: { value: 1 } }, {
      runtime,
      confirmToolCall: async () => ({ action: 'accept', alwaysAllow: true }),
      awaitToolIntercept: async () => ({ status: 'submitted', userInput: { note: 'edited' } }),
    })
    expect(JSON.parse(merged.content[0]!.text)).toEqual({ received: { value: 1, note: 'edited' } })

    const rejected = await executeMiniappCall(ctx, { appId: 'calc', tool: 'adjust', input: { value: 1 } }, {
      runtime,
      confirmToolCall: async () => ({ action: 'accept' }),
      awaitToolIntercept: async () => ({ status: 'cancelled', reason: 'nope' }),
    })
    expect(rejected.isError).toBe(true)

    const emptied = await executeMiniappCall(ctx, { appId: 'calc', tool: 'adjust_empty', input: { value: 99 } }, {
      runtime,
      confirmToolCall: async () => ({ action: 'accept', alwaysAllow: true }),
      awaitToolIntercept: async () => ({ status: 'cancelled' }),
    })
    expect(JSON.parse(emptied.content[0]!.text)).toEqual({ received: {} })
  })

  it('returns headless result when no controller view is attached to miniapp_open', async () => {
    const { runtime, ctx } = await setup()
    const headless = await executeMiniappOpen(ctx, { appId: 'calc' }, { runtime })
    expect(JSON.parse(headless.content[0]!.text)).toMatchObject({ status: 'headless', appId: 'calc' })

    const opened = await executeMiniappOpen(ctx, { appId: 'calc' }, {
      runtime,
      openControllerView: async () => ({ opened: true }),
    })
    expect(JSON.parse(opened.content[0]!.text)).toMatchObject({ status: 'opened', appId: 'calc' })
  })
})

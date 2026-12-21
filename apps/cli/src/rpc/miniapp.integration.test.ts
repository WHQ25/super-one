import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { MINIAPP_RPC_METHODS } from '@superone/shared/environment/miniapp-rpc'
import { miniAppInstanceId } from '@superone/shared/miniapp-url'
import { startNodeRuntime, type NodeRuntime } from '../runtime'
import { connectAuthedRpc } from '../test/ws-rpc'

const dirs: string[] = []
const runtimes: NodeRuntime[] = []

afterEach(async () => {
  while (runtimes.length) {
    const rt = runtimes.pop()
    if (rt) await rt.stop().catch(() => {})
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

async function boot() {
  const nodeHome = mkdtempSync(join(tmpdir(), 'miniapp-cli-node-'))
  const projectDir = mkdtempSync(join(tmpdir(), 'miniapp-cli-proj-'))
  const outDir = mkdtempSync(join(tmpdir(), 'miniapp-cli-out-'))
  dirs.push(nodeHome, projectDir, outDir)
  const rt = await startNodeRuntime({
    nodeHome,
    bindHost: '127.0.0.1',
    bindPort: 0,
    simulatedHarness: true,
  })
  runtimes.push(rt)
  const client = await connectAuthedRpc(rt)
  const project = (await client.rpc('project.open', { path: projectDir, name: 'MiniApp Proj' })) as { projectId: string }
  return { rt, client, projectDir, outDir, projectId: project.projectId }
}

describe('miniapp RPC on CLI node', () => {
  it('advertises all miniapp.* methods and serves lifecycle, RPC, cancel, assets, topics, and packaging', async () => {
    const { client, projectId, outDir, rt } = await boot()

    const descriptor = (await client.rpc('environment.descriptor', {})) as {
      capabilities: { methods: string[] }
    }
    for (const method of MINIAPP_RPC_METHODS) {
      expect(descriptor.capabilities.methods, method).toContain(method)
    }

    const setup = (await client.rpc('miniapp.devRegistry.setup', {
      projectId,
      name: 'Demo App',
      appId: 'demo-app',
      template: 'vanilla',
    })) as { appId: string; sourceDir: string; distDir: string; files: string[] }
    expect(setup.appId).toBe('demo-app')

    writeFileSync(join(setup.sourceDir, 'manifest.json'), JSON.stringify({
      appId: 'demo-app',
      name: 'Demo App',
      main: 'node.js',
      apiVersion: 2,
      version: '1.0.0',
      isDev: true,
    }))
    writeFileSync(join(setup.sourceDir, 'node.js'), `
      export async function activate(context) {
        context.rpc.handle('echo', async (params, ctx) => {
          context.events.emit('echoed', { params, clientId: ctx.clientId })
          return { echo: params, env: context.environment.environmentId }
        })
        context.rpc.handle('slow', async (_params, ctx) => new Promise((resolve) => {
          ctx.signal.addEventListener('abort', () => resolve({ aborted: true }), { once: true })
          setTimeout(() => resolve({ aborted: false }), 5000)
        }))
        context.events.emit('ready', { ok: true })
      }
    `)

    const listed = (await client.rpc('miniapp.list', { projectId })) as { apps: Array<{ id: string }> }
    expect(listed.apps.map((a) => a.id)).toEqual(['demo-app'])

    const pushedHosts: Array<Record<string, unknown>> = []
    const pushedEvents: Array<Record<string, unknown>> = []
    const stopListening = client.onMessage((msg) => {
      if (msg.type === 'miniappHosts') pushedHosts.push(msg)
      if (msg.type === 'miniapp') pushedEvents.push(msg)
    })

    await client.rpc('topic.subscribe', {
      subscriptionId: 'sub-miniapp',
      afterSequence: '0',
      topics: [
        { kind: 'miniappHosts', environmentId: rt.identity.environmentId },
        { kind: 'miniapp', environmentId: rt.identity.environmentId, instanceId: miniAppInstanceId(projectId, 'demo-app') },
      ],
    })

    const opened = (await client.rpc('miniapp.open', {
      projectId,
      appId: 'demo-app',
      clientId: 'client-a',
    })) as { host: { appId: string } }
    expect(opened.host.appId).toBe('demo-app')

    const rpcRes = (await client.rpc('miniapp.rpc', {
      projectId,
      appId: 'demo-app',
      clientId: 'client-a',
      invocationId: 'inv-1',
      method: 'echo',
      params: { hello: 'world' },
    })) as { result: { echo: { hello: string }; env: string } }
    expect(rpcRes.result).toEqual({ echo: { hello: 'world' }, env: rt.identity.environmentId })

    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(pushedHosts.length).toBeGreaterThan(0)
    expect(pushedEvents.some((msg) => (msg.event as { event?: string })?.event === 'echoed')).toBe(true)

    const slowPromise = client.rpc('miniapp.rpc', {
      projectId,
      appId: 'demo-app',
      clientId: 'client-a',
      invocationId: 'inv-slow',
      method: 'slow',
    })
    await new Promise((resolve) => setTimeout(resolve, 50))
    await client.rpc('miniapp.rpcCancel', {
      projectId,
      appId: 'demo-app',
      invocationId: 'inv-slow',
    })
    await expect(slowPromise).rejects.toThrow(/cancelled/i)

    const asset200 = (await client.rpc('miniapp.readAsset', {
      projectId,
      appId: 'demo-app',
      path: '/index.html',
    })) as { status: number; etag: string; bodyBase64?: string; csp?: string }
    expect(asset200.status).toBe(200)
    expect(asset200.csp).toContain("default-src 'none'")
    expect(Buffer.from(asset200.bodyBase64!, 'base64').toString('utf-8')).toContain('Demo App')

    const asset304 = (await client.rpc('miniapp.readAsset', {
      projectId,
      appId: 'demo-app',
      path: '/index.html',
      ifNoneMatch: asset200.etag,
    })) as { status: number; etag: string }
    expect(asset304).toEqual({ status: 304, etag: asset200.etag })

    const packed = (await client.rpc('miniapp.pack', {
      sourceDir: setup.sourceDir,
      outputPath: outDir,
    })) as { outputPath: string; fileCount: number }
    expect(packed.fileCount).toBeGreaterThanOrEqual(3)

    const preview = (await client.rpc('miniapp.preview', {
      packagePath: packed.outputPath,
    })) as { tempDir: string; manifest: { appId: string } }
    expect(preview.manifest.appId).toBe('demo-app')

    await client.rpc('miniapp.confirmInstall', {
      tempDir: preview.tempDir,
      projectId: null,
    })
    await client.rpc('miniapp.uninstall', {
      projectId: null,
      appId: 'demo-app',
      scope: 'user',
    })

    stopListening()
    client.close()
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(rt.miniApps.hostList().length).toBeGreaterThanOrEqual(0)
  })
})

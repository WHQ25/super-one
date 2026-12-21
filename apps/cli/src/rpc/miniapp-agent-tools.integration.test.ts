import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveMiniAppSuperoneHome } from '../miniapp-paths'
import { startNodeRuntime, type NodeRuntime } from '../runtime'
import { connectAuthedRpc } from '../test/ws-rpc'
import { createNodeMiniAppTools } from '../miniapp/agent-tools'

const dirs: string[] = []
const runtimes: NodeRuntime[] = []

afterEach(async () => {
  while (runtimes.length) {
    const rt = runtimes.pop()
    if (rt) await rt.stop().catch(() => {})
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('resolveMiniAppSuperoneHome', () => {
  it('resolves production ~/.superone/node paths up to superoneHome and preserves isolated temp dirs', () => {
    expect(resolveMiniAppSuperoneHome('/Users/dev/.superone/node')).toBe('/Users/dev/.superone')
    expect(resolveMiniAppSuperoneHome('/Users/dev/.superone/alpha/node')).toBe('/Users/dev/.superone/alpha')
    expect(resolveMiniAppSuperoneHome('/tmp/superone-test-node-xyz')).toBe('/tmp/superone-test-node-xyz')
  })
})

describe('node-local miniapp agent tools and durable intercept', () => {
  it('supports miniapp_list, miniapp_call with durable intercept submit/cancel/interrupt, and dev tools', async () => {
    const nodeHome = mkdtempSync(join(tmpdir(), 'miniapp-agent-node-'))
    const projectDir = mkdtempSync(join(tmpdir(), 'miniapp-agent-proj-'))
    const outDir = mkdtempSync(join(tmpdir(), 'miniapp-agent-out-'))
    dirs.push(nodeHome, projectDir, outDir)

    const rt = await startNodeRuntime({
      nodeHome,
      bindHost: '127.0.0.1',
      bindPort: 0,
      simulatedHarness: true,
    })
    runtimes.push(rt)
    const client = await connectAuthedRpc(rt)
    const project = (await client.rpc('project.open', { path: projectDir, name: 'Demo' })) as { projectId: string }
    const session = (await client.rpc('session.create', { projectId: project.projectId })) as { sessionId: string }
    const lease = (await client.rpc('session.acquireControl', { sessionId: session.sessionId })) as {
      leaseId: string
      generation: string
    }

    const tools = createNodeMiniAppTools({
      runtime: rt.miniApps,
      resolveProjectId: (sid) => rt.sessions.get(sid)?.projectId ?? null,
      confirmToolCall: async () => ({ action: 'accept', alwaysAllow: true }),
      awaitToolIntercept: (input) => rt.sessions.awaitMiniAppToolIntercept(input),
    })

    const setupReply = await tools.call(session.sessionId, 'miniapp_dev_setup', {
      name: 'Agent App',
      slug: 'agent-app',
      directory: join(projectDir, 'agent-app'),
      template: 'vanilla',
    })
    const setupData = JSON.parse(setupReply.content[0]!.text) as { sourceDir: string; appId: string }
    expect(setupData.appId).toBe('agent-app')

    writeFileSync(join(setupData.sourceDir, 'manifest.json'), JSON.stringify({
      appId: 'agent-app',
      name: 'Agent App',
      main: 'node.js',
      apiVersion: 2,
      version: '1.0.0',
      background: true,
      templates: { edit: 'index.html', card: 'index.html' },
      tools: [{
        name: 'review',
        description: 'Review item',
        inputSchema: { type: 'object', required: ['text'], properties: { text: { type: 'string' }, note: { type: 'string' } } },
        renderer: { intercept: { template: 'edit', inputMerge: 'shallow-merge', onCancel: 'reject' }, result: { template: 'card' } },
      }],
    }))
    writeFileSync(join(setupData.sourceDir, 'node.js'), `
      export function activate(context) {
        context.tools.handle('review', async (args) => ({ saved: args }))
      }
    `)

    await tools.call(session.sessionId, 'miniapp_dev_register', { directory: setupData.sourceDir, installScope: 'project' })
    await tools.call(session.sessionId, 'miniapp_dev_update_types', { appDir: setupData.sourceDir })
    const packed = await tools.call(session.sessionId, 'miniapp_dev_pack', { appDir: setupData.sourceDir, outputDir: outDir })
    expect(packed.isError).toBeUndefined()

    const listReply = await tools.call(session.sessionId, 'miniapp_list', {})
    expect(JSON.parse(listReply.content[0]!.text).apps.map((a: { appId: string }) => a.appId)).toEqual(['agent-app'])

    const callPromise = tools.call(session.sessionId, 'miniapp_call', {
      appId: 'agent-app',
      tool: 'review',
      input: { text: 'draft' },
    })
    await new Promise((resolve) => setTimeout(resolve, 60))
    const pending = rt.sessions.listPendingMiniAppToolIntercepts(session.sessionId)
    expect(pending).toHaveLength(1)

    await client.rpc('miniapp.toolInterceptSubmit', {
      sessionId: session.sessionId,
      callId: pending[0]!.callId,
      userInput: { note: 'approved' },
      leaseId: lease.leaseId,
      generation: lease.generation,
    })
    const callReply = await callPromise
    expect(callReply.isError).toBeUndefined()
    expect(JSON.parse(callReply.content[0]!.text)).toEqual({ saved: { text: 'draft', note: 'approved' } })

    const cancelPromise = tools.call(session.sessionId, 'miniapp_call', {
      appId: 'agent-app',
      tool: 'review',
      input: { text: 'drop' },
    })
    await new Promise((resolve) => setTimeout(resolve, 60))
    const pending2 = rt.sessions.listPendingMiniAppToolIntercepts(session.sessionId)
    expect(pending2).toHaveLength(1)
    await client.rpc('miniapp.toolInterceptCancel', {
      sessionId: session.sessionId,
      callId: pending2[0]!.callId,
      reason: 'user declined',
      leaseId: lease.leaseId,
      generation: lease.generation,
    })
    const cancelReply = await cancelPromise
    expect(cancelReply.isError).toBe(true)

    const interruptPromise = tools.call(session.sessionId, 'miniapp_call', {
      appId: 'agent-app',
      tool: 'review',
      input: { text: 'int' },
    })
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(rt.sessions.listPendingMiniAppToolIntercepts(session.sessionId)).toHaveLength(1)
    await client.rpc('session.interrupt', {
      sessionId: session.sessionId,
      leaseId: lease.leaseId,
      generation: lease.generation,
    })
    const interruptReply = await interruptPromise
    expect(interruptReply.isError).toBe(true)
    expect(rt.sessions.listPendingMiniAppToolIntercepts(session.sessionId)).toHaveLength(0)

    const openHeadless = await tools.call(session.sessionId, 'miniapp_open', { appId: 'agent-app' })
    expect(JSON.parse(openHeadless.content[0]!.text)).toMatchObject({ status: 'headless', appId: 'agent-app' })

    const reloadHeadless = await tools.call(session.sessionId, 'miniapp_dev_reload', { appId: 'agent-app' })
    expect(JSON.parse(reloadHeadless.content[0]!.text)).toMatchObject({ status: 'headless', appId: 'agent-app' })

    const previewHeadless = await tools.call(session.sessionId, 'miniapp_dev_preview', {
      appId: 'agent-app',
      tool: 'review',
      phase: 'result',
    })
    expect(JSON.parse(previewHeadless.content[0]!.text)).toMatchObject({ status: 'headless', appId: 'agent-app' })

    client.close()
  })
})

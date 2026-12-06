import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { setActiveMeshDomain } from '../node-host/mesh-domain-ref'
import { collectArtifacts } from './artifact-registry'

const requestControllerHostAction = vi.fn()
vi.mock('../node-host/node-host-controller', () => ({ requestControllerHostAction }))
vi.mock('../environment/session-identity', () => ({ localHostEnvironmentIds: () => ['env-self', 'env-self-alias'] }))

const { bindMeshTargets } = await import('./mesh-target-route')

type Reply = { content: Array<{ type: string; text: string }>; isError?: boolean }

/** A server with one targeted tool (`browser_snapshot`) whose local handler is a spy. */
function serverWithTargetedTool() {
  const server = new McpServer({ name: 'test', version: '1' })
  bindMeshTargets(server, 'session-1')
  const local = vi.fn(async (): Promise<Reply> => ({ content: [{ type: 'text', text: 'ran here' }] }))
  server.registerTool('browser_snapshot', { inputSchema: { tabId: z.string().optional() } }, local)
  const tools = (server as unknown as { _registeredTools: Record<string, { handler: (args: unknown, extra: unknown) => Promise<Reply>; inputSchema?: unknown }> })._registeredTools
  const call = (args: Record<string, unknown>) => tools.browser_snapshot!.handler(args, { signal: new AbortController().signal })
  return { local, call, tool: tools.browser_snapshot! }
}

function inMesh(on: boolean) {
  setActiveMeshDomain({ nodeHome: '/unused', memberFingerprint: 'self', experimentalMeshEnabled: () => on, inMesh: () => on })
}

beforeEach(() => { requestControllerHostAction.mockReset() })
afterEach(() => setActiveMeshDomain(null))

describe('mesh-targeted tools on a desktop session host', () => {
  it('queue a call that names another member for that member, and never run it here', async () => {
    inMesh(true)
    const { local, call } = serverWithTargetedTool()
    requestControllerHostAction.mockResolvedValue({ actionId: 'a1', state: 'succeeded', result: { content: [{ type: 'text', text: 'ran on studio' }] } })

    const reply = await call({ tabId: 't1', environmentId: 'env-studio' })

    expect(reply.content[0]!.text).toBe('ran on studio')
    expect(requestControllerHostAction).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'session-1',
      toolName: 'browser_snapshot',
      args: { tabId: 't1', environmentId: 'env-studio' },
    }))
    expect(local).not.toHaveBeenCalled()
  })

  it('return the refusal when the member does not offer or grant the tool, without running it here', async () => {
    inMesh(true)
    const { local, call } = serverWithTargetedTool()
    requestControllerHostAction.mockRejectedValue(Object.assign(new Error('env-node does not offer browser; would accept: none'), { code: 'forbidden' }))

    const reply = await call({ environmentId: 'env-node' })

    expect(reply.isError).toBe(true)
    expect(reply.content[0]!.text).toContain('does not offer browser')
    expect(local).not.toHaveBeenCalled()
  })

  it('run here when the call names this desktop, an alias of it, localhost, or no member', async () => {
    inMesh(true)
    const { local, call } = serverWithTargetedTool()
    for (const environmentId of ['env-self', 'env-self-alias', 'localhost', undefined]) {
      await call(environmentId ? { environmentId } : {})
    }
    expect(local).toHaveBeenCalledTimes(4)
    expect(requestControllerHostAction).not.toHaveBeenCalled()
  })

  it('run here when this desktop already runs the call for another session host', async () => {
    inMesh(true)
    const { local, call } = serverWithTargetedTool()
    await collectArtifacts('session-1', 'call-1', () => call({ environmentId: 'env-studio' }), 'connection-1')
    expect(local).toHaveBeenCalledTimes(1)
    expect(requestControllerHostAction).not.toHaveBeenCalled()
  })

  it('leave registration untouched while this desktop is in no mesh', async () => {
    inMesh(false)
    const { local, call, tool } = serverWithTargetedTool()
    expect(JSON.stringify(tool.inputSchema)).not.toContain('environmentId')
    await call({ environmentId: 'env-studio' })
    expect(local).toHaveBeenCalledTimes(1)
    expect(requestControllerHostAction).not.toHaveBeenCalled()
  })
})

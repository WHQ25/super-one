import type { McpServer, RegisteredTool } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { hostActionToolReply, type HostActionToolReply } from '@superone/shared/environment'
import { isMeshTargetedTool } from '@superone/shared/environment/host-action-superone-descriptors'
import { MESH_ENVIRONMENT_ID_DESCRIPTION } from '@superone/shared/environment/mesh-tool-schema'
import { namedOtherMember } from '@superone/runtime/mesh/target'
import { localHostEnvironmentIds } from '../environment/session-identity'
import { meshActiveDomain } from '../node-host/mesh-domain-ref'
import { currentHostActionConnection } from './artifact-registry'

type HostActionRequest = { sessionId: string; toolName: string; args: unknown; signal?: AbortSignal }

/** Run a tool of `sessionId` as a Host Action of this desktop's session host and return its reply. */
export async function hostActionReply(input: HostActionRequest): Promise<HostActionToolReply> {
  const { requestControllerHostAction } = await import('../node-host/node-host-controller')
  try {
    return hostActionToolReply(await requestControllerHostAction({ ...input, args: input.args ?? {} }))
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { content: [{ type: 'text', text: JSON.stringify({ status: 'error', message }) }], isError: true }
  }
}

/**
 * A mesh-targeted call whose `environmentId` names another member runs on that
 * member: the session host checks what it offers and grants this desktop and
 * queues the action for it (remote-node-service.md §19). Null when the call
 * runs here: the mesh is off, it names this desktop, or this desktop is
 * already running it for another session host.
 */
export async function runOnNamedMember(input: HostActionRequest): Promise<HostActionToolReply | null> {
  if (!meshActiveDomain() || currentHostActionConnection()) return null
  if (!namedOtherMember(input.args, localHostEnvironmentIds())) return null
  return hostActionReply(input)
}

/**
 * While the mesh setting is on and this desktop is in a mesh, each
 * mesh-targeted tool takes the `environmentId` member selector, as
 * `listSuperoneMcpTools` lists it, and a call naming another member runs on
 * that member instead of here. Otherwise registration is untouched.
 */
export function bindMeshTargets(server: McpServer, sessionId: string): void {
  if (!meshActiveDomain()) return
  const originalRegister = server.registerTool.bind(server) as (...args: unknown[]) => RegisteredTool
  ;(server as unknown as { registerTool: (...args: unknown[]) => RegisteredTool }).registerTool = (...args: unknown[]) => {
    const [name, config] = args
    const cb = args[args.length - 1]
    if (typeof name !== 'string' || !isMeshTargetedTool(name) || typeof cb !== 'function') return originalRegister(...args)
    const run = cb as (toolArgs: unknown, extra: { signal?: AbortSignal }) => unknown
    const routed = async (toolArgs: unknown, extra: { signal?: AbortSignal }) =>
      (await runOnNamedMember({ sessionId, toolName: name, args: toolArgs, signal: extra?.signal })) ?? run(toolArgs, extra)
    const inputSchema = config && typeof config === 'object' ? (config as { inputSchema?: unknown }).inputSchema : undefined
    // A raw shape only: a zod schema object carries `_zod` / `_def`.
    const shape = inputSchema && typeof inputSchema === 'object' && !('_zod' in inputSchema) && !('_def' in inputSchema)
      ? inputSchema as Record<string, unknown>
      : null
    if (shape && !('environmentId' in shape)) {
      const environmentId = z.string().optional().describe(MESH_ENVIRONMENT_ID_DESCRIPTION)
      return originalRegister(name, { ...(config as object), inputSchema: { ...shape, environmentId } }, routed)
    }
    return originalRegister(...args.slice(0, -1), routed)
  }
}

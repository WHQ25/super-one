import type { MobileRpcClient } from './runtime-session-rpc'
import type { PhoneRpcOptions } from '@superone/relay-client'
import type { RelayClient } from '@superone/relay-client'
import { parseRemoteProjectKey, remoteProjectKey } from '@superone/shared/remote-resource-key'
import { resolveRemoteFilePath } from './shell-state'

export type ProjectRpcClient = Pick<MobileRpcClient, 'rpc' | 'resolveProject'>

/** Host paths are display data; the authenticated catalog owns routing and project identity. */
export async function projectRpc<T>(client: ProjectRpcClient, projectPath: string, method: string, payload: Record<string, unknown> = {}, options: Omit<PhoneRpcOptions, 'environmentId'> = {}): Promise<T> {
  const project = await client.resolveProject(projectPath)
  return client.rpc(method, { ...payload, projectId: project.projectId }, { ...options, environmentId: project.environmentId }) as Promise<T>
}

export async function operateProjectSession<T>(client: RelayClient, projectPath: string, sessionId: string, method: string, payload: Record<string, unknown>): Promise<T> {
  const project = await client.resolveProject(projectPath)
  return client.operateSession<T>({ environmentId: project.environmentId, sessionId }, method, payload)
}

/** The host folder a project names; a node key carries the node's absolute path. */
export function hostProjectRoot(projectPath: string): string {
  return parseRemoteProjectKey(projectPath)?.path ?? projectPath
}

/** A file a transcript names, on its host: a relative path is under the project root. */
export function hostFilePath(projectPath: string, path: string): string {
  return resolveRemoteFilePath(hostProjectRoot(projectPath), path)
}

/**
 * Host-file reads (`files.read`, `files.videoPoster`). The paired desktop
 * serves them for every project and a node does not: for a node project the
 * desktop takes `root` as the node's project (or session root) key, fetches
 * the node's file, and answers inline or over its LAN or relay transfer.
 */
export function hostFileRpc<T>(
  client: ProjectRpcClient,
  projectPath: string,
  method: 'files.read' | 'files.videoPoster',
  payload: Record<string, unknown> & { path: string; root?: string },
  options: Omit<PhoneRpcOptions, 'environmentId'> = {},
): Promise<T> {
  const remote = parseRemoteProjectKey(projectPath)
  if (!remote) return projectRpc<T>(client, projectPath, method, payload, options)
  const root = payload.root
    ? parseRemoteProjectKey(payload.root) ? payload.root : remoteProjectKey(remote.connectionId, payload.root)
    : projectPath
  return client.rpc(method, { ...payload, root }, options) as Promise<T>
}

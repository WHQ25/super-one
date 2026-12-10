import type { ExecutionEnvironmentDescriptor } from '@superone/shared/environment'
import type { ProjectRpcClient } from './project-rpc'

type Client = Pick<ProjectRpcClient, 'rpc'>

const reads = new WeakMap<Client, Map<string, Promise<ReadonlySet<string>>>>()

/** The methods an environment declares in its descriptor, read once per connection. */
function declaredMethods(client: Client, environmentId: string): Promise<ReadonlySet<string>> {
  let cache = reads.get(client)
  if (!cache) reads.set(client, cache = new Map())
  const cached = cache.get(environmentId)
  if (cached) return cached
  const read = (client.rpc('environment.descriptor', {}, { environmentId }) as Promise<ExecutionEnvironmentDescriptor>)
    .then((descriptor) => new Set(descriptor.capabilities.methods) as ReadonlySet<string>)
  // A failed read is unknown, not unsupported: the next ask reads again.
  read.catch(() => { if (cache.get(environmentId) === read) cache.delete(environmentId) })
  cache.set(environmentId, read)
  return read
}

/**
 * Whether the environment serves `method`. A node runs a subset of the desktop's
 * features, so a phone asks before offering one there. An unreadable descriptor
 * answers true: the call then goes out and reports its own failure.
 */
export async function environmentServes(client: Client, environmentId: string, method: string): Promise<boolean> {
  try {
    return (await declaredMethods(client, environmentId)).has(method)
  } catch {
    return true
  }
}

/** {@link environmentServes} for the environment that hosts a project. */
export async function projectServes(client: ProjectRpcClient, projectPath: string, method: string): Promise<boolean> {
  const project = await client.resolveProject(projectPath)
  return environmentServes(client, project.environmentId, method)
}

/** Forget every read on the connection: a reconnect may reach an upgraded host. */
export function forgetEnvironmentMethods(client: Client): void {
  reads.delete(client)
}

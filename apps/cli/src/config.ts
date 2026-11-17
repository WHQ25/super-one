import { defaultNodeRemotePort, nodeChannelForVariant } from '@superone/shared/environment/client-view'
import { resolveSuperoneHome } from '@superone/runtime/fs/superone-home'
import { join } from 'node:path'

/** Default node home: ~/.superone/node */
export const DEFAULT_NODE_HOME = join(resolveSuperoneHome(), 'node')

/** Default loopback bind for SSH-forward deployments. */
export const DEFAULT_BIND_HOST = '127.0.0.1'
export const DEFAULT_BIND_PORT = defaultNodeRemotePort(nodeChannelForVariant(process.env.SUPERONE_VARIANT))

export interface NodeRuntimeConfig {
  nodeHome: string
  bindHost: string
  bindPort: number
  label?: string
}

/**
 * Whether paired controllers may tunnel to this node's loopback ports, so
 * their browser can open a dev server that runs here. On unless
 * `SUPERONE_NODE_LOOPBACK_TUNNEL` is `0` or `false`.
 */
export function loopbackTunnelEnabled(): boolean {
  const value = process.env.SUPERONE_NODE_LOOPBACK_TUNNEL?.trim().toLowerCase()
  return value !== '0' && value !== 'false'
}

export function resolveNodeHome(override?: string): string {
  return override || process.env.SUPERONE_NODE_HOME || join(resolveSuperoneHome(), 'node')
}

export function resolveRuntimeConfig(partial: Partial<NodeRuntimeConfig> = {}): NodeRuntimeConfig {
  return {
    nodeHome: resolveNodeHome(partial.nodeHome),
    bindHost: partial.bindHost || process.env.SUPERONE_NODE_HOST || DEFAULT_BIND_HOST,
    bindPort: partial.bindPort ?? Number(process.env.SUPERONE_NODE_PORT || DEFAULT_BIND_PORT),
    label: partial.label,
  }
}

export function nodePaths(nodeHome: string) {
  return {
    nodeHome,
    environmentId: join(nodeHome, 'environment-id'),
    stateDb: join(nodeHome, 'state.sqlite'),
    configJson: join(nodeHome, 'config.json'),
    secretsDir: join(nodeHome, 'secrets'),
    instanceKey: join(nodeHome, 'secrets', 'instance.key'),
    /** Roster-signing key. A CLI node stores this in a file and mesh commands say so. */
    rosterKey: join(nodeHome, 'secrets', 'roster.key'),
    meshRoster: join(nodeHome, 'secrets', 'mesh-roster.json'),
    /** AES key for provider API secrets at rest (not the ed25519 instance key). */
    providerSecretsKey: join(nodeHome, 'secrets', 'provider-secrets.key'),
    logsDir: join(nodeHome, 'logs'),
    runtimeJson: join(nodeHome, 'runtime.json'),
    /**
     * Touched by `harness enable` in another process. The running node watches
     * this file and pushes `harness_catalog_changed` when the advertised set changes.
     */
    harnessCatalogStamp: join(nodeHome, 'harness-catalog.stamp'),
    /** Session sync zone root — mirrors the desktop's `<userData>/sync` layout. */
    syncRoot: join(nodeHome, 'sync'),
  }
}

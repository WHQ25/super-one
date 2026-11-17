import { join } from 'node:path'

/** On-disk layout used by node identity (environment id, instance key, binding). */
export function nodeIdentityPaths(nodeHome: string) {
  return {
    nodeHome,
    environmentId: join(nodeHome, 'environment-id'),
    secretsDir: join(nodeHome, 'secrets'),
    instanceKey: join(nodeHome, 'secrets', 'instance.key'),
    /** Roster-signing key. On a CLI node this is a file, not a keychain item. */
    rosterKey: join(nodeHome, 'secrets', 'roster.key'),
    meshRoster: join(nodeHome, 'secrets', 'mesh-roster.json'),
    /** Root of per-pairing secrets for the encrypted node channel. */
    channelRoot: join(nodeHome, 'secrets', 'channel-root.key'),
    logsDir: join(nodeHome, 'logs'),
  }
}

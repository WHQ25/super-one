import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'

/**
 * Who opened a connection to a loopback listener. Chromium's SOCKS client
 * cannot authenticate, so the loopback proxy (`loopback-proxy.ts`) serves only
 * sockets opened by this OS user: any other local account could otherwise
 * reach a remote node's loopback ports through it. Linux reads the kernel's
 * TCP tables and macOS asks `lsof`; a connection whose owner cannot be read is
 * refused. Other platforms have no owner lookup and are not checked.
 */

export interface ConnectionEnd {
  address: string
  port: number
}

const PROC_TCP_TABLES = ['/proc/net/tcp', '/proc/net/tcp6']
const LSOF_PATH = '/usr/sbin/lsof'
const OWNER_LOOKUP_TIMEOUT_MS = 2_000

/** A dual-stack socket reports an IPv4 peer as `::ffff:a.b.c.d`; the lookups print it plain. */
function plainAddress(address: string): string {
  return address.replace(/^::ffff:/i, '')
}

/** `HEXIP:HEXPORT` as the kernel prints an IPv4 end, in the tcp and the tcp6 table. */
function procEnds(end: ConnectionEnd): string[] {
  const v4 = end.address
    .split('.')
    .reverse()
    .map((octet) => Number(octet).toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase()
  const port = end.port.toString(16).padStart(4, '0').toUpperCase()
  return [`${v4}:${port}`, `0000000000000000FFFF0000${v4}:${port}`]
}

/**
 * The uid of the socket whose local end is `client` and remote end is
 * `listener`, from `/proc/net/tcp*`. Rows read
 * `sl local_address rem_address st queues timer retransmits uid …`.
 */
export function procConnectionOwner(tables: readonly string[], client: ConnectionEnd, listener: ConnectionEnd): number | undefined {
  const clientEnds = procEnds(client)
  const listenerEnds = procEnds(listener)
  for (const table of tables) {
    for (const line of table.split('\n').slice(1)) {
      const [, local, remote, , , , , uid] = line.trim().split(/\s+/)
      if (local && remote && clientEnds.includes(local.toUpperCase()) && listenerEnds.includes(remote.toUpperCase())) {
        return Number(uid)
      }
    }
  }
  return undefined
}

/**
 * The uid of the client's socket in `lsof -F un` output: a process is
 * `p<pid>` then `u<uid>`, each of its sockets `n<local>-><remote>`. Without
 * root `lsof` lists this user's processes only, so another user's client has
 * no row.
 */
export function lsofConnectionOwner(output: string, client: ConnectionEnd, listener: ConnectionEnd): number | undefined {
  const socket = `n${client.address}:${client.port}->${listener.address}:${listener.port}`
  let owner: number | undefined
  for (const raw of output.split('\n')) {
    const line = raw.trim()
    if (line.startsWith('p')) owner = undefined
    else if (line.startsWith('u')) owner = Number(line.slice(1))
    else if (line === socket) return owner
  }
  return undefined
}

export interface PeerOwnerDeps {
  platform: NodeJS.Platform
  uid: number | undefined
  readTable(path: string): Promise<string>
  lsof(args: string[]): Promise<string>
}

const defaultDeps: PeerOwnerDeps = {
  platform: process.platform,
  uid: process.getuid?.(),
  readTable: (path) => readFile(path, 'utf8').catch(() => ''),
  lsof: (args) =>
    new Promise((resolve) => {
      execFile(LSOF_PATH, args, { timeout: OWNER_LOOKUP_TIMEOUT_MS, windowsHide: true }, (_err, stdout) => resolve(stdout ?? ''))
    }),
}

/** Whether the peer of an accepted loopback socket runs as this OS user. */
export async function isOwnLoopbackPeer(
  socket: { remoteAddress?: string; remotePort?: number; localAddress?: string; localPort?: number },
  deps: PeerOwnerDeps = defaultDeps,
): Promise<boolean> {
  if (deps.platform !== 'linux' && deps.platform !== 'darwin') return true
  const { remoteAddress, remotePort, localAddress, localPort } = socket
  if (deps.uid === undefined || !remoteAddress || !remotePort || !localAddress || !localPort) return false
  const client = { address: plainAddress(remoteAddress), port: remotePort }
  const listener = { address: plainAddress(localAddress), port: localPort }
  const owner = deps.platform === 'linux'
    ? procConnectionOwner(await Promise.all(PROC_TCP_TABLES.map(deps.readTable)), client, listener)
    : lsofConnectionOwner(await deps.lsof(['-nP', `-iTCP@${client.address}:${client.port}`, '-F', 'un']), client, listener)
  return owner !== undefined && owner === deps.uid
}

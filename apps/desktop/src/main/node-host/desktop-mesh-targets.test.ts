import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { generateEd25519KeyPair } from '@superone/runtime/crypto/crypto-util'
import { addMeshMember, createMesh } from '@superone/runtime/mesh'
import { bindMeshClient, recordMeshPeerReport, resetMeshPeerLinksForTests } from '@superone/runtime/mesh/peer-links'
import { loadOrCreateIdentity } from '@superone/runtime/server/identity'
import { createSqliteHostActionStore, HostActionChannel } from '@superone/runtime/session'
import { desktopMeshTargets } from './desktop-mesh-targets'

const dirs: string[] = []
const cleanup: Array<() => void> = []
afterEach(() => {
  for (const run of cleanup.splice(0)) run()
  resetMeshPeerLinksForTests()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** A desktop session host in a mesh with a desktop that dialed in and bound, and a node with no report. */
function desktopHost() {
  const nodeHome = mkdtempSync(join(tmpdir(), 'superone-desktop-targets-'))
  dirs.push(nodeHome)
  createMesh(nodeHome, { name: 'desktop', kind: 'desktop' })
  const studio = generateEd25519KeyPair()
  const node = generateEd25519KeyPair()
  addMeshMember(nodeHome, { key: studio.fingerprint, publicKey: studio.publicKeyRaw.toString('hex'), environmentId: 'env-studio', name: 'studio', kind: 'desktop' })
  addMeshMember(nodeHome, { key: node.fingerprint, publicKey: node.publicKeyRaw.toString('hex'), environmentId: 'env-node', name: 'node', kind: 'node' })
  bindMeshClient(nodeHome, 'studio-pairing', studio.fingerprint)
  recordMeshPeerReport(nodeHome, studio.fingerprint, { offered: ['browser'], granted: ['browser'] })

  const identity = loadOrCreateIdentity(nodeHome)
  const upsertMeshSession = vi.fn(() => ({ clientSessionId: 'unclaimed' }))
  const db = new Database(':memory:')
  const store = createSqliteHostActionStore(db)
  // A local desktop session: no controller, as `DesktopSessionHost` reads its row.
  const channel = new HostActionChannel({
    store,
    session: () => ({ controllerClientSessionId: null, hostActionCapabilityVersion: 1, hostActionToolGroups: [], closed: false, streaming: false }),
    meshTargets: desktopMeshTargets({
      nodeHome,
      identity,
      experimentalMeshEnabled: () => true,
      auth: { upsertMeshSession, meshSessionHold: () => null },
    }),
  })
  cleanup.push(() => { channel.shutdown('test'); db.close() })
  return { channel, store, upsertMeshSession }
}

describe('desktop session host mesh targets', () => {
  it('queue a local session\'s targeted call for the client session the member bound', async () => {
    const { channel, store, upsertMeshSession } = desktopHost()
    const settled = channel.request({ sessionId: 'local-1', toolName: 'browser_snapshot', toolGroup: 'superone', args: { environmentId: 'env-studio' } })
    settled.catch(() => {})

    expect(store.listOutstanding('studio-pairing').map((row) => row.sessionId)).toEqual(['local-1'])
    expect(upsertMeshSession).not.toHaveBeenCalled()
  })

  it('refuse a member that has not reported offering the capability, queueing nothing', async () => {
    const { channel, store } = desktopHost()
    await expect(channel.request({ sessionId: 'local-1', toolName: 'browser_snapshot', toolGroup: 'superone', args: { environmentId: 'env-node' } }))
      .rejects.toMatchObject({ code: 'forbidden' })
    expect(store.listOutstanding('unclaimed')).toEqual([])
  })
})

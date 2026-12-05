import { hostname } from 'node:os'
import { app } from 'electron'
import { openNodeDatabase } from '@superone/runtime/db/database'
import { resolveMeshDbPath } from '@superone/runtime/mesh/db-path'
import { replaceCapabilityGrants } from '@superone/runtime/mesh/grants'
import {
  createMesh,
  forgetMeshProfile,
  handoverMesh,
  leaveMesh,
  meshStatus,
  removeMeshMember,
  switchMeshProfile,
} from '@superone/runtime/mesh/store'
import { loadOrCreateIdentity } from '@superone/runtime/server/identity'
import type {
  MeshAdmitEvent,
  MeshAdmitSession,
  MeshDevicesSnapshot,
  MeshJoinInput,
} from '@superone/shared/mesh/devices-view'
import { readAppSettings } from '../app-settings-service'
import { extractJsonObject } from '../environment/ssh-bootstrap'
import {
  buildCliMeshJoinCommand,
  cancelActiveMeshAdmit,
  openDesktopMeshAdmitRoom,
  runDesktopMeshJoin,
} from './desktop-mesh-admit'
import { installDesktopMeshHooks } from './desktop-roster-keystore'
import { readMeshDevicesView } from './mesh-devices-view'
import { setMeshMemberBlocks, writeMeshDisabledCapabilities } from '@superone/runtime/mesh/local-limits'
import { currentDesktopDomain, ensureNodeHost, reconcileNodeHost } from './node-host-controller'
import { desktopNodeHostPaths } from './paths'

function localDesktopName(): string {
  return hostname().replace(/\.local$/i, '')
}

function desktopMeshNodeHome(): string {
  installDesktopMeshHooks()
  return desktopNodeHostPaths(app.getPath('userData')).nodeHome
}

function assertMeshFeatureEnabled(): void {
  if (readAppSettings().experimentalMeshEnabled !== true) {
    throw new Error('Device Mesh is disabled in settings')
  }
}

export function getDesktopMeshDevicesView(): MeshDevicesSnapshot {
  if (readAppSettings().experimentalMeshEnabled !== true) {
    return { inMesh: false, roster: [], grants: [], dictation: [] }
  }
  return readMeshDevicesView(desktopMeshNodeHome(), localDesktopName())
}

export async function ensureDesktopMesh(): Promise<MeshDevicesSnapshot> {
  if (readAppSettings().experimentalMeshEnabled !== true) {
    return { inMesh: false, roster: [], grants: [], dictation: [] }
  }
  const nodeHome = desktopMeshNodeHome()
  const name = localDesktopName()
  if (!meshStatus(nodeHome).inMesh) {
    createMesh(nodeHome, { name, kind: 'desktop' })
  }
  await ensureNodeHost().catch(() => {})
  return readMeshDevicesView(nodeHome, name)
}

export async function createDesktopMesh(): Promise<MeshDevicesSnapshot> {
  assertMeshFeatureEnabled()
  const nodeHome = desktopMeshNodeHome()
  const name = localDesktopName()
  createMesh(nodeHome, { name, kind: 'desktop' })
  await ensureNodeHost().catch(() => {})
  return readMeshDevicesView(nodeHome, name)
}

export async function leaveDesktopMesh(): Promise<MeshDevicesSnapshot> {
  assertMeshFeatureEnabled()
  cancelActiveMeshAdmit()
  const nodeHome = desktopMeshNodeHome()
  const name = localDesktopName()
  leaveMesh(nodeHome)
  await reconcileNodeHost().catch(() => {})
  return readMeshDevicesView(nodeHome, name)
}

export function setDesktopMeshGrants(input: {
  memberFingerprint: string
  originMember?: string
  grants: Array<{ capability: string; scope?: Record<string, unknown> | null }>
}): MeshDevicesSnapshot {
  assertMeshFeatureEnabled()
  const nodeHome = desktopMeshNodeHome()
  const identity = loadOrCreateIdentity(nodeHome)
  const result = replaceCapabilityGrants(nodeHome, {
    memberFingerprint: String(input.memberFingerprint ?? ''),
    ...(typeof input.originMember === 'string' && input.originMember ? { originMember: input.originMember } : {}),
    grants: Array.isArray(input.grants) ? input.grants : [],
  }, identity.publicKeyFingerprint)
  if (!result.ok) throw new Error(result.reason ?? 'Could not update grants')
  return readMeshDevicesView(nodeHome, localDesktopName())
}

export async function removeDesktopMeshMember(memberFingerprint: string): Promise<MeshDevicesSnapshot> {
  assertMeshFeatureEnabled()
  const nodeHome = desktopMeshNodeHome()
  const key = String(memberFingerprint ?? '').toLowerCase()
  const status = meshStatus(nodeHome)
  const target = status.members?.find((member) => member.key === key)
  if (!target) throw new Error('Member not found in mesh')
  removeMeshMember(nodeHome, { key, epoch: target.epoch })
  currentDesktopDomain()?.auth.revokeClientSession(`mesh:${key}`)
  await reconcileNodeHost().catch(() => {})
  return readMeshDevicesView(nodeHome, localDesktopName())
}

export function setDesktopMeshMemberSuspended(memberFingerprint: string, suspended: boolean): MeshDevicesSnapshot {
  assertMeshFeatureEnabled()
  const nodeHome = desktopMeshNodeHome()
  const key = String(memberFingerprint ?? '').toLowerCase()
  const domain = currentDesktopDomain()
  if (domain) {
    domain.auth.setMeshSessionHold(key, { suspended })
  } else {
    const db = openNodeDatabase(resolveMeshDbPath(nodeHome))
    try {
      const existing = db.prepare(`SELECT client_session_id FROM mesh_client_sessions WHERE member_fingerprint = ?`).get(key)
      if (existing) {
        db.prepare(`UPDATE mesh_client_sessions SET suspended = ? WHERE member_fingerprint = ?`).run(suspended ? 1 : 0, key)
      } else if (suspended) {
        const now = Date.now()
        db.prepare(
          `INSERT INTO mesh_client_sessions (client_session_id, member_fingerprint, public_key_pem, kind, suspended, paused, created_at, last_used_at)
           VALUES (?, ?, '', 'node', 1, 0, ?, ?)`,
        ).run(crypto.randomUUID(), key, now, now)
      }
    } finally {
      db.close()
    }
  }
  return readMeshDevicesView(nodeHome, localDesktopName())
}

export function setDesktopMeshDisabledCapabilities(disabled: readonly string[]): MeshDevicesSnapshot {
  assertMeshFeatureEnabled()
  const nodeHome = desktopMeshNodeHome()
  writeMeshDisabledCapabilities(nodeHome, disabled)
  return readMeshDevicesView(nodeHome, localDesktopName())
}

export function setDesktopMeshMemberBlocks(memberFingerprint: string, blocked: readonly string[]): MeshDevicesSnapshot {
  assertMeshFeatureEnabled()
  const nodeHome = desktopMeshNodeHome()
  setMeshMemberBlocks(nodeHome, memberFingerprint, blocked)
  return readMeshDevicesView(nodeHome, localDesktopName())
}

export async function switchDesktopMeshProfile(meshId: string): Promise<MeshDevicesSnapshot> {
  assertMeshFeatureEnabled()
  cancelActiveMeshAdmit()
  const nodeHome = desktopMeshNodeHome()
  switchMeshProfile(nodeHome, meshId)
  await reconcileNodeHost().catch(() => {})
  return readMeshDevicesView(nodeHome, localDesktopName())
}

export function forgetDesktopMeshProfile(meshId: string): MeshDevicesSnapshot {
  assertMeshFeatureEnabled()
  const nodeHome = desktopMeshNodeHome()
  forgetMeshProfile(nodeHome, meshId)
  return readMeshDevicesView(nodeHome, localDesktopName())
}

async function openAdmitRoom(opts: {
  relayUrl: string
  onEvent: (event: MeshAdmitEvent) => void
}): Promise<ReturnType<typeof openDesktopMeshAdmitRoom>> {
  assertMeshFeatureEnabled()
  const nodeHome = desktopMeshNodeHome()
  if (!meshStatus(nodeHome).inMesh) {
    createMesh(nodeHome, { name: localDesktopName(), kind: 'desktop' })
  }
  await ensureNodeHost().catch(() => {})
  return openDesktopMeshAdmitRoom({
    nodeHome,
    relayUrl: opts.relayUrl,
    onEvent: opts.onEvent,
    onAdmitted: () => {
      void ensureNodeHost().catch(() => {})
    },
  })
}

export async function startDesktopMeshAdmit(opts: {
  relayUrl: string
  onEvent: (event: MeshAdmitEvent) => void
}): Promise<MeshAdmitSession> {
  return (await openAdmitRoom(opts)).session
}

/**
 * Add SSH Host: admit a node this desktop added over SSH by running
 * `superone mesh join` there with a fresh room and code.
 */
export async function joinSshNodeToDesktopMesh(opts: {
  relayUrl: string
  connectionId: string
}): Promise<MeshDevicesSnapshot> {
  let settle: { resolve: () => void; reject: (error: Error) => void } | null = null
  const admitted = new Promise<void>((resolve, reject) => { settle = { resolve, reject } })
  admitted.catch(() => {})
  const { invite } = await openAdmitRoom({
    relayUrl: opts.relayUrl,
    onEvent: (event) => {
      if (event.type === 'admitted') settle?.resolve()
      else settle?.reject(new Error(event.message || `join ${event.reason}`))
    },
  })
  try {
    const { getEnvironmentHost } = await import('../environment')
    const host = getEnvironmentHost()
    const name = host.connections.listKnown().find((k) => k.connectionId === opts.connectionId)?.label
    const result = await host.runOnSshNode(opts.connectionId, (node) =>
      buildCliMeshJoinCommand(invite, { ...node, ...(name ? { name } : {}) }))
    if (result.code !== 0) {
      const reply = extractJsonObject(result.stdout)
      const message = typeof reply?.message === 'string' ? reply.message : result.stderr.trim()
      throw new Error(message || `superone mesh join exited with code ${result.code}`)
    }
    await admitted
  } catch (error) {
    cancelActiveMeshAdmit()
    throw error
  }
  return readMeshDevicesView(desktopMeshNodeHome(), localDesktopName())
}

export function cancelDesktopMeshAdmit(): void {
  cancelActiveMeshAdmit()
}

export async function joinDesktopMesh(input: MeshJoinInput): Promise<MeshDevicesSnapshot> {
  assertMeshFeatureEnabled()
  cancelActiveMeshAdmit()
  const nodeHome = desktopMeshNodeHome()
  const name = localDesktopName()
  // A mesh this desktop is in is replaced only once the join commits (`replaceMeshDocument`).
  await runDesktopMeshJoin({ nodeHome, localName: name, input })
  await ensureNodeHost().catch(() => {})
  return readMeshDevicesView(nodeHome, name)
}

export function handoverDesktopMesh(toFingerprint: string): MeshDevicesSnapshot {
  assertMeshFeatureEnabled()
  const nodeHome = desktopMeshNodeHome()
  const key = String(toFingerprint ?? '').toLowerCase()
  const status = meshStatus(nodeHome)
  const target = status.members?.find((member) => member.key === key)
  if (!target) throw new Error('Member not found in mesh')
  if (!target.rosterKey) throw new Error('Target member must be an admin with a roster key')
  handoverMesh(nodeHome, { to: key, toRosterKey: target.rosterKey })
  return readMeshDevicesView(nodeHome, localDesktopName())
}

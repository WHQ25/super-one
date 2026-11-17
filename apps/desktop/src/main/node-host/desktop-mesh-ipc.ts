import { hostname } from 'node:os'
import { app } from 'electron'
import { replaceCapabilityGrants } from '@superone/runtime/mesh/grants'
import { createMesh, leaveMesh, meshStatus, removeMeshMember } from '@superone/runtime/mesh/store'
import { loadOrCreateIdentity } from '@superone/runtime/server/identity'
import type { MeshDevicesSnapshot } from '@superone/shared/mesh/devices-view'
import { readAppSettings } from '../app-settings-service'
import { installDesktopMeshHooks } from './desktop-roster-keystore'
import { readMeshDevicesView } from './mesh-devices-view'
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
  const nodeHome = desktopMeshNodeHome()
  const name = localDesktopName()
  leaveMesh(nodeHome)
  await reconcileNodeHost().catch(() => {})
  return readMeshDevicesView(nodeHome, name)
}

export function setDesktopMeshGrants(input: {
  memberFingerprint: string
  grants: Array<{ capability: string; scope?: Record<string, unknown> | null }>
}): MeshDevicesSnapshot {
  assertMeshFeatureEnabled()
  const nodeHome = desktopMeshNodeHome()
  const identity = loadOrCreateIdentity(nodeHome)
  const result = replaceCapabilityGrants(nodeHome, {
    memberFingerprint: String(input.memberFingerprint ?? ''),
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

import { hostname } from 'node:os'
import { app } from 'electron'
import { openNodeDatabase } from '@superone/runtime/db/database'
import { resolveMeshDbPath } from '@superone/runtime/mesh/db-path'
import { writeMeshGrants } from '@superone/runtime/mesh/delegations'
import { signMoveJoins, signMoveLeaves, runInstructedJoin, type MeshMoveInstruction } from '@superone/runtime/mesh/move'
import {
  createMesh,
  forgetMeshProfile,
  handoverMesh,
  leaveMesh,
  listMeshProfiles,
  meshStatus,
  readActiveMeshMeta,
  removeMeshMember,
  setMeshMemberAdmin,
  switchMeshProfile,
  writeActiveMeshMeta,
} from '@superone/runtime/mesh/store'
import { reachableOnlyThrough, relayLinks, type MeshLink } from '@superone/shared/mesh/route-choice'
import { loadOrCreateIdentity } from '@superone/runtime/server/identity'
import type {
  MeshAdmitEvent,
  MeshAdmitSession,
  MeshDevicesSnapshot,
  MeshJoinInput,
  MeshLeaveMode,
  MeshLeavePreview,
  MeshRemoteGrants,
} from '@superone/shared/mesh/devices-view'
import { readAppSettings } from '../app-settings-service'
import { extractJsonObject } from '../environment/ssh-bootstrap'
import {
  buildCliMeshJoinCommand,
  cancelActiveMeshAdmit,
  desktopJoinOptions,
  openDesktopMeshAdmitRoom,
  parseMeshJoinInput,
  runDesktopMeshJoin,
} from './desktop-mesh-admit'
import { installDesktopMeshHooks } from './desktop-roster-keystore'
import { readMeshDevicesView } from './mesh-devices-view'
import { setMeshMemberBlocks, writeMeshDisabledCapabilities } from '@superone/runtime/mesh/local-limits'
import { currentDesktopDomain, ensureNodeHost, reconcileNodeHost } from './node-host-controller'
import { desktopNodeHostPaths } from './paths'

type MeshLanPairRegister = (
  channelId: string,
  tempKeyHex: string,
  onFrame: (
    frame: { type: string; body?: Record<string, unknown> },
    reply: (type: string, body?: Record<string, unknown>) => void,
  ) => void,
) => () => void

let meshLanBridge: {
  getLanEndpoints: () => string[]
  getTailscaleEndpoints?: () => string[]
  registerLanPair: MeshLanPairRegister
  onMeshChanged?: () => void
} | null = null

export function configureMeshLanBridge(bridge: {
  getLanEndpoints: () => string[]
  getTailscaleEndpoints?: () => string[]
  registerLanPair: MeshLanPairRegister
  onMeshChanged?: () => void
}): void {
  meshLanBridge = bridge
}

function localDesktopName(): string {
  return hostname().replace(/\.local$/i, '')
}

function desktopMeshNodeHome(): string {
  installDesktopMeshHooks()
  return desktopNodeHostPaths(app.getPath('userData')).nodeHome
}

/** Tell connected members what this desktop now offers and grants them. */
function resyncMeshPeers(restart = false): void {
  void import('../environment/environment-host')
    .then(({ getEnvironmentHost }) => {
      const host = getEnvironmentHost()
      // Profiles share a node home, but never a member channel.
      if (restart) host.memberLinks.stop()
      host.syncMeshPeers()
    })
    .catch(() => {})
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
  meshLanBridge?.onMeshChanged?.()
  return readMeshDevicesView(nodeHome, name)
}

export async function createDesktopMesh(): Promise<MeshDevicesSnapshot> {
  assertMeshFeatureEnabled()
  const nodeHome = desktopMeshNodeHome()
  const name = localDesktopName()
  createMesh(nodeHome, { name, kind: 'desktop' })
  await ensureNodeHost().catch(() => {})
  meshLanBridge?.onMeshChanged?.()
  return readMeshDevicesView(nodeHome, name)
}

async function environmentHost() {
  return (await import('../environment')).getEnvironmentHost()
}

/** Ask each member, over this desktop's connection to it, to take one step of a move; failures name the member. */
async function moveMembers(
  members: ReadonlyArray<{ key: string; name: string; environmentId: string }>,
  instructions: readonly MeshMoveInstruction[],
  step: (instruction: MeshMoveInstruction) => Record<string, unknown>,
): Promise<{ done: Map<string, unknown>; failed: string[] }> {
  const host = await environmentHost()
  const done = new Map<string, unknown>()
  const failed: string[] = []
  await Promise.all(instructions.map(async (instruction) => {
    const member = members.find((row) => row.key === instruction.member)
    if (!member) return
    try {
      done.set(member.key, await host.rpcToEnvironment(member.environmentId, 'mesh.move', step(instruction)))
    } catch {
      failed.push(member.name)
    }
  }))
  return { done, failed }
}

/**
 * Links this desktop knows about: relay links between members that own a
 * relay room (desktops, and nodes whose entry names a relay) or can reach one
 * (phones), and this desktop's own connections over LAN, Tailscale or SSH.
 */
async function knownMeshLinks(nodeHome: string): Promise<{ links: MeshLink[]; members: string[]; self: string }> {
  const status = meshStatus(nodeHome)
  const self = loadOrCreateIdentity(nodeHome).publicKeyFingerprint
  const members = status.members ?? []
  const links = relayLinks(members.map((member) => {
    const relayRoom = member.kind === 'desktop' || member.routes.length > 0
    return { key: member.key, relayRoom, relayAccess: relayRoom || member.kind === 'phone' }
  }))
  const paths = (await environmentHost()).connectedEnvironmentPaths()
  for (const member of members) {
    const path = paths.get(member.environmentId)
    if (path) links.push({ a: self, b: member.key, kind: path === 'direct' ? 'lan' : path })
  }
  return { links, members: members.map((member) => member.key), self }
}

/** What leaving the active mesh does: who the rest cannot reach without this desktop, and who it brought. */
export async function previewDesktopMeshLeave(): Promise<MeshLeavePreview> {
  assertMeshFeatureEnabled()
  const nodeHome = desktopMeshNodeHome()
  const status = meshStatus(nodeHome)
  const nameOf = (key: string) => status.members?.find((member) => member.key === key)?.name ?? key.slice(0, 8)
  const { links, members, self } = await knownMeshLinks(nodeHome)
  const brought = (readActiveMeshMeta(nodeHome).brought ?? []).filter((key) => members.includes(key))
  return {
    unreachable: reachableOnlyThrough(links, members, self).map(nameOf),
    brought: brought.map(nameOf),
    returnsTo: listMeshProfiles(nodeHome)[0]?.ownerName ?? null,
  }
}

export async function leaveDesktopMesh(mode: MeshLeaveMode = 'alone'): Promise<MeshDevicesSnapshot> {
  assertMeshFeatureEnabled()
  cancelActiveMeshAdmit()
  const nodeHome = desktopMeshNodeHome()
  const name = localDesktopName()
  const returnTo = listMeshProfiles(nodeHome)[0]?.meshId
  let notMoved: string[] = []
  if (mode === 'with-brought' && returnTo) {
    // The brought members switch back first, while this desktop still answers in the mesh they leave.
    const members = meshStatus(nodeHome).members ?? []
    const moved = await moveMembers(members, signMoveLeaves(nodeHome, returnTo), (instruction) => ({ step: 'leave', instruction }))
    notMoved = moved.failed
  }
  leaveMesh(nodeHome)
  resyncMeshPeers(true)
  await reconcileNodeHost().catch(() => {})
  return { ...readMeshDevicesView(nodeHome, name), ...(notMoved.length ? { notMoved } : {}) }
}

/** The owner makes a member an admin, or an admin a plain member. */
export function setDesktopMeshMemberAdmin(memberFingerprint: string, admin: boolean): MeshDevicesSnapshot {
  assertMeshFeatureEnabled()
  const nodeHome = desktopMeshNodeHome()
  setMeshMemberAdmin(nodeHome, String(memberFingerprint ?? '').toLowerCase(), admin)
  return readMeshDevicesView(nodeHome, localDesktopName())
}

/** An admin phone's instruction to join another mesh, run here alone. */
export async function runInstructedDesktopJoin(instruction: MeshMoveInstruction): Promise<void> {
  if (readAppSettings().experimentalMeshEnabled !== true) throw new Error('Device Mesh is disabled in settings')
  cancelActiveMeshAdmit()
  const nodeHome = desktopMeshNodeHome()
  await runInstructedJoin(nodeHome, instruction, desktopJoinOptions(localDesktopName()))
  resyncMeshPeers(true)
  await ensureNodeHost().catch(() => {})
}

export function setDesktopMeshGrants(input: {
  memberFingerprint: string
  originMember?: string
  grants: Array<{ capability: string; scope?: Record<string, unknown> | null }>
}): MeshDevicesSnapshot {
  assertMeshFeatureEnabled()
  const nodeHome = desktopMeshNodeHome()
  const identity = loadOrCreateIdentity(nodeHome)
  // A change is told to connected members by the offers watch (`mesh-peer-sync.ts`).
  const result = writeMeshGrants(nodeHome, {
    memberFingerprint: String(input.memberFingerprint ?? ''),
    ...(typeof input.originMember === 'string' && input.originMember ? { originMember: input.originMember } : {}),
    grants: Array.isArray(input.grants) ? input.grants : [],
  }, identity.publicKeyFingerprint)
  if (!result.ok) throw new Error(result.reason ?? 'Could not update grants')
  return readMeshDevicesView(nodeHome, localDesktopName())
}

function remoteMember(memberFingerprint: string) {
  const nodeHome = desktopMeshNodeHome()
  const key = String(memberFingerprint ?? '').toLowerCase()
  const member = meshStatus(nodeHome).members?.find((row) => row.key === key)
  if (!member) throw new Error('Member not found in mesh')
  return { nodeHome, member, self: loadOrCreateIdentity(nodeHome).publicKeyFingerprint }
}

async function remoteLink(environmentId: string) {
  const { getEnvironmentHost } = await import('../environment/environment-host')
  const link = getEnvironmentHost().meshMemberLink(environmentId)
  if (!link) throw new Error('This device is not connected to that member')
  return link
}

function remoteGrantsView(raw: unknown, self: string, memberName: string): MeshRemoteGrants {
  const body = (raw && typeof raw === 'object' ? raw : {}) as {
    grants?: Array<{ memberFingerprint?: string; originMember?: string; capability: string; scope?: Record<string, unknown> | null; writtenBy?: string }>
    limits?: { disabledCapabilities?: string[] }
  }
  const grants = (body.grants ?? [])
    .filter((grant) => grant.memberFingerprint?.toLowerCase() === self && !grant.originMember)
    .map((grant) => ({
      member: localDesktopName(),
      memberFingerprint: self,
      capability: grant.capability,
      scope: grant.scope ? JSON.stringify(grant.scope) : null,
      writtenBy: grant.writtenBy === self ? localDesktopName() : memberName,
    }))
  return { grants, disabledCapabilities: body.limits?.disabledCapabilities ?? [] }
}

/** What a connected member grants this desktop, read on that member. */
export async function readDesktopMeshRemoteGrants(memberFingerprint: string): Promise<MeshRemoteGrants> {
  assertMeshFeatureEnabled()
  const { member, self } = remoteMember(memberFingerprint)
  const link = await remoteLink(member.environmentId)
  return remoteGrantsView(await link.rpc('access.listGrants', {}), self, member.name)
}

/** Replace what a connected member grants this desktop, under this desktop's pairing authorization on that member. */
export async function setDesktopMeshRemoteGrants(input: {
  memberFingerprint: string
  grants: Array<{ capability: string; scope?: Record<string, unknown> | null }>
}): Promise<MeshRemoteGrants> {
  assertMeshFeatureEnabled()
  const { member, self } = remoteMember(input.memberFingerprint)
  const link = await remoteLink(member.environmentId)
  const result = await link.rpc('access.setGrants', {
    memberFingerprint: self,
    grants: Array.isArray(input.grants) ? input.grants : [],
  }) as { ok?: boolean; reason?: string }
  if (result?.ok === false) throw new Error(result.reason ?? 'Could not update grants')
  resyncMeshPeers()
  return remoteGrantsView(await link.rpc('access.listGrants', {}), self, member.name)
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
  resyncMeshPeers()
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
  resyncMeshPeers()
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
  resyncMeshPeers(true)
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
  kind?: 'phone' | 'desktop'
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
    ...(opts.kind ? { kind: opts.kind } : {}),
    ...(meshLanBridge ? {
      lanEndpoints: meshLanBridge.getLanEndpoints(),
      tailscaleEndpoints: meshLanBridge.getTailscaleEndpoints?.() ?? [],
      registerLanPair: meshLanBridge.registerLanPair,
    } : {}),
    onEvent: opts.onEvent,
    onAdmitted: () => {
      resyncMeshPeers()
      void ensureNodeHost().catch(() => {})
    },
  })
}

export async function startDesktopMeshAdmit(opts: {
  relayUrl: string
  kind?: 'phone' | 'desktop'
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

/**
 * Join another mesh, carrying the selected members of the active one.
 * Each carried member signs its own
 * request; it switches once the new mesh admitted it, before this desktop does.
 */
export async function joinDesktopMesh(input: MeshJoinInput): Promise<MeshDevicesSnapshot> {
  assertMeshFeatureEnabled()
  cancelActiveMeshAdmit()
  const nodeHome = desktopMeshNodeHome()
  const name = localDesktopName()
  const carry = new Set((input.carry ?? []).map((key) => String(key).toLowerCase()))
  const members = (meshStatus(nodeHome).members ?? []).filter((member) => carry.has(member.key))
  const notMoved: string[] = []
  let prepared = new Map<string, unknown>()
  let instructions: MeshMoveInstruction[] = []
  if (members.length > 0) {
    const invite = parseMeshJoinInput(input)
    instructions = signMoveJoins(nodeHome, members.map((member) => member.key), {
      meshId: invite.meshId,
      roomId: invite.channelId,
      code: invite.code,
    })
    const asked = await moveMembers(members, instructions, (instruction) => ({ step: 'prepare', instruction }))
    prepared = asked.done
    notMoved.push(...asked.failed)
  }
  const committed: string[] = []
  // A mesh this desktop is in is archived only once the join commits (`replaceMeshDocument`).
  await runDesktopMeshJoin({
    nodeHome,
    localName: name,
    input,
    carried: [...prepared.values()].map((reply) => (reply as { request: never }).request),
    beforeApply: async ({ document, adminFingerprint }) => {
      const ready = instructions.filter((instruction) => prepared.has(instruction.member))
      const moved = await moveMembers(members, ready, (instruction) => ({ step: 'commit', instruction, document, adminFingerprint }))
      committed.push(...moved.done.keys())
      notMoved.push(...moved.failed)
    },
  })
  if (committed.length > 0) writeActiveMeshMeta(nodeHome, { brought: committed })
  resyncMeshPeers(true)
  await ensureNodeHost().catch(() => {})
  return { ...readMeshDevicesView(nodeHome, name), ...(notMoved.length ? { notMoved } : {}) }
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

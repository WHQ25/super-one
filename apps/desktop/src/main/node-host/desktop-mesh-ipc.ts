import { hostname } from 'node:os'
import { app } from 'electron'
import { openNodeDatabase } from '@superone/runtime/db/database'
import { resolveMeshDbPath } from '@superone/runtime/mesh/db-path'
import { writeMeshGrants } from '@superone/runtime/mesh/delegations'
import { signMoveJoins, signMoveLeaves, runInstructedJoin, type MeshMoveInstruction } from '@superone/runtime/mesh/move'
import {
  createPersonalMesh,
  forgetMeshProfile,
  forgetPersonalMesh,
  handoverMesh,
  inAnyMesh,
  leaveMesh,
  leavePersonalMesh,
  listMeshProfiles,
  meshHomeById,
  meshStatus,
  readActiveMeshMeta,
  removeMeshMember,
  returnToPersonalMesh,
  setMeshMemberAdmin,
  setMeshMemberController,
  setPersonalMeshWorker,
  switchMeshProfile,
  writeActiveMeshMeta,
} from '@superone/runtime/mesh/store'
import { isPersonalMeshHome, keptPersonalMeshHome, onlineMeshHomes } from '@superone/runtime/mesh/homes'
import { meshMemberConnected } from '@superone/runtime/mesh/peer-links'
import { republishMeshRouteHints } from '@superone/runtime/mesh/route-hints'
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
  MeshRoles,
} from '@superone/shared/mesh/devices-view'
import { readAppSettings } from '../app-settings-service'
import { t } from '../i18n'
import { extractJsonObject } from '../environment/ssh-bootstrap'
import {
  buildCliMeshJoinCommand,
  cancelActiveMeshAdmit,
  desktopJoinOptions,
  desktopRelayRoutes,
  openDesktopMeshAdmitRoom,
  parseMeshJoinInput,
  runDesktopMeshJoin,
  setActiveMeshAdmitController,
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
  getRelayUrl?: () => string
  registerLanPair: MeshLanPairRegister
  onMeshChanged?: () => void | Promise<void>
  connectedPhones?: () => string[]
} | null = null

export function configureMeshLanBridge(bridge: {
  getLanEndpoints: () => string[]
  getTailscaleEndpoints?: () => string[]
  getRelayUrl?: () => string
  registerLanPair: MeshLanPairRegister
  onMeshChanged?: () => void | Promise<void>
  /** Keys of the mesh phones connected now. */
  connectedPhones?: () => string[]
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

const NO_MESH: MeshDevicesSnapshot = { inMesh: false, roster: [], grants: [], dictation: [] }

/** The mesh the Devices page was last given, by id; every mesh stays online whichever it is. */
let selectedMeshId: string | null = null

/** What the Devices page shows: the selected mesh, else the first this desktop is in. */
function selectedMeshView(): MeshDevicesSnapshot {
  const nodeHome = desktopMeshNodeHome()
  const selected = selectedMeshId ? meshHomeById(nodeHome, selectedMeshId) : null
  const home = selected ?? onlineMeshHomes(nodeHome).find((id) => meshStatus(id).inMesh) ?? nodeHome
  const connected = new Set(meshLanBridge?.connectedPhones?.() ?? [])
  const view = readMeshDevicesView(home, localDesktopName(), (member) =>
    member.kind === 'phone' ? connected.has(member.key) : meshMemberConnected(home, member.key))
  selectedMeshId = view.meshId ?? null
  return view
}

/** Home of the mesh the Devices page shows, for a change made there. It is never another one, also when this desktop left that mesh since. */
function selectedMeshHome(): string {
  if (!selectedMeshId) selectedMeshView()
  const home = meshHomeById(desktopMeshNodeHome(), selectedMeshId ?? undefined)
  if (!home) throw new Error('This desktop is no longer in the mesh shown')
  return home
}

/** The mesh slot managed meshes share, for what only they have. */
function managedMeshHome(): string {
  return desktopMeshNodeHome()
}

export function getDesktopMeshDevicesView(): MeshDevicesSnapshot {
  return readAppSettings().experimentalMeshEnabled === true ? selectedMeshView() : NO_MESH
}

/** Show another mesh on the Devices page. */
export function selectDesktopMesh(meshId: string): MeshDevicesSnapshot {
  assertMeshFeatureEnabled()
  cancelActiveMeshAdmit()
  selectedMeshId = meshId.toLowerCase()
  return selectedMeshView()
}

export async function ensureDesktopMesh(): Promise<MeshDevicesSnapshot> {
  if (readAppSettings().experimentalMeshEnabled !== true) return NO_MESH
  if (!inAnyMesh(desktopMeshNodeHome())) return createDesktopMesh()
  await ensureNodeHost().catch(() => {})
  await meshLanBridge?.onMeshChanged?.()
  return selectedMeshView()
}

/** Create a personal mesh next to the ones this desktop is in, and show it. */
export async function createDesktopMesh(name?: string, relayUrl?: string): Promise<MeshDevicesSnapshot> {
  assertMeshFeatureEnabled()
  const meshName = name?.trim() || t('settings.remote.mesh.selector.defaultName')
  const routes = desktopRelayRoutes(relayUrl || meshLanBridge?.getRelayUrl?.())
  const { status } = createPersonalMesh(desktopMeshNodeHome(), {
    meshName,
    name: localDesktopName(),
    ...(routes.length > 0 ? { routes } : {}),
  })
  selectedMeshId = status.meshId ?? null
  await meshesChanged()
  return selectedMeshView()
}

/** This desktop joined, left or returned to a mesh: what runs for the meshes it is in follows. */
async function meshesChanged(): Promise<void> {
  resyncMeshPeers()
  await ensureNodeHost().catch(() => {})
  await reconcileNodeHost().catch(() => {})
  await meshLanBridge?.onMeshChanged?.()
}

/** Give a device of the shown personal mesh the controller role, or take it away. */
export function setDesktopMeshMemberController(memberFingerprint: string, controller: boolean): MeshDevicesSnapshot {
  assertMeshFeatureEnabled()
  setMeshMemberController(selectedMeshHome(), String(memberFingerprint ?? '').toLowerCase(), controller)
  resyncMeshPeers()
  return selectedMeshView()
}

/** Let the controllers of the shown personal mesh use this desktop, or stop it. */
export function setDesktopMeshWorker(worker: boolean): MeshDevicesSnapshot {
  assertMeshFeatureEnabled()
  const home = selectedMeshHome()
  setPersonalMeshWorker(home, worker)
  republishMeshRouteHints(home)
  resyncMeshPeers()
  return selectedMeshView()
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
      done.set(member.key, await host.rpcInMesh(member.environmentId, managedMeshHome(), 'mesh.move', step(instruction)))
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
  const nodeHome = managedMeshHome()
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
  const selected = selectedMeshHome()
  if (isPersonalMeshHome(selected)) {
    leavePersonalMesh(selected)
    await meshesChanged()
    return selectedMeshView()
  }
  const nodeHome = managedMeshHome()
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
  return { ...selectedMeshView(), ...(notMoved.length ? { notMoved } : {}) }
}

/** The owner makes a member an admin, or an admin a plain member. */
export function setDesktopMeshMemberAdmin(memberFingerprint: string, admin: boolean): MeshDevicesSnapshot {
  assertMeshFeatureEnabled()
  const nodeHome = managedMeshHome()
  setMeshMemberAdmin(nodeHome, String(memberFingerprint ?? '').toLowerCase(), admin)
  return selectedMeshView()
}

/** An admin phone's instruction to join another mesh, run here alone. */
export async function runInstructedDesktopJoin(instruction: MeshMoveInstruction): Promise<void> {
  if (readAppSettings().experimentalMeshEnabled !== true) throw new Error('Device Mesh is disabled in settings')
  cancelActiveMeshAdmit()
  const nodeHome = desktopMeshNodeHome()
  await runInstructedJoin(nodeHome, instruction, desktopJoinOptions(localDesktopName(), meshLanBridge?.getRelayUrl?.()))
  resyncMeshPeers(true)
  await ensureNodeHost().catch(() => {})
  await meshLanBridge?.onMeshChanged?.()
}

export function setDesktopMeshGrants(input: {
  memberFingerprint: string
  originMember?: string
  grants: Array<{ capability: string; scope?: Record<string, unknown> | null }>
}): MeshDevicesSnapshot {
  assertMeshFeatureEnabled()
  const nodeHome = selectedMeshHome()
  const identity = loadOrCreateIdentity(nodeHome)
  // A change is told to connected members by the offers watch (`mesh-peer-sync.ts`).
  const result = writeMeshGrants(nodeHome, {
    memberFingerprint: String(input.memberFingerprint ?? ''),
    ...(typeof input.originMember === 'string' && input.originMember ? { originMember: input.originMember } : {}),
    grants: Array.isArray(input.grants) ? input.grants : [],
  }, identity.publicKeyFingerprint)
  if (!result.ok) throw new Error(result.reason ?? 'Could not update grants')
  return selectedMeshView()
}

function remoteMember(memberFingerprint: string) {
  const nodeHome = selectedMeshHome()
  const key = String(memberFingerprint ?? '').toLowerCase()
  const member = meshStatus(nodeHome).members?.find((row) => row.key === key)
  if (!member) throw new Error('Member not found in mesh')
  return { nodeHome, member, self: loadOrCreateIdentity(nodeHome).publicKeyFingerprint }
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
  const { nodeHome, member, self } = remoteMember(memberFingerprint)
  const host = await environmentHost()
  return remoteGrantsView(await host.rpcInMesh(member.environmentId, nodeHome, 'access.listGrants'), self, member.name)
}

/** Replace what a connected member grants this desktop, under this desktop's pairing authorization on that member. */
export async function setDesktopMeshRemoteGrants(input: {
  memberFingerprint: string
  grants: Array<{ capability: string; scope?: Record<string, unknown> | null }>
}): Promise<MeshRemoteGrants> {
  assertMeshFeatureEnabled()
  const { nodeHome, member, self } = remoteMember(input.memberFingerprint)
  const host = await environmentHost()
  const result = await host.rpcInMesh(member.environmentId, nodeHome, 'access.setGrants', {
    memberFingerprint: self,
    grants: Array.isArray(input.grants) ? input.grants : [],
  }) as { ok?: boolean; reason?: string }
  if (result?.ok === false) throw new Error(result.reason ?? 'Could not update grants')
  resyncMeshPeers()
  return remoteGrantsView(await host.rpcInMesh(member.environmentId, nodeHome, 'access.listGrants'), self, member.name)
}

export async function removeDesktopMeshMember(memberFingerprint: string): Promise<MeshDevicesSnapshot> {
  assertMeshFeatureEnabled()
  const nodeHome = selectedMeshHome()
  const key = String(memberFingerprint ?? '').toLowerCase()
  const status = meshStatus(nodeHome)
  const target = status.members?.find((member) => member.key === key)
  if (!target) throw new Error('Member not found in mesh')
  removeMeshMember(nodeHome, { key, epoch: target.epoch })
  currentDesktopDomain()?.auth.revokeClientSession(`mesh:${key}`)
  resyncMeshPeers()
  await reconcileNodeHost().catch(() => {})
  return selectedMeshView()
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
  return selectedMeshView()
}

export function setDesktopMeshDisabledCapabilities(disabled: readonly string[]): MeshDevicesSnapshot {
  assertMeshFeatureEnabled()
  const nodeHome = selectedMeshHome()
  writeMeshDisabledCapabilities(nodeHome, disabled)
  return selectedMeshView()
}

export function setDesktopMeshMemberBlocks(memberFingerprint: string, blocked: readonly string[]): MeshDevicesSnapshot {
  assertMeshFeatureEnabled()
  const nodeHome = selectedMeshHome()
  setMeshMemberBlocks(nodeHome, memberFingerprint, blocked)
  return selectedMeshView()
}

export async function switchDesktopMeshProfile(meshId: string): Promise<MeshDevicesSnapshot> {
  assertMeshFeatureEnabled()
  cancelActiveMeshAdmit()
  const personal = keptPersonalMeshHome(desktopMeshNodeHome(), meshId)
  selectedMeshId = meshId.toLowerCase()
  if (personal) {
    returnToPersonalMesh(personal)
    await meshesChanged()
    return selectedMeshView()
  }
  const nodeHome = managedMeshHome()
  switchMeshProfile(nodeHome, meshId)
  resyncMeshPeers(true)
  await reconcileNodeHost().catch(() => {})
  return selectedMeshView()
}

export function forgetDesktopMeshProfile(meshId: string): MeshDevicesSnapshot {
  assertMeshFeatureEnabled()
  const personal = keptPersonalMeshHome(desktopMeshNodeHome(), meshId)
  if (personal) {
    forgetPersonalMesh(personal)
    return selectedMeshView()
  }
  const nodeHome = managedMeshHome()
  forgetMeshProfile(nodeHome, meshId)
  return selectedMeshView()
}

async function openAdmitRoom(opts: {
  relayUrl: string
  kind?: 'phone' | 'desktop'
  controller?: boolean
  onEvent: (event: MeshAdmitEvent) => void
}): Promise<ReturnType<typeof openDesktopMeshAdmitRoom>> {
  assertMeshFeatureEnabled()
  if (!inAnyMesh(desktopMeshNodeHome())) await createDesktopMesh(undefined, opts.relayUrl)
  else await ensureNodeHost().catch(() => {})
  const nodeHome = selectedMeshHome()
  return openDesktopMeshAdmitRoom({
    nodeHome,
    relayUrl: opts.relayUrl,
    ...(opts.kind ? { kind: opts.kind } : {}),
    ...(opts.controller === undefined ? {} : { controller: opts.controller }),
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
  /** Personal mesh: the host's roles; it is only a worker unless chosen otherwise. */
  roles?: MeshRoles
}): Promise<MeshDevicesSnapshot> {
  let settle: { resolve: () => void; reject: (error: Error) => void } | null = null
  const admitted = new Promise<void>((resolve, reject) => { settle = { resolve, reject } })
  admitted.catch(() => {})
  const { invite } = await openAdmitRoom({
    relayUrl: opts.relayUrl,
    ...(opts.roles ? { controller: opts.roles.controller } : {}),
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
      buildCliMeshJoinCommand(invite, { ...node, ...(name ? { name } : {}), ...(opts.roles ? { worker: opts.roles.worker } : {}) }))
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
  return selectedMeshView()
}

export function setDesktopMeshAdmitController(controller: boolean): void {
  setActiveMeshAdmitController(controller)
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
  const nodeHome = managedMeshHome()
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
  let joined: string | null = null
  const committed: string[] = []
  // A mesh this desktop is in is archived only once the join commits (`replaceMeshDocument`).
  await runDesktopMeshJoin({
    nodeHome,
    localName: localDesktopName(),
    input,
    relayUrl: meshLanBridge?.getRelayUrl?.(),
    carried: [...prepared.values()].map((reply) => (reply as { request: never }).request),
    beforeApply: async ({ document, adminFingerprint }) => {
      joined = document.meshId
      const ready = instructions.filter((instruction) => prepared.has(instruction.member))
      const moved = await moveMembers(members, ready, (instruction) => ({ step: 'commit', instruction, document, adminFingerprint }))
      committed.push(...moved.done.keys())
      notMoved.push(...moved.failed)
    },
  })
  selectedMeshId = joined
  if (committed.length > 0) writeActiveMeshMeta(nodeHome, { brought: committed })
  await meshesChanged()
  return { ...selectedMeshView(), ...(notMoved.length ? { notMoved } : {}) }
}

export function handoverDesktopMesh(toFingerprint: string): MeshDevicesSnapshot {
  assertMeshFeatureEnabled()
  const nodeHome = managedMeshHome()
  const key = String(toFingerprint ?? '').toLowerCase()
  const status = meshStatus(nodeHome)
  const target = status.members?.find((member) => member.key === key)
  if (!target) throw new Error('Member not found in mesh')
  if (!target.rosterKey) throw new Error('Target member must be an admin with a roster key')
  handoverMesh(nodeHome, { to: key, toRosterKey: target.rosterKey })
  return selectedMeshView()
}

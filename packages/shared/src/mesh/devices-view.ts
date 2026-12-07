export type MeshDevicePresence = 'online' | 'offline' | 'needs-upgrade' | 'suspended'
export type MeshRoutePath = 'lan' | 'tailscale' | 'relay' | 'ssh' | 'direct'

export interface MeshDevice {
  id: string
  key?: string
  name: string
  kind: 'desktop' | 'node' | 'phone'
  presence: MeshDevicePresence
  entry?: boolean
  throughEntry?: boolean
  admin?: boolean
  owner?: boolean
  epoch?: number
  suspended?: boolean
  rosterKey?: string
  routePath?: MeshRoutePath | null
  viaKey?: string
  viaName?: string
  offeredCapabilities?: string[]
}

export interface MeshGrantRow {
  member: string
  memberFingerprint?: string
  capability: string
  scope: string | null
  fullTrust?: boolean
  writtenBy: string
  /**
   * Set on a step this device passes on from another member. `path` names the
   * members it goes through, provider first and the receiver last. `held` is
   * false when this device holds no chain that covers the step now, so the
   * receiver is offered nothing by it.
   */
  passedOn?: { origin: string; originKey?: string; path: string; held?: boolean }
}

/** A capability this device holds from another member by a verified chain, and may pass on. */
export interface MeshHeldCapability {
  origin: string
  originKey: string
  /** A capability id, or `*` for everything that member passes on. */
  capability: string
  scope: string | null
  /** Members it is passed on through, provider first and this device last. Calls take the same way. */
  path: string[]
  pathKeys: string[]
  /** False while the link to the member that passes it on is closed. */
  reachable: boolean
}

/** What a connected member grants this device, read and written on that member. */
export interface MeshRemoteGrants {
  grants: MeshGrantRow[]
  /** Capabilities that member switched off for everyone; they stay locked. */
  disabledCapabilities: string[]
}

/** A mesh this device was in and can return to without a code (docs/proposals/device-mesh.md §5.1). */
export interface MeshProfileView {
  meshId: string
  ownerName?: string
  memberCount: number
  archivedAt: number
}

export type MeshLeaveMode = 'alone' | 'with-brought'

/** What leaving the active mesh would do (docs/proposals/device-mesh.md §5.2). */
export interface MeshLeavePreview {
  /** Members the rest of the mesh reaches only through this device. */
  unreachable: string[]
  /** Members this device carried in, which can leave with it. */
  brought: string[]
  /** Owner of the mesh this device returns to; null when it returns to none. */
  returnsTo: string | null
}

export interface MeshAdmitSession {
  /** Phone QR: carries the code, since scanning in front of this screen is the confirmation. */
  qrUrl: string
  /** Shareable desktop link without the code; the code is typed on the joining desktop. */
  inviteUrl: string
  code: string
  channelId: string
  relayUrl: string
}

export type MeshAdmitEvent =
  | { type: 'admitted'; key: string }
  | { type: 'failed'; reason: 'expired' | 'rejected' | 'error'; message?: string }

export interface MeshJoinInput {
  /** Members of the active mesh to carry along; each must be reachable and accept the move. */
  carry?: string[]
  inviteUrl?: string
  relayUrl?: string
  channelId?: string
  tempKeyHex?: string
  meshId?: string
  code?: string
}

export interface MeshAdminRemoval {
  admin: string
  admitted: string[]
  removed: string[]
}

export interface MeshHandover {
  from: string
  to: string
}

export interface MeshPendingRemoval {
  device: string
  confirmed: string[]
  waiting: string[]
}

export interface MeshActivityEntry {
  id?: string
  directCaller: string
  /** Members the caller says the call came through before it, first caller first. */
  reported: string[]
  /**
   * Members between this device and the caller, in the order the capability
   * was passed on, when the caller was served on a signed chain this device
   * checked. Absent or empty when it was served on its own grant.
   */
  verified?: string[]
  capability?: string
  method?: string
}

/** One activity entry as a line: who called, the chain this device checked, and the chain the caller reported. */
export function meshActivityLine(entry: MeshActivityEntry, copy: { direct: string; reported: string; verified: string }): string {
  const chain = (label: string, members: readonly string[] | undefined) => members?.length ? ` ${label}: ${members.join(' → ')}.` : ''
  return `${copy.direct} ${entry.directCaller}.${chain(copy.verified, entry.verified)}${chain(copy.reported, entry.reported)}`
}

export interface MeshDictationChoice {
  id: string
  name: string
  kind: 'local' | 'member'
  available: boolean
  reason?: string
}

export interface MeshDeniedCapability {
  capability: string
  provider: string
  reason: string
}

export type MeshAdmissionStep = 'create' | 'join' | 'confirm'
export type MeshAdmissionState = 'ready' | 'error' | 'expired-code'

export interface MeshAdmissionView {
  step: MeshAdmissionStep
  state: MeshAdmissionState
  code?: string
  qrUrl?: string
  message?: string
}

export type MeshToolFileState = 'deferred' | 'stopped' | 'retry-required'

export interface MeshDevicesSnapshot {
  inMesh?: boolean
  meshId?: string
  selfKey?: string
  isOwner?: boolean
  isAdmin?: boolean
  frozen?: boolean
  warning?: string
  disabledCapabilities?: string[]
  /** Capabilities this device blocks for one member, by member key; no grant or admin lifts them. */
  memberBlocks?: Record<string, string[]>
  /** Archived meshes, most recent first. */
  profiles?: MeshProfileView[]
  /** Members a join or leave tried to move and could not; set only on that action's reply. */
  notMoved?: string[]
  selectedDictationId?: string
  roster: MeshDevice[]
  grants: MeshGrantRow[]
  /** What this device holds from other members and may pass on. */
  held?: MeshHeldCapability[]
  dictation: MeshDictationChoice[]
  activity?: MeshActivityEntry[]
}

export interface MeshToolFileRow {
  id: string
  deviceName: string
  fileName: string
  state: MeshToolFileState
}

export interface WorkspaceSession {
  id: string
  title: string
  repoIdentity: string
  projectName: string
  deviceId: string
  deviceName: string
  deviceOnline: boolean
}

export interface WorkspaceGroupRow {
  id: string
  title: string
  deviceName?: string
}

export interface WorkspaceGroup {
  key: string
  title: string
  deviceState: 'online' | 'offline' | 'mixed'
  rows: WorkspaceGroupRow[]
}

function deviceState(online: boolean[]): WorkspaceGroup['deviceState'] {
  if (online.every(Boolean)) return 'online'
  if (online.every((value) => !value)) return 'offline'
  return 'mixed'
}

function rowOf(session: WorkspaceSession): WorkspaceGroupRow {
  return {
    id: session.id,
    title: session.title,
    ...(session.deviceOnline ? {} : { deviceName: session.deviceName }),
  }
}

export function groupWorkspace(rows: readonly WorkspaceSession[], mode: 'project' | 'device'): WorkspaceGroup[] {
  const groups = new Map<string, WorkspaceSession[]>()
  for (const row of rows) {
    const key = mode === 'project' ? row.repoIdentity : row.deviceId
    const list = groups.get(key) ?? []
    list.push(row)
    groups.set(key, list)
  }
  return [...groups.entries()]
    .map(([key, sessions]) => {
      const first = sessions[0]!
      return {
        key,
        title: mode === 'project' ? first.projectName : first.deviceName,
        deviceState: deviceState(sessions.map((session) => session.deviceOnline)),
        rows: sessions.map(rowOf),
      }
    })
    .sort((left, right) => left.title.localeCompare(right.title) || left.key.localeCompare(right.key))
}

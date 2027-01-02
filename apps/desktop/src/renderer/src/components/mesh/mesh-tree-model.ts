import type { EnvironmentListItem } from '@superone/shared/environment'
import type { NodeLinkPath } from '@superone/shared/environment/node-route'
import type { NodeHostController, PairedDevice } from '@superone/shared/agent-types'
import type { MeshDevice, MeshDevicesSnapshot, MeshGrantRow } from '@superone/shared/mesh/devices-view'
import { isLoopbackEnvironment } from '../settings/environments/EnvironmentsPage'

export type MeshTreeNodeKind =
  | 'self'
  | 'mesh-member'
  | 'mesh-passed-on'
  | 'legacy-phone'
  | 'legacy-controller'
  | 'legacy-environment'

export type MeshDeviceCategory = 'desktop' | 'node' | 'phone'

export function resolveDeviceCategory(node: MeshTreeNode): MeshDeviceCategory {
  if (node.nodeKind === 'self') return 'desktop'
  if (node.nodeKind === 'legacy-phone' || node.member?.kind === 'phone' || node.deviceKind === 'phone') {
    return 'phone'
  }
  if (
    node.nodeKind === 'mesh-passed-on'
    || node.member?.kind === 'node'
    || (node.nodeKind === 'legacy-environment' && node.channelLabel !== 'Desktop')
    || node.deviceKind === 'node'
    || node.deviceKind === 'server'
  ) {
    return 'node'
  }
  return 'desktop'
}

export interface MeshTreeNode {
  id: string
  nodeKind: MeshTreeNodeKind
  name: string
  deviceKind: 'desktop' | 'phone' | 'node' | 'mac' | 'pc' | 'linux' | 'server'
  online: boolean
  suspended?: boolean
  needsUpgrade?: boolean
  routePath?: NodeLinkPath | null
  owner?: boolean
  admin?: boolean
  fingerprint?: string
  rosterKey?: string
  epoch?: number
  viaName?: string
  grants: MeshGrantRow[]
  passedOnGrants: MeshGrantRow[]
  member?: MeshDevice
  pairedPhone?: PairedDevice
  controller?: NodeHostController
  environment?: EnvironmentListItem
  channelLabel?: 'SSH' | 'Tailscale' | 'Desktop' | 'Lab'
  /** Set for the devices of a personal mesh. `worker` is absent while the device has not said. */
  roles?: { controller: boolean; worker?: boolean }
  /** Personal mesh: who may use whom, between the device and this one. */
  control?: { ofSelf: boolean; bySelf: boolean }
  children: MeshTreeNode[]
}

export interface ReachableDeviceTree {
  root: MeshTreeNode
  allNodes: Map<string, MeshTreeNode>
  totalReachableCount: number
}

function osToDeviceKind(os: string | null | undefined, fallback: MeshTreeNode['deviceKind']): MeshTreeNode['deviceKind'] {
  if (os === 'darwin') return 'mac'
  if (os === 'linux') return 'linux'
  if (os === 'win32') return 'pc'
  return fallback
}

function environmentChannelLabel(item: EnvironmentListItem): MeshTreeNode['channelLabel'] {
  if (isLoopbackEnvironment(item)) return 'Lab'
  const preferred =
    item.endpointProfiles.find((p) => p.endpointId === item.preferredEndpointId) ??
    item.endpointProfiles[0]
  if (preferred?.kind === 'ssh-forward') return 'SSH'
  if (preferred?.kind === 'tailscale') return 'Tailscale'
  return 'Desktop'
}

export function buildReachableDeviceTree(input: {
  hostname: string
  platform: string
  mesh: MeshDevicesSnapshot
  pairedDevices: PairedDevice[]
  controllers: NodeHostController[]
  environments: EnvironmentListItem[]
}): ReachableDeviceTree {
  const { mesh, pairedDevices, controllers, environments } = input
  const selfMember = mesh.roster.find((m) => m.key === mesh.selfKey || m.entry) ?? null
  const localEnv = environments.find((e) => e.kind === 'local' || e.connectionId === 'local') ?? null
  const remoteEnvs = environments.filter((e) => e.kind !== 'local' && e.connectionId !== 'local')
  const envById = new Map<string, EnvironmentListItem>()
  for (const env of remoteEnvs) {
    if (env.environmentId) envById.set(env.environmentId, env)
    envById.set(env.connectionId, env)
  }

  const personal = mesh.meshType === 'personal'
  const selfRoles = personal
    ? { controller: selfMember?.controller === true, worker: selfMember?.worker === true }
    : undefined
  const rolesOf = (member: MeshDevice): Pick<MeshTreeNode, 'roles' | 'control'> => {
    if (!selfRoles) return {}
    const controller = member.controller === true
    const worker = member.kind === 'phone' ? false : member.worker
    return {
      roles: { controller, ...(worker === undefined ? {} : { worker }) },
      control: { ofSelf: controller && selfRoles.worker, bySelf: selfRoles.controller && worker !== false },
    }
  }

  const matchedEnvIds = new Set<string>()
  const memberNodeByKey = new Map<string, MeshTreeNode>()
  const directChildren: MeshTreeNode[] = []

  const grantsByMember = new Map<string, MeshGrantRow[]>()
  const passedOnByMember = new Map<string, MeshGrantRow[]>()
  for (const grant of mesh.grants) {
    const key = (grant.memberFingerprint ?? '').toLowerCase()
    if (!key) continue
    if (grant.passedOn) {
      const list = passedOnByMember.get(key) ?? []
      list.push(grant)
      passedOnByMember.set(key, list)
    } else {
      const list = grantsByMember.get(key) ?? []
      list.push(grant)
      grantsByMember.set(key, list)
    }
  }

  const otherMembers = mesh.roster.filter((member) => member !== selfMember && member.key !== mesh.selfKey)
  for (const member of otherMembers) {
    const memberKey = (member.key ?? member.id).toLowerCase()
    const matchedEnv = envById.get(member.id) ?? null
    if (matchedEnv) matchedEnvIds.add(matchedEnv.connectionId)
    const liveFromEnv = matchedEnv
      ? matchedEnv.state === 'connected' || matchedEnv.state === 'synchronizing'
      : member.presence === 'online'
    const node: MeshTreeNode = {
      id: `mesh:${memberKey}`,
      nodeKind: 'mesh-member',
      name: matchedEnv?.label || member.name,
      deviceKind: matchedEnv
        ? osToDeviceKind(matchedEnv.platform?.os, member.kind)
        : member.kind,
      online: member.presence !== 'suspended' && member.presence !== 'offline' && liveFromEnv,
      suspended: member.suspended === true || member.presence === 'suspended',
      needsUpgrade: member.presence === 'needs-upgrade',
      routePath: member.routePath ?? (matchedEnv?.activePath ?? null),
      owner: member.owner,
      admin: member.admin,
      fingerprint: member.key,
      rosterKey: member.rosterKey,
      epoch: member.epoch,
      viaName: member.viaName,
      grants: grantsByMember.get(memberKey) ?? [],
      passedOnGrants: passedOnByMember.get(memberKey) ?? [],
      member,
      ...rolesOf(member),
      ...(matchedEnv ? { environment: matchedEnv } : {}),
      children: [],
    }
    memberNodeByKey.set(memberKey, node)
  }

  const nestedKeys = new Set<string>()
  for (const member of otherMembers) {
    const memberKey = (member.key ?? member.id).toLowerCase()
    const node = memberNodeByKey.get(memberKey)
    if (!node) continue
    const viaKey = member.viaKey?.toLowerCase()
    if (viaKey && viaKey !== memberKey && memberNodeByKey.has(viaKey)) {
      memberNodeByKey.get(viaKey)!.children.push(node)
      nestedKeys.add(memberKey)
    }
  }

  for (const [key, node] of memberNodeByKey) {
    if (!nestedKeys.has(key)) directChildren.push(node)
  }

  for (const grant of mesh.grants) {
    if (!grant.passedOn) continue
    const originKey = (grant.passedOn.originKey ?? grant.passedOn.origin).toLowerCase()
    const parentKey = (grant.memberFingerprint ?? '').toLowerCase()
    const parentNode = memberNodeByKey.get(parentKey)
    if (!parentNode || originKey === parentKey || memberNodeByKey.has(originKey)) continue
    const childId = `passed:${parentKey}:${originKey}`
    let child = parentNode.children.find((item) => item.id === childId)
    if (!child) {
      child = {
        id: childId,
        nodeKind: 'mesh-passed-on',
        name: grant.passedOn.origin,
        deviceKind: 'node',
        online: parentNode.online,
        viaName: parentNode.name,
        fingerprint: grant.passedOn.originKey,
        grants: [],
        passedOnGrants: [],
        children: [],
      }
      parentNode.children.push(child)
    }
    child.passedOnGrants.push(grant)
  }

  for (const phone of pairedDevices) {
    const node: MeshTreeNode = {
      id: `legacy-phone:${phone.id}`,
      nodeKind: 'legacy-phone',
      name: phone.name,
      deviceKind: 'phone',
      online: phone.online,
      needsUpgrade: phone.needsRepair === true,
      routePath: phone.transport ?? null,
      grants: [],
      passedOnGrants: [],
      pairedPhone: phone,
      children: [],
    }
    directChildren.push(node)
  }

  for (const controller of controllers) {
    const online = controller.path !== null
    const node: MeshTreeNode = {
      id: `legacy-controller:${controller.id}`,
      nodeKind: 'legacy-controller',
      name: controller.label || 'Desktop',
      deviceKind: osToDeviceKind(controller.platform, 'desktop'),
      online,
      routePath: controller.path,
      grants: [],
      passedOnGrants: [],
      controller,
      children: [],
    }
    directChildren.push(node)
  }

  for (const env of remoteEnvs) {
    // Reached through a mesh, yet not in the one shown: it belongs to another mesh's map.
    if (matchedEnvIds.has(env.connectionId) || env.meshOnly) continue
    const live = env.state === 'connected' || env.state === 'synchronizing'
    const channelLabel = environmentChannelLabel(env)
    const node: MeshTreeNode = {
      id: `legacy-env:${env.connectionId}`,
      nodeKind: 'legacy-environment',
      name: env.label,
      deviceKind: channelLabel === 'SSH' ? 'server' : osToDeviceKind(env.platform?.os, 'node'),
      online: live,
      routePath: live ? env.activePath ?? null : null,
      grants: [],
      passedOnGrants: [],
      environment: env,
      channelLabel,
      children: [],
    }
    directChildren.push(node)
  }

  const root: MeshTreeNode = {
    id: 'self',
    nodeKind: 'self',
    name: localEnv?.label || selfMember?.name || input.hostname || 'This Device',
    deviceKind: osToDeviceKind(input.platform, 'desktop'),
    online: true,
    owner: mesh.isOwner === true || selfMember?.owner === true,
    admin: mesh.isAdmin === true || selfMember?.admin === true,
    fingerprint: mesh.selfKey ?? selfMember?.key,
    grants: [],
    passedOnGrants: [],
    member: selfMember ?? undefined,
    ...(selfRoles ? { roles: selfRoles } : {}),
    environment: localEnv ?? undefined,
    children: directChildren,
  }

  const allNodes = new Map<string, MeshTreeNode>()
  const visit = (node: MeshTreeNode) => {
    allNodes.set(node.id, node)
    for (const child of node.children) visit(child)
  }
  visit(root)

  return {
    root,
    allNodes,
    totalReachableCount: Math.max(0, allNodes.size - 1),
  }
}

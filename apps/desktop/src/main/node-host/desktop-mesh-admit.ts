import { generatePairCode, newPairRoomKeys, readPairQr, type PairRoom } from '@superone/relay-client'
import { startMeshAdmit, startMeshJoin, type MeshJoinOptions } from '@superone/runtime/mesh/join'
import { rawPublicKeyFromPem } from '@superone/runtime/mesh/sign'
import { meshStatus } from '@superone/runtime/mesh/store'
import { loadOrCreateIdentity } from '@superone/runtime/server/identity'
import type {
  MeshAdmitEvent,
  MeshAdmitSession,
  MeshJoinInput,
} from '@superone/shared/mesh/devices-view'
import { shellQuote } from '../environment/ssh-bootstrap'
import { openPairRoomSocket } from '../remote/pair-room-socket'

interface ActiveAdmit {
  room: PairRoom<{ key: string; carried: string[] }>
  cancelled: boolean
}

let activeAdmit: ActiveAdmit | null = null

/** What a joining device needs: the pairing room and the confirmation code. */
export interface MeshInvite {
  relayUrl: string
  channelId: string
  tempKeyHex: string
  meshId: string
  code: string
}

/** A `superone://mesh` link. Without `code` it can be shared: the code is typed on the joining device. */
export function buildMeshInviteUrl(input: Omit<MeshInvite, 'code'> & {
  to: string
  serverPublicKeyHex: string
  code?: string
}): string {
  const params = new URLSearchParams({
    channel: input.channelId,
    key: input.tempKeyHex,
    relay: input.relayUrl,
    mesh: input.meshId,
    to: input.to,
    server: input.serverPublicKeyHex,
  })
  if (input.code) params.set('code', input.code)
  return `superone://mesh?${params.toString()}`
}

/** Shell command that joins a CLI node, run over SSH by Add SSH Host. */
export function buildCliMeshJoinCommand(input: MeshInvite, node: {
  remoteExec?: string
  remoteNodeHome?: string
  nodeBinDir?: string
  name?: string
} = {}): string {
  const pathPrefix = node.nodeBinDir ? `export PATH=${shellQuote(node.nodeBinDir)}:$PATH && ` : ''
  const args: Array<[string, string]> = [
    ['--relay', input.relayUrl],
    ['--room', input.channelId],
    ['--temp-key', input.tempKeyHex],
    ['--mesh-id', input.meshId],
    ['--code', input.code],
  ]
  if (node.remoteNodeHome) args.push(['--home', node.remoteNodeHome])
  if (node.name) args.push(['--name', node.name])
  const flags = args.map(([flag, value]) => `${flag} ${shellQuote(value)}`).join(' ')
  return `${pathPrefix}${shellQuote(node.remoteExec || 'superone')} mesh join ${flags}`
}

export function parseMeshJoinInput(input: MeshJoinInput): MeshInvite {
  if (input.inviteUrl?.trim()) {
    const { params, channelId, tempKeyHex, relayUrl } = readPairQr(input.inviteUrl.trim(), 'mesh')
    const meshId = params.get('mesh') ?? ''
    const code = (input.code?.trim() || params.get('code') || '').trim()
    if (!meshId) throw new Error('Invite link is missing the mesh id')
    if (!/^\d{6}$/.test(code)) throw new Error('Confirmation code must be six digits')
    return { relayUrl, channelId, tempKeyHex, meshId, code }
  }
  const relayUrl = input.relayUrl?.trim() ?? ''
  const channelId = input.channelId?.trim() ?? ''
  const tempKeyHex = input.tempKeyHex?.trim() ?? ''
  const meshId = input.meshId?.trim() ?? ''
  const code = input.code?.trim() ?? ''
  if (!relayUrl || !channelId || !tempKeyHex || !meshId) {
    throw new Error('Invite link or room details are required')
  }
  if (!/^\d{6}$/.test(code)) throw new Error('Confirmation code must be six digits')
  return { relayUrl, channelId, tempKeyHex, meshId, code }
}

export function cancelActiveMeshAdmit(): void {
  if (!activeAdmit) return
  activeAdmit.cancelled = true
  activeAdmit.room.cancel()
  activeAdmit = null
}

export function openDesktopMeshAdmitRoom(opts: {
  nodeHome: string
  relayUrl: string
  onEvent: (event: MeshAdmitEvent) => void
  onAdmitted?: (key: string) => void
}): { session: MeshAdmitSession; invite: MeshInvite } {
  cancelActiveMeshAdmit()
  const status = meshStatus(opts.nodeHome)
  if (!status.inMesh || !status.meshId) throw new Error('Not in a mesh')
  const identity = loadOrCreateIdentity(opts.nodeHome)
  const self = status.members?.find((member) => member.key === identity.publicKeyFingerprint)
  if (!self?.owner && !self?.admin) throw new Error('This device cannot admit new members')
  const keys = newPairRoomKeys()
  const code = generatePairCode()
  const serverPublicKeyHex = Buffer.from(rawPublicKeyFromPem(identity.publicKeyPem)).toString('hex')
  const room = startMeshAdmit(opts.nodeHome, {
    relayUrl: opts.relayUrl,
    channelId: keys.channelId,
    tempKeyHex: keys.tempKeyHex,
    code,
    meshId: status.meshId,
    openSocket: openPairRoomSocket,
  })
  const current: ActiveAdmit = { room, cancelled: false }
  activeAdmit = current
  room.done.then(
    ({ key }) => {
      if (activeAdmit === current) activeAdmit = null
      if (current.cancelled) return
      opts.onAdmitted?.(key)
      opts.onEvent({ type: 'admitted', key })
    },
    (error: unknown) => {
      if (activeAdmit === current) activeAdmit = null
      if (current.cancelled) return
      const message = error instanceof Error ? error.message : String(error)
      const reason = /timeout|expired/i.test(message)
        ? 'expired'
        : /reject|match/i.test(message)
          ? 'rejected'
          : 'error'
      opts.onEvent({ type: 'failed', reason, message })
    },
  )
  const invite: MeshInvite = {
    relayUrl: opts.relayUrl,
    channelId: keys.channelId,
    tempKeyHex: keys.tempKeyHex,
    meshId: status.meshId,
    code,
  }
  const link = { ...invite, to: identity.publicKeyFingerprint, serverPublicKeyHex }
  return {
    session: {
      qrUrl: buildMeshInviteUrl(link),
      inviteUrl: buildMeshInviteUrl({ ...link, code: undefined }),
      code,
      channelId: keys.channelId,
      relayUrl: opts.relayUrl,
    },
    invite,
  }
}

/** How this desktop joins a mesh: by name, as a desktop, offering a roster key so the owner can make it an admin. */
export function desktopJoinOptions(localName: string): MeshJoinOptions & { openSocket: typeof openPairRoomSocket } {
  return { name: localName, kind: 'desktop', offerRosterKey: true, openSocket: openPairRoomSocket }
}

export async function runDesktopMeshJoin(opts: {
  nodeHome: string
  localName: string
  input: MeshJoinInput
  carried?: MeshJoinOptions['carried']
  beforeApply?: MeshJoinOptions['beforeApply']
}): Promise<void> {
  const parsed = parseMeshJoinInput(opts.input)
  const room = startMeshJoin(opts.nodeHome, {
    ...parsed,
    ...desktopJoinOptions(opts.localName),
    ...(opts.carried?.length ? { carried: opts.carried } : {}),
    ...(opts.beforeApply ? { beforeApply: opts.beforeApply } : {}),
  })
  await room.done
}

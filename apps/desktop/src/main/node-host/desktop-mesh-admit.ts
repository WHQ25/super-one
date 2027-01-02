import { randomBytes } from 'node:crypto'
import {
  generatePairCode,
  joinOrderedPairRoom,
  newPairRoomKeys,
  orderedPairJoinCandidates,
  parsePairQrEndpoints,
  readPairQr,
  type HostPortEndpoint,
  type PairRoom,
} from '@superone/relay-client'
import { admitMeshJoinFrame, startMeshAdmit, startMeshJoin, type MeshJoinOptions } from '@superone/runtime/mesh/join'
import { relayRouteId } from '@superone/runtime/mesh/route-hints'
import { rawPublicKeyFromPem } from '@superone/runtime/mesh/sign'
import { meshStatus } from '@superone/runtime/mesh/store'
import { loadOrCreateIdentity } from '@superone/runtime/server/identity'
import type {
  MeshAdmitEvent,
  MeshAdmitSession,
  MeshJoinInput,
} from '@superone/shared/mesh/devices-view'
import type { MeshRouteHint, MeshType } from '@superone/shared/mesh/roster-encoding'
import { shellQuote } from '../environment/ssh-bootstrap'
import { openPairRoomSocket } from '../remote/pair-room-socket'

interface ActiveAdmit {
  room: PairRoom<{ key: string; carried: string[] }>
  unregisterLan?: () => void
  cancelled: boolean
  /** Personal mesh: whether the device that joins becomes a controller. */
  controller?: boolean
}

let activeAdmit: ActiveAdmit | null = null

/** What a joining device needs: the pairing room and the confirmation code. */
export interface MeshInvite {
  relayUrl: string
  channelId: string
  tempKeyHex: string
  meshId: string
  code: string
  lans?: HostPortEndpoint[]
  tailscale?: HostPortEndpoint[]
}

/** A `superone://mesh` link. Without `code` it can be shared: the code is typed on the joining device. */
export function buildMeshInviteUrl(input: Omit<MeshInvite, 'code' | 'lans' | 'tailscale'> & {
  to: string
  serverPublicKeyHex: string
  code?: string
  /** Named for a personal mesh, so the joining device can offer its role. The roster it gets back decides. */
  meshType?: MeshType
  lans?: string[]
  tailscale?: string[]
}): string {
  const params = new URLSearchParams({
    channel: input.channelId,
    key: input.tempKeyHex,
    mesh: input.meshId,
    to: input.to,
    server: input.serverPublicKeyHex,
  })
  if (input.relayUrl) params.set('relay', input.relayUrl)
  if (input.code) params.set('code', input.code)
  if (input.meshType === 'personal') params.set('type', 'personal')
  for (const lan of input.lans ?? []) params.append('lan', lan)
  for (const ts of input.tailscale ?? []) params.append('tailscale', ts)
  return `superone://mesh?${params.toString()}`
}

/** Shell command that joins a CLI node, run over SSH by Add SSH Host. */
export function buildCliMeshJoinCommand(input: MeshInvite, node: {
  remoteExec?: string
  remoteNodeHome?: string
  nodeBinDir?: string
  name?: string
  /** Personal mesh: join without the worker role. */
  worker?: boolean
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
  return `${pathPrefix}${shellQuote(node.remoteExec || 'superone')} mesh join ${flags}${node.worker === false ? ' --no-worker' : ''}`
}

export function parseMeshJoinInput(input: MeshJoinInput): MeshInvite {
  if (input.inviteUrl?.trim()) {
    const { params, channelId, tempKeyHex, relayUrl } = readPairQr(input.inviteUrl.trim(), 'mesh')
    const meshId = params.get('mesh') ?? ''
    const code = (input.code?.trim() || params.get('code') || '').trim()
    if (!meshId) throw new Error('Invite link is missing the mesh id')
    if (!/^\d{6}$/.test(code)) throw new Error('Confirmation code must be six digits')
    const { lans, tailscale } = parsePairQrEndpoints(params)
    return {
      relayUrl,
      channelId,
      tempKeyHex,
      meshId,
      code,
      ...(lans.length > 0 ? { lans } : {}),
      ...(tailscale.length > 0 ? { tailscale } : {}),
    }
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

/** The role the device joining now will get; it may change until the device joins. */
export function setActiveMeshAdmitController(controller: boolean): void {
  if (activeAdmit) activeAdmit.controller = controller
}

export function cancelActiveMeshAdmit(): void {
  if (!activeAdmit) return
  activeAdmit.cancelled = true
  activeAdmit.unregisterLan?.()
  activeAdmit.room.cancel()
  activeAdmit = null
}

export function openDesktopMeshAdmitRoom(opts: {
  nodeHome: string
  relayUrl: string
  kind?: 'phone' | 'desktop'
  controller?: boolean
  lanEndpoints?: string[]
  tailscaleEndpoints?: string[]
  registerLanPair?: (
    channelId: string,
    tempKeyHex: string,
    onFrame: (
      frame: { type: string; body?: Record<string, unknown> },
      reply: (type: string, body?: Record<string, unknown>) => void,
    ) => void,
  ) => () => void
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
  const code = opts.kind === 'phone' ? randomBytes(16).toString('hex') : generatePairCode()
  const serverPublicKeyHex = Buffer.from(rawPublicKeyFromPem(identity.publicKeyPem)).toString('hex')
  const meshId = status.meshId
  // Both ways in read the role when the device joins.
  const controller = () => current.controller
  const room = opts.relayUrl
    ? startMeshAdmit(opts.nodeHome, {
        relayUrl: opts.relayUrl,
        channelId: keys.channelId,
        tempKeyHex: keys.tempKeyHex,
        code,
        meshId,
        controller,
        openSocket: openPairRoomSocket,
      })
    : null
  if (!room && !opts.registerLanPair) throw new Error('Relay URL or LAN listener is required')
  const current: ActiveAdmit = {
    room: room ?? { send: () => {}, done: new Promise(() => {}), cancel: () => {} },
    cancelled: false,
    controller: opts.controller,
  }
  activeAdmit = current
  const finishOk = (key: string) => {
    if (current.cancelled) return
    current.cancelled = true
    current.unregisterLan?.()
    if (activeAdmit === current) activeAdmit = null
    room?.cancel()
    opts.onAdmitted?.(key)
    opts.onEvent({ type: 'admitted', key })
  }
  const finishErr = (error: unknown) => {
    if (current.cancelled) return
    current.cancelled = true
    current.unregisterLan?.()
    if (activeAdmit === current) activeAdmit = null
    room?.cancel()
    const message = error instanceof Error ? error.message : String(error)
    const reason = /timeout|expired/i.test(message)
      ? 'expired'
      : /reject|match/i.test(message)
        ? 'rejected'
        : 'error'
    opts.onEvent({ type: 'failed', reason, message })
  }
  if (opts.registerLanPair) {
    current.unregisterLan = opts.registerLanPair(keys.channelId, keys.tempKeyHex, (frame, reply) => {
      if (current.cancelled) return
      const outcome = admitMeshJoinFrame(opts.nodeHome, { channelId: keys.channelId, meshId, code, controller }, frame, reply)
      if (!outcome) return
      if (outcome.ok) finishOk(outcome.value.key)
      else finishErr(outcome.error)
    })
  }
  room?.done.then(
    ({ key }) => finishOk(key),
    (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error)
      // When LAN pairing is also listening, keep it open if only the relay socket failed (e.g. offline/no internet).
      if (current.unregisterLan && /pairing socket/i.test(message)) return
      finishErr(error)
    },
  )
  const invite: MeshInvite = {
    relayUrl: opts.relayUrl,
    channelId: keys.channelId,
    tempKeyHex: keys.tempKeyHex,
    meshId: status.meshId,
    code,
  }
  const link = {
    ...invite,
    to: identity.publicKeyFingerprint,
    serverPublicKeyHex,
    meshType: status.type,
    lans: opts.lanEndpoints,
    tailscale: opts.tailscaleEndpoints,
  }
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

export function desktopRelayRoutes(relayUrl?: string): MeshRouteHint[] {
  const relay = relayUrl ? relayRouteId(relayUrl) : null
  return relay ? [{ url: relay }] : []
}

export function desktopJoinOptions(localName: string, relayUrl?: string): MeshJoinOptions & { openSocket: typeof openPairRoomSocket } {
  const routes = desktopRelayRoutes(relayUrl)
  return {
    name: localName,
    kind: 'desktop',
    offerRosterKey: true,
    openSocket: openPairRoomSocket,
    ...(routes.length > 0 ? { routes } : {}),
  }
}

export async function runDesktopMeshJoin(opts: {
  nodeHome: string
  localName: string
  input: MeshJoinInput
  relayUrl?: string
  carried?: MeshJoinOptions['carried']
  beforeApply?: MeshJoinOptions['beforeApply']
}): Promise<void> {
  const parsed = parseMeshJoinInput(opts.input)
  const candidates = await orderedPairJoinCandidates({
    lans: parsed.lans,
    tailscale: parsed.tailscale,
    relayUrl: parsed.relayUrl,
  })
  const joinOptions = desktopJoinOptions(opts.localName, opts.relayUrl || parsed.relayUrl)
  await joinOrderedPairRoom(candidates, (candidate) => startMeshJoin(opts.nodeHome, {
    ...parsed,
    relayUrl: candidate.url,
    ...joinOptions,
    ...(opts.input.worker === undefined ? {} : { worker: opts.input.worker }),
    ...(opts.carried?.length ? { carried: opts.carried } : {}),
    ...(opts.beforeApply ? { beforeApply: opts.beforeApply } : {}),
  }).done)
}

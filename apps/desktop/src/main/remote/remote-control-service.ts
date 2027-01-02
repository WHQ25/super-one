import type { ChannelEnvelope, PhoneHandshake, PhoneKey, PhoneLinkHost, PhoneMeshAccept } from './phone-link-host'
import type { SecureChannel } from '@superone/relay-client/secure-channel'
import type { PhoneConnection, PhoneLink } from '../node-host/phone-endpoint'
import type { LinkHandshakeInfo, LinkHostInfo } from '@superone/relay-client/phone-link'
import { webcrypto } from 'node:crypto'
import { hostname } from 'node:os'
import WebSocket from 'ws'
import log from '../logger'
import { resolvePairedDeviceDisplayName } from './paired-device-name'
import { variant, variantId } from '../variant'
import type { RemoteDeviceConfig } from '@superone/shared/agent-types'
import { createRelayHeartbeat } from '@superone/shared/relay-heartbeat'

export type { RemoteDeviceConfig }
import { initHighlighter } from '@superone/runtime/stream/delivery/highlight'

/**
 * Machine name published over mDNS. The default variant advertises the bare
 * host name; any other appends its label so a phone can tell two SuperOne
 * installs on one machine apart.
 */
function lanHostLabel(): string {
  const label = variant().displayLabel
  return label ? `${hostname()} (${label})` : hostname()
}
import {
  bytesToHex,
  deriveKeys,
  importRawAesKey,
  encryptPayload,
  decryptPayload,
  computeHmacToken,
  computeRoomId,
} from './remote-control-crypto'
import type { RelayFileKeys } from './relay-file-uploader'
import { LanServer, listLanIpAddresses } from '../lan/lan-server'
import { networkAddressScope } from '@superone/shared/private-network-address'
import { LanAdvertiser } from '../lan/lan-advertiser'
import { createLanFileTokenSigner, deriveFileTokenKeyFromExtractable, type LanFileTokenSigner } from '../lan/lan-file-token'
import type { PhonePushMessage } from '@superone/shared/notification-channels'
import type { RelayPushTicket } from './relay-push'
import { uploadFileToRelay, relayWsToHttp, computeRelayUploadKey, signRelayUploadUrl, downloadAndDecryptRelayFile, deleteRelayFile, type RelayUploadResult, type RelayFileUploadContext } from './relay-file-uploader'

const PAIRING_TIMEOUT_MS = 3 * 60 * 1000
const MAX_RECONNECT_DELAY_MS = 30_000
export { computeTodoItems, countLines, countEditDelta, stripProjectPath, computeToolMeta, computeToolLineDelta, truncateBashOutput, stripEventForRemote, stripMessagesForRemote, parseWorkflowMeta, parseWorkflowTranscriptDir, resolveTodoToolTodos } from './remote-content'


interface PairingSession {
  channelId: string
  aesKey: webcrypto.CryptoKey
  ws: WebSocket | null
  pendingCode: string | null
  pendingMobileDeviceId: string | null
  pendingDeviceName: string | null
  expiryTimer: ReturnType<typeof setTimeout>
}

/** A phone paired with a per-device channel key. Rows without a key must re-pair. */
export interface PairedPhone {
  deviceId: string
  deviceName: string
  keyId: string
  enabled: boolean
}

export interface PairedPhoneLookup {
  byKey(keyId: string): PairedPhone | null
  byId(deviceId: string): PairedPhone | null
}

export interface RemoteControlCallbacks {
  /** Release, protocol generation and canonical environment id, told to each phone in the sealed handshake. */
  hostInfo?: () => LinkHostInfo
  /** Open a phone's protocol connection on a link, on its first protocol frame; null when none is served. */
  openPhoneConnection?: (link: PhoneLink) => PhoneConnection | null
  onClientRegistered?: (info: { deviceName: string; deviceId: string; transport: 'lan' | 'relay'; firstConnect: boolean }) => void
  onClientDisconnected?: (info: { deviceId: string }) => void
  onPairingCodeReceived?: (info: { code: string; deviceName: string }) => void
  onPairingExpired?: () => void
  onPairingConfirmed?: (info: { mobileDeviceId: string; deviceName: string; keyId: string }) => void
  onPairingAlreadyPaired?: (info: { deviceName: string }) => void
  onRelayStatusChanged?: (connected: boolean) => void
  onWebhookRequest?: (frame: Record<string, unknown>) => Promise<Record<string, unknown> | null>
  onWebhookSynced?: (tokens: Record<string, string>) => void
  onLanStatusChanged?: (active: boolean) => void
  onLanUploadProgress?: (info: { savedPath: string; receivedBytes: number; done: boolean; error?: string }) => void
  pairedPhones?: PairedPhoneLookup
  /** Consulted per handshake. Absent until the desktop domain is open. */
  phoneMesh?: () => PhoneMeshAccept | undefined
  /** Whether this desktop is in a personal mesh, whose phones reach it here with Allow Control off. */
  inPersonalMesh?: () => boolean
  /** Active mesh identity fingerprint to advertise over mDNS alongside the pairing room. */
  meshRoomId?: () => string | null
  /** Test seam only; production keeps the shared relay heartbeat cadence. */
  relayHeartbeat?: { intervalMs: number; timeoutMs: number }
}

type DeviceTransport = 'lan' | 'relay'
type ConnectedDevice = { name: string; transports: Set<DeviceTransport> }
/** One phone's channel through the relay; replaced whenever the phone says hello again. */
type RelayLink = {
  handshake: PhoneHandshake
  channel: SecureChannel | null
  device: PhoneKey | null
  /** The phone's protocol connection on this slot, from its first protocol frame. */
  rpc?: PhoneConnection | null
}

/** The channel crypto loads with remote control, never on the startup path. */
let phoneLinkHost: Promise<PhoneLinkHost> | null = null
function loadPhoneLinkHost(): Promise<PhoneLinkHost> {
  return phoneLinkHost ??= import('./phone-link-host')
}

/** Key ids the host issues at pairing: 16 random bytes, hex. */
function newChannelKeyId(): string {
  return bytesToHex(webcrypto.getRandomValues(new Uint8Array(16)).buffer)
}

export class RemoteControlService {
  private relayWs: WebSocket | null = null
  /**
   * The host root (`RemoteDeviceConfig.masterSecret`): it derives every phone's
   * channel secret and the relay room. `channelKeyHex` names the room and
   * authenticates relay file requests; frames are sealed per phone channel.
   */
  private keys: { rootSecret: string; channelKeyHex: string } | null = null
  private relayLinks = new Map<string, RelayLink>()
  private meshRelayLinks = new Map<string, RelayLink>()
  /** Set by `start()`; every path that seals or opens a frame runs after it. */
  private phoneLink: PhoneLinkHost | null = null
  private deviceFileKeys = new Map<string, Promise<RelayFileKeys>>()
  private fileTokenSigner: LanFileTokenSigner | null = null
  private connectedDevices = new Map<string, ConnectedDevice>()
  private lanServer: LanServer | null = null
  private lanAdvertiser: LanAdvertiser | null = null
  private meshLanAdvertiser: LanAdvertiser | null = null
  private meshLanRoomId: string | null = null
  private lanPairHandler: ((ws: WebSocket, channelId: string) => boolean) | null = null
  private currentConfig: RemoteDeviceConfig | null = null
  private starting: Promise<void> = Promise.resolve()
  private pairingSession: PairingSession | null = null

  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private reconnectDelay = 1_000
  private intentionallyClosed = false


  private relayUrl = ''
  private lastLanActive = false


  constructor(
    private readonly defaultRelayUrl: string,
    private readonly callbacks: RemoteControlCallbacks,
  ) {}

  suspend(): void {
    if (!this.currentConfig) return
    this.intentionallyClosed = true
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    this.reconnectDelay = 1_000
    if (this.relayWs) {
      this.relayWs.close(1000, 'system suspend')
      this.relayWs = null
      this.callbacks.onRelayStatusChanged?.(false)
    }
    this.dropRelayLinks()
  }

  resume(): void {
    this.reconnectDelay = 1_000
    if (this.currentConfig) void this.start(this.currentConfig)
  }

  /** Whether paired phones are served: the host's Allow Control. Mesh phones are admitted by their mesh. */
  private servesPairedPhones(): boolean {
    return this.currentConfig?.enabled === true
  }

  getOnlineDevices(): Map<string, { name: string; transport: DeviceTransport }> {
    const online = new Map<string, { name: string; transport: DeviceTransport }>()
    for (const [id, info] of this.connectedDevices) {
      online.set(id, { name: info.name, transport: this.primaryTransport(info) })
    }
    return online
  }

  /**
   * Whether some paired phone can actually receive from this host right now.
   * `connectedDevices` keeps relay entries across a relay outage (the DO
   * re-announces peers on reconnect), so a relay device only counts while the
   * relay socket is open; a LAN device holds its own socket.
   */
  hasReachableDevice(): boolean {
    const relayUp = this.isRelayConnected()
    for (const info of this.connectedDevices.values()) {
      if (info.transports.has('lan') || (relayUp && info.transports.has('relay'))) return true
    }
    return false
  }

  getLanPort(): number | null {
    return this.lanServer?.getPort() ?? null
  }

  async signLanFileUrl(realPath: string, opts: { ttlMs?: number } = {}): Promise<string | null> {
    if (!this.fileTokenSigner) return null
    const port = this.lanServer?.getPort()
    if (!port) return null
    const token = await this.fileTokenSigner.sign(realPath, opts)
    return `http://{lanHost}:${port}/files/${encodeURIComponent(token)}`
  }

  async signLanUploadUrl(savedPath: string, opts: { ttlMs?: number } = {}): Promise<string | null> {
    if (!this.fileTokenSigner) return null
    const port = this.lanServer?.getPort()
    if (!port) return null
    const token = await this.fileTokenSigner.sign(savedPath, { ...opts, mode: 'write' })
    return `http://{lanHost}:${port}/files/upload/${encodeURIComponent(token)}`
  }

  private relayFileContext(deviceId?: string): RelayFileUploadContext {
    if (!this.keys || !this.relayUrl) {
      throw new Error('Relay not connected')
    }
    return {
      roomKeyHex: this.keys.channelKeyHex,
      relayHttpUrl: relayWsToHttp(this.relayUrl),
      ...(deviceId ? { fileKeys: this.fileKeysOf(deviceId) } : {}),
    }
  }

  /** Relay-staged files are sealed under static keys from the phone's own channel secret. */
  private fileKeysOf(deviceId: string): Promise<RelayFileKeys> {
    const phone = this.callbacks.pairedPhones?.byId(deviceId)
    if (!this.keys || !phone) return Promise.reject(new Error('Device is not paired'))
    const cacheKey = `${deviceId}:${phone.keyId}`
    let keys = this.deviceFileKeys.get(cacheKey)
    if (!keys) {
      keys = deriveKeys(this.link().deriveIssuedChannelSecret(this.keys.rootSecret, phone.keyId))
      this.deviceFileKeys.set(cacheKey, keys)
    }
    return keys
  }

  /** True when this desktop can reach the relay's push endpoint: pairing keys and a relay URL exist. */
  canPushToPhones(): boolean {
    return Boolean(this.servesPairedPhones() && this.keys && this.relayUrl)
  }

  getWebhookRelayContext(): { relayUrl: string; channelKeyHex: string; connected: boolean } | null {
    if (!this.servesPairedPhones() || !this.keys || !this.relayUrl) return null
    return {
      relayUrl: this.relayUrl,
      channelKeyHex: this.keys.channelKeyHex,
      connected: this.relayWs?.readyState === WebSocket.OPEN,
    }
  }

  sendWebhookSync(hookIds: readonly string[]): boolean {
    if (!this.relayWs || this.relayWs.readyState !== WebSocket.OPEN) return false
    this.relayWs.send(JSON.stringify({ type: 'webhook_sync', hookIds: [...hookIds] }))
    return true
  }

  /** Pushes to paired phones through the relay (`relay-push.ts`); one ticket per message. */
  async sendPhonePushes(messages: readonly PhonePushMessage[]): Promise<RelayPushTicket[]> {
    const { roomKeyHex, relayHttpUrl } = this.relayFileContext()
    const { sendRelayPushes } = await import('./relay-push')
    return sendRelayPushes({ roomKeyHex, relayHttpUrl }, messages)
  }

  async computeRelayUploadKey(name: string): Promise<string> {
    return computeRelayUploadKey(this.relayFileContext(), name)
  }

  async signRelayUploadUrl(key: string): Promise<string> {
    return signRelayUploadUrl(this.relayFileContext(), key)
  }

  async downloadAndDecryptRelayFile(key: string, deviceId: string, onProgress?: (loadedFraction: number) => void): Promise<Buffer> {
    return downloadAndDecryptRelayFile(this.relayFileContext(deviceId), key, onProgress)
  }

  async deleteRelayFile(key: string): Promise<void> {
    return deleteRelayFile(this.relayFileContext(), key)
  }

  async uploadFileToRelay(
    realPath: string,
    meta: { mimeType: string; size: number; modifiedAt: number },
    sessionId: string,
    deviceId: string,
    onProgress?: (loadedFraction: number) => void,
  ): Promise<RelayUploadResult> {
    return uploadFileToRelay(realPath, meta, sessionId, this.relayFileContext(deviceId), onProgress)
  }

  private primaryTransport(info: ConnectedDevice): DeviceTransport {
    return info.transports.has('lan') ? 'lan' : 'relay'
  }

  /** Connected phones by device id, and mesh phones by member key: over a relay the id is the phone's own, not its key. */
  connectedPhoneKeys(): string[] {
    const members = [...this.relayLinks.values(), ...this.meshRelayLinks.values()]
      .flatMap(({ channel, device }) => (channel && device?.keyId.startsWith('mesh:') ? [device.keyId.slice('mesh:'.length)] : []))
    return [...new Set([...this.connectedDevices.keys(), ...members])]
  }

  private markDeviceOnline(deviceName: string, deviceId: string, via: DeviceTransport): void {
    const current = this.connectedDevices.get(deviceId)
    if (!current) {
      // Only phones read highlighted content; warm it once one is actually here.
      initHighlighter()
      this.connectedDevices.set(deviceId, { name: deviceName, transports: new Set([via]) })
      this.callbacks.onClientRegistered?.({ deviceName, deviceId, transport: via, firstConnect: true })
      return
    }
    const previousTransport = this.primaryTransport(current)
    current.name = deviceName
    current.transports.add(via)
    const nextTransport = this.primaryTransport(current)
    if (nextTransport !== previousTransport) {
      this.callbacks.onClientRegistered?.({ deviceName, deviceId, transport: nextTransport, firstConnect: false })
    }
  }

  private markDeviceOffline(deviceId: string, via: DeviceTransport): void {
    const current = this.connectedDevices.get(deviceId)
    if (!current || !current.transports.has(via)) return
    const previousTransport = this.primaryTransport(current)
    current.transports.delete(via)
    if (current.transports.size === 0) {
      this.connectedDevices.delete(deviceId)
      this.callbacks.onClientDisconnected?.({ deviceId })
      return
    }
    const nextTransport = this.primaryTransport(current)
    if (nextTransport !== previousTransport) {
      this.callbacks.onClientRegistered?.({ deviceName: current.name, deviceId, transport: nextTransport, firstConnect: false })
    }
  }

  /** Starts run one at a time, so a mesh change never opens a second LAN server. */
  start(config: RemoteDeviceConfig): Promise<void> {
    return this.starting = this.starting.catch(() => {}).then(() => this.restart(config))
  }

  private async restart(config: RemoteDeviceConfig): Promise<void> {
    await this.stop()
    this.currentConfig = config
    this.relayUrl = config.relayUrl || this.defaultRelayUrl
    if (!this.relayUrl || !(config.enabled || this.callbacks.inPersonalMesh?.())) return

    this.phoneLink = await loadPhoneLinkHost()
    this.keys = { rootSecret: config.masterSecret, channelKeyHex: (await deriveKeys(config.masterSecret)).channelKeyHex }
    try {
      const hmacKey = await deriveFileTokenKeyFromExtractable(config.masterSecret)
      this.fileTokenSigner = createLanFileTokenSigner(hmacKey)
    } catch (err) {
      log.error('[RemoteControl] Failed to derive file token signer:', err)
      this.fileTokenSigner = null
    }
    this.intentionallyClosed = false
    this.reconnectDelay = 1_000
    // The relay room and its mDNS name are the paired phones'; mesh phones come over the node host's relay room.
    if (config.enabled) await this.connectRelay()
    await this.startLanServer()
    log.info('[RemoteControl] Started for device:', config.deviceId)
  }

  private async startLanServer(): Promise<void> {
    if (this.lanServer) return
    const server = new LanServer({
      phoneLink: this.link(),
      resolveKey: (keyId) => this.resolvePhoneKey(keyId),
      handshakeInfo: () => this.handshakeInfo(),
      phoneMesh: () => this.callbacks.phoneMesh?.(),
      openPhoneConnection: (link) => this.callbacks.openPhoneConnection?.(link) ?? null,
      onClientRegistered: ({ deviceName, deviceId }) => this.markDeviceOnline(deviceName, deviceId, 'lan'),
      onClientDisconnected: ({ deviceId }) => this.markDeviceOffline(deviceId, 'lan'),
      getFileTokenSigner: () => this.fileTokenSigner,
      onUploadProgress: (info) => this.callbacks.onLanUploadProgress?.(info),
    })
    try {
      const { port } = await server.start()
      this.lanServer = server
      if (this.lanPairHandler) server.setPairHandler(this.lanPairHandler)
      log.info(`[RemoteControl] LAN server listening on port ${port}`)
      if (this.servesPairedPhones()) await this.startLanAdvertiser(port)
      await this.refreshMeshLanAdvertiser()
    } catch (err) {
      log.error('[RemoteControl] Failed to start LAN server:', err)
    }
    this.emitLanStatus()
  }

  private async startLanAdvertiser(port: number): Promise<void> {
    if (!this.keys) return
    try {
      const roomId = await computeRoomId(this.keys.channelKeyHex)
      const advertiser = new LanAdvertiser()
      this.lanAdvertiser = advertiser
      await advertiser.publish({
        name: `superone-${roomId.substring(0, 8)}`,
        port,
        // Both variants advertise from the same machine, so the label has to
        // disambuate them in the phone's picker. Carried in hostName rather
        // than a new TXT key so existing clients show it without a change.
        txt: { roomId, hostName: lanHostLabel(), variant: variantId() },
      })
    } catch (err) {
      log.error('[RemoteControl] Failed to start LAN advertiser:', err)
      this.lanAdvertiser = null
    }
  }

  /** The meshes this desktop is in changed: the LAN link opens for the first personal one and closes after the last. */
  async meshesChanged(): Promise<void> {
    await this.starting.catch(() => {})
    const config = this.currentConfig
    const serves = this.callbacks.inPersonalMesh?.() === true
    if (config && !config.enabled && serves !== (this.lanServer !== null)) return this.start(config)
    await this.refreshMeshLanAdvertiser()
  }

  private async refreshMeshLanAdvertiser(): Promise<void> {
    const port = this.lanServer?.getPort()
    const nextRoomId = port ? (this.callbacks.meshRoomId?.() ?? null) : null
    if (!nextRoomId) {
      const prev = this.meshLanAdvertiser
      this.meshLanAdvertiser = null
      this.meshLanRoomId = null
      if (prev) await prev.unpublish().catch(() => {})
      return
    }
    if (this.meshLanAdvertiser && this.meshLanRoomId === nextRoomId) return
    const prev = this.meshLanAdvertiser
    this.meshLanAdvertiser = null
    this.meshLanRoomId = null
    if (prev) await prev.unpublish().catch(() => {})
    if (!port) return
    try {
      const advertiser = new LanAdvertiser()
      this.meshLanAdvertiser = advertiser
      this.meshLanRoomId = nextRoomId
      await advertiser.publish({
        name: `superone-mesh-${nextRoomId.substring(0, 8)}`,
        port,
        txt: { roomId: nextRoomId, hostName: lanHostLabel(), variant: variantId() },
      })
    } catch (err) {
      log.error('[RemoteControl] Failed to start mesh LAN advertiser:', err)
      this.meshLanAdvertiser = null
      this.meshLanRoomId = null
    }
  }

  getLanEndpoints(): string[] {
    const port = this.lanServer?.getPort()
    if (!port) return []
    return listLanIpAddresses()
      .filter((host) => networkAddressScope(host) !== 'tailscale')
      .map((host) => `${host}:${port}`)
  }

  getTailscaleEndpoints(): string[] {
    const port = this.lanServer?.getPort()
    if (!port) return []
    return listLanIpAddresses()
      .filter((host) => networkAddressScope(host) === 'tailscale')
      .map((host) => `${host}:${port}`)
  }

  setLanPairHandler(handler: ((ws: WebSocket, channelId: string) => boolean) | null): void {
    this.lanPairHandler = handler
    this.lanServer?.setPairHandler(handler)
  }

  private link(): PhoneLinkHost {
    if (!this.phoneLink) throw new Error('remote control has not started')
    return this.phoneLink
  }

  private handshakeInfo(): LinkHandshakeInfo {
    const port = this.lanServer?.getPort()
    const hosts = port ? listLanIpAddresses() : []
    return {
      hostName: hostname(),
      ...(port && hosts.length > 0 ? { lan: { hosts, port } } : {}),
      ...(this.callbacks.hostInfo ? { host: this.callbacks.hostInfo() } : {}),
    }
  }

  /** Key id → the phone it was issued to and its secret; null once the device is removed. */
  private resolvePhoneKey(keyId: string): PhoneKey | null {
    const phone = this.callbacks.pairedPhones?.byKey(keyId)
    if (!phone || !this.keys) return null
    return {
      keyId,
      deviceId: phone.deviceId,
      deviceName: phone.deviceName,
      secretHex: this.link().deriveIssuedChannelSecret(this.keys.rootSecret, keyId),
      enabled: phone.enabled && this.servesPairedPhones(),
    }
  }

  /**
   * Cut a removed phone off now: its key id no longer resolves, so it cannot
   * open a new channel or finish one it started, and the channels it holds are
   * dropped. Call after deleting the pairing.
   */
  revokeDevice(deviceId: string): void {
    for (const key of this.deviceFileKeys.keys()) if (key.startsWith(`${deviceId}:`)) this.deviceFileKeys.delete(key)
    this.dropRelayLink(deviceId)
    if (this.relayWs?.readyState === WebSocket.OPEN) {
      this.relayWs.send(JSON.stringify({ type: 'kicked', mobileDeviceId: deviceId }))
    }
    this.lanServer?.kickDevice(deviceId)
    this.markDeviceOffline(deviceId, 'relay')
    this.markDeviceOffline(deviceId, 'lan')
  }

  /**
   * Drop a switched-off phone's channels without `kicked`, so it keeps its
   * pairing and gets back in once switched on again.
   */
  disconnectDevice(deviceId: string): void {
    this.dropRelayLink(deviceId)
    this.lanServer?.disconnectDevice(deviceId)
    this.markDeviceOffline(deviceId, 'relay')
    this.markDeviceOffline(deviceId, 'lan')
  }

  private async stopLanServer(): Promise<void> {
    const meshAdvertiser = this.meshLanAdvertiser
    this.meshLanAdvertiser = null
    this.meshLanRoomId = null
    if (meshAdvertiser) {
      await meshAdvertiser.unpublish().catch(() => {})
    }
    const advertiser = this.lanAdvertiser
    this.lanAdvertiser = null
    if (advertiser) {
      await advertiser.unpublish().catch((err) => {
        log.error('[RemoteControl] LAN advertiser unpublish failed:', err)
      })
    }
    const server = this.lanServer
    this.lanServer = null
    this.emitLanStatus()
    if (!server) return
    for (const [id, info] of Array.from(this.connectedDevices)) {
      if (info.transports.has('lan')) this.markDeviceOffline(id, 'lan')
    }
    await server.stop()
    log.info('[RemoteControl] LAN server stopped')
  }

  isRelayConnected(): boolean {
    return this.relayWs !== null && this.relayWs.readyState === WebSocket.OPEN
  }

  isLanActive(): boolean {
    return this.lanServer !== null && this.lanAdvertiser?.isPublishing() === true
  }

  private emitLanStatus(): void {
    const active = this.isLanActive()
    if (active === this.lastLanActive) return
    this.lastLanActive = active
    this.callbacks.onLanStatusChanged?.(active)
  }

  async stop(): Promise<void> {
    await this.cancelPairing()
    this.intentionallyClosed = true
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    await this.broadcastShutdown()
    if (this.relayWs) {
      this.relayWs.close(1000, 'stopping')
      this.relayWs = null
      this.callbacks.onRelayStatusChanged?.(false)
    }
    await this.stopLanServer()
    // Mesh phones over a relay come by the node host's room, which ends their links itself (`dropMeshPhoneLinks`).
    this.dropAllTransportLinks(this.relayLinks)
    this.deviceFileKeys.clear()
    this.keys = null
    this.fileTokenSigner = null
  }

  private async broadcastShutdown(): Promise<void> {
    const tasks: Promise<void>[] = []
    const relay = this.relayWs
    if (relay && relay.readyState === WebSocket.OPEN) {
      tasks.push(
        new Promise<void>((resolve) => {
          try {
            relay.send(JSON.stringify({ type: 'desktop_shutdown' }), (err) => {
              if (err) log.warn('[RemoteControl] relay desktop_shutdown send failed:', err.message)
              resolve()
            })
          } catch (err) {
            log.warn('[RemoteControl] relay desktop_shutdown threw:', err)
            resolve()
          }
        }),
      )
    }
    if (this.lanServer) {
      tasks.push(this.lanServer.broadcastShutdown().catch(() => {}))
    }
    if (tasks.length === 0) return
    await Promise.race([
      Promise.all(tasks),
      new Promise<void>((resolve) => setTimeout(resolve, 500)),
    ])
  }

  private async connectRelay(): Promise<void> {
    if (!this.keys || !this.relayUrl) return

    const ts = Date.now().toString()
    const token = await computeHmacToken(this.keys.channelKeyHex, 'desktop', ts)
    const room = await computeRoomId(this.keys.channelKeyHex)
    log.info('[RemoteControl] channelKeyHex:', this.keys.channelKeyHex.substring(0, 8) + '...')
    log.info('[RemoteControl] room:', room)
    const url = `${this.relayUrl}/ws?role=desktop&token=${token}&ts=${ts}&room=${room}`

    const ws = new WebSocket(url)
    this.relayWs = ws
    // Phones open new channels when the relay announces this socket.
    this.dropAllTransportLinks(this.relayLinks)
    // A half-open socket never emits 'close' on its own; terminate() does,
    // which hands the dead link to the reconnect path below.
    const heartbeat = createRelayHeartbeat({
      send: (text) => ws.send(text),
      onTimeout: () => {
        log.warn('[RemoteControl] Relay heartbeat timed out, terminating socket')
        ws.terminate()
      },
      ...this.callbacks.relayHeartbeat,
    })

    ws.on('open', () => {
      log.info('[RemoteControl] Relay connected')
      this.reconnectDelay = 1_000
      this.callbacks.onRelayStatusChanged?.(true)
      heartbeat.start()
    })

    ws.on('message', (raw) => {
      const text = raw.toString()
      if (heartbeat.onMessage(text)) return
      try {
        this.handleRelayMessage(JSON.parse(text))
      } catch (err) {
        log.error('[RemoteControl] Failed to parse relay message:', err)
      }
    })

    ws.on('close', (code: number, reason: Buffer) => {
      log.info('[RemoteControl] Relay WS closed:', code, reason.toString())
      heartbeat.stop()
      if (this.relayWs !== ws) return
      this.relayWs = null
      this.callbacks.onRelayStatusChanged?.(false)
      if (!this.intentionallyClosed) this.scheduleReconnect()
    })

    ws.on('error', (err) => {
      log.error('[RemoteControl] Relay WS error:', err.message)
    })
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) return
    log.info(`[RemoteControl] Reconnecting in ${this.reconnectDelay}ms`)
    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null
      await this.connectRelay()
    }, this.reconnectDelay)
    this.reconnectDelay = Math.min(this.reconnectDelay * 2, MAX_RECONNECT_DELAY_MS)
  }

  async handleMeshPhoneFrame(
    frame: Record<string, unknown>,
    send: (payload: unknown) => boolean,
    bufferedAmount: () => number,
  ): Promise<void> {
    this.phoneLink ??= await loadPhoneLinkHost()
    await this.handleRelayMessage(frame as { type: string; [key: string]: unknown }, {
      links: this.meshRelayLinks,
      send,
      bufferedAmount,
      isLive: () => true,
    })
  }

  dropMeshPhoneLinks(deviceId?: string): void {
    if (deviceId) {
      if (!this.meshRelayLinks.has(deviceId)) return
      this.dropTransportLink(this.meshRelayLinks, deviceId)
      if (!this.relayLinks.has(deviceId)) this.markDeviceOffline(deviceId, 'relay')
      return
    }
    const ids = [...this.meshRelayLinks.keys()]
    this.dropAllTransportLinks(this.meshRelayLinks)
    for (const id of ids) {
      if (!this.relayLinks.has(id)) this.markDeviceOffline(id, 'relay')
    }
  }

  private mainRelayTransport(ws: WebSocket): {
    links: Map<string, RelayLink>
    send: (payload: unknown) => boolean
    bufferedAmount: () => number
    isLive: () => boolean
  } {
    return {
      links: this.relayLinks,
      send: (payload) => {
        if (this.relayWs !== ws || ws.readyState !== WebSocket.OPEN) return false
        ws.send(JSON.stringify(payload))
        return true
      },
      bufferedAmount: () => ws.bufferedAmount,
      isLive: () => this.relayWs === ws && ws.readyState === WebSocket.OPEN,
    }
  }

  private async handleRelayMessage(
    frame: { type: string; [key: string]: unknown },
    transport = this.relayWs ? this.mainRelayTransport(this.relayWs) : null,
  ): Promise<void> {
    if (!transport) return
    switch (frame.type) {
      case 'command': {
        const deviceId = typeof frame.mobileDeviceId === 'string' ? frame.mobileDeviceId : null
        const link = deviceId ? transport.links.get(deviceId) : undefined
        const channel = link?.channel
        if (!deviceId || !link?.device || !channel || typeof frame.data !== 'string') {
          log.warn('[RemoteControl] relay command without an open channel, dropping')
          return
        }
        let opened: ReturnType<PhoneLinkHost['openPhoneFrame']>
        try {
          opened = this.link().openPhoneFrame(channel, frame.data)
        } catch (err) {
          // Only the relay could have injected it; the channel itself stays usable.
          log.warn('[RemoteControl] rejected relay command from %s: %s', deviceId, err instanceof Error ? err.message : String(err))
          return
        }
        if (link.device.keyId.startsWith('mesh:')) {
          if (!this.link().channelDeviceAllowed((keyId) => this.resolvePhoneKey(keyId), link.device, this.callbacks.phoneMesh?.())) {
            log.warn('[RemoteControl] relay command from a mesh member that is no longer admitted %s', deviceId)
            this.revokeDevice(deviceId)
            return
          }
        } else if (!this.link().stillPaired((keyId) => this.resolvePhoneKey(keyId), link.device)) {
          log.warn('[RemoteControl] relay command from removed device %s', deviceId)
          this.revokeDevice(deviceId)
          return
        } else if (!this.link().phoneAllowed((keyId) => this.resolvePhoneKey(keyId), link.device)) {
          log.info('[RemoteControl] relay command from switched-off device %s', deviceId)
          this.disconnectDevice(deviceId)
          return
        }
        this.receiveRelayRpc(deviceId, link, opened.frame, transport)
        break
      }
      case 'channel':
        this.handleRelayChannel(frame as ChannelEnvelope & { mobileDeviceId?: unknown }, transport)
        break
      case 'webhook_synced': {
        const rawTokens = frame.tokens
        if (rawTokens && typeof rawTokens === 'object' && !Array.isArray(rawTokens)) {
          const tokens: Record<string, string> = {}
          for (const [k, v] of Object.entries(rawTokens as Record<string, unknown>)) {
            if (typeof v === 'string' && v) tokens[k] = v
          }
          this.callbacks.onWebhookSynced?.(tokens)
        }
        break
      }
      case 'webhook_request': {
        if (!this.callbacks.onWebhookRequest) {
          const deliveryId = typeof frame.deliveryId === 'string' ? frame.deliveryId : ''
          if (deliveryId) {
            transport.send({
              type: 'webhook_response',
              deliveryId,
              status: 503,
              body: JSON.stringify({ error: 'webhook_handler_unavailable' }),
            })
          }
          break
        }
        try {
          const response = await this.callbacks.onWebhookRequest(frame)
          if (response) transport.send(response)
        } catch (err) {
          log.error('[RemoteControl] webhook_request handler failed:', err)
          const deliveryId = typeof frame.deliveryId === 'string' ? frame.deliveryId : ''
          if (deliveryId) {
            transport.send({
              type: 'webhook_response',
              deliveryId,
              status: 500,
              body: JSON.stringify({ error: 'webhook_handler_error' }),
            })
          }
        }
        break
      }
      case 'peer_connected':
        log.info('[CONN-DESK] peer_connected mobileDeviceId=%s, awaiting its channel', frame.mobileDeviceId ?? '(unknown)')
        break
      case 'peer_disconnected': {
        const deviceId = frame.mobileDeviceId as string | undefined
        if (deviceId) {
          log.info('[RemoteControl] Mobile peer disconnected: %s', deviceId)
          this.dropRelayLink(deviceId)
          this.markDeviceOffline(deviceId, 'relay')
        } else {
          log.info('[RemoteControl] Mobile peer disconnected (no deviceId)')
          this.dropRelayLinks()
          for (const [id, info] of Array.from(this.connectedDevices)) {
            if (info.transports.has('relay')) this.markDeviceOffline(id, 'relay')
          }
        }
        break
      }
    }
  }

  private receiveRelayRpc(
    deviceId: string,
    link: RelayLink,
    frame: Uint8Array,
    transport: {
      links: Map<string, RelayLink>
      send: (payload: unknown) => boolean
      bufferedAmount: () => number
      isLive: () => boolean
    },
  ): void {
    const channel = link.channel
    if (!transport.isLive() || !channel || !link.device) return
    link.rpc ??= this.callbacks.openPhoneConnection?.({
      deviceId,
      keyId: link.device.keyId,
      meshId: link.device.meshId,
      transport: 'relay',
      write: (out) => {
        // A connection belongs to the slot and channel it opened on.
        if (!transport.isLive() || transport.links.get(deviceId) !== link) return
        const data = this.link().sealHostFrame(channel, { t: 'rpc' }, out)
        transport.send({ type: this.link().PHONE_RPC_ENVELOPE, targets: [deviceId], data })
      },
      buffered: () => transport.bufferedAmount(),
      close: () => this.dropTransportLink(transport.links, deviceId),
    }) ?? null
    link.rpc?.receive(frame)
  }

  private dropTransportLink(links: Map<string, RelayLink>, deviceId: string): void {
    links.get(deviceId)?.rpc?.close()
    links.delete(deviceId)
  }

  private dropAllTransportLinks(links: Map<string, RelayLink>): void {
    for (const link of links.values()) link.rpc?.close()
    links.clear()
  }

  private dropRelayLink(deviceId: string): void {
    this.dropTransportLink(this.relayLinks, deviceId)
    this.dropTransportLink(this.meshRelayLinks, deviceId)
  }

  private dropRelayLinks(): void {
    this.dropAllTransportLinks(this.relayLinks)
    this.dropAllTransportLinks(this.meshRelayLinks)
  }

  private handleRelayChannel(
    frame: ChannelEnvelope & { mobileDeviceId?: unknown },
    transport: {
      links: Map<string, RelayLink>
      send: (payload: unknown) => boolean
      bufferedAmount: () => number
      isLive: () => boolean
    },
  ): void {
    const deviceId = typeof frame.mobileDeviceId === 'string' ? frame.mobileDeviceId : null
    if (!deviceId || !transport.isLive()) return
    let link = transport.links.get(deviceId)
    const hello = frame.msg as { type?: unknown; v?: unknown } | undefined
    if (hello?.type === 'channel_hello' || this.link().isMeshChannelHello(hello) || !link) {
      // A hello starts over: whatever channel this phone had is abandoned.
      link?.rpc?.close()
      link = { handshake: new (this.link().PhoneHandshake)((keyId) => this.resolvePhoneKey(keyId), deviceId, this.callbacks.phoneMesh?.()), channel: null, device: null }
      transport.links.set(deviceId, link)
    }
    const step = link.handshake.step(frame)
    switch (step.kind) {
      case 'challenge':
        transport.send({ ...step.reply, mobileDeviceId: deviceId })
        return
      case 'rejected':
        log.warn('[RemoteControl] Rejecting relay phone %s: %s', deviceId, step.reason)
        this.dropTransportLink(transport.links, deviceId)
        transport.send({ type: 'kicked', mobileDeviceId: deviceId })
        return
      case 'failed':
        log.warn('[RemoteControl] Relay channel handshake failed for %s: %s', deviceId, step.reason)
        this.dropTransportLink(transport.links, deviceId)
        return
      case 'established':
        if (step.readyFrame) {
          transport.send({ type: 'channel', data: Buffer.from(step.readyFrame).toString('hex'), mobileDeviceId: deviceId })
        }
        if (step.decisionStatus && step.decisionStatus !== 'ok') {
          this.dropTransportLink(transport.links, deviceId)
          return
        }
        if (!step.device.enabled) {
          log.info('[RemoteControl] Relay phone %s is switched off; not opening its channel', deviceId)
          this.dropTransportLink(transport.links, deviceId)
          return
        }
        link.channel = step.channel
        link.device = step.device
        log.info('[CONN-DESK] relay channel established deviceId=%s', deviceId)
        transport.send({ ...this.link().sealHandshake(step.channel, this.handshakeInfo()), mobileDeviceId: deviceId })
        this.markDeviceOnline(step.device.deviceName, deviceId, 'relay')
    }
  }

  async startPairing(): Promise<{ channelId: string; tempKeyHex: string; relayUrl: string }> {
    if (!this.relayUrl) this.relayUrl = this.defaultRelayUrl
    if (!this.relayUrl) throw new Error('No relay URL configured')
    await this.cancelPairing()

    const channelIdBytes = webcrypto.getRandomValues(new Uint8Array(8))
    const channelId = bytesToHex(channelIdBytes.buffer)

    const tempKeyBytes = webcrypto.getRandomValues(new Uint8Array(32))
    const tempKeyHex = bytesToHex(tempKeyBytes.buffer)
    const aesKey = await importRawAesKey(tempKeyHex)

    const expiryTimer = setTimeout(async () => {
      log.info('[RemoteControl] Pairing session expired:', channelId)
      await this.cancelPairing()
      this.callbacks.onPairingExpired?.()
    }, PAIRING_TIMEOUT_MS)

    const pairingUrl = `${this.relayUrl}/pair?channel=${channelId}&role=desktop`
    const ws = new WebSocket(pairingUrl)

    this.pairingSession = {
      channelId, aesKey, ws,
      pendingCode: null, pendingMobileDeviceId: null, pendingDeviceName: null,
      expiryTimer,
    }

    ws.on('message', async (raw) => {
      if (!this.pairingSession || this.pairingSession.pendingCode !== null) return
      try {
        const frame = JSON.parse(raw.toString())
        if (frame.type === 'pair_request') {
          const { code, mobileDeviceId, deviceName } = (await decryptPayload(aesKey, frame.data)) as {
            code: string; mobileDeviceId: string; deviceName: string
          }
          const name = deviceName ?? 'Mobile Device'
          if (this.callbacks.pairedPhones?.byId(mobileDeviceId)) {
            log.info('[RemoteControl] Device already paired:', mobileDeviceId)
            ws.send(JSON.stringify({ type: 'pair_already_paired' }))
            this.callbacks.onPairingAlreadyPaired?.({ deviceName: name })
            await this.cancelPairing()
            return
          }
          this.pairingSession.pendingCode = code
          this.pairingSession.pendingMobileDeviceId = mobileDeviceId
          this.pairingSession.pendingDeviceName = name
          log.info('[RemoteControl] Pairing code received from:', name)
          this.callbacks.onPairingCodeReceived?.({ code, deviceName: name })
        }
      } catch (err) {
        log.error('[RemoteControl] Failed to handle pair_request:', err)
      }
    })

    ws.on('error', (err) => {
      log.error('[RemoteControl] Pairing WS error:', err.message)
    })

    log.info('[RemoteControl] Pairing session started:', channelId)
    return { channelId, tempKeyHex, relayUrl: this.relayUrl }
  }

  async confirmPairing(enteredCode: string, masterSecret: string, deviceName?: string): Promise<void> {
    const session = this.pairingSession
    if (!session || session.pendingCode === null) throw new Error('No pairing request received yet')
    if (session.pendingCode !== enteredCode) throw new Error('Incorrect pairing code')

    // The phone gets its own channel secret, derived from the root and a fresh
    // key id, under the QR's temporary key; the root itself never leaves.
    const phoneLink = await loadPhoneLinkHost()
    const keyId = newChannelKeyId()
    const encrypted = await encryptPayload(session.aesKey, {
      credential: { keyId, secretHex: phoneLink.deriveIssuedChannelSecret(masterSecret, keyId) },
      roomId: await computeRoomId((await deriveKeys(masterSecret)).channelKeyHex),
      hostName: hostname(),
      relayUrl: this.relayUrl,
    })
    session.ws?.send(JSON.stringify({ type: 'pair_response', data: encrypted }))

    const mobileDeviceId = session.pendingMobileDeviceId!
    const name = resolvePairedDeviceDisplayName(deviceName, session.pendingDeviceName ?? '')
    log.info('[RemoteControl] Pairing confirmed for:', name)
    this.callbacks.onPairingConfirmed?.({ mobileDeviceId, deviceName: name, keyId })
    await this.cancelPairing()
  }

  async cancelPairing(): Promise<void> {
    if (!this.pairingSession) return
    clearTimeout(this.pairingSession.expiryTimer)
    this.pairingSession.ws?.close(1000, 'cancelled')
    this.pairingSession = null
  }

}

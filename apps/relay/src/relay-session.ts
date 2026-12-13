import {
  MESH_HELLO_LIMIT,
  MESH_HELLO_MAX_SOURCES,
  MESH_HELLO_WINDOW_MS,
  MESH_PENDING_TAG,
  isMeshRoomId,
  meshHelloSource,
  verifyMeshOwnerProof,
} from './mesh-owner'
import {
  PendingWebhookRegistry,
  checkWebhookOfflineGrace,
  handleDesktopWebhookSync,
  patchSocketAttachment,
  pruneExpiredWebhookGrace,
  readActiveWebhookHooks,
  startWebhookOfflineGrace,
  type RelayWebhookRequestPayload,
  type RelayWebhookResponseFrame,
} from './webhook-forward'
import { parseOfflineGraceMs } from './webhook-token'

interface Env {
  RELAY_SESSION: DurableObjectNamespace
  PAIRING_SESSION: DurableObjectNamespace
  WEBHOOK_ROUTING_SECRET?: string
  WEBHOOK_OFFLINE_GRACE_SECONDS?: string
}

type RelayFrame =
  | { type: 'event'; data: string; targets?: string[] }
  | { type: 'command'; data: string; mobileDeviceId?: string }
  | { type: 'register'; deviceName: string; mobileDeviceId: string }
  | { type: 'handshake'; hostName: string }
  | { type: 'kicked'; mobileDeviceId: string }
  | { type: 'desktop_shutdown' }
  | { type: 'response'; requestId: string; data: string; mobileDeviceId?: string }
  | { type: 'response_chunk'; requestId: string; index: number; total: number; data: string; mobileDeviceId?: string }
  /** Pre-channel phones only; see `legacySeq`. */
  | { type: 'ack'; seq: number }
  | { type: 'replay'; fromSeq: number }
  | { type: 'terminal'; data: string; targets?: string[] }
  /** Secure-channel handshake between one phone and the desktop. */
  | { type: 'channel'; mobileDeviceId?: string; [key: string]: unknown }
  | { type: 'webhook_sync'; hookIds?: unknown }
  | RelayWebhookResponseFrame

const IDLE_TIMEOUT_MS = 30 * 60 * 1000
/**
 * Clients send the literal `ping` every 30s and give up on a pong after 10s
 * (`RELAY_HEARTBEAT_*` in `@superone/shared/relay-heartbeat`). A desktop whose
 * last auto-response is older than one missed round trip is a half-open socket
 * the runtime has not noticed yet — not a peer a mobile can talk to.
 */
const HEARTBEAT_STALE_MS = 2 * 30_000 + 10_000
const DESKTOP_TAG = 'desktop'
const MOBILE_TAG_PREFIX = 'mobile:'

/**
 * The relay forwards ciphertext and keeps nothing. Each phone's frames are
 * sealed under its own secure channel, whose sequence numbers already reject
 * replays and reordering, and frames from an earlier connection cannot be
 * opened, so a phone restores state on reconnect instead of asking for replay.
 * Contract: docs/architecture/relay-crypto.md.
 */
export class RelaySession implements DurableObject {
  /** Proven mesh owners. Tags cannot change after accept, so this is not a retag. */
  private readonly meshVerified = new Set<WebSocket>()
  private readonly pendingMesh = new Map<WebSocket, { room: string; nonce: string }>()
  private readonly meshHellos = new Map<string, number[]>()
  private readonly pendingWebhooks = new PendingWebhookRegistry()

  constructor(
    private readonly state: DurableObjectState,
    private readonly env: Env,
  ) {
    this.state.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'))
  }

  /**
   * `getWebSockets()` still lists a socket that is CLOSING — the one a
   * redialling peer just replaced, which on a half-open link never finishes
   * closing. Tags are appended in accept order, so the newest OPEN socket is
   * the live peer.
   */
  private newestOpen(sockets: WebSocket[]): WebSocket | null {
    for (let i = sockets.length - 1; i >= 0; i -= 1) {
      if (sockets[i].readyState === WebSocket.OPEN) return sockets[i]
    }
    return null
  }

  private getDesktop(): WebSocket | null {
    const owner = this.newestOpen(this.verifiedOwners())
    if (owner) return owner
    return this.newestOpen(this.state.getWebSockets(DESKTOP_TAG))
  }

  private verifiedOwners(): WebSocket[] {
    const live: WebSocket[] = []
    for (const ws of this.state.getWebSockets(MESH_PENDING_TAG)) {
      if (this.isVerifiedOwner(ws)) live.push(ws)
    }
    return live
  }

  private isVerifiedOwner(ws: WebSocket): boolean {
    if (this.meshVerified.has(ws)) return true
    const socket = ws as WebSocket & { deserializeAttachment?: () => unknown }
    if (typeof socket.deserializeAttachment !== 'function') return false
    const value = socket.deserializeAttachment()
    if (!value || typeof value !== 'object' || (value as { verified?: boolean }).verified !== true) return false
    this.meshVerified.add(ws)
    return true
  }

  /**
   * One live socket per device. The untagged list is not in accept order
   * (workerd iterates it newest-first), so resolve each device through the
   * tagged selector rather than trusting any ordering here.
   */
  private getAllMobiles(): WebSocket[] {
    const deviceIds = new Set<string>()
    for (const ws of this.state.getWebSockets()) {
      const deviceId = this.getMobileDeviceId(ws)
      if (deviceId !== null) deviceIds.add(deviceId)
    }
    const live: WebSocket[] = []
    for (const deviceId of deviceIds) {
      const ws = this.getMobileByDeviceId(deviceId)
      if (ws) live.push(ws)
    }
    return live
  }

  private getMobileByDeviceId(deviceId: string): WebSocket | null {
    return this.newestOpen(this.state.getWebSockets(MOBILE_TAG_PREFIX + deviceId))
  }

  private getMobileDeviceId(ws: WebSocket): string | null {
    const tags = this.state.getTags(ws)
    for (const tag of tags) {
      if (tag.startsWith(MOBILE_TAG_PREFIX)) return tag.slice(MOBILE_TAG_PREFIX.length)
    }
    return null
  }

  /**
   * A socket that has never pinged is either freshly attached or a pre-heartbeat
   * client; only a lapsed heartbeat proves the link is dead.
   */
  private isHeartbeatFresh(ws: WebSocket): boolean {
    const lastPong = this.state.getWebSocketAutoResponseTimestamp(ws)
    return lastPong === null || Date.now() - lastPong.getTime() < HEARTBEAT_STALE_MS
  }

  private getRole(ws: WebSocket): 'desktop' | 'mobile' | null {
    if (this.isVerifiedOwner(ws)) return 'desktop'
    const tags = this.state.getTags(ws)
    if (tags.includes(DESKTOP_TAG)) return 'desktop'
    if (tags.some((t) => t.startsWith(MOBILE_TAG_PREFIX))) return 'mobile'
    return null
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)

    if (url.pathname === '/status') {
      const desktop = this.getDesktop()
      return Response.json({ desktop: desktop !== null && this.isHeartbeatFresh(desktop) })
    }

    if (url.pathname === '/webhook' && request.method === 'POST') {
      return this.handleWebhookForward(request)
    }

    const role = url.searchParams.get('role')
    if (role !== 'desktop' && role !== 'mobile') {
      return new Response('Invalid role', { status: 400 })
    }

    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected WebSocket', { status: 426 })
    }

    const roomParam = url.searchParams.get('room')
    if (role === 'desktop' && (url.searchParams.get('mesh') === '1' || isMeshRoomId(roomParam) || this.verifiedOwners().length > 0)) {
      return this.acceptMeshOwner(request, url)
    }

    let tag: string
    let mobileDeviceId: string | null = null
    if (role === 'desktop') {
      const existing = this.getDesktop()
      if (existing) existing.close(1000, 'replaced')
      tag = DESKTOP_TAG
    } else {
      mobileDeviceId = url.searchParams.get('deviceId')
      if (!mobileDeviceId) return new Response('mobile must include deviceId query param', { status: 400 })
      const existing = this.getMobileByDeviceId(mobileDeviceId)
      if (existing) existing.close(1000, 'replaced')
      tag = MOBILE_TAG_PREFIX + mobileDeviceId
    }

    const pair = new WebSocketPair()
    const [client, server] = Object.values(pair)
    this.state.acceptWebSocket(server, [tag])
    if (role === 'desktop' && roomParam) {
      patchSocketAttachment(server, { room: roomParam })
    }

    if (role === 'mobile') {
      const desktop = this.getDesktop()
      desktop?.send(JSON.stringify({ type: 'peer_connected', mobileDeviceId }))
    } else {
      for (const mobile of this.getAllMobiles()) {
        mobile.send(JSON.stringify({ type: 'peer_connected' }))
      }
    }

    this.touchIdleTimer()
    return new Response(null, { status: 101, webSocket: client })
  }

  private acceptMeshOwner(request: Request, url: URL): Response {
    const source = meshHelloSource(request)
    if (!this.allowMeshHello(source)) return new Response('too many mesh hellos', { status: 429 })
    const room = url.searchParams.get('room') ?? ''
    const pair = new WebSocketPair()
    const [client, server] = Object.values(pair) as [WebSocket, WebSocket]
    this.state.acceptWebSocket(server, [MESH_PENDING_TAG])
    const nonce = [...crypto.getRandomValues(new Uint8Array(32))].map((byte) => byte.toString(16).padStart(2, '0')).join('')
    this.pendingMesh.set(server, { room, nonce })
    const attachable = server as WebSocket & { serializeAttachment?: (value: unknown) => void }
    attachable.serializeAttachment?.({ verified: false, room, nonce })
    server.send(JSON.stringify({ type: 'mesh_challenge', nonce }))
    this.touchIdleTimer()
    return new Response(null, { status: 101, webSocket: client })
  }

  private allowMeshHello(source: string): boolean {
    const now = Date.now()
    for (const [key, stamps] of this.meshHellos) {
      const kept = stamps.filter((at) => now - at < MESH_HELLO_WINDOW_MS)
      if (kept.length === 0) this.meshHellos.delete(key)
      else if (kept.length !== stamps.length) this.meshHellos.set(key, kept)
    }
    const recent = this.meshHellos.get(source) ?? []
    if (recent.length >= MESH_HELLO_LIMIT) return false
    if (!this.meshHellos.has(source) && this.meshHellos.size >= MESH_HELLO_MAX_SOURCES) {
      const oldest = this.meshHellos.keys().next().value
      if (oldest !== undefined) this.meshHellos.delete(oldest)
    }
    recent.push(now)
    this.meshHellos.set(source, recent)
    return true
  }

  private isPendingMesh(ws: WebSocket): boolean {
    if (this.pendingMesh.has(ws)) return true
    return this.state.getTags(ws).includes(MESH_PENDING_TAG) && !this.isVerifiedOwner(ws)
  }

  private readPendingMesh(ws: WebSocket): { room: string; nonce: string } | null {
    const cached = this.pendingMesh.get(ws)
    if (cached) return cached
    const socket = ws as WebSocket & { deserializeAttachment?: () => unknown }
    if (typeof socket.deserializeAttachment !== 'function') return null
    const value = socket.deserializeAttachment()
    if (!value || typeof value !== 'object') return null
    const data = value as { room?: unknown; nonce?: unknown; verified?: unknown }
    if (data.verified === true || typeof data.room !== 'string' || typeof data.nonce !== 'string') return null
    return { room: data.room, nonce: data.nonce }
  }

  private async finishMeshOwner(ws: WebSocket, message: string): Promise<void> {
    const pending = this.readPendingMesh(ws)
    this.pendingMesh.delete(ws)
    if (!pending) {
      ws.close(1008, 'mesh_auth_failed')
      return
    }
    let body: { type?: unknown; publicKey?: unknown; sig?: unknown }
    try {
      body = JSON.parse(message) as typeof body
    } catch {
      ws.close(1008, 'mesh_auth_failed')
      return
    }
    const ok = body.type === 'mesh_proof'
      && typeof body.publicKey === 'string'
      && typeof body.sig === 'string'
      && await verifyMeshOwnerProof({
        roomId: pending.room,
        nonceHex: pending.nonce,
        publicKeyHex: body.publicKey,
        signatureHex: body.sig,
      })
    if (!ok) {
      ws.close(1008, 'mesh_auth_failed')
      return
    }
    const previous = this.getDesktop()
    this.meshVerified.add(ws)
    patchSocketAttachment(ws, { verified: true, room: pending.room })
    if (previous && previous !== ws) previous.close(1000, 'replaced')
    ws.send(JSON.stringify({ type: 'mesh_owner' }))
    for (const mobile of this.getAllMobiles()) mobile.send(JSON.stringify({ type: 'peer_connected' }))
    this.touchIdleTimer()
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== 'string') return
    if (this.isPendingMesh(ws)) {
      await this.finishMeshOwner(ws, message)
      return
    }
    this.touchIdleTimer()

    let frame: RelayFrame
    try {
      frame = JSON.parse(message)
    } catch {
      return
    }

    const role = this.getRole(ws)
    if (role === 'desktop') {
      await this.handleDesktopMessage(ws, frame)
    } else if (role === 'mobile') {
      this.handleMobileMessage(ws, frame)
    }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    const role = this.getRole(ws)
    this.pendingMesh.delete(ws)
    this.meshVerified.delete(ws)
    if (role === 'desktop') {
      // A replaced socket closing late must not announce the live desktop as gone.
      if (this.getDesktop() !== null) return
      this.pendingWebhooks.failAll(503, 'node_offline')
      const hooks = await readActiveWebhookHooks(ws, this.state.storage)
      const expiresAt = await startWebhookOfflineGrace({
        hookIds: hooks,
        storage: this.state.storage,
        graceSecondsRaw: this.env.WEBHOOK_OFFLINE_GRACE_SECONDS,
      })
      if (expiresAt !== null) this.state.storage.setAlarm(expiresAt)
      for (const mobile of this.getAllMobiles()) {
        mobile.send(JSON.stringify({ type: 'peer_disconnected' }))
      }
    } else if (role === 'mobile') {
      const deviceId = this.getMobileDeviceId(ws)
      if (deviceId !== null && this.getMobileByDeviceId(deviceId) !== null) return
      const desktop = this.getDesktop()
      desktop?.send(JSON.stringify({ type: 'peer_disconnected', mobileDeviceId: deviceId }))
    }
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.webSocketClose(ws)
  }

  async alarm(): Promise<void> {
    await pruneExpiredWebhookGrace(this.state.storage)
    // Auto-response pings never wake the DO, so a pair that is alive but has
    // exchanged no business frames looks idle here; its heartbeat says otherwise.
    const desktop = this.getDesktop()
    if (desktop && this.state.getWebSocketAutoResponseTimestamp(desktop) !== null && this.isHeartbeatFresh(desktop)) {
      this.touchIdleTimer()
      return
    }
    if (desktop) {
      const hooks = await readActiveWebhookHooks(desktop, this.state.storage)
      const expiresAt = await startWebhookOfflineGrace({
        hookIds: hooks,
        storage: this.state.storage,
        graceSecondsRaw: this.env.WEBHOOK_OFFLINE_GRACE_SECONDS,
      })
      if (expiresAt !== null) this.state.storage.setAlarm(expiresAt)
      desktop.close(1000, 'idle_timeout')
    }
    for (const mobile of this.getAllMobiles()) mobile.close(1000, 'idle_timeout')
  }

  private async handleDesktopMessage(ws: WebSocket, frame: RelayFrame): Promise<void> {
    switch (frame.type) {
      case 'event': {
        for (const ws of this.recipients(frame.targets)) {
          ws.send(JSON.stringify({ type: 'event', seq: this.legacySeq(ws), data: frame.data }))
        }
        break
      }
      case 'handshake':
        for (const mobile of this.getAllMobiles()) {
          mobile.send(JSON.stringify(frame))
        }
        break
      case 'kicked': {
        const target = this.getMobileByDeviceId(frame.mobileDeviceId)
        target?.send(JSON.stringify(frame))
        break
      }
      case 'channel': {
        if (typeof frame.mobileDeviceId !== 'string') break
        this.getMobileByDeviceId(frame.mobileDeviceId)?.send(JSON.stringify(frame))
        break
      }
      case 'desktop_shutdown': {
        const payload = JSON.stringify(frame)
        for (const mobile of this.getAllMobiles()) {
          mobile.send(payload)
        }
        break
      }
      case 'response':
      case 'response_chunk': {
        if (frame.mobileDeviceId) {
          const ws = this.getMobileByDeviceId(frame.mobileDeviceId)
          ws?.send(JSON.stringify(frame))
        } else {
          for (const mobile of this.getAllMobiles()) {
            mobile.send(JSON.stringify(frame))
          }
        }
        break
      }
      case 'terminal': {
        const payload = JSON.stringify(frame)
        for (const ws of this.recipients(frame.targets)) ws.send(payload)
        break
      }
      case 'webhook_sync': {
        await handleDesktopWebhookSync({
          ws,
          hookIds: frame.hookIds,
          storage: this.state.storage,
          routingSecret: this.env.WEBHOOK_ROUTING_SECRET,
        })
        break
      }
      case 'webhook_response': {
        if (typeof frame.deliveryId === 'string') {
          this.pendingWebhooks.complete(frame)
        }
        break
      }
    }
  }

  private async handleWebhookForward(request: Request): Promise<Response> {
    const payload = (await request.json().catch(() => null)) as RelayWebhookRequestPayload | null
    if (!payload || typeof payload.deliveryId !== 'string' || typeof payload.hookId !== 'string') {
      return Response.json({ error: 'invalid_webhook_payload' }, { status: 400 })
    }
    const desktop = this.getDesktop()
    if (desktop && this.isHeartbeatFresh(desktop)) {
      const activeHooks = await readActiveWebhookHooks(desktop, this.state.storage)
      if (!activeHooks.includes(payload.hookId)) {
        return Response.json({ error: 'webhook_not_found' }, { status: 404 })
      }
      this.touchIdleTimer()
      return this.pendingWebhooks.forward(desktop, payload)
    }
    if (desktop && !this.isHeartbeatFresh(desktop)) {
      const activeHooks = await readActiveWebhookHooks(desktop, this.state.storage)
      const graceMs = parseOfflineGraceMs(this.env.WEBHOOK_OFFLINE_GRACE_SECONDS)
      const lastPong = this.state.getWebSocketAutoResponseTimestamp(desktop)
      const offlineSince = lastPong ? lastPong.getTime() + HEARTBEAT_STALE_MS : Date.now()
      if (activeHooks.includes(payload.hookId) && graceMs > 0 && Date.now() - offlineSince < graceMs) {
        return Response.json({ error: 'node_offline' }, { status: 503 })
      }
      return Response.json({ error: 'webhook_not_found' }, { status: 404 })
    }
    const graceOutcome = await checkWebhookOfflineGrace({
      hookId: payload.hookId,
      storage: this.state.storage,
    })
    if (graceOutcome === 'grace_503') {
      return Response.json({ error: 'node_offline' }, { status: 503 })
    }
    return Response.json({ error: 'webhook_not_found' }, { status: 404 })
  }

  private handleMobileMessage(senderWs: WebSocket, frame: RelayFrame): void {
    const desktop = this.getDesktop()
    const senderDeviceId = this.getMobileDeviceId(senderWs)
    switch (frame.type) {
      case 'command':
      case 'channel':
        desktop?.send(JSON.stringify({ ...frame, mobileDeviceId: senderDeviceId }))
        break
      case 'register':
        desktop?.send(JSON.stringify(frame))
        break
      case 'replay':
        // Nothing is kept to replay: a pre-channel phone rebases and restores.
        senderWs.send(JSON.stringify({ type: 'reset' }))
        break
    }
  }

  /** Listed devices that are connected, or every connected phone. */
  private recipients(targets: string[] | undefined): WebSocket[] {
    if (!targets || targets.length === 0) return this.getAllMobiles()
    const live: WebSocket[] = []
    for (const deviceId of new Set(targets)) {
      const ws = this.getMobileByDeviceId(deviceId)
      if (ws) live.push(ws)
    }
    return live
  }

  /**
   * Envelope seq, contiguous per phone socket, for phones built before the
   * secure channel: they drop any `event` without one and ACK a contiguous
   * watermark. Current phones ignore it. Kept in the socket attachment so it
   * survives hibernation; remove once no pre-channel phone connects.
   */
  private legacySeq(ws: WebSocket): number {
    const seq = ((ws.deserializeAttachment() as { seq?: number } | null)?.seq ?? 0) + 1
    ws.serializeAttachment({ seq })
    return seq
  }

  private touchIdleTimer(): void {
    this.state.storage.setAlarm(Date.now() + IDLE_TIMEOUT_MS)
  }
}

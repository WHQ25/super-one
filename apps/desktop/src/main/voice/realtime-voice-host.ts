import { VoiceAdmissionHost, voiceSupport, type VoiceLink, type VoiceSeat } from '@superone/shared/realtime-voice-admission'
import { VOICE_DISCONNECT_GRACE_MS, type VoiceIdentity, type VoiceSignal, type VoiceStatus } from '@superone/shared/realtime-voice'
import type { RealtimeVoiceStartRequest } from '@superone/shared/agent-types'
import type { Session } from '../session/types'
import { runHostReaction } from '../session/control-context'

export type VoiceEndpoint = { id: string; deviceId?: string; onDisconnect?: (listener: () => void) => () => void; send(signal: VoiceSignal): void }
export type VoiceCallLifecycleEvent = { type: 'started' | 'ended'; sessionId: string; projectPath: string }
export type VoiceCallLifecycleListener = (event: VoiceCallLifecycleEvent) => void

export function voiceCapability(session: { snapshot: Pick<Session['snapshot'], 'harnessId'>; getApiProviderId: Session['getApiProviderId'] } | null | undefined) {
  if (!session) return voiceSupport(null)
  return voiceSupport({ harnessId: session.snapshot.harnessId, apiProviderId: session.getApiProviderId(true) })
}

/**
 * Desktop admission over the shared host. Session remains the owner of the
 * Codex call, the lease, and phone disconnect grace.
 */
export class RealtimeVoiceHost {
  private readonly admission = new VoiceAdmissionHost()
  private readonly lifecycleListeners = new Set<VoiceCallLifecycleListener>()
  private bound: { session: Session | null; endpoint: VoiceEndpoint; attemptId: string } | null = null
  private disconnectTimer?: ReturnType<typeof setTimeout>

  get epoch(): string { return this.admission.epoch }

  onCallLifecycle(listener: VoiceCallLifecycleListener): () => void {
    this.lifecycleListeners.add(listener)
    return () => { this.lifecycleListeners.delete(listener) }
  }

  private emitCallLifecycle(event: VoiceCallLifecycleEvent): void {
    for (const listener of this.lifecycleListeners) {
      try {
        listener(event)
      } catch {
        // a failing listener must not stop the others
      }
    }
  }

  private clearDisconnect(): void {
    clearTimeout(this.disconnectTimer)
    this.disconnectTimer = undefined
  }

  private seat(session: Session, endpoint: VoiceEndpoint): VoiceSeat {
    return {
      endpointId: endpoint.id,
      sessionId: session.id,
      projectPath: session.projectPath,
      capability: voiceCapability(session),
      busy: session.snapshot.status === 'streaming',
      apiProviderId: session.getApiProviderId(true),
      send: (signal) => endpoint.send(signal),
    }
  }

  status(session: Session, endpoint: VoiceEndpoint): VoiceStatus {
    return this.admission.status(this.seat(session, endpoint))
  }

  start(session: Session, endpoint: VoiceEndpoint, attemptId: string, request: RealtimeVoiceStartRequest): VoiceStatus {
    return this.admission.start(this.seat(session, endpoint), attemptId, request, (control) => {
      this.bound = { session, endpoint, attemptId }
      this.emitCallLifecycle({ type: 'started', sessionId: session.id, projectPath: session.projectPath })
      const release = session.retainRealtimeVoice(endpoint.deviceId)
      const proof = session.lease.current
      const unsubscribe = session.onRealtimeSignal((event) => control.receive(event))
      const lifecycle = session.onLifecycle((event) => {
        if (event.type === 'closed') this.admission.end('Session closed')
        else if (event.type === 'control_changed' && (!event.lease || event.lease.leaseId !== proof?.leaseId || event.lease.generation !== proof?.generation)) {
          void runHostReaction(() => this.stop(session, endpoint, attemptId))
        }
      })
      const windowCleanup = endpoint.onDisconnect?.(() => { void this.stop(session, endpoint, attemptId) })
      return {
        start: (next) => session.startRealtimeVoice(next),
        stop: () => runHostReaction(() => session.stopRealtimeVoice()),
        release: () => {
          this.clearDisconnect()
          this.bound = null
          unsubscribe()
          lifecycle()
          windowCleanup?.()
          release()
          this.emitCallLifecycle({ type: 'ended', sessionId: session.id, projectPath: session.projectPath })
        },
      }
    })
  }

  /**
   * Same slot and window teardown as {@link start}, without a Codex offer.
   * The supplied link owns the socket. Admission still passes a placeholder SDP; the link must ignore it.
   */
  startShell(session: Session, endpoint: VoiceEndpoint, attemptId: string, link: VoiceLink): VoiceStatus {
    return this.admission.startShell(this.seat(session, endpoint), attemptId, () => {
      this.bound = { session, endpoint, attemptId }
      this.emitCallLifecycle({ type: 'started', sessionId: session.id, projectPath: session.projectPath })
      const release = session.retainRealtimeVoice(endpoint.deviceId)
      const proof = session.lease.current
      const lifecycle = session.onLifecycle((event) => {
        if (event.type === 'closed') this.admission.end('Session closed')
        else if (event.type === 'control_changed' && (!event.lease || event.lease.leaseId !== proof?.leaseId || event.lease.generation !== proof?.generation)) {
          void runHostReaction(() => this.stop(session, endpoint, attemptId))
        }
      })
      const windowCleanup = endpoint.onDisconnect?.(() => { void this.stop(session, endpoint, attemptId) })
      return {
        start: () => link.start({ sdp: 'v=0\r\n' }),
        stop: () => link.stop(),
        release: () => {
          this.clearDisconnect()
          this.bound = null
          lifecycle()
          windowCleanup?.()
          release()
          link.release?.()
          this.emitCallLifecycle({ type: 'ended', sessionId: session.id, projectPath: session.projectPath })
        },
      }
    })
  }

  /**
   * The same slot as {@link startShell} for a session that lives on another machine.
   * There is no local Session to retain, and a phone disconnect does not apply.
   */
  startDetached(seat: VoiceSeat, endpoint: VoiceEndpoint, attemptId: string, link: VoiceLink): VoiceStatus {
    return this.admission.startShell(seat, attemptId, () => {
      this.bound = { session: null, endpoint, attemptId }
      const windowCleanup = endpoint.onDisconnect?.(() => { void this.stopSeat(seat, attemptId) })
      return {
        start: () => link.start({ sdp: 'v=0\r\n' }),
        stop: () => link.stop(),
        release: () => {
          this.clearDisconnect()
          this.bound = null
          windowCleanup?.()
          link.release?.()
        },
      }
    })
  }

  ready(session: Session, endpoint: VoiceEndpoint, identity: VoiceIdentity): VoiceStatus {
    return this.admission.ready(this.seat(session, endpoint), identity)
  }

  readySeat(seat: VoiceSeat, identity: VoiceIdentity): VoiceStatus {
    return this.admission.ready(seat, identity)
  }

  stop(session: Session, endpoint: VoiceEndpoint, attemptId: string): Promise<VoiceStatus> {
    return this.admission.stop(this.seat(session, endpoint), attemptId)
  }

  stopSeat(seat: VoiceSeat, attemptId: string): Promise<VoiceStatus> {
    return this.admission.stop(seat, attemptId)
  }

  disconnected(deviceId: string): void {
    const bound = this.bound
    if (!bound?.session || bound.endpoint.deviceId !== deviceId || this.disconnectTimer || !this.admission.current()) return
    const session = bound.session
    this.disconnectTimer = setTimeout(() => {
      const active = this.bound
      const current = this.admission.current()
      if (!active?.session || !current) return
      void runHostReaction(() => this.stop(session, active.endpoint, current.attemptId))
      runHostReaction(() => session.lease.releaseDelegate(`phone:${deviceId}`))
    }, VOICE_DISCONNECT_GRACE_MS)
  }

  kicked(deviceId: string): void {
    const bound = this.bound
    if (!bound?.session || bound.endpoint.deviceId !== deviceId) return
    const session = bound.session
    void runHostReaction(() => this.stop(session, bound.endpoint, bound.attemptId))
    runHostReaction(() => session.lease.releaseDelegate(`phone:${deviceId}`))
  }

  reconnect(session: Session, endpoint: VoiceEndpoint): void {
    if (!this.bound?.session) return
    if (!this.admission.retarget(endpoint.id, session.id, (signal) => endpoint.send(signal))) return
    this.clearDisconnect()
    if (this.bound) this.bound = { ...this.bound, session, endpoint }
  }
}

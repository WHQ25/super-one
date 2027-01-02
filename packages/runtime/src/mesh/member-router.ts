import { omitHeldRestoreData, WindowRestoreCache } from '@superone/shared/transcript-window/restore-data'
import { createHash, randomUUID } from 'node:crypto'
import type { ControlLease, ControlLostEvent, RpcError, SessionLoadResult, TopicSubscribeInput } from '@superone/shared/environment'
import type { DetailUpdate } from '@superone/shared/environment/detail'
import { isNodeMutatingCall, LEASE_FREE_SESSION_WRITES } from '@superone/shared/environment/rpc-mutating-methods'
import { TRANSCRIPT_WINDOW_METHOD, type TranscriptWindowResult } from '@superone/shared/environment/transcript-window'
import { readTopicRef, type TopicRef } from '@superone/shared/environment/topics'
import type { RpcStreamHandlers } from '@superone/shared/environment/rpc-connection'
import { extendReportedChain } from '@superone/shared/environment/rpc'
import { authorizeMeshCall, capabilityIsNarrowed, harnessForMeshCall, narrowedRouteMode } from '@superone/shared/environment/capability-registry'
import type { DraftControl } from '../drafts'
import type { AuthenticatedClient } from '../server/auth-service'
import type { RpcContext, RpcResult } from '../server/rpc-context'
import { ConnectionDelivery, detailMessageId } from '../stream'
import { RoutedControl, type RoutedGrant } from './member-route-control'
import { RoutedDelivery } from './member-route-delivery'
import { RoutedGrants, type RoutedGrantOwner } from './member-route-grants'
import { recordCapabilityActivity } from './grants'
import { watchMeshSteps } from './grant-watch'
import { routedPaths } from './route-authority'
import { sendsInvocationWakeOn } from './target'

/** A topic stream this host follows on a link, for one routed reader. */
export interface MemberLinkStream { close(): void; update(topics: TopicRef[]): Promise<void> }

/**
 * The next hop of a routed call: this host's own connection to another
 * environment. Calls go out with this host's credentials, and topics are read
 * from the one feed this host already follows there.
 */
export interface MemberLink {
  environmentId: string
  /** Relay legs of the transport this link runs over, when the host knows it. */
  relayLegs?: number
  client: {
    /** `reported`: the members the call came through before this host, sent with it for the provider's log. `meshId`: the mesh the call is made in. */
    rpc<T = unknown>(method: string, payload?: unknown, environmentId?: string, commandKey?: string, reported?: readonly string[], meshId?: string): Promise<T>
    subscribeDetail(input: { sessionId: string; detailRef: string; subscriptionId: string }, onUpdate: (update: DetailUpdate) => void): Promise<DetailUpdate>
    unsubscribeDetail(input: { sessionId: string; subscriptionId: string }): Promise<void>
    onControlLost?(listener: (event: ControlLostEvent) => void): () => void
  }
  follow(input: Omit<TopicSubscribeInput, 'subscriptionId'>, handlers: RpcStreamHandlers): Promise<MemberLinkStream>
}
type Target = MemberLink
/** What a routed call needs of its request context: the caller's push streams, the command key and the mesh it is made in. */
export type MemberRouteContext = Pick<RpcContext, 'streams' | 'idempotencyKey' | 'reportedChain' | 'meshId'>
export interface MemberRpcRoute {
  dispatch(environmentId: string, method: string, payload: unknown, ctx: MemberRouteContext): Promise<RpcResult>
  close(): void
}
export interface MemberRpcRouter {
  open(client: AuthenticatedClient): MemberRpcRoute
  releaseSessions(sessionId?: string): Promise<void>
  close(): void
}
const error = (code: string, message: string) => Object.assign(new Error(message), { code })
const record = (payload: unknown): Record<string, unknown> => payload && typeof payload === 'object' && !Array.isArray(payload) ? payload as Record<string, unknown> : {}
/**
 * The holder a routed reader's window has at the source. A phone shows one
 * session and names no holder. A desktop names one per session it shows, and
 * the source drops a holder's other sessions, so each keeps its own.
 */
const routedWindowHolder = (actor: string, named: string | undefined) =>
  named === undefined ? actor : `${actor}:${createHash('sha256').update(named).digest('hex').slice(0, 32)}`
const notGranted = (what: string, reason: 'not_granted' | 'unavailable' = 'not_granted') =>
  Object.assign(error('forbidden', `not granted: ${what}`), { details: { reason } })

/**
 * This host's link to an environment. `caller` is `member` once a mesh
 * member's call was admitted by what this host passes on to it, and `paired`
 * for a client whose pairing with this host is its only authorization. A
 * member's call stays in the mesh `home` names: its next hop must read it there.
 */
export type MemberLinkResolver = (environmentId: string, caller: 'member' | 'paired', home?: string) => Promise<MemberLink> | MemberLink

export interface MemberRouterOptions {
  /** A caller's delegated control of a resource was taken, renewed or ended. */
  changed?: ConstructorParameters<typeof RoutedGrants>[1]
  /** Whether this host has a link to the environment; one it has none to is answered as not this host. */
  knows?: (environmentId: string) => boolean
  /**
   * Home of the mesh a call is made in, while the mesh is on and the host
   * is in it, null otherwise. A mesh member's call is admitted against it
   * (`route-authority.ts`); with no mesh, a member's call is refused.
   */
  meshHome?: (meshId: string | undefined) => string | null
  /**
   * Whether a paired client that is no mesh member may route. Its pairing is
   * then its authorization, as for the phones paired with a desktop.
   */
  pairedClients?: boolean
  /**
   * The composer drafts this host keeps for its clients. A client that
   * creates a session elsewhere from one proves its draft lease here, where
   * the draft and the lease live (`sessionCreateForNextHop`).
   */
  drafts?: Pick<DraftControl, 'assertControl'>
}

/**
 * A session created from a composer draft is fenced by that draft's lease, so
 * two devices cannot both start it. The lease is held on the host that keeps
 * the draft, which for a routed call is this one, not the next hop: check it
 * here and send the call on without the draft fields the next hop cannot
 * check.
 */
function sessionCreateForNextHop(p: Record<string, unknown>, actor: string, drafts: MemberRouterOptions['drafts']): Record<string, unknown> {
  const { draftId, draftLeaseId, ...rest } = p
  if (draftId === undefined && draftLeaseId === undefined) return p
  if (typeof draftId !== 'string' || !draftId || typeof draftLeaseId !== 'string' || !draftLeaseId) {
    throw error('invalid_argument', 'draftId and draftLeaseId are required together')
  }
  if (!drafts) throw error('unsupported', 'Draft control is not supported on this host')
  drafts.assertControl(draftId, actor, draftLeaseId)
  return rest
}

/** The widest page a provider serves of a session list. */
const ROWS_WINDOW = 500

/** Sessions whose harness a router remembers before it starts over. */
const HARNESS_CACHE_LIMIT = 4096

/** Calls that read this host's own feed of the next hop or hold control there; they reach one hop only. */
const ONE_HOP_METHODS: ReadonlySet<string> = new Set([
  'topic.subscribe', 'session.subscribeDetail', 'session.load', TRANSCRIPT_WINDOW_METHOD,
])

/**
 * Cut session rows to the allowed harnesses. Null when the result is not
 * rows that each name a harness, so the caller refuses what it cannot judge.
 */
function allowedRows(result: unknown, allowed: ReadonlySet<string>): unknown[] | null {
  if (!Array.isArray(result)) return null
  const kept: unknown[] = []
  for (const row of result) {
    const harness = row && typeof row === 'object' ? (row as { harnessId?: unknown }).harnessId : undefined
    if (typeof harness !== 'string') return null
    if (allowed.has(harness)) kept.push(row)
  }
  return kept
}

/**
 * Routes a client's envelopes for another environment over a link this host
 * holds. This host decides who may send the call, calls the next hop as
 * itself with the caller as its lease delegate, and re-serves its own feed
 * of that environment to the caller.
 *
 * A mesh member is admitted by what this host passes on to it
 * (`route-authority.ts`), checked again on every call. When that is narrowed
 * to some harnesses, this host looks up a session's harness on the next hop
 * before sending a call about it, cuts session lists to the allowed
 * harnesses, and refuses what it cannot filter. Withdrawing a step ends what
 * the member reaches from that provider and leaves its connection open.
 *
 * Calls reach a provider several members away one hop at a time; streams and
 * control reach one hop only. A session host's request that a provider run
 * one action (`invocation.wake`) is such a call: each host sends it on
 * while the step it passes on stands, so a step taken back, or a host that
 * is away, stops the next action.
 */
export function createMemberRpcRouter(resolve: MemberLinkResolver,
  options: MemberRouterOptions = {}): MemberRpcRouter {
  const { changed, knows } = options
  const control = new RoutedControl()
  const grants = new RoutedGrants(control, changed)
  const upstream = new Map<string, { client: Target['client']; stop(): void }>()
  const routes = new Set<MemberRpcRoute>()
  /** A session's harness does not change, so one lookup on the next hop serves every later call. */
  const harnesses = new Map<string, string>()
  const harnessKey = (environmentId: string, sessionId: string) => JSON.stringify([environmentId, sessionId])
  return {
    open(client) {
      const actor = client.clientSessionId
      /** By home: a paired client may call in several meshes. */
      const stepWatches = new Map<string, () => void>()
      const stopSteps = () => {
        for (const stop of stepWatches.values()) stop()
        stepWatches.clear()
      }
      let streams: MemberRouteContext['streams']
      /** The provider behind each environment this caller was admitted to; null is one outside the roster. */
      const providers = new Map<string, string | null>()
      let routedAs: string | undefined
      /**
       * The member this caller routes as now, read for every call: a paired
       * client proves which member it is after it connected (`mesh.bind`).
       * Where a pairing is an authorization of its own it stays one, bound
       * to a member or not.
       */
      const memberNow = (): string | undefined => {
        const member = client.mesh !== true && options.pairedClients === true ? undefined : client.meshFingerprint?.toLowerCase()
        if (member !== routedAs) {
          // What was kept for the member it was before is not this member's.
          stopSteps()
          providers.clear()
          routedAs = member
        }
        return member
      }
      /**
       * Decide a call before it leaves: the link it takes, how far the
       * provider is, and the harnesses a narrowed grant allows (null when it
       * is not narrowed).
       */
      const admit = async (environmentId: string, method: string, payload: Record<string, unknown>, meshId: string | undefined, reported?: readonly string[]): Promise<{ target: MemberLink; hops: number; allowed: ReadonlySet<string> | null }> => {
        const linkTo = async (nextHop: string, caller: 'member' | 'paired') => {
          const link = await resolve(nextHop, caller, caller === 'member' ? options.meshHome?.(meshId) ?? undefined : undefined)
          if (link.environmentId !== nextHop) throw error('identity_conflict', 'Route reached another environment')
          return link
        }
        const member = memberNow()
        if (!member) {
          if (client.mesh === true || options.pairedClients !== true) throw notGranted(method)
          return { target: await linkTo(environmentId, 'paired'), hops: 1, allowed: null }
        }
        const home = options.meshHome?.(meshId) ?? null
        const capability = authorizeMeshCall({ method, payload, grants: [] }).capability || method
        if (!home) throw notGranted(capability)
        if (!stepWatches.has(home)) stepWatches.set(home, watchMeshSteps(home, member, (origin, reason) => { void endRoutes(origin, reason) }))
        /** This host's own log of what it sends on: the caller, the provider, and what the caller reported. */
        const logged = (outcome: 'ok' | 'denied' | 'unavailable', provider: string | null = null) => {
          if (method === 'environment.descriptor' || method === 'environment.health') return
          recordCapabilityActivity(home, { capability, directCaller: member, ...(reported?.length ? { reported: reported.slice(0, -1) } : {}), ...(provider ? { originMember: provider } : {}), outcome })
        }
        let refusal: unknown = notGranted(capability)
        for (const path of routedPaths(home, member, environmentId)) {
          if (!path.reachable) {
            // Nothing was withdrawn; the member that passes this on is away.
            if (authorizeMeshCall({ method, payload, grants: path.grants }).ok) refusal = error('unavailable', 'The member that passes this capability on is not connected')
            continue
          }
          // A request to run tools names none, and the provider holds the action to what it grants this host:
          // this host sends it on only on a whole step.
          if (method === 'invocation.wake' && !sendsInvocationWakeOn({ capability, grants: path.grants })) continue
          let target: MemberLink
          try {
            target = await linkTo(path.nextHop, 'member')
          } catch (failure) {
            refusal = failure
            continue
          }
          const known = (sessionId: string) => harnesses.get(harnessKey(environmentId, sessionId))
          const narrowed = capabilityIsNarrowed(path.grants, capability)
          const wanted = new Set<string>()
          if (narrowed) {
            // Under a narrowed grant a session is judged by its harness, which only the provider knows.
            authorizeMeshCall({ method, payload, grants: path.grants, lookupHarness: (sessionId) => { wanted.add(sessionId); return undefined } })
            for (const sessionId of wanted) {
              if (known(sessionId)) continue
              const found = await target.client.rpc<{ harnessId?: unknown } | null>('session.get', { sessionId, includeTranscript: false }, environmentId, undefined, reported, meshId).catch(() => null)
              if (typeof found?.harnessId !== 'string') continue
              if (harnesses.size >= HARNESS_CACHE_LIMIT) harnesses.clear()
              harnesses.set(harnessKey(environmentId, sessionId), found.harnessId)
            }
          }
          const decision = authorizeMeshCall({ method, payload, grants: path.grants, lookupHarness: known })
          const mode = narrowed && capability === 'agent' ? narrowedRouteMode(method, payload) : null
          const blocked = !decision.ok ? decision.reason === 'unavailable' ? 'unavailable' : 'not_granted'
            : [...wanted].some((sessionId) => !known(sessionId)) ? 'not_granted'
              : mode === 'refuse' ? 'unavailable'
                // A call the registry judges by its session, naming none, is not sent on for this host to answer for.
                : mode === 'input' && wanted.size === 0 && harnessForMeshCall(method, payload, () => undefined) === null ? 'unavailable' : null
          if (blocked) {
            refusal = notGranted(decision.capability || capability, blocked)
            continue
          }
          providers.set(environmentId, path.targetKey)
          logged('ok', path.targetKey)
          return { target, hops: path.hops, allowed: narrowed ? new Set(decision.filterHarnesses ?? []) : null }
        }
        logged((refusal as { code?: string }).code === 'forbidden' && (refusal as { details?: { reason?: string } }).details?.reason !== 'unavailable' ? 'denied' : 'unavailable')
        throw refusal
      }
      /** A step ended: what this caller reaches from that provider closes; null is every provider. */
      const endRoutes = async (origin: string | null, reason: string) => {
        const reaches = (environmentId: string) => origin === null || providers.get(environmentId) === origin
        for (const [subscriptionId, subscription] of [...subscriptions]) {
          if (!reaches(subscription.environmentId)) continue
          try { owner.push?.({ type: 'client', event: { type: 'grant_revoked', reason, subscriptionId } }) } catch { /* closed wire */ }
          if (streams) streams.close(subscriptionId)
          else subscription.stream.close()
        }
        for (const [subscriptionId, pending] of [...opening]) {
          if (!reaches(pending.environmentId)) continue
          pending.active = false
          opening.delete(subscriptionId)
        }
        const ended = new Set<string>()
        for (const [subscriptionId, detail] of [...details]) {
          if (!reaches(detail.environmentId)) continue
          details.delete(subscriptionId)
          ended.add(detail.environmentId)
          if (detail.nativeId && detail.target) void detail.target.client.unsubscribeDetail({ sessionId: detail.sessionId, subscriptionId: detail.nativeId }).catch(() => {})
        }
        for (const environmentId of new Set([...ended, ...deliveries.keys(), ...control.environmentsOf(actor)])) {
          if (reaches(environmentId)) await grants.revokeActor(actor, environmentId).catch(() => {})
        }
      }
      const owner: RoutedGrantOwner = { active: true }
      const views = new RoutedDelivery()
      const restoreCache = new WindowRestoreCache()
      const deliveries = new Map<string, ConnectionDelivery>()
      const subscriptions = new Map<string, { environmentId: string; stream: MemberLinkStream }>()
      const opening = new Map<string, { environmentId: string; active: boolean }>()
      const details = new Map<string, { environmentId: string; sessionId: string; nativeId?: string; target?: Target }>()
      let closed = false
      const deliveryFor = (environmentId: string, ctx: MemberRouteContext) => {
        if (!ctx.streams?.delivery) throw error('failed_precondition', 'Routed RPC requires a connection')
        let delivery = deliveries.get(environmentId)
        if (!delivery) deliveries.set(environmentId, delivery = new ConnectionDelivery(ctx.streams.delivery.policy))
        return delivery
      }
      const topicsOf = (environmentId: string, value: unknown): TopicRef[] => {
        if (!Array.isArray(value) || value.length > 64) throw error('invalid_argument', 'topics must be a bounded list of topic refs')
        const topics = value.map(readTopicRef)
        if (topics.some(topic => !topic)) throw error('invalid_argument', 'Invalid topic ref')
        for (const topic of topics as TopicRef[]) {
          if (topic.environmentId !== environmentId) throw error('identity_conflict', 'Topic belongs to another environment')
          if (topic.kind === 'session' && !views.has(environmentId, topic.sessionId)) throw error('failed_precondition', 'Load the scoped session before following it')
        }
        return topics as TopicRef[]
      }
      const route: MemberRpcRoute = {
        async dispatch(environmentId, method, payload, ctx) {
          if (knows && !knows(environmentId)) return { error: { code: 'environment_mismatch', message: 'environmentId does not match this node' } }
          let captured: RoutedGrant | undefined
          owner.push = ctx.streams?.push
          streams = ctx.streams
          let intent: { environmentId: string; active: boolean } | undefined
          let detailIntent: { environmentId: string; sessionId: string; nativeId?: string; target?: Target } | undefined
          const p = record(payload)
          const subscriptionId = String(p.subscriptionId ?? '')
          // Whoever sends a member's call on names it; the next hop logs that as this host's word.
          const member = memberNow()
          const reported = member ? extendReportedChain(ctx.reportedChain, member) : undefined
          const meshId = member ? ctx.meshId ?? client.meshId : undefined
          try {
            if (closed) throw error('unavailable', 'Phone connection closed')
            // Cancellation is local and must retire an intent even while its target is resolving.
            if (method === 'topic.update' || method === 'topic.unsubscribe') {
              const current = subscriptions.get(subscriptionId)
              const pending = opening.get(subscriptionId)
              if (current && current.environmentId !== environmentId || pending && pending.environmentId !== environmentId) throw error('identity_conflict', 'Subscription belongs to another environment')
              if (method === 'topic.unsubscribe') {
                if (pending) pending.active = false
                opening.delete(subscriptionId)
                if (current) ctx.streams?.close(subscriptionId)
                return { result: { ok: true } }
              }
              if (!current) throw error('not_found', 'No routed subscription')
              const topics = topicsOf(environmentId, p.topics)
              // New topics are admitted as a new subscription would be.
              await admit(environmentId, method, p, meshId, reported)
              if (subscriptions.get(subscriptionId) !== current) throw error('unavailable', 'Phone subscription cancelled')
              await current.stream.update(topics)
              return { result: { ok: true } }
            }
            if (method === 'session.unsubscribeDetail') {
              const current = details.get(subscriptionId)
              if (current && (current.environmentId !== environmentId || current.sessionId !== p.sessionId)) throw error('identity_conflict', 'Detail belongs to another session')
              details.delete(subscriptionId)
              if (current?.nativeId && current.target) await current.target.client.unsubscribeDetail({ sessionId: current.sessionId, subscriptionId: current.nativeId })
              else deliveries.get(environmentId)?.views.unsubscribe(String(p.sessionId ?? ''), subscriptionId)
              return { result: { ok: true } }
            }
            if (method === 'topic.subscribe') {
              if (!ctx.streams || !subscriptionId || !/^\d+$/.test(String(p.afterSequence ?? ''))) throw error('invalid_argument', 'Native subscription and cursor required')
              topicsOf(environmentId, p.topics)
              const current = subscriptions.get(subscriptionId)
              const pending = opening.get(subscriptionId)
              if (current && current.environmentId !== environmentId || pending && pending.environmentId !== environmentId) throw error('identity_conflict', 'Subscription belongs to another environment')
              if (pending) pending.active = false
              if (current) ctx.streams.close(subscriptionId)
              intent = { environmentId, active: true }
              opening.set(subscriptionId, intent)
            }
            if (method === 'session.subscribeDetail') {
              const sessionId = String(p.sessionId ?? '')
              if (!sessionId || !subscriptionId || !p.detailRef || !views.has(environmentId, sessionId)) throw error('failed_precondition', 'Load session before expanding detail')
              if (details.has(subscriptionId)) throw error('conflict', 'Detail subscription already open')
              detailIntent = { environmentId, sessionId }
              details.set(subscriptionId, detailIntent)
            }
            const mutating = isNodeMutatingCall(method, p)
            if (mutating && !ctx.idempotencyKey) throw error('invalid_argument', 'idempotencyKey required for mutating RPC')
            if (method.startsWith('client.') || method.startsWith('composer.') || method === 'session.claimHostAction' || method === 'session.respondHostAction') throw Object.assign(error('not_found', 'Method belongs to the paired desktop'), { details: { unsupported: true, method } })
            // Roster and offer exchange is between two members that hold a link, never sent on for another.
            if (method.startsWith('mesh.')) throw Object.assign(error('not_found', 'Mesh methods are not routed'), { details: { unsupported: true, method } })
            const kind = method.startsWith('terminal.') ? 'terminal' : 'session'
            const acquire = method === `${kind}.acquireControl`
            const renew = method === `${kind}.renewControl`
            const release = method === `${kind}.releaseControl`
            const fenced = renew || release || mutating && (method.startsWith('session.') && !LEASE_FREE_SESSION_WRITES.has(method)
              || method.startsWith('terminal.') && method !== 'terminal.create' || method === 'mcpApps.request')
            // Capture before resolving a target or waiting for its queue; never substitute a later grant.
            const grant = captured = fenced && !acquire ? control.capture(actor, environmentId, kind, p, renew || release) : undefined
            const admitted = await admit(environmentId, method, p, meshId, reported)
            /** A call to the next hop for this caller, with the chain this host reports for it. */
            const send = <T = unknown>(name: string, body: unknown, key?: string) => admitted.target.client.rpc<T>(name, body, environmentId, key, reported, meshId)
            if (admitted.hops > 1 && (acquire || fenced || ONE_HOP_METHODS.has(method))) {
              throw error('unavailable', 'Streams and control through more than one member are not served yet')
            }
            const target = admitted.target
            if (closed) throw error('unavailable', 'Phone connection closed')
            if (intent && (!intent.active || opening.get(subscriptionId) !== intent)) throw error('unavailable', 'Phone subscription cancelled')
            if (detailIntent && details.get(subscriptionId) !== detailIntent) throw error('unavailable', 'Detail subscription cancelled')
            if (grant) control.assertCurrent(grant)
            const commandKey = ctx.idempotencyKey ? JSON.stringify([actor, ctx.idempotencyKey]) : undefined
            if (acquire) {
              const previous = upstream.get(environmentId)
              if (previous?.client !== target.client) {
                previous?.stop()
                upstream.set(environmentId, { client: target.client,
                  stop: target.client.onControlLost?.(event => grants.invalidateProof(event)) ?? (() => {}) })
              }
              const id = String(p[kind === 'session' ? 'sessionId' : 'terminalId'] ?? '')
              if (!id) throw error('invalid_argument', 'Resource id required')
              const resource = kind === 'session' ? { environmentId, sessionId: id } : { environmentId, terminalId: id }
              return await grants.run(resource, async () => {
                if (closed) throw error('unavailable', 'Phone connection closed')
                const lease = await send<ControlLease>(method, { ...p, delegate: actor, yields: false }, commandKey)
                const held = control.remember(actor, environmentId, kind, id, lease)
                await grants.attach(held, owner, () => send(`${kind}.releaseControl`, {
                  leaseId: held.lease.leaseId, generation: held.lease.generation, delegate: actor,
                }, randomUUID()))
                return { result: lease }
              })
            }
            if (renew && grant) {
              return await grants.run(grant.lease.resource, async () => {
                control.assertCurrent(grant)
                const lease = await send<ControlLease>(method, p, commandKey)
                control.renewed(grant, lease)
                grants.renewed(grant)
                return { result: lease }
              })
            }
            if (release && grant) {
              return { result: await grants.release(grant) }
            }
            if (method === TRANSCRIPT_WINDOW_METHOD) {
              // The source keeps this reader's window current under its own holder id on the shared feed.
              // This hop and the phone receive different reader projections.
              const auxiliary = restoreCache.view(environmentId, String(p.sessionId))
              const { haveRestore, ...rest } = p
              const named = typeof p.holder === 'string' && p.holder ? p.holder : undefined
              const holder = routedWindowHolder(actor, named)
              const upstream = await send<TranscriptWindowResult>(method, {
                ...rest, holder, ...(p.includeState !== false && auxiliary.revision ? { haveRestore: auxiliary.revision } : {}),
              })
              const loaded = auxiliary.read(upstream)
              if (closed) throw error('unavailable', 'Phone connection closed')
              auxiliary.remember(upstream)
              return { result: omitHeldRestoreData(views.window(environmentId, loaded, deliveryFor(environmentId, ctx), holder, named), haveRestore) }
            }
            if (method === 'session.load') {
              const loaded = await send<SessionLoadResult>(method, p)
              if (closed) throw error('unavailable', 'Phone connection closed')
              return { result: views.load(environmentId, loaded, deliveryFor(environmentId, ctx), p.includeState !== false) }
            }
            if (method === 'topic.subscribe') {
              const streams = ctx.streams!
              const topics = topicsOf(environmentId, p.topics)
              const delivery = deliveryFor(environmentId, ctx)
              const currentIntent = intent!
              const stream = await target.follow({ ...p, topics } as Omit<TopicSubscribeInput, 'subscriptionId'>, {
                onFrame: frame => { if (currentIntent.active && !closed) streams.push({ type: 'stream', subscriptionId,
                  frame: views.frame(environmentId, frame, delivery, (sessionId, update) => streams.push({ type: 'detail', sessionId, update })) }) },
                onTerminal: event => {
                  if (!currentIntent.active || closed) return
                  streams.push({ type: 'terminal', subscriptionId, event: event.type === 'terminal_owner_changed'
                    ? { ...event, writableByMe: control.owns(actor, environmentId, 'terminal', event.terminalId) } : event })
                },
                onDraft: event => { if (currentIntent.active && !closed) streams.push({ type: 'draft', subscriptionId, event }) },
                onTopic: frame => { if (currentIntent.active && !closed) streams.push({ type: 'topic', subscriptionId, frame }) },
                onEnd: () => { if (currentIntent.active && !closed) streams.push({ type: 'stream', subscriptionId, frame: {
                  sequence: String(p.afterSequence), epoch: String(p.epoch ?? ''), events: [], recover: topics,
                  resnapshot: topics.flatMap(topic => topic.kind === 'session' ? [topic.sessionId] : []),
                } }) },
              })
              if (closed || !currentIntent.active || opening.get(subscriptionId) !== currentIntent) { stream.close(); throw error('unavailable', 'Phone subscription cancelled') }
              opening.delete(subscriptionId)
              const wrapped: MemberLinkStream = { update: next => stream.update(next), close: () => {
                currentIntent.active = false; stream.close()
                if (subscriptions.get(subscriptionId)?.stream === wrapped) subscriptions.delete(subscriptionId)
              } }
              streams.open(subscriptionId, { close: wrapped.close, setTopics: next => { void wrapped.update([...next]).catch(() => {}) } })
              subscriptions.set(subscriptionId, { environmentId, stream: wrapped })
              return { result: { subscriptionId } }
            }
            if (method === 'session.subscribeDetail') {
              const sessionId = String(p.sessionId ?? '')
              const detailRef = String(p.detailRef ?? '')
              const current = detailIntent!
              current.target = target
              current.nativeId = views.summarized(environmentId, sessionId) ? randomUUID() : undefined
              try {
                if (current.nativeId) {
                  const update = await target.client.subscribeDetail({ sessionId, detailRef, subscriptionId: current.nativeId }, update => {
                    if (!closed && details.get(subscriptionId) === current) ctx.streams?.push({ type: 'detail', sessionId, update: { ...update, subscriptionId } })
                  })
                  if (closed || details.get(subscriptionId) !== current) {
                    await target.client.unsubscribeDetail({ sessionId, subscriptionId: current.nativeId }).catch(() => {})
                    throw error('unavailable', 'Detail subscription cancelled')
                  }
                  return { result: { ...update, subscriptionId } }
                }
                const delivery = deliveryFor(environmentId, ctx)
                try { return { result: views.detail(environmentId, { sessionId, detailRef, subscriptionId }, delivery) } }
                catch (err) {
                  if ((err as { code?: string }).code !== 'not_found') throw err
                  const loaded = await send<SessionLoadResult>('session.load', { sessionId, anchorId: detailMessageId(detailRef), limit: 1, includeState: false })
                  if (closed || details.get(subscriptionId) !== current) throw error('unavailable', 'Detail subscription cancelled')
                  views.load(environmentId, loaded, delivery, false)
                  return { result: views.detail(environmentId, { sessionId, detailRef, subscriptionId }, delivery) }
                }
              } catch (err) { if (details.get(subscriptionId) === current) details.delete(subscriptionId); throw err }
            }
            if (admitted.allowed && narrowedRouteMode(method, p) === 'rows') {
              // The provider pages what it lists before this host cuts it, so a page could hide
              // allowed sessions behind others. Ask for the provider's widest page and page here.
              const limit = typeof p.limit === 'number' && Number.isFinite(p.limit) ? Math.max(Math.floor(p.limit), 0) : null
              const offset = typeof p.offset === 'number' && Number.isFinite(p.offset) ? Math.max(Math.floor(p.offset), 0) : 0
              const listed = await send(method, limit === null ? p : { ...p, limit: ROWS_WINDOW, ...('offset' in p ? { offset: 0 } : {}) }, commandKey)
              const rows = allowedRows(listed, admitted.allowed)
              if (rows === null) throw notGranted('agent', 'unavailable')
              return { result: limit === null ? rows : rows.slice(offset, offset + limit) }
            }
            const result = await send(method, method === 'session.create' ? sessionCreateForNextHop(p, actor, options.drafts) : p, commandKey)
            if (method === 'terminal.attach' && result && typeof result === 'object' && 'terminal' in result) {
              return { result: { ...result, terminal: { ...(result.terminal as object), writableByMe: control.owns(actor, environmentId, 'terminal', String(p.terminalId ?? '')) } } }
            }
            return { result }
          } catch (err) {
            if (intent) {
              intent.active = false
              if (opening.get(subscriptionId) === intent) opening.delete(subscriptionId)
            }
            if (detailIntent && details.get(subscriptionId) === detailIntent) details.delete(subscriptionId)
            const e = err as { code?: RpcError['code']; message?: string; details?: unknown }
            if (captured && e.code === 'lease_stale') grants.invalidate(captured)
            return { error: { code: e.code ?? 'internal', message: e.message ?? 'Routed RPC failed', ...(e.details !== undefined ? { details: e.details as Record<string, unknown> } : {}) } }
          }
        },
        close() {
          if (closed) return
          closed = true
          stopSteps()
          grants.detach(owner)
          for (const subscription of subscriptions.values()) subscription.stream.close()
          subscriptions.clear()
          for (const pending of opening.values()) pending.active = false
          opening.clear()
          for (const detail of details.values()) if (detail.nativeId && detail.target) void detail.target.client.unsubscribeDetail({ sessionId: detail.sessionId, subscriptionId: detail.nativeId }).catch(() => {})
          details.clear(); views.clear(); deliveries.clear(); routes.delete(route)
        },
      }
      routes.add(route)
      return route
    },
    releaseSessions: sessionId => grants.releaseSessions(sessionId),
    close() {
      for (const route of [...routes]) route.close()
      for (const watch of upstream.values()) watch.stop()
      upstream.clear()
    },
  }
}

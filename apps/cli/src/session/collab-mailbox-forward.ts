/**
 * Collaboration tools of a session whose mailbox lives, wholly or partly, on
 * the controlling desktop. That is a child launched from there (`parent`), a
 * session linked from there (`link`), or a session that launched agents on
 * another machine through it (`host`, docs/architecture/remote-node-service.md §13.1).
 */

import {
  EMPTY_MAILBOX_HINT,
  EXTERNALLY_LINKED_LAUNCH_UNSUPPORTED,
  NESTED_COLLABORATION_UNSUPPORTED,
  NO_PEERS_HINT,
} from '@superone/runtime/collaboration'
import { HOST_ACTION_TOOL_GROUPS, hostActionToolReply, type HostActionToolReply } from '@superone/shared/environment'
import { FORWARDED_COLLAB_HOST_ACTION_DEADLINE_MS } from '@superone/shared/collab-agent-catalog'
import type { SessionMailboxHost } from '@superone/runtime/session'
import type { HostActionRequestFn, NodeCollabToolHandlers } from './host-action-mcp-core'

/** Where another machine holds a session's mailbox; null when it is here. */
export type ExternalMailboxLookup = (sessionId: string) => 'parent' | 'link' | 'host' | null

/**
 * A session's mailbox split with its controlling desktop, which launches on
 * other machines for it. Its children on this node stay in this node's
 * mailbox; its children elsewhere are in the desktop's.
 */
export interface MailboxHostPort {
  /** This node's environmentId: a launch that names it runs here. */
  environmentId: string
  /** Why `sessionId` cannot share its mailbox with its controller now; null when it can. */
  refuseMove(sessionId: string): string | null
  /** The controller approved `launchIds`: they start there, and it keeps the session's mail from other machines. */
  moved(sessionId: string, launchIds: readonly string[]): void
  /** True when the controller approved `launchId` for `sessionId`. */
  forwardedLaunch(sessionId: string, launchId: string): boolean
  /** Why the session's current controller does not hold its mailbox; null when it does. */
  refuseController(sessionId: string): string | null
  /** True while `sessionId` has a channel in this node's mailbox. */
  hasChannels(sessionId: string): boolean
  /** True when `peerSessionId` is a peer of `sessionId` in this node's mailbox. */
  hasPeer(sessionId: string, peerSessionId: string): boolean
  /** True when this node approved `launchId` for `sessionId`. */
  hasLaunch(sessionId: string, launchId: string): boolean
}

/** What {@link nodeMailboxHost} reads of a session. */
interface MailboxHostSession {
  controllerClientSessionId?: string | null
  botOwner?: unknown
  mailboxHost?: SessionMailboxHost | null
}

/**
 * The node's rules for sharing a session's mailbox: only in a mesh, only for
 * a session a desktop controls, and never for a collaboration child. The desktop that approved holds the mail
 * from other machines; another controller is told where it is.
 */
export function nodeMailboxHost(deps: {
  environmentId: string
  meshEnabled(): boolean
  session(sessionId: string): MailboxHostSession | null | undefined
  hasChannels(sessionId: string): boolean
  hasPeer(sessionId: string, peerSessionId: string): boolean
  hasLaunch(sessionId: string, launchId: string): boolean
  /** True for a collaboration child of a session on this node; it launches nothing. */
  isSpawnChild(sessionId: string): boolean
  setMailboxHost(sessionId: string, host: SessionMailboxHost): void
}): MailboxHostPort {
  return {
    environmentId: deps.environmentId,
    hasChannels: deps.hasChannels,
    hasPeer: deps.hasPeer,
    hasLaunch: deps.hasLaunch,
    refuseMove(sessionId) {
      const session = deps.session(sessionId)
      if (!session) return 'session not found'
      if (!deps.meshEnabled()) {
        return 'Launching on another machine from a session on this node needs the experimental mesh on here, '
          + 'with this node and its desktop in one mesh.'
      }
      if (!session.controllerClientSessionId) {
        return 'No SuperOne desktop controls this session. Open it from the desktop, then launch on another machine.'
      }
      if (session.botOwner) return 'A bot\'s session launches only on the machine its bot lives on.'
      if (deps.isSpawnChild(sessionId)) return NESTED_COLLABORATION_UNSUPPORTED
      return null
    },
    moved(sessionId, launchIds) {
      const session = deps.session(sessionId)
      const holder = session?.mailboxHost?.clientSessionId ?? session?.controllerClientSessionId
      if (!holder) return
      const forwarded = new Set([...(session?.mailboxHost?.forwardedLaunchIds ?? []), ...launchIds])
      deps.setMailboxHost(sessionId, { clientSessionId: holder, forwardedLaunchIds: [...forwarded] })
    },
    forwardedLaunch(sessionId, launchId) {
      return deps.session(sessionId)?.mailboxHost?.forwardedLaunchIds?.includes(launchId) ?? false
    },
    refuseController(sessionId) {
      const session = deps.session(sessionId)
      const holder = session?.mailboxHost?.clientSessionId
      if (holder && session?.controllerClientSessionId === holder) return null
      return 'Your collaborators on other machines are reached through the SuperOne desktop this session launched them from. '
        + 'Control the session from that desktop to reach them.'
    },
  }
}

/** A reply the controller already shaped for the agent. */
export class ForwardedReply {
  constructor(readonly reply: HostActionToolReply) {}
}

/** A list of the controller's machines waits this long at most; the node's own agents never wait. */
const FORWARDED_LIST_DEADLINE_MS = 15_000

export const MIXED_LAUNCH_REQUEST =
  'Launches on this node and launches on other machines are approved separately. '
  + 'Call session_collab_request once for the launches here (no `environment`) and once for those on other machines.'

/** A launchId both this node and the desktop approved: which one to start is unknowable. */
export function duplicateLaunchMessage(launchId: string): string {
  return `Launch ${launchId} was approved both on this node and on the desktop for other machines, so neither is started. `
    + 'Request the launch again with a launchId you have not used before.'
}

function reusedLaunchMessage(launchId: string, where: 'this node' | 'the desktop'): string {
  return `Launch ${launchId} is already approved on ${where}. Use a launchId you have not used before.`
}

function failed(message: string): Error {
  return Object.assign(new Error(message), { code: 'failed_precondition' })
}

type Launches = { launches?: Array<{ environment?: unknown } & Record<string, unknown>> }

function launchesOf(args: unknown): NonNullable<Launches['launches']> {
  const launches = (args && typeof args === 'object' ? args as Launches : {}).launches
  return Array.isArray(launches) ? launches : []
}

/** True when a launch names no machine, or this node. */
function launchesHere(launch: { environment?: unknown }, here: string): boolean {
  const environment = typeof launch.environment === 'string' ? launch.environment.trim() : ''
  return !environment || environment === 'local' || environment === here
}

function argsRecord(args: unknown): Record<string, unknown> {
  return args && typeof args === 'object' ? args as Record<string, unknown> : {}
}

function trimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/** The JSON body of a reply the controller did not mark as an error; null otherwise. */
function replyBody(reply: HostActionToolReply): Record<string, unknown> | null {
  const text = reply.content?.[0]
  if (reply.isError || !text || text.type !== 'text') return null
  try {
    const body = JSON.parse(text.text) as unknown
    return body && typeof body === 'object' ? body as Record<string, unknown> : null
  } catch {
    return null
  }
}

function replyError(reply: HostActionToolReply): string {
  const text = reply.content?.[0]
  const raw = text?.type === 'text' ? text.text : ''
  try {
    const message = (JSON.parse(raw) as { message?: unknown }).message
    if (typeof message === 'string' && message) return message
  } catch { /* plain text */ }
  return raw.replace(/^\[Error\]\s*/, '') || 'The desktop did not answer.'
}

/** The launchIds of an approved reply. */
function approvedLaunchIds(body: Record<string, unknown>): string[] {
  const launches = Array.isArray(body.launches) ? body.launches as Array<{ launchId?: unknown }> : []
  return launches.map((launch) => trimmedString(launch?.launchId)).filter(Boolean)
}

const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error)

/**
 * Collab handlers for a session whose mailbox lives, wholly or partly, on the
 * controlling desktop. A child or linked session (`parent`, `link`) sends send
 * and retrieve there and launches nothing: its children's mail would land
 * here, unread. A session that launched on another machine (`host`) keeps its
 * children on this node here and its children elsewhere on the desktop: each
 * tool goes to the side that owns the launch or peer it names, retrieve reads
 * both, and a send without `to` goes to both.
 */
export function forwardExternalMailboxCollab(
  local: NodeCollabToolHandlers,
  requestHostAction: HostActionRequestFn,
  externalMailbox: ExternalMailboxLookup = () => null,
  mailboxHost?: MailboxHostPort,
): NodeCollabToolHandlers {
  const refuse = (relation: 'parent' | 'link'): never => {
    throw failed(relation === 'parent' ? NESTED_COLLABORATION_UNSUPPORTED : EXTERNALLY_LINKED_LAUNCH_UNSUPPORTED)
  }
  const forward = async (toolName: string, sessionId: string, args: unknown, extra: { deadlineMs?: number; signal?: AbortSignal } = {}) => {
    const refused = externalMailbox(sessionId) === 'host' ? mailboxHost?.refuseController(sessionId) : null
    if (refused) throw failed(refused)
    return new ForwardedReply(hostActionToolReply(await requestHostAction({
      sessionId,
      toolName,
      toolGroup: HOST_ACTION_TOOL_GROUPS.superone,
      args: args ?? {},
      // A replayed send is deduplicated by clientMessageId; a replayed retrieve would drain twice.
      replayPolicy: 'unsafe',
      ...extra,
    })))
  }
  const here = mailboxHost?.environmentId ?? ''
  /** For a `host` session, whether the peer named by `key` in `args` is in this node's mailbox. */
  const ownsPeer = (id: string, args: unknown, key: string) =>
    Boolean(mailboxHost?.hasPeer(id, trimmedString(argsRecord(args)[key])))

  /** Mail of a `host` session from this node's mailbox and the desktop's, each in its own order. */
  const retrieveBoth = async (id: string, args: unknown) => {
    const record = argsRecord(args)
    const from = Array.isArray(record.from) ? record.from.filter((item): item is string => typeof item === 'string') : null
    const localFrom = from?.filter((peer) => mailboxHost!.hasPeer(id, peer))
    const remoteFrom = from?.filter((peer) => !mailboxHost!.hasPeer(id, peer))
    // This node's mail first: a desktop retrieve is acknowledged once it arrives, so it must not be lost to a local failure.
    const mine = !from || localFrom!.length > 0
      ? await local.retrieve(id, from ? { ...record, from: localFrom } : record) as Partial<CollabRetrieveBody>
      : null
    if (from && remoteFrom!.length === 0) return mine
    let theirs: Partial<CollabRetrieveBody> | null = null
    let unavailable: string | null = null
    try {
      const reply = (await forward('session_collab_retrieve', id, from ? { ...record, from: remoteFrom } : record)).reply
      theirs = replyBody(reply)
      if (!theirs) unavailable = replyError(reply)
    } catch (error) {
      unavailable = errorMessage(error)
    }
    if (!mine) {
      if (unavailable) throw failed(unavailable)
      return theirs
    }
    const messages = [...(mine.messages ?? []), ...(theirs?.messages ?? [])]
    const peers = [...(mine.peers ?? []), ...(theirs?.peers ?? [])]
    return {
      status: messages.length > 0 ? 'messages' : 'empty',
      messages,
      peers,
      ...(messages.length === 0 ? { hint: peers.length > 0 ? EMPTY_MAILBOX_HINT : NO_PEERS_HINT } : {}),
      ...(unavailable ? { unavailable: `Mail from other machines could not be read now: ${unavailable}` } : {}),
    }
  }

  /** A `host` session's send without `to`: to its peer here and to its peer on the desktop. */
  const sendBoth = async (id: string, args: unknown) => {
    const results: unknown[] = []
    const errors: string[] = []
    if (mailboxHost!.hasChannels(id)) {
      try { results.push(await local.send(id, args)) } catch (error) { errors.push(errorMessage(error)) }
    }
    try {
      const reply = (await forward('session_collab_send', id, args)).reply
      const body = replyBody(reply)
      if (body) results.push(body)
      else errors.push(replyError(reply))
    } catch (error) {
      errors.push(errorMessage(error))
    }
    if (results.length === 0) throw failed(errors.join(' '))
    if (results.length === 1 && errors.length === 0) return results[0]
    return { status: 'sent', sent: results, ...(errors.length > 0 ? { failed: errors } : {}) }
  }

  return {
    ...(local.suggestTask
      ? {
          suggestTask: (id: string, args: unknown) => {
            const relation = externalMailbox(id)
            return relation === 'parent' || relation === 'link' ? refuse(relation) : local.suggestTask!(id, args)
          },
        }
      : {}),
    listAgents: local.listAgents,
    ...(mailboxHost
      ? {
          listRemoteAgents: async (id: string, args: unknown) => {
            const relation = externalMailbox(id)
            if (relation === 'parent' || relation === 'link') refuse(relation)
            return forward('session_collab_list_agents', id, args, { deadlineMs: FORWARDED_LIST_DEADLINE_MS })
          },
        }
      : {}),
    request: async (id, args, signal) => {
      const relation = externalMailbox(id)
      if (relation === 'parent' || relation === 'link') refuse(relation)
      const launches = launchesOf(args)
      const elsewhere = launches.filter((launch) => !launchesHere(launch, here)).length
      const launchIds = launches.map((launch) => trimmedString(launch.launchId)).filter(Boolean)
      if (elsewhere === 0) {
        const reused = mailboxHost && launchIds.find((launchId) => mailboxHost.forwardedLaunch(id, launchId))
        if (reused) throw failed(reusedLaunchMessage(reused, 'the desktop'))
        return local.request(id, args, signal)
      }
      if (elsewhere < launches.length) throw failed(MIXED_LAUNCH_REQUEST)
      if (!mailboxHost) throw failed('Launching on another machine is only available from the SuperOne desktop app')
      const heldHere = launchIds.find((launchId) => mailboxHost.hasLaunch(id, launchId))
      if (heldHere) throw failed(reusedLaunchMessage(heldHere, 'this node'))
      if (relation !== 'host') {
        const refused = mailboxHost.refuseMove(id)
        if (refused) throw failed(refused)
      }
      const forwarded = await forward('session_collab_request', id, args, {
        deadlineMs: FORWARDED_COLLAB_HOST_ACTION_DEADLINE_MS,
        ...(signal ? { signal } : {}),
      })
      const body = replyBody(forwarded.reply)
      if (body?.status === 'approved') mailboxHost.moved(id, approvedLaunchIds(body))
      return forwarded
    },
    start: async (id, args) => {
      const relation = externalMailbox(id)
      if (relation === 'parent' || relation === 'link') refuse(relation)
      if (relation !== 'host' || !mailboxHost) return local.start(id, args)
      const launchId = trimmedString(argsRecord(args).launchId)
      const forwarded = mailboxHost.forwardedLaunch(id, launchId)
      if (forwarded && mailboxHost.hasLaunch(id, launchId)) throw failed(duplicateLaunchMessage(launchId))
      if (forwarded) return forward('session_collab_start', id, args, { deadlineMs: FORWARDED_COLLAB_HOST_ACTION_DEADLINE_MS })
      // Launches on this node start here without the desktop.
      return local.start(id, args)
    },
    send: async (id, args) => {
      const relation = externalMailbox(id)
      if (relation !== 'host') return relation ? forward('session_collab_send', id, args) : local.send(id, args)
      if (!trimmedString(argsRecord(args).to)) return sendBoth(id, args)
      return ownsPeer(id, args, 'to') ? local.send(id, args) : forward('session_collab_send', id, args)
    },
    retrieve: async (id, args) => {
      const relation = externalMailbox(id)
      if (relation === 'host') return retrieveBoth(id, args)
      return relation ? forward('session_collab_retrieve', id, args) : local.retrieve(id, args)
    },
    ...(local.detach
      ? {
          detach: async (id: string, args: unknown) => {
            const relation = externalMailbox(id)
            if (!relation || (relation === 'host' && ownsPeer(id, args, 'sessionId'))) return local.detach!(id, args)
            if (relation === 'host') return forward('session_collab_detach', id, args)
            // Its children would be this machine's; it has none to detach.
            throw failed('You have no spawn children to detach.')
          },
        }
      : {}),
  }
}

/** What a retrieve answers, on either side. */
interface CollabRetrieveBody {
  status: string
  messages: unknown[]
  peers: unknown[]
}

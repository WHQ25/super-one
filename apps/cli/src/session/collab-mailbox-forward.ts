/**
 * Collaboration tools of a session whose mailbox lives on the controlling
 * desktop. That is a child launched from there (`parent`), a session linked
 * from there (`link`), or a session that launched agents on another machine
 * through it (`host`, docs/architecture/remote-node-service.md §13.1).
 */

import { EXTERNALLY_LINKED_LAUNCH_UNSUPPORTED, NESTED_COLLABORATION_UNSUPPORTED } from '@superone/runtime/collaboration'
import { HOST_ACTION_TOOL_GROUPS, hostActionToolReply, type HostActionToolReply } from '@superone/shared/environment'
import { FORWARDED_COLLAB_HOST_ACTION_DEADLINE_MS } from '@superone/shared/collab-agent-catalog'
import type { SessionMailboxHost } from '@superone/runtime/session'
import type { HostActionRequestFn, NodeCollabToolHandlers } from './host-action-mcp-core'

/** Where another machine holds a session's mailbox; null when it is here. */
export type ExternalMailboxLookup = (sessionId: string) => 'parent' | 'link' | 'host' | null

/**
 * Moving a session's mailbox to its controlling desktop, which launches on
 * other machines for it.
 */
export interface MailboxHostPort {
  /** This node's environmentId: a forwarded launch that names no machine runs here. */
  environmentId: string
  /** Why `sessionId` cannot move its mailbox to its controller now; null when it can. */
  refuseMove(sessionId: string): string | null
  /** The controller approved a launch: it keeps the session's mailbox from now on. */
  moved(sessionId: string): void
  /** Why the session's current controller does not hold its moved mailbox; null when it does. */
  refuseController(sessionId: string): string | null
}

/** What {@link nodeMailboxHost} reads of a session. */
interface MailboxHostSession {
  controllerClientSessionId?: string | null
  botOwner?: unknown
  mailboxHost?: SessionMailboxHost | null
}

/**
 * The node's rules for moving a session's mailbox: only in a mesh, only for a
 * session a desktop controls, and only while it has no channel here (whose
 * mail would then go unread). The desktop that approved holds the mailbox;
 * another controller is told where it is.
 */
export function nodeMailboxHost(deps: {
  environmentId: string
  meshEnabled(): boolean
  session(sessionId: string): MailboxHostSession | null | undefined
  hasChannels(sessionId: string): boolean
  setMailboxHost(sessionId: string, host: SessionMailboxHost): void
}): MailboxHostPort {
  return {
    environmentId: deps.environmentId,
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
      if (deps.hasChannels(sessionId)) {
        return 'This session already collaborates with sessions on this node, and its mailbox stays here. '
          + 'Launch on another machine from a session without collaborators here.'
      }
      return null
    },
    moved(sessionId) {
      const controller = deps.session(sessionId)?.controllerClientSessionId
      if (controller) deps.setMailboxHost(sessionId, { clientSessionId: controller })
    },
    refuseController(sessionId) {
      const session = deps.session(sessionId)
      const holder = session?.mailboxHost?.clientSessionId
      if (holder && session?.controllerClientSessionId === holder) return null
      return 'This session\'s collaboration mailbox is on the SuperOne desktop it launched agents from. '
        + 'Control the session from that desktop to use the collaboration tools.'
    },
  }
}

/** A reply the controller already shaped for the agent. */
export class ForwardedReply {
  constructor(readonly reply: HostActionToolReply) {}
}

/** A list of the controller's machines waits this long at most; the node's own agents never wait. */
const FORWARDED_LIST_DEADLINE_MS = 15_000

function failed(message: string): Error {
  return Object.assign(new Error(message), { code: 'failed_precondition' })
}

type Launches = { launches?: Array<{ environment?: unknown } & Record<string, unknown>> }

function launchesOf(args: unknown): NonNullable<Launches['launches']> {
  const launches = (args && typeof args === 'object' ? args as Launches : {}).launches
  return Array.isArray(launches) ? launches : []
}

/** True when a launch names a machine other than this node. */
function launchesElsewhere(args: unknown, here: string): boolean {
  return launchesOf(args).some((launch) => {
    const environment = typeof launch.environment === 'string' ? launch.environment.trim() : ''
    return Boolean(environment) && environment !== 'local' && environment !== here
  })
}

/** On the controller, a launch that names no machine would mean the controller: name this node. */
function namingThisNode(args: unknown, here: string): unknown {
  const record = args && typeof args === 'object' ? args as Record<string, unknown> : {}
  return {
    ...record,
    launches: launchesOf(args).map((launch) => {
      const environment = typeof launch.environment === 'string' ? launch.environment.trim() : ''
      return !environment || environment === 'local' ? { ...launch, environment: here } : launch
    }),
  }
}

function replyStatus(reply: HostActionToolReply): string | null {
  const text = reply.content?.[0]
  if (reply.isError || !text || text.type !== 'text') return null
  try {
    return String((JSON.parse(text.text) as { status?: unknown }).status ?? '')
  } catch {
    return null
  }
}

/**
 * Collab handlers that send a session's mailbox tools to the controller when
 * its mailbox lives there. A child or linked session sends send and retrieve
 * and launches nothing: its children's mail would land here, unread. A session
 * that launches on another machine moves its whole mailbox to the controller
 * on approval, and from then on every collaboration tool goes there.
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
  const forward = async (toolName: string, sessionId: string, args: unknown, extra: { deadlineMs?: number; signal?: AbortSignal } = {}) =>
    new ForwardedReply(hostActionToolReply(await requestHostAction({
      sessionId,
      toolName,
      toolGroup: HOST_ACTION_TOOL_GROUPS.superone,
      args: args ?? {},
      // A replayed send is deduplicated by clientMessageId; a replayed retrieve would drain twice.
      replayPolicy: 'unsafe',
      ...extra,
    })))
  /** The relation of `id`, after checking a moved mailbox is still reachable through its controller. */
  const relationOf = (id: string) => {
    const relation = externalMailbox(id)
    const refused = relation === 'host' ? mailboxHost?.refuseController(id) : null
    if (refused) throw failed(refused)
    return relation
  }
  const here = mailboxHost?.environmentId ?? ''
  const viaHost = <A extends unknown[], R>(toolName: string, run: (id: string, args: unknown, ...rest: A) => R, deadlineMs?: number) =>
    (id: string, args: unknown, ...rest: A): R | Promise<ForwardedReply> => {
      const relation = relationOf(id)
      if (relation === 'host') return forward(toolName, id, args, deadlineMs ? { deadlineMs } : {})
      return relation ? refuse(relation) : run(id, args, ...rest)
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
            const relation = relationOf(id)
            if (relation === 'parent' || relation === 'link') refuse(relation)
            return forward('session_collab_list_agents', id, args, { deadlineMs: FORWARDED_LIST_DEADLINE_MS })
          },
        }
      : {}),
    request: async (id, args, signal) => {
      const relation = relationOf(id)
      if (relation === 'parent' || relation === 'link') refuse(relation)
      const extra = { deadlineMs: FORWARDED_COLLAB_HOST_ACTION_DEADLINE_MS, ...(signal ? { signal } : {}) }
      if (relation === 'host') return forward('session_collab_request', id, namingThisNode(args, here), extra)
      if (!launchesElsewhere(args, here)) return local.request(id, args, signal)
      if (!mailboxHost) throw failed('Launching on another machine is only available from the SuperOne desktop app')
      const refused = mailboxHost.refuseMove(id)
      if (refused) throw failed(refused)
      const forwarded = await forward('session_collab_request', id, namingThisNode(args, here), extra)
      if (replyStatus(forwarded.reply) === 'approved') mailboxHost.moved(id)
      return forwarded
    },
    start: viaHost('session_collab_start', local.start, FORWARDED_COLLAB_HOST_ACTION_DEADLINE_MS),
    send: (id, args) => {
      const relation = relationOf(id)
      return relation ? forward('session_collab_send', id, args) : local.send(id, args)
    },
    retrieve: (id, args) => {
      const relation = relationOf(id)
      return relation ? forward('session_collab_retrieve', id, args) : local.retrieve(id, args)
    },
    ...(local.detach
      ? {
          detach: (id: string, args: unknown) => {
            const relation = relationOf(id)
            if (relation === 'host') return forward('session_collab_detach', id, args)
            if (!relation) return local.detach!(id, args)
            // Its children would be this machine's; it has none to detach.
            throw failed('You have no spawn children to detach.')
          },
        }
      : {}),
  }
}

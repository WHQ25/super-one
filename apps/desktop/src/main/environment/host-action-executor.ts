import type { ClaimHostActionResult } from '@superone/shared/environment'
import { SESSION_CLEANUP_HOST_ACTION_DEADLINE_MS } from '@superone/shared/session-cleanup'
import { FORWARDED_COLLAB_HOST_ACTION_DEADLINE_MS } from '@superone/shared/collab-agent-catalog'
import { recordProducedPath } from '@superone/runtime/mesh/produced-path'
import { meshStatus } from '@superone/runtime/mesh/store'
import { isMemberSelectedTool, runTargetedTool } from '@superone/runtime/mesh/target'
import type { HostActionExecutor } from './remote-host-action-consumer'
import {
  mapHostActionInputs,
  withInputMapping,
  rewriteInputEchoes,
  syncHostActionOutputs,
  type HostActionSyncDeps,
  type ToolReply,
} from './host-action-sync'
import { executeRemoteSessionScopedTool } from './host-action-session-tools'
import { checkLocalMeshPeerGrants, forgetMeshNamedAction } from './mesh-peer-grants'
import { isMemberInvocation } from './member-invocation-id'
import { isMeshEnvironment } from './mesh-environment-id'
import { releaseHeldDeliveries } from '../mcp/artifact-registry'
import { getActiveMeshDomain } from '../node-host/mesh-domain-ref'
import { ROUTED_TERMINAL_DEADLINE_MS, runRoutedTerminalTool } from '@superone/runtime/terminal/routed'
import { withCallerConfirm, type CallerConfirm } from '../device-agent/caller-confirm'
import { homedir, hostname } from 'node:os'

const BOT_HOME_EXPLICIT_HOST_TOOLS = new Set([
  'bot_home_read',
  'bot_home_post',
  'bot_session_list',
  'bot_session_read',
  'bot_session_handoff',
])

const REMOTE_SESSION_SCOPED_TOOLS = new Set(['session_rename', 'session_tag', 'session_cleanup'])

/**
 * Collaboration tools a node session sends here to launch on other machines
 * through this desktop (`session/collaboration-node-session.ts`); refused
 * outside the mesh rules there.
 */
const NODE_SESSION_COLLAB_TOOLS = new Set([
  'session_collab_list_agents',
  'session_collab_request',
  'session_collab_start',
  'session_collab_detach',
])

/** A forwarded request waits on its confirm card; a forwarded start may clone on another machine. */
const FORWARDED_COLLAB_LONG_TOOLS = new Set(['session_collab_request', 'session_collab_start'])

/**
 * Terminal tabs are PTYs on the node that runs the session; a node that still
 * sends them here predates that and has to be upgraded.
 */
const NODE_LOCAL_TERMINAL_TOOLS = new Set(['terminal_tabs', 'terminal_snapshot', 'terminal_act', 'terminal_wait_for'])
const NODE_LOCAL_AUTOMATION_TOOLS = new Set(['automation_list', 'automation_apply', 'automation_delete'])
const NODE_LOCAL_MINIAPP_TOOLS = new Set([
  'miniapp_list',
  'miniapp_call',
  'miniapp_dev_setup',
  'miniapp_dev_register',
  'miniapp_dev_pack',
  'miniapp_dev_update_types',
])
const CONTROLLER_MINIAPP_UI_TOOLS = new Set([
  'miniapp_open',
  'miniapp_dev_preview',
  'miniapp_dev_reload',
])

export type RemoteMiniAppUiHandler = (input: {
  toolName: 'miniapp_open' | 'miniapp_dev_preview' | 'miniapp_dev_reload'
  environmentId: string
  sessionId: string
  args: Record<string, unknown>
  signal: AbortSignal
}) => Promise<ToolReply>

let remoteMiniAppUiHandler: RemoteMiniAppUiHandler | null = null

export function setRemoteMiniAppUiHandler(handler: RemoteMiniAppUiHandler | null): void {
  remoteMiniAppUiHandler = handler
}

/**
 * Mailbox tools of a collaboration child this desktop launched on the node:
 * the mailbox is here, so the child's send/retrieve run against it.
 */
const REMOTE_CHILD_MAILBOX_TOOLS = new Set(['session_collab_send', 'session_collab_retrieve'])

type ExecutorResult = Awaited<ReturnType<HostActionExecutor>>

/** Holds the action's deadline while the user decides. */
type WhileUserDecides = <T>(waiting: Promise<T>) => Promise<T>

type MeshDomain = NonNullable<ReturnType<typeof getActiveMeshDomain>>

/** This desktop's name in its mesh: a question asked on another machine says where it runs. */
function thisMachineName(domain: MeshDomain | null): string {
  if (!domain) return hostname()
  return meshStatus(domain.nodeHome).members?.find((row) => row.key === domain.memberFingerprint)?.name ?? hostname()
}

/**
 * Asks the user on the calling member's session host, for an action that runs here
 * on its behalf. `cancelled` when that host is not connected or the action ended
 * before the answer: nothing is approved then, even by a late yes.
 */
async function askCallerSessionHost(input: {
  host: Pick<import('./environment-host').EnvironmentHost, 'meshMemberLink'>
  member: string
  actionId: string
  question: string
  /** A routed `run` / `attach`, which the session host decides like one of its own. */
  terminal?: Record<string, unknown> | null
  signal: AbortSignal
  whileUserDecides: WhileUserDecides
}): Promise<{ approved: boolean } | { cancelled: string }> {
  const link = input.host.meshMemberLink(input.member)
  if (!link) return { cancelled: 'the session host is not connected' }
  const { signal } = input
  // No deadline while the user decides; the action ending stops the wait.
  const ended = new Promise<null>((resolve) => {
    if (signal.aborted) resolve(null)
    else signal.addEventListener('abort', () => resolve(null), { once: true })
  })
  const asked = link.rpc('invocation.raiseInteraction', {
    actionId: input.actionId,
    question: input.question,
    ...(input.terminal ? { terminal: input.terminal } : {}),
  }) as Promise<{ approved?: boolean }>
  const answer = await input.whileUserDecides(Promise.race([asked, ended]))
  if (signal.aborted || !answer) return { cancelled: 'the action ended before the answer' }
  return { approved: answer.approved === true }
}

/**
 * A mesh member's session routed a `terminal_*` call to this desktop: run it on
 * this desktop's PTYs, asking on that member's session host before every
 * `run` / `attach`. Refused unless the caller is a known mesh member here.
 */
async function runRoutedTerminal(
  claimed: ClaimHostActionResult,
  args: Record<string, unknown>,
  connectionId: string,
  signal: AbortSignal,
  whileUserDecides: WhileUserDecides,
): Promise<ExecutorResult> {
  const { getEnvironmentHost } = await import('./environment-host')
  const host = getEnvironmentHost()
  const member = host.environmentIdOf(connectionId)
  const domain = getActiveMeshDomain()
  const known = member && domain ? meshStatus(domain.nodeHome).members?.some((row) => row.environmentId === member) : false
  const manager = (await import('../mcp/superone-mcp-server')).getTerminalToolDeps()?.manager
  if (!member || !domain || !known || !manager) {
    return { outcome: 'failed', error: { code: 'forbidden', message: 'terminal tabs here take calls from members of this mesh only' } }
  }
  const thisMachine = thisMachineName(domain)
  const [{ getRecentFolders }, { localCheckoutsOf }] = await Promise.all([import('../recent-folders'), import('./local-repo-twins')])
  // This desktop's most recent checkout of the session's repository, where a new tab opens.
  const [projectRoot] = claimed.sessionRepoIdentity
    ? await localCheckoutsOf(claimed.sessionRepoIdentity, getRecentFolders().map((folder) => folder.path))
    : []
  const reply = await runRoutedTerminalTool({
    manager,
    toolName: claimed.toolName,
    args,
    caller: { member, sessionId: claimed.sessionId },
    homeDir: homedir(),
    projectRoot: projectRoot ?? null,
    signal,
    confirm: async (request) => {
      // A `run` / `attach` carries its command, so the session host decides it like one of its own;
      // a session host that predates this reads only the question.
      const terminal = request.action === 'close' ? null : {
        action: request.action,
        command: request.command,
        cwd: request.cwd,
        ...(request.rule ? { rule: request.rule } : {}),
        ...(request.tabTitle ? { tabTitle: request.tabTitle } : {}),
        ...(request.description ? { description: request.description } : {}),
        host: thisMachine,
      }
      const answer = await askCallerSessionHost({
        host, member, actionId: claimed.actionId, question: `On ${thisMachine}: ${request.message}`, terminal, signal, whileUserDecides,
      })
      if ('cancelled' in answer) return { action: 'cancel', reason: answer.cancelled }
      return answer.approved ? { action: 'accept', remember: null } : { action: 'decline' }
    },
  })
  return { outcome: 'succeeded', result: reply }
}

/**
 * `device_request_control` from a member's session: that session has no chat
 * here to prompt in, so its own host asks the user (`device-agent/caller-confirm.ts`).
 */
async function callerConfirmFor(
  claimed: ClaimHostActionResult,
  connectionId: string,
  signal: AbortSignal,
  whileUserDecides: WhileUserDecides,
): Promise<CallerConfirm> {
  const { getEnvironmentHost } = await import('./environment-host')
  const host = getEnvironmentHost()
  const member = host.environmentIdOf(connectionId)
  const thisMachine = thisMachineName(getActiveMeshDomain())
  return async (question) => {
    if (!member) return { approved: false, reason: 'the session host is not known to this desktop' }
    const answer = await askCallerSessionHost({
      host, member, actionId: claimed.actionId, question: `On ${thisMachine}: ${question}`, signal, whileUserDecides,
    })
    return 'cancelled' in answer ? { approved: false, reason: answer.cancelled } : answer
  }
}

const HOST_ACTION_EXECUTION_TIMEOUT_MS = 120_000

const runHostAction: HostActionExecutor = async (
  claimed,
  signal,
  connectionId,
) => {
  if (signal.aborted) {
    return {
      outcome: 'failed',
      error: { code: 'aborted', message: 'host action aborted before execution' },
    }
  }
  // A call for another member's session: one the session host marked as such, and every call on a
  // connection this desktop dialed as a member, whatever the claim says.
  const memberConnection = isMemberInvocation(connectionId)
  // Such a connection controls no session: only a tool a session addresses to a member runs on it.
  if (memberConnection && !isMemberSelectedTool(claimed.toolName)) {
    return { outcome: 'failed', error: { code: 'forbidden', message: `${claimed.toolName} runs only for the session's controller` } }
  }
  // On an environment shared with this desktop the session's host is a member too, not a node paired here: it acts
  // here only as far as this desktop grants it. Renaming, tagging or cleaning up its own session touches nothing here;
  // a collaboration tool checks each machine it launches on itself, and the mailbox ones reach only its own peers.
  const sharedEnvironment = isMeshEnvironment(connectionId)
    && ![REMOTE_SESSION_SCOPED_TOOLS, NODE_SESSION_COLLAB_TOOLS, REMOTE_CHILD_MAILBOX_TOOLS].some((tools) => tools.has(claimed.toolName))
  if (claimed.meshGrants || memberConnection || sharedEnvironment) {
    const decision = claimed.meshGrants ? runTargetedTool({ tool: claimed.toolName, grants: claimed.meshGrants }) : { ok: true as const }
    if (!decision.ok) {
      return { outcome: 'failed', error: { code: 'forbidden', message: decision.message } }
    }
    const localDecision = await checkLocalMeshPeerGrants(claimed, connectionId)
    if (!localDecision.ok) {
      return { outcome: 'failed', error: { code: 'forbidden', message: localDecision.message } }
    }
  }

  const args =
    claimed.args && typeof claimed.args === 'object' && !Array.isArray(claimed.args)
      ? (claimed.args as Record<string, unknown>)
      : {}

  /** Runs here for a session another member hosts, past the mesh checks above. */
  const targeted = !!claimed.meshGrants || memberConnection
  const routedTerminal = targeted && NODE_LOCAL_TERMINAL_TOOLS.has(claimed.toolName)
  const executionTimeoutMs = claimed.toolName === 'session_cleanup'
    ? SESSION_CLEANUP_HOST_ACTION_DEADLINE_MS
    : FORWARDED_COLLAB_LONG_TOOLS.has(claimed.toolName) ? FORWARDED_COLLAB_HOST_ACTION_DEADLINE_MS
      : routedTerminal ? ROUTED_TERMINAL_DEADLINE_MS : HOST_ACTION_EXECUTION_TIMEOUT_MS
  const runAbort = new AbortController()
  const onOuterAbort = () => runAbort.abort()
  signal.addEventListener('abort', onOuterAbort, { once: true })

  let raceWinner: 'work' | 'deadline' | null = null
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined
  let onDeadline = () => {}
  // The deadline bounds execution: it stops while the user decides on a routed command.
  let deadlineLeftMs = executionTimeoutMs
  let deadlineArmedAt: number | null = null
  const armDeadline = () => {
    deadlineArmedAt = Date.now()
    deadlineTimer = setTimeout(() => onDeadline(), deadlineLeftMs)
  }
  const whileUserDecides = async <T>(waiting: Promise<T>): Promise<T> => {
    clearTimeout(deadlineTimer)
    if (deadlineArmedAt !== null) deadlineLeftMs = Math.max(0, deadlineLeftMs - (Date.now() - deadlineArmedAt))
    deadlineArmedAt = null
    try {
      return await waiting
    } finally {
      if (raceWinner === null && !runAbort.signal.aborted) armDeadline()
    }
  }

  try {
    const work = (async (): Promise<ExecutorResult> => {
      try {
        if (NODE_SESSION_COLLAB_TOOLS.has(claimed.toolName)) {
          return await runNodeSessionCollabTool(claimed, args, connectionId, runAbort.signal)
        }

        if (routedTerminal) return await runRoutedTerminal(claimed, args, connectionId, runAbort.signal, whileUserDecides)
        if (NODE_LOCAL_TERMINAL_TOOLS.has(claimed.toolName)) {
          return {
            outcome: 'failed',
            error: {
              code: 'failed_precondition',
              message:
                `${claimed.toolName} runs on the node that hosts the session, not on this desktop. `
                + 'Upgrade the remote node to use terminal tabs; until then run the command in your shell tool.',
            },
          }
        }

        if (NODE_LOCAL_AUTOMATION_TOOLS.has(claimed.toolName)) {
          return {
            outcome: 'failed',
            error: {
              code: 'failed_precondition',
              message:
                `${claimed.toolName} runs on the node that hosts the session, not on this desktop. `
                + 'Upgrade the remote node so automations are stored and scheduled in the execution environment.',
            },
          }
        }

        if (NODE_LOCAL_MINIAPP_TOOLS.has(claimed.toolName)) {
          return {
            outcome: 'failed',
            error: {
              code: 'failed_precondition',
              message:
                `${claimed.toolName} runs on the node that hosts the session, not on this desktop. `
                + 'Upgrade the remote node to run mini-apps in the execution environment.',
            },
          }
        }

        if (CONTROLLER_MINIAPP_UI_TOOLS.has(claimed.toolName) && remoteMiniAppUiHandler) {
          const { getEnvironmentHost } = await import('./environment-host')
          const environmentId = getEnvironmentHost().environmentIdOf(connectionId) ?? ''
          const reply = await remoteMiniAppUiHandler({
            toolName: claimed.toolName as 'miniapp_open' | 'miniapp_dev_preview' | 'miniapp_dev_reload',
            environmentId,
            sessionId: claimed.sessionId,
            args,
            signal: runAbort.signal,
          })
          return reply.isError
            ? { outcome: 'failed', error: reply, result: reply }
            : { outcome: 'succeeded', result: reply }
        }

        if (REMOTE_CHILD_MAILBOX_TOOLS.has(claimed.toolName)) {
          return await runRemoteChildMailboxTool(claimed, args, connectionId)
        }

        // A bot's own session on its node; the node offers it to no other session.
        if (claimed.toolName === 'notify_user') {
          return await runNodeBotNotify(claimed, args, connectionId)
        }
        // The rooms and their log are this desktop's; the bot is told from the node's session, never from an argument.
        if (claimed.toolName === 'room_send' || claimed.toolName === 'room_read') {
          return await runNodeBotRoomTool(claimed.toolName, claimed, args, connectionId)
        }
        if (claimed.toolName === 'bot_request_secret') {
          return await runNodeBotSecretRequest(claimed, args, connectionId, runAbort.signal)
        }
        if (BOT_HOME_EXPLICIT_HOST_TOOLS.has(claimed.toolName)) {
          return await runNodeBotHomeTool(
            claimed.toolName as 'bot_home_read' | 'bot_home_post' | 'bot_session_list' | 'bot_session_read' | 'bot_session_handoff',
            claimed,
            args,
            connectionId,
          )
        }

        if (REMOTE_SESSION_SCOPED_TOOLS.has(claimed.toolName)) {
          return await executeRemoteSessionScopedTool(
            claimed,
            args,
            connectionId,
            runAbort.signal,
          )
        }

        const aborted = (): ExecutorResult => ({
          outcome: 'failed',
          error: {
            code: 'aborted',
            message: 'host action aborted or timed out during execution',
          },
        })

        const sync = await resolveSyncContext(connectionId, runAbort.signal, {
          actionId: claimed.actionId,
          claimToken: claimed.claimToken,
        })
        // Shared by the outer mapping and any nested one, so every mapped input is named back as given.
        const echoes = new Map<string, string>()
        const mappedArgs = sync ? await mapHostActionInputs(args, { ...sync, sessionId: claimed.sessionId, toolName: claimed.toolName, echoes }) : args
        if (runAbort.signal.aborted || raceWinner === 'deadline') return aborted()

        const { executeSuperoneMcpToolCollecting } = await import('../mcp/superone-mcp-tool-surface')
        if (runAbort.signal.aborted || raceWinner === 'deadline') return aborted()
        const runTool = () => executeSuperoneMcpToolCollecting(
          claimed.sessionId,
          claimed.toolName,
          mappedArgs,
          runAbort.signal,
          connectionId,
        )
        const askCaller = targeted && claimed.toolName === 'device_request_control'
          ? await callerConfirmFor(claimed, connectionId, runAbort.signal, whileUserDecides)
          : null
        const run = askCaller ? () => withCallerConfirm(askCaller, runTool) : runTool
        const { result: rawResult, artifacts, held } = sync
          ? await withInputMapping({ ...sync, sessionId: claimed.sessionId, echoes }, run)
          : await run()
        if (artifacts.length > 0) {
          const domain = getActiveMeshDomain()
          if (domain && domain.experimentalMeshEnabled() && meshStatus(domain.nodeHome).inMesh) {
            for (const artifact of artifacts) {
              try {
                recordProducedPath(domain.nodeHome, claimed.sessionId, artifact.path, domain.memberFingerprint)
              } catch {
                // best effort: provenance bookkeeping must not fail the tool result
              }
            }
          }
        }
        let toolResult: unknown
        if (sync && artifacts.length > 0) {
          toolResult = await syncHostActionOutputs(claimed.sessionId, artifacts, held, rawResult as ToolReply, claimed.claimExpiresAt, sync)
        } else {
          releaseHeldDeliveries(held.values())
          toolResult = rawResult
        }
        toolResult = rewriteInputEchoes(toolResult, echoes)
        if (runAbort.signal.aborted || raceWinner === 'deadline') return aborted()

        const isError = Boolean((toolResult as { isError?: boolean })?.isError)
        if (isError) {
          return { outcome: 'failed', error: toolResult, result: toolResult }
        }
        return { outcome: 'succeeded', result: toolResult }
      } finally {
        if (raceWinner === 'deadline') {
          try {
            const { default: log } = await import('../logger')
            log.warn(
              '[host-action] tool completed after timeout/abort (side effects may have applied):',
              claimed.toolName,
              claimed.actionId,
            )
          } catch {
            // best effort: logging the late completion is diagnostic only
          }
        }
      }
    })()

    void work.catch(() => undefined)

    const deadline = new Promise<ExecutorResult>((resolve) => {
      onDeadline = () => {
        runAbort.abort()
        resolve({
          outcome: 'failed',
          error: {
            code: 'timeout',
            message: `host action exceeded ${executionTimeoutMs}ms`,
          },
        })
      }
      armDeadline()
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(deadlineTimer)
          resolve({
            outcome: 'failed',
            error: { code: 'aborted', message: 'host action aborted during execution' },
          })
        },
        { once: true },
      )
    })

    const result = await Promise.race([
      work.then((r) => {
        if (raceWinner == null) raceWinner = 'work'
        return r
      }),
      deadline.then((r) => {
        if (raceWinner == null) raceWinner = 'deadline'
        return r
      }),
    ])
    return result
  } catch (err) {
    if (signal.aborted || runAbort.signal.aborted) {
      return {
        outcome: 'failed',
        error: { code: 'aborted', message: 'host action aborted during execution' },
      }
    }
    return {
      outcome: 'failed',
      error: {
        code: 'executor_error',
        message: err instanceof Error ? err.message : String(err),
      },
    }
  } finally {
    signal.removeEventListener('abort', onOuterAbort)
    clearTimeout(deadlineTimer)
  }
}

async function resolveSyncContext(
  connectionId: string,
  signal: AbortSignal,
  claim: { actionId: string; claimToken: string },
): Promise<HostActionSyncDeps | null> {
  const { getEnvironmentHost } = await import('./environment-host')
  const host = getEnvironmentHost()
  const zone = host.getSyncZone(connectionId)
  if (!zone) return null
  const transfers = host.artifactTransfers
  if (!transfers) return null
  return {
    zone,
    connectionId,
    signal,
    renewClaim: (ttlMs) => host.renewHostActionClaim(connectionId, { ...claim, ttlMs }),
    put: (input) => host.artifactPut(connectionId, input),
    get: (input) => host.artifactGet(connectionId, input),
    stat: (input) => host.artifactStat(connectionId, input.sessionId, input.relativePath),
    list: (input) => host.artifactList(connectionId, input),
    transfers,
    log: {
      warn: (...args) => void import('../logger').then((m) => m.default.warn(...args)).catch(() => undefined),
    },
  }
}

async function runRemoteChildMailboxTool(
  claimed: ClaimHostActionResult,
  args: Record<string, unknown>,
  connectionId: string,
): Promise<ExecutorResult> {
  const { getEnvironmentHost } = await import('./environment-host')
  const environmentId = getEnvironmentHost().environmentIdOf(connectionId)
  const { runRemoteChildMailboxTool: run } = await import('../session/session-collaboration')
  const { reply, onResponded } = await run(environmentId, claimed.sessionId, claimed.toolName, args)
  return reply.isError
    ? { outcome: 'failed', error: reply, result: reply }
    : { outcome: 'succeeded', result: reply, ...(onResponded ? { onResponded } : {}) }
}

async function runNodeSessionCollabTool(
  claimed: ClaimHostActionResult,
  args: Record<string, unknown>,
  connectionId: string,
  signal: AbortSignal,
): Promise<ExecutorResult> {
  const { getEnvironmentHost } = await import('./environment-host')
  const environmentId = getEnvironmentHost().environmentIdOf(connectionId)
  const { getSessionHost } = await import('../mcp/superone-mcp-server')
  const host = getSessionHost()
  if (!host) return { outcome: 'failed', error: { code: 'unavailable', message: 'Session host is unavailable' } }
  const { runNodeSessionCollabTool: run } = await import('../session/collaboration-node-session')
  const reply = await run(
    { sessionId: claimed.sessionId, environmentId, connectionId, actionId: claimed.actionId },
    claimed.toolName,
    args,
    host as import('../session/types').SessionManager,
    signal,
  )
  return reply.isError ? { outcome: 'failed', error: reply, result: reply } : { outcome: 'succeeded', result: reply }
}

async function runNodeBotNotify(
  claimed: ClaimHostActionResult,
  args: Record<string, unknown>,
  connectionId: string,
): Promise<ExecutorResult> {
  const { getEnvironmentHost } = await import('./environment-host')
  const environmentId = getEnvironmentHost().environmentIdOf(connectionId)
  const { notifyUserFromNode } = await import('../mcp/bot-notify-tools')
  const { nodeSessionBotOwner } = await import('../bots/bot-node')
  const reply = await notifyUserFromNode({
    environmentId, connectionId, sessionId: claimed.sessionId, args,
    // A routine's run session was started by the node; its owner is on the node's record.
    loadNodeOwner: () => (environmentId ? nodeSessionBotOwner(environmentId, claimed.sessionId) : Promise.resolve(null)),
  })
  return reply.isError ? { outcome: 'failed', error: reply, result: reply } : { outcome: 'succeeded', result: reply }
}

async function runNodeBotRoomTool(
  tool: 'room_send' | 'room_read',
  claimed: ClaimHostActionResult,
  args: Record<string, unknown>,
  connectionId: string,
): Promise<ExecutorResult> {
  const { getEnvironmentHost } = await import('./environment-host')
  const { roomToolFromNode } = await import('../mcp/bot-room-tools')
  const reply = await roomToolFromNode(tool, args, { environmentId: getEnvironmentHost().environmentIdOf(connectionId), sessionId: claimed.sessionId })
  return reply.isError ? { outcome: 'failed', error: reply, result: reply } : { outcome: 'succeeded', result: reply }
}

async function runNodeBotSecretRequest(
  claimed: ClaimHostActionResult,
  args: Record<string, unknown>,
  connectionId: string,
  signal: AbortSignal,
): Promise<ExecutorResult> {
  const { getEnvironmentHost } = await import('./environment-host')
  const { botSecretRequestFromNode } = await import('../mcp/bot-secret-tools')
  const reply = await botSecretRequestFromNode({
    environmentId: getEnvironmentHost().environmentIdOf(connectionId),
    connectionId,
    sessionId: claimed.sessionId,
    args: args as unknown as import('../mcp/bot-secret-tools').BotRequestSecretArgs,
    signal,
  })
  return reply.isError ? { outcome: 'failed', error: reply, result: reply } : { outcome: 'succeeded', result: reply }
}

async function runNodeBotHomeTool(
  tool: 'bot_home_read' | 'bot_home_post' | 'bot_session_list' | 'bot_session_read' | 'bot_session_handoff',
  claimed: ClaimHostActionResult,
  args: Record<string, unknown>,
  connectionId: string,
): Promise<ExecutorResult> {
  const { getEnvironmentHost } = await import('./environment-host')
  const { botHomeToolFromNode } = await import('../mcp/bot-home-tools')
  const reply = await botHomeToolFromNode(tool, args, {
    environmentId: getEnvironmentHost().environmentIdOf(connectionId),
    sessionId: claimed.sessionId,
  })
  return reply.isError ? { outcome: 'failed', error: reply, result: reply } : { outcome: 'succeeded', result: reply }
}

export const desktopHostActionExecutor: HostActionExecutor = async (claimed, signal, connectionId) => {
  try {
    return await runHostAction(claimed, signal, connectionId)
  } finally {
    // An action a member asked this desktop to run is run once: answered, failed or given up, it is asked for again.
    if (claimed.meshGrants || isMemberInvocation(connectionId) || isMeshEnvironment(connectionId)) await forgetMeshNamedAction(claimed, connectionId)
  }
}

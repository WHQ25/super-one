import type { ClaimHostActionResult } from '@superone/shared/environment'
import { capabilityOfTool } from '@superone/shared/environment/capability-registry'
import { SESSION_CLEANUP_HOST_ACTION_DEADLINE_MS } from '@superone/shared/session-cleanup'
import { recordCapabilityActivity } from '@superone/runtime/mesh/grants'
import { effectiveCapabilityGrants } from '@superone/runtime/mesh/local-limits'
import { recordProducedPath } from '@superone/runtime/mesh/produced-path'
import { meshStatus } from '@superone/runtime/mesh/store'
import { runTargetedTool } from '@superone/runtime/mesh/target'
import type { HostActionExecutor } from './remote-host-action-consumer'
import {
  mapHostActionInputs,
  withInputMapping,
  syncHostActionOutputs,
  type HostActionSyncDeps,
  type ToolReply,
} from './host-action-sync'
import { executeRemoteSessionScopedTool } from './host-action-session-tools'
import { releaseHeldDeliveries } from '../mcp/artifact-registry'
import { getActiveMeshDomain } from '../node-host/mesh-domain-ref'

const REMOTE_SESSION_SCOPED_TOOLS = new Set(['session_rename', 'session_tag', 'session_cleanup'])

const NODE_LOCAL_COLLAB_TOOLS = new Set([
  'session_collab_list_agents',
  'session_collab_request',
  'session_collab_start',
  'session_collab_detach',
])

/**
 * Terminal tabs are PTYs on the node that runs the session; a node that still
 * sends them here predates that and has to be upgraded.
 */
const NODE_LOCAL_TERMINAL_TOOLS = new Set(['terminal_tabs', 'terminal_snapshot', 'terminal_act', 'terminal_wait_for'])
const NODE_LOCAL_AUTOMATION_TOOLS = new Set(['automation_list', 'automation_apply', 'automation_delete'])

/**
 * Mailbox tools of a collaboration child this desktop launched on the node:
 * the mailbox is here, so the child's send/retrieve run against it.
 */
const REMOTE_CHILD_MAILBOX_TOOLS = new Set(['session_collab_send', 'session_collab_retrieve'])

type ExecutorResult = Awaited<ReturnType<HostActionExecutor>>

const HOST_ACTION_EXECUTION_TIMEOUT_MS = 120_000

async function checkLocalMeshPeerGrants(
  claimed: ClaimHostActionResult,
  connectionId: string,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const domain = getActiveMeshDomain()
  if (!domain || !domain.experimentalMeshEnabled()) return { ok: true }
  const status = meshStatus(domain.nodeHome)
  if (!status.inMesh) return { ok: true }
  try {
    const { getEnvironmentHost } = await import('./environment-host')
    const envId = getEnvironmentHost().environmentIdOf(connectionId)
    if (!envId) return { ok: true }
    const peer = status.members?.find((member) => member.environmentId === envId)
    if (!peer) return { ok: true }
    const localGrants = effectiveCapabilityGrants(domain.nodeHome, peer.key)
    const localDecision = runTargetedTool({ tool: claimed.toolName, grants: localGrants })
    if (!localDecision.ok) return localDecision
    const toolCap = capabilityOfTool(claimed.toolName)
    recordCapabilityActivity(domain.nodeHome, {
      directCaller: peer.key,
      reported: [peer.key],
      capability: toolCap ?? claimed.toolName,
      outcome: 'allowed',
    })
  } catch {}
  return { ok: true }
}

export const desktopHostActionExecutor: HostActionExecutor = async (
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
  if (claimed.meshGrants) {
    const decision = runTargetedTool({ tool: claimed.toolName, grants: claimed.meshGrants })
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

  const executionTimeoutMs = claimed.toolName === 'session_cleanup'
    ? SESSION_CLEANUP_HOST_ACTION_DEADLINE_MS
    : HOST_ACTION_EXECUTION_TIMEOUT_MS
  const runAbort = new AbortController()
  const onOuterAbort = () => runAbort.abort()
  signal.addEventListener('abort', onOuterAbort, { once: true })

  let raceWinner: 'work' | 'deadline' | null = null
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined

  try {
    const work = (async (): Promise<ExecutorResult> => {
      try {
        if (NODE_LOCAL_COLLAB_TOOLS.has(claimed.toolName)) {
          return {
            outcome: 'failed',
            error: {
              code: 'failed_precondition',
              message:
                `${claimed.toolName} is node-local (SessionRuntime collab). `
                + 'It is not advertised as a Host Action; upgrade the remote node.',
            },
          }
        }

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
        const mappedArgs = sync ? await mapHostActionInputs(args, { ...sync, sessionId: claimed.sessionId, toolName: claimed.toolName }) : args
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
        const { result: rawResult, artifacts, held } = sync
          ? await withInputMapping({ ...sync, sessionId: claimed.sessionId }, runTool)
          : await runTool()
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
      deadlineTimer = setTimeout(() => {
        runAbort.abort()
        resolve({
          outcome: 'failed',
          error: {
            code: 'timeout',
            message: `host action exceeded ${executionTimeoutMs}ms`,
          },
        })
      }, executionTimeoutMs)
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


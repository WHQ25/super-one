/**
 * `session_collab_list_agents`, `_request`, `_start` and `_detach` of a
 * session on a node this desktop controls, arriving as Host Actions. The
 * session launches on this desktop and on other machines through it, and
 * this desktop keeps its mailbox (docs/architecture/remote-node-service.md
 * §13.1); the mailbox tools themselves arrive through `runRemoteChildMailboxTool`.
 */

import type { AgentEvent, SessionAgentLaunchConfig } from '@superone/shared/agent-types'
import { collabAgentDetail, collabAgentSummary, unknownCollabAgentMessage } from '@superone/shared/collab-agent-catalog'
import { parseGrantConfig } from '@superone/runtime/collaboration'
import { getDb } from '../db/database'
import { REMOTE_ENDPOINT_PROJECT_PREFIX } from '../db/remote-endpoint-project'
import { findSessionAgentProfile, listSessionAgentProfiles } from './agent-profiles'
import { errorResult, toolResult } from './collaboration-host'
import { collaborationStore } from './collaboration-mailbox'
import { nodeAgentLaunchCheck, type NodeAgentLaunchTarget } from './collaboration-mesh-check'
import {
  connectedEnvironment,
  listRemoteAgentEnvironments,
  localCollabEnvironment,
  remoteCollabTarget,
  remotePort,
} from './collaboration-remote'
import {
  detachSessionChild,
  requestNodeSessionAgents,
  startSessionAgent,
  type NodeSessionCaller,
  type NodeSessionParent,
  type RequestSessionAgentsArgs,
  type SessionDetachArgs,
  type SessionStartArgs,
} from './session-collaboration'
import { rejectSessionAgentsConfirm, resolveSessionAgentsConfirm } from './session-collaboration-confirm'
import type { SessionManager } from './types'

type ToolReply = ReturnType<typeof toolResult>

/**
 * Why `sessionId` cannot be the caller's own session; null when it can. A
 * session of this desktop, or an endpoint recorded for another machine, is
 * not a node session asking for itself.
 */
function callerMismatch(caller: { sessionId: string; environmentId: string }): string | null {
  const row = getDb().prepare(`
    SELECT p.path AS path FROM sessions s JOIN projects p ON p.id = s.project_id WHERE s.id = ?
  `).get(caller.sessionId) as { path: string } | undefined
  if (row && !row.path.startsWith(REMOTE_ENDPOINT_PROJECT_PREFIX)) return `${caller.sessionId} is a session of this desktop`
  const target = remoteCollabTarget(caller.sessionId)
  if (target && target.environmentId !== caller.environmentId) return `${caller.sessionId} runs on another machine`
  return null
}

/** The asking session on its node: its project there and the checkout it runs in. */
async function describeNodeParent(caller: NodeSessionCaller): Promise<NodeSessionParent> {
  const env = await connectedEnvironment(caller.environmentId)
  const p = await remotePort()
  const session = await p.getSession(caller.connectionId, caller.sessionId)
  const project = session?.projectId
    ? (await p.listProjects(caller.connectionId)).find((item) => item.projectId === session.projectId)
    : undefined
  if (!session || !project) throw new Error(`${caller.sessionId} is not a session on ${env.label}`)
  return { label: env.label, project, cwd: session.cwd ?? null, title: session.title ?? null }
}

/** The confirm card opens on the node session; its answer settles the card this desktop waits on. */
function nodeConfirmEmitter(caller: NodeSessionCaller) {
  return {
    emitHostEvent(event: AgentEvent): void {
      if (event.type !== 'permission_request' || !event.request.sessionAgentsConfirm) return
      const { requestId, sessionAgentsConfirm } = event.request
      void (async () => {
        const p = await remotePort()
        if (!p.requestAgentsConfirm) throw new Error('That machine cannot show the confirm card; update SuperOne there.')
        return p.requestAgentsConfirm(caller.connectionId, {
          sessionId: caller.sessionId,
          actionId: caller.actionId,
          launches: sessionAgentsConfirm.launches,
          profiles: sessionAgentsConfirm.profiles,
        })
      })().then((answer) => {
        const action = answer.action === 'accept' || answer.action === 'decline' ? answer.action : 'cancel'
        resolveSessionAgentsConfirm(requestId, action, answer.content)
      }, (error: unknown) => {
        rejectSessionAgentsConfirm(requestId, error instanceof Error ? error.message : String(error))
      })
    },
  }
}

/**
 * The machines a session on node `hostEnvironmentId` can launch on, each with
 * the harnesses it may run there: this desktop with its own profiles when it
 * grants the node `agent`, and the other connected machines the node may use
 * (`nodeAgentLaunchCheck`).
 */
export async function nodeSessionAgentEnvironments(hostEnvironmentId: string): Promise<Awaited<ReturnType<typeof listRemoteAgentEnvironments>>> {
  const local = listSessionAgentProfiles()
  const check = await nodeAgentLaunchCheck(hostEnvironmentId)
  const admits = (launch: NodeAgentLaunchTarget) => check([launch]).ok
  const [desktop, remotes] = await Promise.all([
    admits({ environmentId: null }) ? localCollabEnvironment() : undefined,
    listRemoteAgentEnvironments(local, (environmentId) => environmentId !== hostEnvironmentId && admits({ environmentId })),
  ])
  const runnable = <T extends { harnessId: string }>(environmentId: string | null, agents: T[]) =>
    agents.filter((agent) => admits({ environmentId, harness: agent.harnessId }))
  return [
    ...(desktop ? [{ ...desktop, agents: runnable(null, local) }] : []),
    ...remotes.map((env) => ({ ...env, agents: runnable(env.environmentId, env.agents) })),
  ]
}

/** The caller's machines to launch on, as `nodeSessionAgentEnvironments` lists them. */
async function listNodeSessionAgents(caller: NodeSessionCaller, args: { id?: string; environment?: string }): Promise<ToolReply> {
  const environments = await nodeSessionAgentEnvironments(caller.environmentId)
  const id = args.id?.trim()
  const environment = args.environment?.trim()
  if (id && environment) {
    const agents = environments.find((env) => env.environmentId === environment)?.agents ?? []
    const agent = findSessionAgentProfile(agents, id)
    return agent
      ? toolResult(collabAgentDetail(agent))
      : toolResult({ status: 'error', message: unknownCollabAgentMessage(id, environment) }, true)
  }
  return toolResult({
    environments: environments.map((env) => ({
      environmentId: env.environmentId,
      label: env.label,
      agents: env.agents.map(collabAgentSummary),
    })),
  })
}

/** The grant of `launchId` must be this caller's, and its machine and harness must still be accepted. */
async function checkStart(caller: NodeSessionCaller, args: SessionStartArgs): Promise<string | null> {
  const launchId = typeof args.launchId === 'string' ? args.launchId.trim() : ''
  const grant = launchId ? collaborationStore().grantForLaunch(caller.sessionId, launchId) : null
  if (!grant) return null
  const config = parseGrantConfig<SessionAgentLaunchConfig & { peerHarnessId?: string }>(grant.config_json)
  if (config.remoteParent?.environmentId !== caller.environmentId) return `${launchId} was not approved for this session`
  const target = config.remote?.environmentId ?? config.remotePeer?.environmentId
  const harness = grant.kind === 'link'
    ? config.peerHarnessId
    : findSessionAgentProfile(listSessionAgentProfiles(), grant.agent_id)?.harnessId ?? grant.agent_id.replace(/-base$/, '')
  const decision = (await nodeAgentLaunchCheck(caller.environmentId))([{ environmentId: target ?? null, ...(harness ? { harness } : {}) }])
  return decision.ok ? null : decision.message
}

/**
 * A collaboration tool from `sessionId` on the node behind `connectionId`
 * (`environmentId`). Refused outside the mesh rules.
 */
export async function runNodeSessionCollabTool(
  input: { sessionId: string; environmentId: string | null; connectionId: string; actionId: string },
  toolName: string,
  args: Record<string, unknown>,
  host: SessionManager,
  signal?: AbortSignal,
): Promise<ToolReply> {
  try {
    const { environmentId } = input
    const decision = (await nodeAgentLaunchCheck(environmentId))([])
    if (!decision.ok) return toolResult({ status: 'error', message: decision.message }, true)
    const caller: NodeSessionCaller = { ...input, environmentId: environmentId! }
    const mismatch = callerMismatch(caller)
    if (mismatch) return toolResult({ status: 'error', message: mismatch }, true)
    switch (toolName) {
      case 'session_collab_list_agents':
        return await listNodeSessionAgents(caller, args as { id?: string; environment?: string })
      case 'session_collab_request':
        return await requestNodeSessionAgents({
          caller,
          parent: await describeNodeParent(caller),
          args: args as unknown as RequestSessionAgentsArgs,
          emitter: nodeConfirmEmitter(caller),
          check: async (launches) => {
            const result = (await nodeAgentLaunchCheck(caller.environmentId))(launches)
            return result.ok ? null : result.message
          },
          ...(signal ? { signal } : {}),
        })
      case 'session_collab_start': {
        const refused = await checkStart(caller, args as unknown as SessionStartArgs)
        if (refused) return toolResult({ status: 'error', message: refused }, true)
        return await startSessionAgent(caller.sessionId, args as unknown as SessionStartArgs, host)
      }
      case 'session_collab_detach':
        return await detachSessionChild(caller.sessionId, args as unknown as SessionDetachArgs, host)
      default:
        return toolResult({ status: 'error', message: `${toolName} is not a collaboration tool` }, true)
    }
  } catch (error) {
    return errorResult(error)
  }
}

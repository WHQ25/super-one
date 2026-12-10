import { agentMentionTargetsFromProfiles } from '@superone/shared/agent-mention-tags'
import type { AgentMentionEnvironment } from '@superone/shared/agent-environment-mention'
import { listSessionAgentProfiles } from './agent-profiles'
import { nodeSessionAgentEnvironments } from './collaboration-node-session'
import { listRemoteAgentEnvironments } from './collaboration-remote'

/**
 * Other machines for `@agent <env> <name>`, with the collaborators each can
 * run: the same list `session_collab_list_agents` gives a session on that
 * host, so every chip is a launch the host accepts. `hostEnvironmentId` is
 * the node a session runs on; null is this desktop. Machines with no
 * collaborator are left out.
 */
export async function listAgentMentionEnvironments(hostEnvironmentId: string | null): Promise<AgentMentionEnvironment[]> {
  const environments = hostEnvironmentId
    ? await nodeSessionAgentEnvironments(hostEnvironmentId)
    : await listRemoteAgentEnvironments(listSessionAgentProfiles())
  return environments.flatMap((environment) => {
    const agents = agentMentionTargetsFromProfiles(environment.agents)
    return agents.length > 0 ? [{ environmentId: environment.environmentId, label: environment.label, agents }] : []
  })
}

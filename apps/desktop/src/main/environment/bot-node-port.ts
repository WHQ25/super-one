/**
 * A node-bound bot's view of paired machines, served by EnvironmentHost
 * (docs/features/bots.md §On a paired node).
 */

import { remoteProjectKey } from '@superone/shared/remote-resource-key'
import type { BotNodePort } from '../bots/bot-node'
import { connectedEnvironment } from '../session/collaboration-remote'
import { getEnvironmentHost } from './environment-host'
import { RemoteEnvironmentGateway } from './remote-environment-gateway'

export function environmentHostBotNodePort(): BotNodePort {
  const host = getEnvironmentHost()
  const gateway = async (connectionId: string): Promise<RemoteEnvironmentGateway> => {
    const env = (await host.listEnvironments({ includeDescriptors: false })).find((item) => item.connectionId === connectionId)
    const gw = env ? host.getGateway(env.environmentId) : null
    if (!(gw instanceof RemoteEnvironmentGateway)) {
      throw Object.assign(new Error('The bot\'s computer is not connected.'), { code: 'failed_precondition' })
    }
    return gw
  }
  return {
    async environment(environmentId) {
      const env = await connectedEnvironment(environmentId)
      return { connectionId: env.connectionId, label: env.label, harnessIds: env.harnessIds }
    },
    async openHome(connectionId, path) {
      const project = await (await gateway(connectionId)).openProject(path, undefined, true)
      return { projectId: project.projectId, path: project.path }
    },
    async writeFile(connectionId, input) {
      await (await gateway(connectionId)).workspace.writeFile({
        project: { environmentId: input.environmentId, projectId: input.projectId },
        relativePath: input.relativePath,
        content: input.content,
      })
    },
    async createSession(connectionId, input) {
      return (await gateway(connectionId)).sessions.create({
        project: { environmentId: input.environmentId, projectId: input.projectId },
        providerId: input.providerId,
        title: input.title,
        systemPromptAppend: input.systemPromptAppend,
        bot: input.bot,
        options: input.options,
      })
    },
    projectKey: (connectionId, path) => remoteProjectKey(connectionId, path),
    async callAutomation(connectionId, method, input) {
      return (await gateway(connectionId)).callAutomation(method, input)
    },
  }
}

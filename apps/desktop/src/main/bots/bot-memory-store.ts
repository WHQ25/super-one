/**
 * The experience store a session's memory tools and entry summaries use. In
 * every session of a bot — work sessions included — that is the bot's own
 * `memory/` folder, borrowing the machine's store read-only when it has
 * nothing (docs/features/bots.md §Memory travels with the bot).
 */

import { InteractionMemoryStore } from '@superone/runtime/fs/interaction-memory'
import { botCheckoutProjectKey, botMemoryDir } from '@superone/runtime/fs/bot-home'
import { superoneHome } from '../superone-home'
import { getBotService } from './bot-service'

export function memoryStoreForSession(input: {
  sessionId: string
  /** The project the session belongs to (machine store scope). */
  projectPath?: string
  /** The session's working directory (a bot checkout scopes the bot's notes to its repository). */
  cwd?: string
  actor?: string
}): InteractionMemoryStore {
  const machine = new InteractionMemoryStore(superoneHome()).withContext({
    ...(input.actor ? { actor: input.actor } : {}),
    projectPath: input.projectPath,
  })
  const owner = getBotService()?.sessionBot(input.sessionId, input.projectPath)
  const home = owner?.bot.homePath
  if (!home) return machine
  const projectKeyFor = (path: string) => botCheckoutProjectKey(home, path)
  return new InteractionMemoryStore(botMemoryDir(home), input.actor, undefined, { layout: 'bot', projectKeyFor, fallback: machine })
    .withContext({ projectPath: input.cwd ?? home })
}

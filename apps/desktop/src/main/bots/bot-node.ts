/**
 * Bots bound to a paired node (docs/features/bots.md §On a paired node). The
 * desktop keeps the definition, the soul and the user file, schedules nothing
 * there yet and reaches the user; the node runs the bot's sessions with its own
 * credentials. Its home on the node is `~/.superone/bots/<botId>`: the bot's
 * notes live there, and the desktop writes copies of SOUL.md and USER.md into
 * it each time it starts a session there.
 *
 * A sandbox bot (§In a sandbox) takes the same path through the node in its
 * sandbox, which this desktop starts first; there the home is mounted, so no
 * copies are written and the host's memory index holds.
 */

import { readFileSync } from 'node:fs'
import { join, posix } from 'node:path'
import { botPermissionMode, botSystemPrompt, type BotRole } from '@superone/shared/bot'
import { baseSessionProviderId } from '@superone/shared/session-provider-definitions'
import { BOT_SHARED_DIRNAME, BOT_SOUL, BOT_USER, botUserFile } from '@superone/runtime/fs/bot-home'
import { buildBotMemoryIndex } from '@superone/runtime/fs/bot-memory'
import type { BotRow } from '../db-bots'
import { getBotSandboxRow, insertBotNodeSession, newestBotNodeSession, type BotNodeSessionRow } from '../db-bots'
import { getSandboxManager } from '../environment/managed-sandbox/sandbox-manager'

/** The bot's home on its node, as the node expands it. */
export function nodeBotHomePath(botId: string): string {
  return `~/.superone/bots/${botId}`
}

export interface BotNodeEnvironment {
  connectionId: string
  label: string
  /** Session harnesses ready there. */
  harnessIds: string[]
}

/** What a node-bound bot needs from the environment layer; production adapts EnvironmentHost. */
export interface BotNodePort {
  /** The connected node; throws a readable error when it is unknown or offline. */
  environment(environmentId: string): Promise<BotNodeEnvironment>
  /** Register (creating when missing) the bot's home on the node as a project. */
  openHome(connectionId: string, path: string): Promise<{ projectId: string; path: string }>
  writeFile(connectionId: string, input: { environmentId: string; projectId: string; relativePath: string; content: string }): Promise<void>
  createSession(connectionId: string, input: {
    environmentId: string
    projectId: string
    providerId: string
    title: string
    systemPromptAppend: string
    bot: { botId: string; role: BotRole }
    options: Record<string, unknown>
  }): Promise<{ sessionId: string }>
  /** The project key the renderer opens a session of this node's project by. */
  projectKey(connectionId: string, path: string): string
}

let port: BotNodePort | null = null

/** Tests replace the environment layer; production builds it from EnvironmentHost on first use. */
export function setBotNodePort(next: BotNodePort | null): void {
  port = next
}

async function nodePort(): Promise<BotNodePort> {
  if (!port) {
    const { environmentHostBotNodePort } = await import('../environment/bot-node-port')
    port = environmentHostBotNodePort()
  }
  return port
}

function failed(message: string): Error {
  return Object.assign(new Error(message), { code: 'failed_precondition' })
}

function readText(path: string): string {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return ''
  }
}

/**
 * The node this bot runs on, or null for a bot on this machine: a paired
 * machine's id, or for a sandbox bot the node paired in its sandbox (the
 * sandbox's name until it first pairs).
 */
export function botNodeId(bot: BotRow): string | null {
  const computer = bot.spec?.computer
  if (computer?.kind === 'remote') return computer.environmentId
  if (computer?.kind === 'sandbox') return getBotSandboxRow(computer.environmentId)?.environmentId ?? computer.environmentId
  return null
}

const PUSH_RULES = '- Push only bot/… branches. Open a pull request instead of merging. Never force-push, never push to the default branch, never rewrite someone else\'s history.'

/** Protocol lines for a bot on a node, in place of this machine's checkout and tool rules. */
function nodeProtocol(label: string, home: string): string[] {
  return [
    '',
    'Your computer:',
    `- You run on ${label}, a paired machine, with its own credentials. Your home there is ${home}.`,
    `- ${join(home, BOT_SOUL)} and ${join(home, 'USER.md')} are copies the desktop writes each time it starts one of your sessions; edits to them do not last. Tell the user what to change and they edit it on the Bots page.`,
    '- No host rebuilds your memory index here: read the notes in your memory folder with your file tools.',
    '- Work on a repository in a worktree of your own on a branch bot/<you>/<topic>, never in a checkout someone else is using.',
    PUSH_RULES,
  ]
}

/** Protocol lines for a bot in its sandbox: its home is mounted from the desktop, the rest is the sandbox's own. */
function sandboxProtocol(home: string, userPath: string): string[] {
  return [
    '',
    'Your computer:',
    '- You run in a sandbox of your own. The user\'s files, home folder and credentials are not there; the sign-ins in it are ones the user made inside it for you.',
    `- Your home ${home} is the same folder the desktop keeps: your notes, ${BOT_SOUL} and skills there last. ${userPath} is read-only.`,
    `- Work on a repository in a clone of your own: git clone it into ${home}/projects/<repository>/ (never a git worktree), on a branch bot/<you>/<topic>.`,
    '- A tool you need is installed inside the sandbox; it does not reach this machine.',
    PUSH_RULES,
  ]
}

/** The node environment the bot's sessions start in: its paired machine, or its sandbox, started and paired first. */
async function botEnvironmentId(bot: BotRow): Promise<string | null> {
  if (bot.spec?.computer.kind !== 'sandbox') return botNodeId(bot)
  const sandboxes = getSandboxManager()
  if (!sandboxes) throw failed('Sandboxes are not ready yet.')
  return (await sandboxes.ensureRunning(bot)).environmentId
}

export interface BotNodeThread {
  botId: string
  environmentId: string
  sessionId: string
  /** The renderer's key for the node's project. */
  projectPath: string
}

/**
 * The bot's newest session in `role` on its node, or a new one: the home
 * registered, the soul and user file copied there, and the session created
 * with the bot's prompt and owner so the node gives it `notify_user`.
 */
export async function ensureBotNodeSession(bot: BotRow, role: BotRole, opts: { superoneHome: string; fresh?: boolean; title?: string }): Promise<BotNodeThread> {
  if (!botNodeId(bot) || !bot.spec || !bot.homePath) throw failed(`${bot.name} runs on this machine.`)
  const sandboxed = bot.spec.computer.kind === 'sandbox'
  const environmentId = (await botEnvironmentId(bot))!
  const p = await nodePort()
  const env = await p.environment(environmentId)
  const existing = opts.fresh ? null : newestBotNodeSession(bot.id, role, environmentId, bot.spec.runtime.harnessId)
  if (existing) return threadOf(p, env, existing)
  const { runtime } = bot.spec
  const providerId = baseSessionProviderId(runtime.harnessId, runtime.acpAgentId)
  if (!env.harnessIds.includes(runtime.harnessId)) {
    throw failed(sandboxed
      ? `${runtime.harnessId} is not signed in inside ${env.label}. Open a terminal on ${env.label}, sign in to ${runtime.harnessId} there and run superone harness enable ${runtime.harnessId}, then try again.`
      : `${runtime.harnessId} is not set up on ${env.label}. Enable it there (superone harness enable ${runtime.harnessId}), then try again.`)
  }
  const home = await p.openHome(env.connectionId, nodeBotHomePath(bot.id))
  const soul = readText(join(bot.homePath, BOT_SOUL))
  const user = readText(botUserFile(opts.superoneHome))
  // A sandbox mounts the bot's home and the shared folder, so its files are the real ones;
  // a paired machine gets copies.
  const userPath = sandboxed ? posix.join(posix.dirname(home.path), BOT_SHARED_DIRNAME, BOT_USER) : join(home.path, 'USER.md')
  if (!sandboxed) {
    for (const [relativePath, content] of [[BOT_SOUL, soul], ['USER.md', user]] as const) {
      await p.writeFile(env.connectionId, { environmentId, projectId: home.projectId, relativePath, content })
    }
  }
  const systemPromptAppend = botSystemPrompt({
    spec: bot.spec,
    isMain: false,
    role,
    homePath: home.path,
    soulPath: join(home.path, BOT_SOUL),
    userPath,
    memoryPath: join(home.path, 'memory'),
    soul,
    user,
    // The sandbox's notes are this machine's folder, so the host's index holds.
    index: sandboxed ? buildBotMemoryIndex(bot.homePath) || null : null,
    protocolExtras: sandboxed ? sandboxProtocol(home.path, userPath) : nodeProtocol(env.label, home.path),
  })
  const permissionMode = botPermissionMode(runtime)
  const { sessionId } = await p.createSession(env.connectionId, {
    environmentId,
    projectId: home.projectId,
    providerId,
    title: opts.title ?? bot.name,
    systemPromptAppend,
    bot: { botId: bot.id, role },
    options: {
      harnessId: runtime.harnessId,
      ...(runtime.model ? { model: runtime.model } : {}),
      ...(runtime.effort ? { effort: runtime.effort } : {}),
      ...(permissionMode ? { permissionMode } : {}),
      ...(runtime.sandboxMode ? { sandboxMode: runtime.sandboxMode } : {}),
    },
  })
  const row = insertBotNodeSession({ sessionId, environmentId, botId: bot.id, role, harnessId: runtime.harnessId, homePath: home.path })
  return threadOf(p, env, row)
}

function threadOf(p: BotNodePort, env: BotNodeEnvironment, row: BotNodeSessionRow): BotNodeThread {
  return { botId: row.botId, environmentId: row.environmentId, sessionId: row.sessionId, projectPath: p.projectKey(env.connectionId, row.homePath) }
}

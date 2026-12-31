/**
 * Bots bound to a paired node (docs/features/bots.md §On a paired node). The
 * desktop keeps the definition, the soul and the user file and reaches the
 * user; the node runs the bot's sessions and routines with its own
 * credentials. Its home on the node is `~/.superone/bots/<botId>`: the bot's
 * notes live there, and the desktop writes copies of SOUL.md and USER.md into
 * it each time it starts a session there.
 *
 * A sandbox bot (§In a sandbox) takes the same path through the node in its
 * sandbox, which this desktop starts first; there the home is mounted, so no
 * copies are written and the host's memory index holds.
 */

import { join, posix } from 'node:path'
import log from '../logger'
import type { ConfigConfirmPayload, HarnessId } from '@superone/shared/agent-types'
import type { BotToolKind, BotToolsView } from '@superone/shared/bot-management'
import { botPermissionMode, botSystemPrompt, type BotRole } from '@superone/shared/bot'
import type { AutomationCallMethod, AutomationCallMethods } from '@superone/shared/environment/automation-rpc'
import { codexPresetForPermissionMode } from '@superone/shared/harness/harness-sandbox'
import { baseSessionProviderId } from '@superone/shared/session-provider-definitions'
import { BOT_MACHINE, BOT_SHARED_DIRNAME, BOT_SOUL, BOT_USER, botsRoot, botUserFile, ensureBotMachine, readBotText } from '@superone/runtime/fs/bot-home'
import { buildBotMemoryIndex } from '@superone/runtime/fs/bot-memory'
import type { BotRow } from '../db/db-bots'
import { botForNodeSession, getBotRow, getBotSandboxRow, incrementBotNodeUnread, listBotRows, insertBotNodeSession, newestBotNodeSession, resetBotNodeUnread, type BotNodeSessionRow } from '../db/db-bots'
import { getSandboxManager } from '../environment/managed-sandbox/sandbox-manager'
import type { SessionActivity } from '@superone/shared/session-activity'

/** The bot's home on its node, as the node expands it. */
export function nodeBotHomePath(botId: string): string {
  return `~/.superone/bots/${botId}`
}

export interface BotNodeEnvironment {
  connectionId: string
  label: string
  /** Session harnesses ready there. */
  harnessIds: string[]
  /** The node offers a bot's own sessions `room_send` and `room_read` (`botRoomTools`). */
  roomTools?: boolean
  /** The node takes a bot's pause (`botPause`); one that predates it only has the bot's routines switched off. */
  pause?: boolean
  explicitHome?: boolean
}

/** What a node-bound bot needs from the environment layer; production adapts EnvironmentHost. */
export interface BotNodePort {
  /** The connected node; throws a readable error when it is unknown or offline. */
  environment(environmentId: string): Promise<BotNodeEnvironment>
  /** Whether this desktop still knows the node, connected or not. */
  paired(environmentId: string): Promise<boolean>
  /** Register (creating when missing) the bot's home on the node as a project. */
  openHome(connectionId: string, path: string): Promise<{ projectId: string; path: string }>
  writeFile(connectionId: string, input: { environmentId: string; projectId: string; relativePath: string; content: string | Uint8Array }): Promise<void>
  createSession(connectionId: string, input: {
    environmentId: string
    projectId: string
    providerId: string
    title: string
    systemPromptAppend: string
    bot: { botId: string; role: Exclude<BotRole, 'voice'> }
    options: Record<string, unknown>
  }): Promise<{ sessionId: string }>
  /** The project key the renderer opens a session of this node's project by. */
  projectKey(connectionId: string, path: string): string
  /** `automation.*` RPC on the node. */
  callAutomation<M extends AutomationCallMethod>(connectionId: string, method: M, input: AutomationCallMethods[M]['input']): Promise<AutomationCallMethods[M]['result']>
  /** The session's status, whether it waits on the user, and its transcript; null when the node has no such session. */
  sessionState(connectionId: string, sessionId: string): Promise<BotNodeSessionState | null>
  /** A host turn (no user bubble) under this desktop's lease; resolves once the node accepts it. */
  sendHostTurn(connectionId: string, input: { sessionId: string; text: string; clientMessageId: string; projectPath: string }): Promise<void>
  /** Calls `onEvent` as the node pushes each event of the session; resolves to the unwatch. */
  watchSession(connectionId: string, sessionId: string, onEvent: () => void): Promise<() => void>
  interrupt(connectionId: string, sessionId: string): Promise<void>
  /** A fork in the same folder, hidden from the node's lists; null when the node cannot fork it. */
  forkHidden(connectionId: string, sessionId: string): Promise<string | null>
  removeSession(connectionId: string, sessionId: string): Promise<void>
  /** Entries of a folder in a node project; [] when it does not exist. */
  listDir(connectionId: string, ref: BotNodeFileRef): Promise<Array<{ name: string; type: string }>>
  readFile(connectionId: string, ref: BotNodeFileRef): Promise<string>
  /** The self-learning row in a bot's Home Thread on the node (`session.appendBotNotice`). */
  appendLearnedNotice(connectionId: string, sessionId: string, notes: Array<{ path: string; change: string }>): Promise<void>
  /** Tell the node the bot is paused or resumed (`bot.setPaused`); it answers with the work sessions it stopped. */
  setBotPaused(connectionId: string, botId: string, paused: boolean): Promise<{ stoppedWorkSessions: number }>
  syncBotSecrets?(connectionId: string, botId: string, secrets: Record<string, string>): Promise<void>
  requestConfigConfirm?(connectionId: string, input: {
    sessionId: string
    interactionId?: string
    toolName?: string
    input?: Record<string, unknown>
    message: string
    configConfirm: ConfigConfirmPayload
  }): Promise<{ action: string; reason?: string }>
  botTools?(connectionId: string, botId: string, harnessId: HarnessId): Promise<BotToolsView>
  reloadBotTools?(connectionId: string, botId: string, harnessId: HarnessId): Promise<BotToolsView>
  toggleBotMcpServer?(connectionId: string, botId: string, harnessId: HarnessId, name: string, disabled: boolean): Promise<BotToolsView>
  removeBotTool?(connectionId: string, botId: string, harnessId: HarnessId, kind: BotToolKind, name: string): Promise<BotToolsView>
}

export interface BotNodeFileRef {
  environmentId: string
  projectId: string
  relativePath: string
}

export interface BotNodeSessionState {
  status: string
  /** A permission, question or plan waits on the user. */
  waiting: boolean
  /** Host wakes leave no user row, so every `user` block is the user's or a routine's. */
  transcript: Array<{ role: string; text: string }>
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

/** Protocol lines for a bot on a node, in place of this machine's checkout and tool rules. */
function nodeProtocol(label: string, home: string): string[] {
  return [
    '',
    'Your computer:',
    `- You run on ${label}, a paired machine, with its own credentials. Your home there is ${home}.`,
    `- ${join(home, BOT_SOUL)}, ${join(home, BOT_USER)} and ${join(home, BOT_MACHINE)} are copies the desktop writes each time it starts one of your sessions; edits to them do not last. Tell the user what to change and they edit it on the Bots page.`,
    '- No host rebuilds your memory index here: read the notes in your memory folder with your file tools.',
    '- Work on a repository in a worktree of your own on a branch bot/<you>/<topic>, never in a checkout someone else is using.',
  ]
}

/** Protocol lines for a bot in its sandbox: its home is mounted from the desktop, the rest is the sandbox's own. */
function sandboxProtocol(home: string, userPath: string, machinePath: string): string[] {
  return [
    '',
    'Your computer:',
    '- You run in a sandbox of your own. The user\'s files, home folder and credentials are not there; the sign-ins in it are ones the user made inside it for you.',
    `- Your home ${home} is the same folder the desktop keeps: your notes, ${BOT_SOUL} and skills there last. ${userPath} and ${machinePath} are read-only.`,
    `- Work on a repository in a clone of your own: git clone it into ${home}/projects/<repository>/ (never a git worktree), on a branch bot/<you>/<topic>.`,
    '- A tool you need is installed inside the sandbox; it does not reach this machine.',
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

interface NodeLaunch {
  p: BotNodePort
  env: BotNodeEnvironment
  environmentId: string
  home: { projectId: string; path: string }
  systemPromptAppend: string
}

/**
 * The bot's home registered on its node and its prompt for `role`. A paired
 * machine gets copies of the soul and user file; a sandbox mounts the bot's
 * home and the shared folder, so its files are the real ones and the host's
 * memory index holds.
 */
export async function prepareNodeLaunch(bot: BotRow, role: Exclude<BotRole, 'voice'>, superoneHome: string, known?: { p: BotNodePort; env: BotNodeEnvironment; environmentId: string }): Promise<NodeLaunch> {
  if (!botNodeId(bot) || !bot.spec || !bot.homePath) throw failed(`${bot.name} runs on this machine.`)
  const sandboxed = bot.spec.computer.kind === 'sandbox'
  const environmentId = known?.environmentId ?? (await botEnvironmentId(bot))!
  const p = known?.p ?? await nodePort()
  const node = known?.env ?? await p.environment(environmentId)
  const home = await p.openHome(node.connectionId, nodeBotHomePath(bot.id))
  // A sandbox mounts these folders: a link planted there is never followed into the prompt.
  const shared = botsRoot(superoneHome)
  const soul = readBotText(bot.homePath, join(bot.homePath, BOT_SOUL)) ?? ''
  const user = readBotText(shared, botUserFile(superoneHome)) ?? ''
  const machine = readBotText(shared, ensureBotMachine(superoneHome, bot.spec.computer)) ?? ''
  const userPath = sandboxed ? posix.join(posix.dirname(home.path), BOT_SHARED_DIRNAME, BOT_USER) : join(home.path, BOT_USER)
  const machinePath = sandboxed ? posix.join(posix.dirname(home.path), 'machine', BOT_MACHINE) : join(home.path, BOT_MACHINE)
  if (!sandboxed) {
    for (const [relativePath, content] of [[BOT_SOUL, soul], [BOT_USER, user], [BOT_MACHINE, machine]] as const) {
      await p.writeFile(node.connectionId, { environmentId, projectId: home.projectId, relativePath, content })
    }
  }
  await syncNodeBotSecrets(bot, environmentId, p, node.connectionId).catch((err) =>
    log.warn('[bots] syncing secrets for %s on launch to %s failed: %s', bot.id, environmentId, String(err)),
  )
  const systemPromptAppend = botSystemPrompt({
    spec: bot.spec,
    isMain: false,
    role,
    homePath: home.path,
    soulPath: join(home.path, BOT_SOUL),
    userPath,
    machinePath,
    memoryPath: join(home.path, 'memory'),
    soul,
    user,
    machine,
    index: sandboxed ? buildBotMemoryIndex(bot.homePath) || null : null,
    protocolExtras: sandboxed ? sandboxProtocol(home.path, userPath, machinePath) : nodeProtocol(node.label, home.path),
  })
  return { p, env: node, environmentId, home, systemPromptAppend }
}

/**
 * The requested session, the newest matching session, or a new one: the home
 * registered, the soul and user file copied there, and the session created
 * with the bot's prompt and owner so the node gives it `notify_user`.
 */
export async function ensureBotNodeSession(bot: BotRow, role: Exclude<BotRole, 'voice'>, opts: { superoneHome: string; fresh?: boolean; title?: string; scope?: string; targetSessionId?: string }): Promise<BotNodeThread> {
  if (!botNodeId(bot) || !bot.spec || !bot.homePath) throw failed(`${bot.name} runs on this machine.`)
  const environmentId = (await botEnvironmentId(bot))!
  const p = await nodePort()
  const env = await p.environment(environmentId)
  if (opts.targetSessionId !== undefined) {
    const target = botForNodeSession(environmentId, opts.targetSessionId)
    if (!target || target.botId !== bot.id || target.role !== role || target.harnessId !== bot.spec.runtime.harnessId
      || target.scope !== (opts.scope ?? null)) {
      throw failed('The requested session is not available to this Bot on its current node.')
    }
    return threadOf(p, env, target)
  }
  const existing = opts.fresh ? null : newestBotNodeSession(bot.id, role, environmentId, bot.spec.runtime.harnessId, opts.scope ?? null)
  if (existing) return threadOf(p, env, existing)
  const { runtime } = bot.spec
  const providerId = baseSessionProviderId(runtime.harnessId, runtime.acpAgentId)
  // The panel and the Home Thread open whether or not this computer has enabled
  // the harness. The node records the session; it refuses a turn until the
  // harness is ready (`session.send`), so nothing runs signed out.
  const launch = await prepareNodeLaunch(bot, role, opts.superoneHome, { p, env, environmentId })
  const permissionMode = botPermissionMode(runtime)
  const { sessionId } = await p.createSession(env.connectionId, {
    environmentId,
    projectId: launch.home.projectId,
    providerId,
    title: opts.title ?? bot.name,
    systemPromptAppend: launch.systemPromptAppend,
    bot: { botId: bot.id, role },
    options: {
      harnessId: runtime.harnessId,
      ...(runtime.model ? { model: runtime.model } : {}),
      ...(runtime.effort ? { effort: runtime.effort } : {}),
      ...(permissionMode ? { permissionMode } : {}),
      // Codex reads a preset there, and takes the node's own default without one.
      ...(permissionMode && runtime.harnessId === 'codex' ? { permissionPreset: codexPresetForPermissionMode(permissionMode) } : {}),
      ...(runtime.sandboxMode ? { sandboxMode: runtime.sandboxMode } : {}),
    },
  })
  const row = insertBotNodeSession({ sessionId, environmentId, botId: bot.id, role, harnessId: runtime.harnessId, homePath: launch.home.path, scope: opts.scope ?? null })
  return threadOf(p, env, row)
}

export async function interruptBotNodeSession(environmentId: string, sessionId: string): Promise<void> {
  const p = await nodePort()
  const env = await p.environment(environmentId)
  await p.interrupt(env.connectionId, sessionId)
}

/** The bot's node, connected, with its home registered there. A sandbox is started first unless `environmentId` names its node. */
export async function resolveBotNode(bot: BotRow, environmentId?: string): Promise<{ p: BotNodePort; env: BotNodeEnvironment; environmentId: string; home: { projectId: string; path: string } }> {
  if (!botNodeId(bot)) throw failed(`${bot.name} runs on this machine.`)
  const id = environmentId ?? (await botEnvironmentId(bot))!
  const p = await nodePort()
  const env = await p.environment(id)
  const home = await p.openHome(env.connectionId, nodeBotHomePath(bot.id))
  return { p, env, environmentId: id, home }
}

/**
 * Tell the bot's node whether the bot is paused (docs/features/bots.md
 * §Pausing a bot): paused, its sessions there take no turn of their own, its
 * work sessions' requests are left to the user, and the work sessions that run
 * are stopped. The state is what is sent, so sending it again changes nothing.
 * Returns how many work sessions the node stopped: none from a node that
 * predates this, where a pause only switches the bot's routines off. Throws
 * when the node cannot be reached.
 */
export async function setNodeBotPaused(bot: BotRow, paused: boolean, environmentId?: string): Promise<number> {
  const node = await resolveBotNode(bot, environmentId)
  if (!node.env.pause) return 0
  return (await node.p.setBotPaused(node.env.connectionId, bot.id, paused)).stoppedWorkSessions
}

export async function syncNodeBotSecrets(
  bot: BotRow,
  environmentId?: string,
  knownPort?: BotNodePort,
  knownConnectionId?: string,
): Promise<void> {
  const targetEnvId = environmentId ?? botNodeId(bot)
  if (!targetEnvId) return
  let secrets: Record<string, string>
  try {
    const { listBotSecretValues } = await import('./bot-secrets')
    secrets = listBotSecretValues(bot.id)
  } catch (err) {
    log.warn('[bots] reading secrets for %s failed: %s', bot.id, String(err))
    return
  }
  const p = knownPort ?? await nodePort()
  if (!p.syncBotSecrets) return
  const connectionId = knownConnectionId ?? (await p.environment(targetEnvId)).connectionId
  await p.syncBotSecrets(connectionId, bot.id, secrets)
}

export async function requestNodeBotSecretConfirm(
  environmentId: string,
  connectionId: string,
  input: {
    sessionId: string
    interactionId?: string
    toolName?: string
    input?: Record<string, unknown>
    message: string
    configConfirm: ConfigConfirmPayload
  },
): Promise<{ action: string; reason?: string } | null> {
  const p = await nodePort()
  if (!p.requestConfigConfirm) return null
  return p.requestConfigConfirm(connectionId, { ...input })
}

async function withDesktopSecrets(bot: BotRow, view: BotToolsView): Promise<BotToolsView> {
  try {
    const { listBotSecretMeta } = await import('./bot-secrets')
    return {
      ...view,
      secrets: listBotSecretMeta(bot.id).map(({ name, label, description, updatedAt }) => ({
        name,
        label,
        ...(description ? { description } : {}),
        updatedAt,
      })),
    }
  } catch {
    return view
  }
}

export async function nodeBotToolsView(bot: BotRow): Promise<BotToolsView> {
  const node = await resolveBotNode(bot)
  const harnessId = bot.spec!.runtime.harnessId
  if (!node.p.botTools) {
    throw failed('This node version does not support remote bot tool inspection yet.')
  }
  return withDesktopSecrets(bot, await node.p.botTools(node.env.connectionId, bot.id, harnessId))
}

export async function nodeReloadBotTools(bot: BotRow): Promise<BotToolsView> {
  await syncNodeBotSecrets(bot).catch((err) =>
    log.warn('[bots] syncing secrets for %s before reload failed: %s', bot.id, String(err)),
  )
  const node = await resolveBotNode(bot)
  if (!node.p.reloadBotTools) {
    throw failed('This node version does not support remote bot tool reload yet.')
  }
  return withDesktopSecrets(bot, await node.p.reloadBotTools(node.env.connectionId, bot.id, bot.spec!.runtime.harnessId))
}

export async function nodeToggleBotMcpServer(bot: BotRow, name: string, disabled: boolean): Promise<BotToolsView> {
  await syncNodeBotSecrets(bot).catch((err) =>
    log.warn('[bots] syncing secrets for %s before toggle failed: %s', bot.id, String(err)),
  )
  const node = await resolveBotNode(bot)
  if (!node.p.toggleBotMcpServer) {
    throw failed('This node version does not support toggling MCP servers remotely.')
  }
  return withDesktopSecrets(
    bot,
    await node.p.toggleBotMcpServer(node.env.connectionId, bot.id, bot.spec!.runtime.harnessId, name, disabled),
  )
}

export async function nodeRemoveBotTool(bot: BotRow, kind: BotToolKind, name: string): Promise<BotToolsView> {
  const node = await resolveBotNode(bot)
  if (!node.p.removeBotTool) {
    throw failed('This node version does not support removing tools remotely.')
  }
  return withDesktopSecrets(
    bot,
    await node.p.removeBotTool(node.env.connectionId, bot.id, bot.spec!.runtime.harnessId, kind, name),
  )
}

/**
 * Whose session the node says this is: the `botOwner` on its session record,
 * which the node's scheduler writes for a routine's run. The node asserts it,
 * so a caller checks the bot is bound to that node.
 */
export async function nodeSessionBotOwner(environmentId: string, sessionId: string): Promise<{ botId: string; role: string } | null> {
  return readNodeSessionBotOwner(environmentId, sessionId).catch(() => null)
}

/** As `nodeSessionBotOwner`, but a node that cannot be asked throws: null means the node said nobody. */
export async function readNodeSessionBotOwner(environmentId: string, sessionId: string): Promise<{ botId: string; role: string } | null> {
  const { getEnvironmentHost } = await import('../environment/environment-host')
  const gateway = getEnvironmentHost().getGateway(environmentId)
  if (!gateway) throw new Error('the node is not connected')
  const record = await gateway.sessions.get({ environmentId, sessionId }, { includeTranscript: false }) as { botOwner?: { botId?: unknown; role?: unknown } } | null | undefined
  const owner = record?.botOwner
  return owner && typeof owner.botId === 'string' && typeof owner.role === 'string' ? { botId: owner.botId, role: owner.role } : null
}

/** The node project a session runs in, as the node records it; null when the node has no such session. Throws when the node cannot be asked. */
export async function nodeSessionProject(environmentId: string, sessionId: string): Promise<string | null> {
  const { getEnvironmentHost } = await import('../environment/environment-host')
  const gateway = getEnvironmentHost().getGateway(environmentId)
  if (!gateway) throw new Error('the node is not connected')
  const record = await gateway.sessions.get({ environmentId, sessionId }, { includeTranscript: false }) as { projectId?: unknown } | null | undefined
  return typeof record?.projectId === 'string' && record.projectId ? record.projectId : null
}

/** A bot's session on a node, as a call arriving from that node identifies it. */
export interface NodeBotSession {
  bot: BotRow
  role: string
  /** The room of a seat this desktop started there. */
  roomId: string | null
  /** The bot is still bound to that node; false for a session it left behind when it moved. */
  bound: boolean
}

/** Who owns a node's session does not change: once the node has answered, it is not asked again. */
const recordedOwners = new Map<string, { botId: string; role: string } | null>()

/**
 * The bot a session on `environmentId` belongs to, and in which role: one this
 * desktop started there for the bot, or one the node started for it (a
 * routine's run, a work session), which the node's record names. The node
 * asserts the latter, so it is believed only for a bot bound to that node.
 * Null for anyone else's session; throws when the node has to be asked and
 * cannot be, so no caller takes a bot's session for the user's.
 */
export async function nodeBotSession(environmentId: string, sessionId: string): Promise<NodeBotSession | null> {
  const started = botForNodeSession(environmentId, sessionId)
  if (started) {
    const bot = getBotRow(started.botId)
    return bot ? { bot, role: started.role, roomId: started.role === 'room' ? started.scope : null, bound: botNodeId(bot) === environmentId } : null
  }
  // The node's word counts only for a bot bound to it: with none there, there is nothing to ask.
  if (!listBotRows().some((bot) => botNodeId(bot) === environmentId)) return null
  const key = `${environmentId}\0${sessionId}`
  if (!recordedOwners.has(key)) recordedOwners.set(key, await readNodeSessionBotOwner(environmentId, sessionId))
  const owner = recordedOwners.get(key)
  const bot = owner ? getBotRow(owner.botId) : null
  return bot && botNodeId(bot) === environmentId ? { bot, role: owner!.role, roomId: null, bound: true } : null
}

export function _resetNodeBotSessionsForTests(): void {
  recordedOwners.clear()
}

/** False once the bot's machine was unpaired: nothing of the bot can be reached there any more. */
export async function isBotNodePaired(bot: BotRow): Promise<boolean> {
  const environmentId = botNodeId(bot)
  return environmentId ? (await nodePort()).paired(environmentId) : false
}

function threadOf(p: BotNodePort, env: BotNodeEnvironment, row: BotNodeSessionRow): BotNodeThread {
  return { botId: row.botId, environmentId: row.environmentId, sessionId: row.sessionId, projectPath: p.projectKey(env.connectionId, row.homePath) }
}

// --- Unread: a reply in a node bot's Home Thread is unread until some client reads it ---

/**
 * A node's sidebar activity for one of its sessions (`session_activity`,
 * watched for every connected node). A reply that finishes in a node bot's
 * Home Thread adds one unread; the node recording it as seen, by this desktop
 * or a phone, clears the count. True when the count changed.
 */
/** The bot whose Home Thread on `environmentId` just finished a reply, if `sessionId` is one. */
export function nodeHomeTurnEnded(environmentId: string | null, sessionId: string): { bot: BotRow; sessionId: string } | null {
  if (!environmentId) return null
  const ref = botForNodeSession(environmentId, sessionId)
  const bot = ref?.role === 'home' ? getBotRow(ref.botId) : null
  return bot ? { bot, sessionId } : null
}

export function observeNodeBotActivity(environmentId: string | null, activity: SessionActivity, completed: boolean): boolean {
  if (!environmentId) return false
  const ref = botForNodeSession(environmentId, activity.sessionId)
  if (!ref || ref.role !== 'home' || !activity.completedMessageId) return false
  if (activity.seenCompletedMessageId === activity.completedMessageId) return resetBotNodeUnread(environmentId, activity.sessionId)
  return completed ? incrementBotNodeUnread(environmentId, activity.sessionId) : false
}

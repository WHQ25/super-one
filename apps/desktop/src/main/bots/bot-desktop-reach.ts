/**
 * What a bot on another computer or in a sandbox reaches on this desktop
 * through a Host Action (docs/features/bots.md §What a bot may reach of the
 * user's). A bot acts on its own computer and its own sessions:
 *
 * - **Window.** It arranges its own session and the window; it does not name
 *   another session.
 * - **Settings.** `config_read` and `config_apply` are about the computer it
 *   runs on, never this desktop's settings.
 * - **Files.** A tool that opens a file on this desktop (to transcribe, to
 *   show, to use as a reference, to upload to a page) opens only files of the
 *   bot's own session, mirrored here from its computer. Its browser here
 *   loads and downloads web addresses only.
 * - **Mini-apps.** Built from its own files, and never installed for every
 *   project of this computer.
 * - **Speech and images.** This desktop's generation, billed to the user's
 *   providers, once the user let this bot use it.
 * - **Session records.** Those of its own computer; the user's other
 *   machines once the user let this bot read them.
 *
 * The user's own sessions on a node are not held to any of this.
 */

import { LAYOUT_ACT_ACTIONS, type LayoutActAction } from '@superone/shared/layout-control'
import { botForNodeSession, type BotRow } from '../db/db-bots'
import { BOT_HOME_DISABLED_WIDGET_SHOW_ERROR } from '../mcp/bot-home-tools'
import type { HostToolReach, HostToolReply, HostToolVerdict } from '../mcp/host-tool-reach'
import { botAccess } from './bot-access'
import { nodeSessionBot } from './bot-caller'

/** The parts of this machine and of the bot's node the rules read, so their tests need neither. */
export interface BotReachDeps {
  /** The environment behind a Host Action connection. */
  environmentIdOf(connectionId: string): string | null
  /** Whether a desktop path is a file of that session, mirrored here from its node. */
  withinSessionZone(sessionId: string, path: string): boolean
  /** The settings the node itself keeps. */
  nodeSettings(connectionId: string): Promise<Record<string, unknown>>
  patchNodeSettings(connectionId: string, patch: Record<string, unknown>): Promise<Record<string, unknown>>
}

interface Call {
  bot: BotRow
  sessionId: string
  connectionId: string
  /** The bot's node, as this desktop names it. */
  environmentId: string | null
  args: Record<string, unknown>
  deps: BotReachDeps
}

type Rule = (call: Call) => HostToolVerdict | null | Promise<HostToolVerdict | null>

function reply(value: unknown): HostToolReply {
  return { content: [{ type: 'text', text: JSON.stringify(value) }] }
}

// ─── Window ───

/**
 * Every window action, sorted by what it touches. Typed over the whole list,
 * so a new action does not build until it is sorted here.
 */
const LAYOUT_ACTION_REACH = {
  focus_session: 'target',
  maximize_split: 'target',
  restore_splits: 'target',
  resize_splits: 'target',
  open_file: 'target',
  focus_tab: 'target',
  close_tab: 'target',
  move_tab: 'target',
  resize_group: 'target',
  show_panel: 'target',
  hide_panel: 'target',
  maximize_panel: 'target',
  restore_panel: 'target',
  panel_side: 'target',
  show_sidebar: 'target',
  hide_sidebar: 'target',
  resize_sidebar: 'target',
  resize_panel: 'target',
  chat_mode: 'target',
  window_mode: 'target',
  resize_window: 'target',
  enter_fullscreen: 'target',
  exit_fullscreen: 'target',
  show_terminal: 'target',
  hide_terminal: 'target',
  // Put other sessions beside this one, or take them away.
  split_session: 'other-sessions',
  close_split: 'other-sessions',
} as const satisfies Record<LayoutActAction, 'target' | 'other-sessions'>

/** Whether a layout target is the calling session itself. */
function ownTarget(target: unknown, call: Call): boolean {
  if (target === undefined || target === null || target === 'caller') return true
  if (typeof target !== 'object') return false
  const ref = target as { environmentId?: unknown; sessionId?: unknown }
  return ref.sessionId === call.sessionId && (ref.environmentId === 'localhost' || (call.environmentId !== null && ref.environmentId === call.environmentId))
}

function otherSession(call: Call): HostToolVerdict {
  return { refuse: `${call.bot.name} arranges its own session and the window, not another session. Leave out target (or use "caller") and name no other session.` }
}

const layoutSnapshot: Rule = (call) => (ownTarget(call.args.target, call) ? null : otherSession(call))

const layoutAct: Rule = (call) => {
  const action = call.args.action
  const known = typeof action === 'string' && (LAYOUT_ACT_ACTIONS as readonly string[]).includes(action)
  // An action this does not know is the layout tool's to refuse.
  if (!known) return ownTarget(call.args.target, call) ? null : otherSession(call)
  if (LAYOUT_ACTION_REACH[action as LayoutActAction] === 'other-sessions') return otherSession(call)
  if (!ownTarget(call.args.target, call)) return otherSession(call)
  // Parameters that name a session whatever the action is.
  for (const key of ['sessionId', 'sessionIds', 'sessionEnvironmentId', 'closeAll']) {
    if (call.args[key] !== undefined) return otherSession(call)
  }
  return null
}

// ─── Settings ───

const OWN_COMPUTER = 'the computer this bot runs on'

/** `{ claude: { model } }` as `claude.model`, the key a change names. */
function flatten(value: unknown, prefix = ''): Array<{ key: string; value: unknown }> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return prefix ? [{ key: prefix, value }] : []
  return Object.entries(value as Record<string, unknown>).flatMap(([key, inner]) => flatten(inner, prefix ? `${prefix}.${key}` : key))
}

const configRead: Rule = async (call) => {
  const settings = await call.deps.nodeSettings(call.connectionId)
  return {
    reply: reply({
      scope: OWN_COMPUTER,
      ...(call.environmentId ? { environmentId: call.environmentId } : {}),
      note: 'These are the settings of the computer this bot runs on; the user\'s desktop keeps its own, which a bot does not read. Change one with config_apply, naming its key.',
      fields: flatten(settings),
    }),
  }
}

const configApply: Rule = async (call) => {
  if (call.args.resource !== undefined) return { refuse: `Resources such as providers and credentials are kept on the user's desktop, which ${call.bot.name} does not change. config_apply changes the settings of ${OWN_COMPUTER}: pass changes with keys from config_read.` }
  const changes = Array.isArray(call.args.changes) ? call.args.changes as Array<{ key?: unknown; value?: unknown }> : []
  if (changes.length === 0) return { refuse: 'config_apply needs changes: [{ key, value }] with keys from config_read.' }
  const known = new Set(flatten(await call.deps.nodeSettings(call.connectionId)).map((field) => field.key))
  const patch: Record<string, unknown> = {}
  for (const change of changes) {
    const key = typeof change.key === 'string' ? change.key.trim() : ''
    if (!known.has(key)) return { refuse: `"${key}" is not a setting of ${OWN_COMPUTER}. Call config_read for its keys.` }
    const parts = key.split('.')
    let at = patch
    for (const part of parts.slice(0, -1)) at = (at[part] ??= {}) as Record<string, unknown>
    at[parts[parts.length - 1]!] = change.value
  }
  const settings = await call.deps.patchNodeSettings(call.connectionId, patch)
  return { reply: reply({ status: 'applied', scope: OWN_COMPUTER, applied: changes.map((change) => ({ key: change.key, value: change.value })), fields: flatten(settings) }) }
}

// ─── Files ───

function notOwnFile(call: Call, path: string): HostToolVerdict {
  return { refuse: `${call.bot.name} runs on another computer and reaches only its own files from here: ${path} is not one of this session's. Use a file under this session's own output directory on the computer the bot runs on.` }
}

/**
 * The arguments that name a file or a directory of this desktop, per tool:
 * every path they carry must be a file of the calling session. A tool that
 * gains such an argument is listed here (bot-desktop-reach-args.test.ts fails
 * until it is, or until it says why it need not be).
 */
export const OWN_FILE_ARGS: Record<string, readonly string[]> = {
  speech_transcribe: ['path'],
  media_generate_image: ['reference_image_paths'],
  media_generate_video: ['first_frame_path', 'last_frame_path', 'reference_image_paths', 'reference_video_paths', 'reference_audio_paths'],
  // Reached through browser_act and saved flows, so the upload itself asks (mcp/browser-mcp-tools.ts).
  browser_upload_file: ['files'],
  miniapp_dev_setup: ['directory', 'projectDir'],
  miniapp_dev_register: ['directory', 'projectDir'],
  miniapp_dev_pack: ['appDir', 'outputDir'],
  miniapp_dev_update_types: ['appDir'],
}

function ownFiles(toolName: string): Rule {
  const keys = OWN_FILE_ARGS[toolName] ?? []
  return (call) => {
    for (const key of keys) {
      const value = call.args[key]
      for (const path of Array.isArray(value) ? value : value === undefined || value === null || value === '' ? [] : [value]) {
        if (typeof path !== 'string' || !call.deps.withinSessionZone(call.sessionId, path)) return notOwnFile(call, String(path))
      }
    }
    return null
  }
}

/** The addresses the desktop's browser loads for such a bot: the web, and nothing this desktop serves from its own disk. */
const WEB_SCHEMES = new Set(['http:', 'https:', 'about:', 'data:'])
/** `localhost:5173/app`: a host and a port, which reads as a scheme and is none. */
const HOST_AND_PORT = /^[^/?#:]+:\d+(?:[/?#]|$)/

/**
 * A page or a download loaded from this desktop's disk is a file read, and a
 * page loaded from a file can move on to any other file. So no address but a
 * web one, not even a file of the bot's own session: that it shows with the
 * files previewer or serves on its own localhost.
 */
const webAddressOnly: Rule = (call) => {
  const url = typeof call.args.url === 'string' ? call.args.url.trim() : ''
  let scheme: string
  try {
    scheme = new URL(url).protocol
  } catch {
    // Not an address with a scheme: the browser makes a web address of it.
    return null
  }
  if (WEB_SCHEMES.has(scheme) || (scheme !== 'file:' && HOST_AND_PORT.test(url))) return null
  return { refuse: `${call.bot.name} runs on another computer: from here its browser opens web addresses only, not ${scheme} ones, which read files of the user's computer. To show a file of its own, use widget_show with @native/files-previewer, or serve it on its own localhost.` }
}

// ─── Speech and images ───

/** This desktop's speech and image generation is billed to the user's providers: a bot uses it once the user let it. */
function userBilled(then: Rule = () => null): Rule {
  return (call) => {
    if (!botAccess(call.bot).mediaGeneration) {
      return { refuse: `${call.bot.name} may not use this desktop's speech and image generation, which the user's providers bill for. Only the user can allow it, in the bot's Bot Info tab. Tell the user if the task needs it.` }
    }
    return then(call)
  }
}

// ─── Mini-apps ───

/**
 * A mini-app runs in SuperOne on the user's desktop: one installed for every
 * project there is the user's to install. The tools install computer-wide for
 * any scope that is not `project`, so only the scopes named here pass.
 */
function notComputerWide(toolName: string, scopeKey: string, safeScopes: readonly string[]): Rule {
  const files = ownFiles(toolName)
  return (call) => {
    const scope = call.args[scopeKey]
    if (scope !== undefined && !(typeof scope === 'string' && safeScopes.includes(scope))) {
      return { refuse: `${call.bot.name} cannot install a mini-app for every project on the user's computer. Leave it uninstalled; the user installs it from Settings.` }
    }
    return files(call)
  }
}

const RULES: Record<string, Rule> = {
  layout_snapshot: layoutSnapshot,
  layout_act: layoutAct,
  config_read: configRead,
  config_apply: configApply,
  // Which providers the user set up is the user's to tell as well.
  speech_list_providers: userBilled(),
  media_list_providers: userBilled(),
  speech_generate: userBilled(),
  speech_transcribe: userBilled(ownFiles('speech_transcribe')),
  media_generate_image: userBilled(ownFiles('media_generate_image')),
  media_generate_video: userBilled(ownFiles('media_generate_video')),
  widget_show: (call) => {
    if (call.environmentId && botForNodeSession(call.environmentId, call.sessionId)?.role === 'home') {
      return { refuse: BOT_HOME_DISABLED_WIDGET_SHOW_ERROR }
    }
    return { fileAllowed: (path) => call.deps.withinSessionZone(call.sessionId, path) }
  },
  // Reached through browser_tabs, browser_network and saved flows as well, so the navigation and the download themselves ask (mcp/browser-mcp-tools.ts).
  browser_navigate: webAddressOnly,
  browser_download: webAddressOnly,
  browser_upload_file: ownFiles('browser_upload_file'),
  miniapp_dev_setup: notComputerWide('miniapp_dev_setup', 'scope', ['project']),
  miniapp_dev_register: notComputerWide('miniapp_dev_register', 'installScope', ['project', 'none']),
  miniapp_dev_pack: ownFiles('miniapp_dev_pack'),
  miniapp_dev_update_types: ownFiles('miniapp_dev_update_types'),
}

/**
 * The rules for a session of a bot that runs on a node; none for anyone
 * else's session there. `loadDeps` is asked only once a bot's call has a rule.
 */
export function botDesktopReach(loadDeps: () => Promise<BotReachDeps>): HostToolReach {
  return {
    covers: (toolName) => Object.hasOwn(RULES, toolName),
    async check({ sessionId, connectionId, toolName, args }) {
      const rule = RULES[toolName]
      if (!rule) return null
      const bot = await nodeSessionBot(connectionId, sessionId)
      if (!bot) return null
      const deps = await loadDeps()
      return rule({ bot, sessionId, connectionId, environmentId: deps.environmentIdOf(connectionId), args, deps })
    },
  }
}

/**
 * Why a session on a node may not read the sessions of another machine; null
 * when it may. A bot reads those of the computer it runs on, and the user's
 * other machines, this desktop included, once the user let it.
 */
export async function botSessionRecordsRefusal(call: { sessionId: string; connectionId: string }): Promise<string | null> {
  const bot = await nodeSessionBot(call.connectionId, call.sessionId)
  if (!bot || botAccess(bot).sessionRecords) return null
  return `${bot.name} reads the sessions of the computer it runs on. The user's other machines are not its to read: only the user can allow that, in the bot's Bot Info tab.`
}

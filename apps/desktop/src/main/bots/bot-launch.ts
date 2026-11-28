/**
 * What a bot's session starts with (docs/features/bots.md §Files and prompt):
 * the system prompt append built from its files, the bot's folders as extra
 * working directories, and its permission mode. Read from disk on every create
 * and resume, so an edit to SOUL.md or USER.md reaches the next launch.
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { HarnessId } from '@superone/shared/agent-types'
import { botPermissionMode, botSystemPrompt, type BotRole } from '@superone/shared/bot'
import { HARNESS_CAPABILITIES } from '@superone/shared/harness/harness-capabilities'
import { BOT_SOUL, botMemoryDir, botSharedDir, botUserFile } from '@superone/runtime/fs/bot-home'
import type { BotRow } from '../db-bots'
import type { BotLaunch } from '../session/session-manager'
import log from '../logger'
import { BOT_WORK_PROTOCOL } from './bot-work'

function readText(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

export interface BotLaunchInput {
  bot: BotRow
  role: BotRole
  /** A self-learning review fork: same prompt as its thread (so the cache holds), nobody answers prompts. */
  review?: boolean
  superoneHome: string
  /** The host-built memory index (phase 3); omitted when there is none. */
  memoryIndex?: (homePath: string) => string | null
  /** Extra protocol lines from later phases (checkouts, rooms). */
  protocolExtras?: readonly string[]
}

/** Where the bot keeps its own MCP servers, skills and mini-apps on its harness. */
export function botToolsProtocol(home: string, harnessId: HarnessId): string[] {
  const support = HARNESS_CAPABILITIES[harnessId]?.botToolServers ?? 'home-only'
  const serversAt = harnessId === 'codex' ? join(home, '.codex', 'config.toml') : join(home, '.mcp.json')
  return [
    '',
    'Your own tools (they are yours alone; the user\'s stay available too):',
    support === 'none'
      ? '- MCP servers: this harness keeps them per user, so you cannot add servers of your own.'
      : `- MCP servers: add them to ${serversAt}${support === 'home-only' ? ' (they reach your Home Thread and routines, not work sessions)' : ''}.`,
    `- Skills: ${join(home, '.agents', 'skills')}/<name>/SKILL.md.`,
    '- Mini-apps: create them with the miniapp_dev_* tools in your home.',
    '- When your turn ends the host reloads what changed and tells you what is available.',
  ]
}

export function buildBotLaunch(input: BotLaunchInput): BotLaunch | null {
  const { bot, role } = input
  if (!bot.spec || !bot.homePath) return null
  const home = bot.homePath
  const soulPath = join(home, BOT_SOUL)
  const userPath = botUserFile(input.superoneHome)
  const memoryPath = botMemoryDir(home)
  const harness = HARNESS_CAPABILITIES[bot.spec.runtime.harnessId]
  let index: string | null = null
  try {
    index = input.memoryIndex?.(home) ?? null
  } catch (err) {
    log.warn('[bots] memory index for %s failed: %s', bot.id, String(err))
  }
  // A work session is a helper, not the bot: no soul, user file or index.
  const systemPromptAppend = role === 'work'
    ? undefined
    : botSystemPrompt({
        spec: bot.spec,
        isMain: bot.isMain && role === 'home',
        role,
        homePath: home,
        soulPath,
        userPath,
        memoryPath,
        soul: readText(soulPath),
        user: readText(userPath),
        index,
        // Rules for repositories, work sessions, pushing and pull requests; where its own tools go.
        protocolExtras: [...BOT_WORK_PROTOCOL, ...botToolsProtocol(home, bot.spec.runtime.harnessId), ...(input.protocolExtras ?? [])],
      })
  const permissionMode = botPermissionMode(bot.spec.runtime)
  return {
    botId: bot.id,
    role,
    ...(systemPromptAppend ? { systemPromptAppend } : {}),
    // OpenCode and dsh have no such option; the bot uses absolute paths there.
    ...(harness?.supportsAdditionalDirs ? { additionalDirectories: [home, botSharedDir(input.superoneHome)] } : {}),
    ...(permissionMode ? { permissionMode } : {}),
    ...(input.review ? { unattended: true } : {}),
    ...(bot.spec.runtime.sandboxMode ? { sandboxMode: bot.spec.runtime.sandboxMode } : {}),
  }
}

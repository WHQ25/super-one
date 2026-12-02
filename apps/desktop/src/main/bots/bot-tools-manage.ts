import { rmSync } from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'
import type { HarnessId } from '@superone/shared/agent-types'
import type { BotToolKind, BotToolServerView, BotToolsView } from '@superone/shared/bot-management'
import { botSkillsDir, botToolsBinDir } from '@superone/runtime/fs/bot-home'
import { deleteMcpConfig, toggleMcpConfig } from '@superone/runtime/fs/mcp-config'
import { deleteBotSecret, listBotSecretMeta, resolveBotMcpSecrets } from './bot-secrets'
import { BotToolsReloader } from './bot-tools-reload'
import {
  botAppsDir,
  botCliTools,
  botMcpServers,
  botToolInventory,
  resourceProviderFor,
} from './bot-tools-scope'

function assertToolName(name: string): string {
  const clean = typeof name === 'string' ? name.trim() : ''
  if (!clean || clean === '.' || clean === '..' || clean.startsWith('.') || clean.includes('/') || clean.includes('\\')) {
    throw new Error(`Invalid tool name: ${name}`)
  }
  return clean
}

function safeChildPath(baseDir: string, name: string): string {
  const segment = assertToolName(name)
  const root = resolve(baseDir)
  const target = resolve(root, segment)
  const rel = relative(root, target)
  if (!rel || isAbsolute(rel) || rel.startsWith('..') || rel !== segment) {
    throw new Error(`Invalid tool path: ${name}`)
  }
  return target
}

export async function buildBotToolsView(
  botId: string,
  homePath: string,
  harnessId: HarnessId,
): Promise<BotToolsView> {
  const inventory = botToolInventory(homePath, harnessId)
  const cliTools = botCliTools(homePath)
  const secrets = listBotSecretMeta(botId).map(({ name, label, description, updatedAt }) => ({
    name,
    label,
    ...(description ? { description } : {}),
    updatedAt,
  }))

  const reloader = BotToolsReloader.getInstance()
  let servers: BotToolServerView[]
  if (reloader) {
    const probed = await reloader.probeBotServers(botId, homePath, harnessId)
    const probeMap = new Map(probed.map((entry) => [entry.name, entry]))
    servers = inventory.servers.map((server) => {
      const probe = probeMap.get(server.name)
      if (!probe) return server
      return {
        ...server,
        status: probe.status,
        ...(probe.error ? { error: probe.error } : {}),
        ...(probe.tools ? { tools: probe.tools } : {}),
        ...(probe.missingSecrets ? { missingSecrets: probe.missingSecrets } : {}),
      }
    })
  } else {
    const { missingSecretsByServer } = resolveBotMcpSecrets(botId, botMcpServers(homePath, harnessId))
    servers = inventory.servers.map((server) => {
      if (server.disabled) return { ...server, status: 'disabled' }
      const missing = missingSecretsByServer.get(server.name)
      if (missing?.length) {
        return {
          ...server,
          status: 'missing-secret',
          missingSecrets: missing,
          error: `Missing secret(s): ${missing.join(', ')}`,
        }
      }
      return server
    })
  }

  return {
    support: inventory.support,
    servers,
    skills: inventory.skills,
    apps: inventory.apps,
    cliTools,
    secrets,
  }
}

export async function reloadBotToolsLocal(
  botId: string,
  homePath: string,
  harnessId: HarnessId,
): Promise<BotToolsView> {
  await BotToolsReloader.getInstance()?.reloadBot(botId)
  return buildBotToolsView(botId, homePath, harnessId)
}

export async function toggleBotMcpServerLocal(
  botId: string,
  homePath: string,
  harnessId: HarnessId,
  name: string,
  disabled: boolean,
): Promise<BotToolsView> {
  const cleanName = assertToolName(name)
  toggleMcpConfig(resourceProviderFor(harnessId), cleanName, disabled, 'project', homePath)
  await BotToolsReloader.getInstance()?.reloadBot(botId)
  return buildBotToolsView(botId, homePath, harnessId)
}

export async function removeBotToolLocal(
  botId: string,
  homePath: string,
  harnessId: HarnessId,
  kind: BotToolKind,
  name: string,
): Promise<BotToolsView> {
  const cleanName = assertToolName(name)
  if (kind === 'mcp') {
    deleteMcpConfig(resourceProviderFor(harnessId), cleanName, 'project', homePath)
  } else if (kind === 'skill') {
    rmSync(safeChildPath(botSkillsDir(homePath), cleanName), { recursive: true, force: true })
  } else if (kind === 'miniapp') {
    rmSync(safeChildPath(botAppsDir(homePath), cleanName), { recursive: true, force: true })
  } else if (kind === 'cli') {
    rmSync(safeChildPath(botToolsBinDir(homePath), cleanName), { force: true })
  } else {
    throw new Error(`Unsupported tool kind: ${String(kind)}`)
  }
  await BotToolsReloader.getInstance()?.reloadBot(botId)
  return buildBotToolsView(botId, homePath, harnessId)
}

export async function deleteBotSecretLocal(
  botId: string,
  homePath: string,
  harnessId: HarnessId,
  name: string,
): Promise<BotToolsView> {
  deleteBotSecret(botId, assertToolName(name))
  await BotToolsReloader.getInstance()?.reloadBot(botId)
  return buildBotToolsView(botId, homePath, harnessId)
}

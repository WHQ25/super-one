import { rmSync } from 'node:fs'
import type { HarnessId } from '@superone/shared/agent-types'
import type { BotToolKind, BotToolServerView, BotToolsView } from '@superone/shared/bot-management'
import { botSkillsDir, botToolsBinDir } from '@superone/runtime/fs/bot-home'
import { assertBotToolName, safeBotToolChildPath } from '@superone/runtime/fs/bot-tools'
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
  const cleanName = assertBotToolName(name)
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
  const cleanName = assertBotToolName(name)
  if (kind === 'mcp') {
    deleteMcpConfig(resourceProviderFor(harnessId), cleanName, 'project', homePath)
  } else if (kind === 'skill') {
    rmSync(safeBotToolChildPath(botSkillsDir(homePath), cleanName), { recursive: true, force: true })
  } else if (kind === 'miniapp') {
    rmSync(safeBotToolChildPath(botAppsDir(homePath), cleanName), { recursive: true, force: true })
  } else if (kind === 'cli') {
    rmSync(safeBotToolChildPath(botToolsBinDir(homePath), cleanName), { force: true })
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
  deleteBotSecret(botId, assertBotToolName(name))
  await BotToolsReloader.getInstance()?.reloadBot(botId)
  return buildBotToolsView(botId, homePath, harnessId)
}

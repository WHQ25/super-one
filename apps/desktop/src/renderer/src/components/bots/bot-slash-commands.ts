import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { toast } from 'sonner'
import type { SlashCommandInfo } from '@superone/shared/agent-types'
import type { BotSummary } from '@superone/shared/bot'
import { botHomeIdFor } from '@superone/shared/bot-home'
import type { BotManagementAPI } from '@superone/shared/bot-management'
import { openBotHomeTab, openBotSettingsTab } from '@/lib/activity/activity-panel-api'
import { useChatStore } from '@/stores/chat'
import { botPauseMessage } from './bot-pause'
import { switchToProjectSession } from '@/stores/chat-store/helpers/switch-to-session'

const LOCAL_BOT_COMMANDS = new Set(['new', 'home', 'settings', 'pause', 'resume'])
// Shared so resetting to empty bails out of a re-render instead of looping when `api` changes identity.
const NO_SKILLS: string[] = []

export function isLocalBotSlashCommand(name: string): boolean {
  return LOCAL_BOT_COMMANDS.has(name)
}

export function parseLocalBotSlashCommand(trimmed: string): { name: string; args: string } | null {
  if (!trimmed.startsWith('/')) return null
  const body = trimmed.slice(1)
  if (LOCAL_BOT_COMMANDS.has(body)) return { name: body, args: '' }
  return null
}

export function buildBotSlashCommands(
  t: TFunction,
  bot: Pick<BotSummary, 'state'>,
  skills: readonly string[],
): SlashCommandInfo[] {
  const paused = bot.state === 'paused'
  const builtIn: SlashCommandInfo[] = [
    { name: 'new', description: t('bots.slash.newDesc'), argumentHint: '', isSkill: false },
    { name: 'home', description: t('bots.slash.homeDesc'), argumentHint: '', isSkill: false },
    { name: 'settings', description: t('bots.slash.settingsDesc'), argumentHint: '', isSkill: false },
    {
      name: paused ? 'resume' : 'pause',
      description: t(paused ? 'bots.slash.resumeDesc' : 'bots.slash.pauseDesc'),
      argumentHint: '',
      isSkill: false,
    },
    { name: 'compact', description: t('bots.slash.compactDesc'), argumentHint: '', isSkill: false },
  ]
  const seen = new Set(builtIn.map((cmd) => cmd.name))
  const skillCommands: SlashCommandInfo[] = []
  for (const skill of skills) {
    const clean = skill.trim()
    if (!clean || seen.has(clean)) continue
    seen.add(clean)
    skillCommands.push({
      name: clean,
      description: t('bots.slash.skillDesc'),
      argumentHint: '',
      isSkill: true,
    })
  }
  return [...builtIn, ...skillCommands]
}

export function useBotSlashCommands(
  bot: BotSummary | null,
  api: BotManagementAPI | undefined = window.app?.bots,
): SlashCommandInfo[] {
  const { t } = useTranslation()
  const [skills, setSkills] = useState<string[]>(NO_SKILLS)
  const botId = bot?.id

  // Another bot (or none) drops the last skills during render, before they paint.
  const [skillsFor, setSkillsFor] = useState({ botId, api })
  if (skillsFor.botId !== botId || skillsFor.api !== api) {
    setSkillsFor({ botId, api })
    if (botId === undefined || !api) setSkills(NO_SKILLS)
  }

  useEffect(() => {
    if (botId === undefined || !api) return
    let alive = true
    void api.tools(botId)
      .then((view) => { if (alive) setSkills(view.skills ?? []) })
      .catch(() => { if (alive) setSkills(NO_SKILLS) })
    return () => { alive = false }
  }, [botId, api])

  return useMemo(
    () => (bot ? buildBotSlashCommands(t, bot, skills) : []),
    [t, bot, skills],
  )
}

export async function executeBotSlashCommand(
  name: string,
  bot: BotSummary,
  t: TFunction,
  deps?: {
    api?: BotManagementAPI
    openHomeTab?: (botId: string, name: string) => void
    openSettingsTab?: (botId: string, name: string) => void
    switchSession?: (projectPath: string, sessionId: string) => Promise<void>
  },
): Promise<boolean> {
  if (!isLocalBotSlashCommand(name)) return false
  const api = deps?.api ?? window.app?.bots
  const openHomeTab = deps?.openHomeTab ?? ((id, title) => openBotHomeTab(id, title))
  const openSettingsTab = deps?.openSettingsTab ?? ((id, title) => openBotSettingsTab(id, title))
  const switchSession = deps?.switchSession ?? ((projectPath, sessionId) => (
    switchToProjectSession(() => useChatStore.getState(), projectPath, sessionId)
  ))

  if (name === 'home') {
    openHomeTab(bot.id, bot.name)
    return true
  }
  if (name === 'settings') {
    openSettingsTab(bot.id, bot.name)
    return true
  }
  if (!api) return true

  try {
    if (name === 'new') {
      const rotated = await api.rotateHome(bot.id)
      await switchSession(rotated.projectPath, api.homeOpen ? (rotated.homeId ?? botHomeIdFor(bot.id)) : rotated.sessionId)
      return true
    }
    if (name === 'pause' || name === 'resume') {
      const pause = name === 'pause'
      toast.success(botPauseMessage(t, bot.name, pause, await api.setPaused(bot.id, pause)))
      return true
    }
  } catch (err) {
    toast.error(err instanceof Error ? err.message : String(err))
  }
  return true
}

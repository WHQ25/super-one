import { useMemo } from 'react'
import type { HarnessId, SlashCommandInfo } from '@superone/shared/agent-types'
import { useChatStore } from '@/stores/chat'
import { selectCodexPrompts, selectOpenCodeCommands } from '@/stores/chat-store'
import { buildSlashCommands } from '@/stores/chat-store/helpers/chat-helpers'
import { getCachedAcpCatalog } from '@/stores/chat-store/harness/acp-handler'
import { acpResourcesFor } from '@/stores/chat-store/harness/acp-slots'
import { resolveSlashCommandsForProvider } from '@/components/chat/composer/chat-input/resolveSlashCommandsForProvider'

const INTERACTIVE_ONLY_COMMANDS = new Set([
  'add-dir',
  'clear',
  'goal',
  'login',
  'logout',
  'mcp',
  'provider',
  'recap',
  'reset',
  'side',
  'usage',
  'workflows',
])

function filterAutomationCommands(commands: readonly SlashCommandInfo[]): SlashCommandInfo[] {
  const seen = new Set<string>()
  const result: SlashCommandInfo[] = []
  for (const cmd of commands) {
    const name = cmd.name.replace(/^\//, '').trim()
    if (!name || INTERACTIVE_ONLY_COMMANDS.has(name) || seen.has(name)) continue
    seen.add(name)
    result.push({ ...cmd, name })
  }
  return result
}

export function useAutomationSlashCommands(
  projectPath: string | null,
  harnessId: HarnessId,
  acpAgentId?: string | null,
): SlashCommandInfo[] {
  const projectSlash = useChatStore((s) => (projectPath ? s.projectSessions[projectPath]?.slashCommands : undefined))
  const projectCodexSkills = useChatStore((s) => (projectPath ? s.projectSessions[projectPath]?._codexSkills : undefined))
  const claudeResources = useChatStore((s) => s.harnessResources?.claude)
  const codexPrompts = useChatStore(selectCodexPrompts)
  const openCodeCommands = useChatStore(selectOpenCodeCommands)
  const harnessResources = useChatStore((s) => s.harnessResources)

  return useMemo(() => {
    const claudeCommands = projectSlash && projectSlash.length > 0
      ? projectSlash
      : buildSlashCommands(
          claudeResources?.slashCommands ?? [],
          claudeResources?.skills ?? [],
          claudeResources?.commands ?? [],
          [],
          [],
        )

    const codexCommands: SlashCommandInfo[] = [
      ...codexPrompts,
      ...(projectCodexSkills ?? []).map((skill): SlashCommandInfo => ({
        name: skill.name,
        description: skill.description,
        argumentHint: skill.argumentHint ?? '',
        isSkill: true,
      })),
    ]

    const grokCommands = getCachedAcpCatalog(
      acpResourcesFor(harnessResources, 'acp-grok'),
      acpAgentId ?? null,
    )?.slashCommands ?? []

    const antiCommands = getCachedAcpCatalog(
      acpResourcesFor(harnessResources, 'acp-antigravity'),
      acpAgentId ?? null,
    )?.slashCommands ?? []

    const resolved = resolveSlashCommandsForProvider(harnessId, {
      claude: claudeCommands,
      codex: codexCommands,
      'acp-grok': grokCommands,
      'acp-antigravity': antiCommands,
      opencode: openCodeCommands,
      cursor: [],
      dsh: [],
    })

    return filterAutomationCommands(resolved)
  }, [
    projectSlash,
    projectCodexSkills,
    claudeResources,
    codexPrompts,
    openCodeCommands,
    harnessResources,
    harnessId,
    acpAgentId,
  ])
}

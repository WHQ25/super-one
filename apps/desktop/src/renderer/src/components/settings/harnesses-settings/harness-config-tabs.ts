import type { ComponentType } from 'react'
import { Blocks, Bot, Cloud, Cpu, KeyRound, Palette, Puzzle, Webhook } from 'lucide-react'
import { McpIcon } from '@superone/ui/components/icons/mcp-icon'
import { isAcpProtocolHarness } from '@superone/shared/acp-brand'
import type { SettingsProvider } from '@superone/shared/agent-types'
import type { HarnessConfigSection } from '@/stores/app'

export const CONFIG_TAB_META: Record<
  HarnessConfigSection,
  { labelKey: string; icon: ComponentType<{ className?: string }> }
> = {
  preferences: { labelKey: 'settings.layout.tabs.preferences', icon: Palette },
  account: { labelKey: 'settings.layout.tabs.account', icon: KeyRound },
  agents: { labelKey: 'settings.layout.tabs.agents', icon: Bot },
  skills: { labelKey: 'settings.layout.tabs.skills', icon: Puzzle },
  mcp: { labelKey: 'settings.layout.tabs.mcp', icon: McpIcon },
  hooks: { labelKey: 'settings.layout.tabs.hooks', icon: Webhook },
  plugins: { labelKey: 'settings.layout.tabs.plugins', icon: Blocks },
  cloud: { labelKey: 'settings.layout.tabs.cloud', icon: Cloud },
  models: { labelKey: 'settings.layout.tabs.models', icon: Cpu },
}

const CLAUDE_CONFIG_TABS: HarnessConfigSection[] = [
  'preferences',
  'agents',
  'skills',
  'mcp',
  'hooks',
  'plugins',
]

const CODEX_CONFIG_TABS: HarnessConfigSection[] = [
  'preferences',
  'skills',
  'mcp',
  'hooks',
  'plugins',
]

const CURSOR_CONFIG_TABS: HarnessConfigSection[] = [
  'account',
  'preferences',
  'models',
  'cloud',
]

const DSH_CONFIG_TABS: HarnessConfigSection[] = ['preferences', 'mcp', 'plugins']

/**
 * Harnesses whose only app-level settings are their session defaults. They had
 * no tabs at all before those defaults became per-harness, which is what made
 * Grok's permission mode unconfigurable.
 */
const SESSION_DEFAULTS_ONLY_TABS: HarnessConfigSection[] = ['preferences']

/**
 * What a remote node serves for the settings target. Every tab but
 * preferences reaches the node only through one of its projects (see
 * `HarnessesSettingsPage`). Codex hooks have no node route.
 */
const REMOTE_CONFIG_TABS: Partial<Record<SettingsProvider, HarnessConfigSection[]>> = {
  claude: CLAUDE_CONFIG_TABS,
  codex: CODEX_CONFIG_TABS.filter((section) => section !== 'hooks'),
}

export function configTabsFor(provider: SettingsProvider | undefined, remote = false): HarnessConfigSection[] | null {
  if (remote) return (provider && REMOTE_CONFIG_TABS[provider]) || null
  if (provider === 'claude') return CLAUDE_CONFIG_TABS
  if (provider === 'codex') return CODEX_CONFIG_TABS
  if (provider === 'cursor') return CURSOR_CONFIG_TABS
  if (provider === 'dsh') return DSH_CONFIG_TABS
  if (isAcpProtocolHarness(provider)) return ['account', 'preferences']
  if (provider === 'opencode') return SESSION_DEFAULTS_ONLY_TABS
  return null
}

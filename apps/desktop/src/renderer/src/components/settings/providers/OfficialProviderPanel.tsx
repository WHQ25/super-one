import type { ReactElement } from 'react'
import { subscriptionsByPlatform, type subscriptions } from '@/subscriptions/registry'
import { ClaudeAuthSettings } from './ClaudeAccountsPanel'
import { CodexAuthSettings } from './CodexAuthSettings'
import { AntigravityAuthSettings } from './AntigravityAuthSettings'
import { GrokAuthSettings } from './GrokAuthSettings'
import { CursorAccountSettings } from './CursorAccountSettings'

const panels = {
  claude: <ClaudeAuthSettings />,
  codex: <CodexAuthSettings />,
  antigravity: <AntigravityAuthSettings />,
  grok: <GrokAuthSettings />,
  cursor: <CursorAccountSettings />,
} satisfies Record<typeof subscriptions[number]['kind'], ReactElement>

export function OfficialProviderPanel({ platformId }: { platformId: string }) {
  const adapter = subscriptionsByPlatform.get(platformId)
  return adapter ? panels[adapter.kind] : null
}

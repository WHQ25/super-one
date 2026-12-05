import { Bot } from 'lucide-react'
import { brandKeyForAgentRef } from '@superone/shared/agent-mention-tags'
import { resolveSessionIconFromBrandKey } from './resolve-session-icon'

/** Shared by desktop and portable mention chips. Compact idle artwork stays
 * still within a sentence; the chip wrapper sizes it relative to the text. */
export function AgentProfileIcon({ refValue }: { refValue: string }) {
  const Icon = resolveSessionIconFromBrandKey(brandKeyForAgentRef(refValue))
  // eslint-disable-next-line react-hooks/static-components -- the resolver returns module-level icon components
  return Icon ? <Icon status="default" renderLevel="compact" /> : <Bot className="text-foreground" />
}

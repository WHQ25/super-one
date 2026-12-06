import { useMemo, useRef } from 'react'
import { SessionScopeProvider } from '@/stores/chat'
import { useAutomationComposerStore } from '@/stores/automation-composer'
import { useChatDensityScale } from '@/components/chat/transcript/chat-content/use-chat-density-scale'
import { AutomationLanding } from './AutomationLanding'
import { AutomationPromptComposer } from './AutomationPromptComposer'
import { AutomationViewBody } from './AutomationViewBody'

export function AutomationPane() {
  const containerRef = useRef<HTMLDivElement>(null)
  const densityStyle = useChatDensityScale(containerRef)
  const draft = useAutomationComposerStore((state) => state.active)
  const scopeProjectPath = draft?.projectPath
  const scopeDraftId = draft?.id
  const scope = useMemo(
    () => (scopeProjectPath !== undefined && scopeDraftId !== undefined
      ? { projectPath: scopeProjectPath, sessionId: `automation-draft:${scopeDraftId}` }
      : null),
    [scopeProjectPath, scopeDraftId],
  )

  if (!draft || !scope) return null

  return (
    <SessionScopeProvider value={scope}>
      <div
        ref={containerRef}
        data-chat-root=""
        data-testid="automation-pane"
        className="@container relative flex min-h-0 w-full min-w-0 flex-1 flex-col overflow-clip"
        style={densityStyle}
      >
        {draft.mode === 'view' ? <AutomationViewBody /> : <AutomationLanding />}
        <AutomationPromptComposer />
      </div>
    </SessionScopeProvider>
  )
}

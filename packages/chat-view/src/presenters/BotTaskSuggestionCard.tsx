import { useState, type ReactNode } from 'react'
import type { TaskSuggestionSpec } from '@superone/shared/generative-ui/native-widgets'
import type { SuggestedTaskState } from '@superone/shared/suggested-task'
import { SuggestedTaskCard, type SuggestedTaskActions } from './SuggestedTaskCard'

export interface BotTaskSuggestionCardProps {
  spec: TaskSuggestionSpec
  onLaunch?: (spec: TaskSuggestionSpec) => Promise<string | void>
  unavailableReason?: string
  renderMarkdown?: (content: string) => ReactNode
}

export function BotTaskSuggestionCard({
  spec,
  onLaunch,
  unavailableReason,
  renderMarkdown,
}: BotTaskSuggestionCardProps) {
  const [optimisticLaunched, setOptimisticLaunched] = useState(false)
  const resolvedState: SuggestedTaskState | undefined =
    spec.state === 'launched' || optimisticLaunched
      ? { status: 'launched', sessionId: '' }
      : spec.state === 'dismissed'
        ? { status: 'dismissed' }
        : undefined

  const actions: SuggestedTaskActions | undefined =
    !resolvedState && onLaunch
      ? {
          launch: async () => {
            const error = await onLaunch(spec)
            if (!error) setOptimisticLaunched(true)
            return error
          },
        }
      : undefined

  return (
    <div data-native-widget="task-suggestion" data-suggestion-id={spec.suggestionId}>
      <SuggestedTaskCard
        params={{
          title: spec.title,
          tldr: spec.tldr,
          prompt: spec.prompt,
          ...(spec.cwd ? { cwd: spec.cwd } : {}),
        }}
        state={resolvedState}
        actions={actions}
        unavailableReason={unavailableReason}
        renderMarkdown={renderMarkdown}
      />
    </div>
  )
}

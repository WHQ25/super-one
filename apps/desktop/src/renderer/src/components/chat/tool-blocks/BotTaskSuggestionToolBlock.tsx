import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'
import type { TaskSuggestionSpec } from '@superone/shared/generative-ui/native-widgets'
import { BotTaskSuggestionCard } from '@superone/chat-view/presenters/BotTaskSuggestionCard'
import { renderToolMarkdown } from './presenters/tool-markdown'

export function BotTaskSuggestionToolBlock({ spec }: { spec: TaskSuggestionSpec }) {
  const { t } = useTranslation()

  const handleLaunch = useCallback(async (target: TaskSuggestionSpec) => {
    const api = window.app?.bots?.homeLaunchSuggestion
    if (!api || !target.homeBound || !target.botId) {
      return t('chat.toolBlock.suggestedTask.unavailable')
    }
    await api({
      botId: target.botId,
      suggestionId: target.suggestionId,
    })
  }, [t])

  const canLaunch = Boolean(spec.homeBound && spec.botId && window.app?.bots?.homeLaunchSuggestion)

  return (
    <BotTaskSuggestionCard
      spec={spec}
      onLaunch={canLaunch ? handleLaunch : undefined}
      unavailableReason={t('chat.toolBlock.suggestedTask.unavailable')}
      renderMarkdown={renderToolMarkdown}
    />
  )
}

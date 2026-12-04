import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import type { AskUserQuestionRequest } from '@superone/shared/agent-types'
import { AskUserQuestionForm } from '@superone/chat-view/presenters/AskUserQuestionForm'
import { useActiveSession, useScopedSessionActions } from '@/stores/chat'
import { QuestionPreviewContent } from '../tool-blocks/tool-result-views'
import { isFocusInChat, useChatRootRef } from '../is-focus-in-chat'
import { shouldSuppressDecisionShortcut } from '@/lib/composer/decision-composer-policy'

/**
 * The active session's pending question, with the desktop's keyboard shortcuts.
 * `ChatContent` restores the base composer's focus after the decision queue clears.
 */
export function AskUserQuestionPrompt({ request }: { request?: AskUserQuestionRequest | null }) {
  const liveQuestion = useActiveSession((s) => s.pendingQuestion)
  const pendingQuestion = request === undefined ? liveQuestion : request
  const { t } = useTranslation()
  const { answerQuestion, dismissQuestion } = useScopedSessionActions()
  // The form shows a refused answer inline and re-enables for a retry.
  const failed = () => { throw new Error(t('chat.decisionFailed')) }
  const chatRootRef = useChatRootRef()
  // Digits typed into another panel (editor, terminal, a sibling tile) are not answers.
  const keyboard = useMemo(() => ({
    inScope: (event?: KeyboardEvent) => pendingQuestion?.requestId === liveQuestion?.requestId
      && isFocusInChat(document.activeElement, chatRootRef?.current)
      && !(event && shouldSuppressDecisionShortcut(event, chatRootRef?.current)),
    mac: window.app?.platform === 'darwin',
  }), [chatRootRef, pendingQuestion?.requestId, liveQuestion?.requestId])
  if (!pendingQuestion) return null
  const { requestId } = pendingQuestion
  return (
    <div className="mx-3 mb-1 flex min-h-0 flex-col">
      <AskUserQuestionForm
        key={requestId}
        request={pendingQuestion}
        onSubmit={(answers, annotations) => answerQuestion(requestId, answers, annotations).catch(failed)}
        onDismiss={() => dismissQuestion(requestId).catch(failed)}
        renderPreview={(props) => <QuestionPreviewContent {...props} />}
        keyboard={keyboard}
      />
    </div>
  )
}

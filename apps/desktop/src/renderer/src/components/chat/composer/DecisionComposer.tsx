import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { useActiveSession } from '@/stores/chat'
import { ModQuestionSite } from '@superone/chat-view/mod-ui'
import { useChatRootRef } from '../is-focus-in-chat'
import { AskUserQuestionPrompt } from '../prompts/AskUserQuestionPrompt'
import { CodexAsyncQuestionPrompt } from '../prompts/CodexAsyncQuestionPrompt'
import { composerStageFrom } from './ComposerSwitch'
import { PermissionPrompt } from '../prompts/permission/PermissionPrompt'
import { claimDecisionFocus, setDecisionKeyboardPolicy } from './composer-slot/decision-composer-policy'
import { buildDecisionQueue, type DecisionQueueItem } from './composer-slot/decision-queue'

export function DecisionComposer({ item }: { item?: DecisionQueueItem | null }) {
  const pendingPermissions = useActiveSession((s) => s.pendingPermissions)
  const pendingQuestion = useActiveSession((s) => s.pendingQuestion)
  const messages = useActiveSession((s) => s.messages)
  const pendingAsyncQuestions = useActiveSession((s) => s.pendingAsyncQuestions)
  const chatRootRef = useChatRootRef()
  const containerRef = useRef<HTMLDivElement>(null)
  const queue = useMemo(
    () => buildDecisionQueue(pendingPermissions ?? [], pendingQuestion ?? null, messages, pendingAsyncQuestions),
    [pendingPermissions, pendingQuestion, messages, pendingAsyncQuestions],
  )
  const current = item === undefined ? queue[0] : item
  const requestKey = current ? `${current.kind}:${current.request.requestId}` : null
  const liveKey = queue[0] ? `${queue[0].kind}:${queue[0].request.requestId}` : null
  const stale = requestKey !== liveKey

  useLayoutEffect(() => {
    const root = chatRootRef?.current ?? containerRef.current?.closest<HTMLElement>('[data-chat-root]')
    if (!root || !requestKey) return
    return setDecisionKeyboardPolicy(root, requestKey, composerStageFrom(containerRef.current))
  }, [chatRootRef, requestKey])

  // Runs after the prompt's own effects, so a control it focused keeps focus.
  useEffect(() => {
    if (requestKey && !stale) claimDecisionFocus(containerRef.current, chatRootRef?.current)
  }, [chatRootRef, requestKey, stale])

  if (!current) return null

  return (
    <div ref={containerRef} inert={stale} tabIndex={-1} data-decision-focus="" data-testid="decision-composer" className="flex min-h-0 min-w-0 flex-1 flex-col outline-none">
      {/* data-composer-popup reaches into the stage's clear top gap and keeps
          only the focus ring's clearance, so the card covers that gap. */}
      <div key={requestKey} data-composer-popup="" className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto overflow-x-hidden">
        {current.kind === 'permission' ? (
          <PermissionPrompt request={current.request} />
        ) : (
          <ModQuestionSite request={current.request}>
            {current.kind === 'async-question'
              ? <CodexAsyncQuestionPrompt question={current.question} />
              : <AskUserQuestionPrompt request={current.request} />}
          </ModQuestionSite>
        )}
      </div>
    </div>
  )
}

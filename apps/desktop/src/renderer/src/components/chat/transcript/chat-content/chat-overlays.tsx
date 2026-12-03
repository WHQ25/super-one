import { lazy, Suspense, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { CodexPlanApprovalState } from '@superone/shared/agent-types'
import { PlanApprovalPrompt } from '../../prompts/PlanApprovalPrompt'
import { PlanFullscreenContext } from '../../plan/plan-fullscreen-context'
import { CodexPlanFullscreenView } from '../../plan/CodexPlanFullscreenView'
import { SubagentNavigationContext, type SubagentViewState } from '../../subagent/subagent-navigation-context'
import { SubagentFullView } from '../../subagent/SubagentFullView'
import { WorkflowNavigationContext, type WorkflowViewState } from '../../workflow/workflow-navigation-context'
import { CLOSE_SUBAGENT_VIEW_EVENT, OPEN_SUBAGENT_VIEW_EVENT, noteSubagentView, type SubagentViewEventDetail } from '@/lib/mod-ui/registry'

const WorkflowFullView = lazy(() =>
  import('../../workflow/WorkflowFullView').then((m) => ({ default: m.WorkflowFullView })),
)

export interface FullscreenPlanState {
  text: string
  onApprovePlan?: () => void
  onRejectPlan?: (feedback?: string) => void
  planApproval?: CodexPlanApprovalState
}

export function useChatOverlays(displayedSessionId: string | null | undefined) {
  const [fullscreenPlan, setFullscreenPlan] = useState<FullscreenPlanState | null>(null)
  const planFullscreenCtx = useMemo(
    () => ({
      open: (
        text: string,
        actions?: {
          onApprove?: () => void
          onReject?: (feedback?: string) => void
          planApproval?: CodexPlanApprovalState
        },
      ) =>
        setFullscreenPlan({
          text,
          onApprovePlan: actions?.onApprove,
          onRejectPlan: actions?.onReject,
          planApproval: actions?.planApproval,
        }),
    }),
    [],
  )

  const [subagentView, setSubagentView] = useState<SubagentViewState | null>(null)
  useEffect(() => {
    const detailOf = (event: Event) => (event as CustomEvent<Partial<SubagentViewEventDetail> | undefined>).detail
    const open = (event: Event) => {
      const detail = detailOf(event)
      if (!detail?.toolUseId) return
      if (detail.sessionId && detail.sessionId !== displayedSessionId) return
      setSubagentView({ toolUseId: detail.toolUseId })
      detail.handled = true
    }
    const close = (event: Event) => {
      const detail = detailOf(event)
      if (!detail?.sessionId || detail.sessionId !== displayedSessionId) return
      setSubagentView(null)
      detail.handled = true
    }
    window.addEventListener(OPEN_SUBAGENT_VIEW_EVENT, open)
    window.addEventListener(CLOSE_SUBAGENT_VIEW_EVENT, close)
    return () => {
      window.removeEventListener(OPEN_SUBAGENT_VIEW_EVENT, open)
      window.removeEventListener(CLOSE_SUBAGENT_VIEW_EVENT, close)
    }
  }, [displayedSessionId])
  // Mod sites read which transcript is on screen (`props.view`).
  const viewedToolUseId = subagentView?.toolUseId ?? null
  useEffect(() => {
    if (!displayedSessionId) return
    noteSubagentView(displayedSessionId, viewedToolUseId)
    return () => noteSubagentView(displayedSessionId, null)
  }, [displayedSessionId, viewedToolUseId])
  const subagentNav = useMemo(
    () => ({
      current: subagentView,
      open: (state: SubagentViewState) => setSubagentView(state),
      close: () => setSubagentView(null),
    }),
    [subagentView],
  )

  const [workflowView, setWorkflowView] = useState<WorkflowViewState | null>(null)
  const workflowNav = useMemo(
    () => ({
      current: workflowView,
      open: (state: WorkflowViewState) => setWorkflowView(state),
      close: () => setWorkflowView(null),
    }),
    [workflowView],
  )

  const [overlaySessionId, setOverlaySessionId] = useState(displayedSessionId)
  if (displayedSessionId !== overlaySessionId) {
    setOverlaySessionId(displayedSessionId)
    setWorkflowView(null)
    setSubagentView(null)
    setFullscreenPlan(null)
  }

  return {
    fullscreenPlan,
    setFullscreenPlan,
    planFullscreenCtx,
    subagentView,
    subagentNav,
    workflowView,
    workflowNav,
  }
}

export function ChatOverlayProviders({
  workflowNav,
  subagentNav,
  planFullscreenCtx,
  children,
}: {
  workflowNav: ReturnType<typeof useChatOverlays>['workflowNav']
  subagentNav: ReturnType<typeof useChatOverlays>['subagentNav']
  planFullscreenCtx: ReturnType<typeof useChatOverlays>['planFullscreenCtx']
  children: ReactNode
}) {
  return (
    <WorkflowNavigationContext.Provider value={workflowNav}>
      <SubagentNavigationContext.Provider value={subagentNav}>
        <PlanFullscreenContext.Provider value={planFullscreenCtx}>
          {children}
        </PlanFullscreenContext.Provider>
      </SubagentNavigationContext.Provider>
    </WorkflowNavigationContext.Provider>
  )
}

export function renderActiveChatOverlay({
  workflowView,
  subagentView,
  fullscreenPlan,
  setFullscreenPlan,
  showPlanApprovalPrompt,
  scrollToBottom,
}: {
  workflowView: WorkflowViewState | null
  subagentView: SubagentViewState | null
  fullscreenPlan: FullscreenPlanState | null
  setFullscreenPlan: (next: FullscreenPlanState | null) => void
  showPlanApprovalPrompt: boolean
  scrollToBottom?: () => void
}): ReactNode | null {
  if (workflowView) {
    return (
      <Suspense fallback={null}>
        <WorkflowFullView view={workflowView} />
      </Suspense>
    )
  }
  if (subagentView) {
    return <SubagentFullView view={subagentView} />
  }
  if (fullscreenPlan) {
    return (
      <CodexPlanFullscreenView
        text={fullscreenPlan.text}
        onApprovePlan={fullscreenPlan.onApprovePlan}
        onRejectPlan={fullscreenPlan.onRejectPlan}
        planApproval={fullscreenPlan.planApproval}
        onClose={(reason) => {
          setFullscreenPlan(null)
          if (reason === 'reject') {
            requestAnimationFrame(() => scrollToBottom?.())
          }
        }}
      />
    )
  }
  if (showPlanApprovalPrompt) {
    return <PlanApprovalPrompt />
  }
  return null
}

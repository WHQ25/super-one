import { useState, type ComponentType, type ReactNode } from 'react'
import { COMPOSER_IDS, type BuiltinComposerId, type ComposerId } from './resolve-composer'
import type { DecisionQueueItem } from './decision-queue'
import { ChatComposerShell } from '../ChatComposerShell'
import { DecisionComposer } from '../DecisionComposer'
import { InputRequestComposer } from '../InputRequestComposer'
import type { PermissionRequest } from '@superone/shared/agent-types'
import { RealtimeCallComposer } from '../../realtime/RealtimeCallComposer'
import { SessionContinuationComposer } from '../SessionContinuationComposer'
import { ModPlacedComposer } from '../../mod/ModSurfaces'
import type { SessionContinuationOffer } from '../session-continuation-offer'
import { McpAppConsentComposer } from '@/components/mcp-apps/McpAppConsent'
import { useHasMcpAppConsent } from '@/components/mcp-apps/consent-store'
import type { PendingMcpConsent } from '@/components/mcp-apps/consent-store'
import { useActiveSession, type SessionWriteTarget } from '@/stores/chat'
import { useDecisionComposerAvailability } from './useDecisionComposerAvailability'
import { buildDecisionQueue } from './decision-queue'
import {
  cancelComposer, clearSessionComposers, composerStackFor, pushComposer,
  removeRegisteredComposer, submitComposer, updateComposerValue, useComposerStacks,
  type ComposerHandle, type ComposerLifetime, type ComposerValue, type OpenComposerOptions,
} from './composer-stack'

export const COMPOSER_CONTENT_MAX_HEIGHT = 'min(70vh, 720px)'

export interface OpenedComposerProps {
  instanceId: string
  lifetime: ComposerLifetime
  session: SessionWriteTarget
  value: ComposerValue
  onValueChange: (value: ComposerValue) => void
  active: boolean
  submit: (value: ComposerValue) => void
  cancel: () => void
}

const registeredComposers = new Map<string, ComponentType<OpenedComposerProps>>()

/** Registers an in-process native composer. Unregistering cancels its open requests. */
export function registerComposer(id: string, component: ComponentType<OpenedComposerProps>): () => void {
  if (!id.trim() || COMPOSER_IDS.some(builtin => builtin === id) || registeredComposers.has(id)) {
    throw new Error(`Composer id is unavailable: ${id}`)
  }
  registeredComposers.set(id, component)
  let registered = true
  return () => {
    if (!registered) return
    registered = false
    registeredComposers.delete(id)
    removeRegisteredComposer(id)
  }
}

/** Capture the owner now; a later project/session switch never redirects a request. */
export function composerForSession(target: SessionWriteTarget) {
  const owner = { ...target }
  return {
    open: (id: string, options?: OpenComposerOptions): Promise<ComposerValue | null> => registeredComposers.has(id)
      ? pushComposer(owner, id, options)
      : Promise.reject(new Error(`Composer is not registered: ${id}`)),
    returnToChat: () => clearSessionComposers(owner),
  }
}

function OpenedComposer({ entry, Component }: { entry: ComposerHandle; Component: ComponentType<OpenedComposerProps> }) {
  const stack = useComposerStacks(state => composerStackFor(entry.target, state))
  const current = stack.base?.key === entry.key ? stack.base : stack.stack.find(item => item.key === entry.key)
  // The last value this composer had; it stays on screen while the entry leaves the stack.
  const [lastValue, setLastValue] = useState(current?.value ?? {})
  if (current && current.value !== lastValue) setLastValue(current.value)
  const value = current ? current.value : lastValue
  const top = stack.stack.at(-1) ?? stack.base
  const needsDecision = useActiveSession(session => buildDecisionQueue(session.pendingPermissions, session.pendingQuestion, session.messages, session.pendingAsyncQuestions).length > 0 || !!session.pendingPlanApproval)
  const available = useDecisionComposerAvailability()
  const appConsent = useHasMcpAppConsent(entry.target.sessionId)
  const active = top?.key === entry.key && available && !needsDecision && !appConsent
  return (
    <div inert={!active} data-opened-composer={entry.id} data-composer-popup="" className="flex min-h-0 flex-col overflow-y-auto" style={{ maxHeight: COMPOSER_CONTENT_MAX_HEIGHT }}>
      <Component
        instanceId={entry.key}
        lifetime={entry.lifetime}
        session={entry.target}
        value={value}
        onValueChange={value => updateComposerValue(entry, value)}
        active={active}
        submit={value => { if (active) submitComposer(entry, value) }}
        cancel={() => { if (active) cancelComposer(entry) }}
      />
    </div>
  )
}

export interface ComposerRenderOptions {
  showTodoPopup: boolean
  autoFocusOnMount: boolean
  onBaseComposerMounted: () => void
  microphoneShortcutEnabled: boolean
  showLiveCaptions?: boolean
  decision?: DecisionQueueItem | null
  appConsent?: PendingMcpConsent
  appInput?: PermissionRequest | null
  openedComposer?: ComposerHandle | null
  continuation?: SessionContinuationOffer | null
  onDismissModPlaced?: () => void
}

type ComposerFactory = (sessionId: string, options: ComposerRenderOptions) => ReactNode

const composerRegistry: Record<BuiltinComposerId, ComposerFactory> = {
  decision: (_sessionId, options) => <DecisionComposer item={options.decision} />,
  'app-consent': (sessionId, options) => <McpAppConsentComposer sessionId={sessionId} pending={options.appConsent} />,
  'app-input': (_sessionId, options) => <InputRequestComposer request={options.appInput} />,
  'mod-placed': (_sessionId, options) => <ModPlacedComposer onDismiss={options.onDismissModPlaced} />,
  voice: (_sessionId, options) => (
    <RealtimeCallComposer
      microphoneShortcutEnabled={options.microphoneShortcutEnabled}
      showLiveCaptions={options.showLiveCaptions}
    />
  ),
  continuation: (_sessionId, options) => options.continuation
    ? <SessionContinuationComposer offer={options.continuation} />
    : null,
  text: (_sessionId, options) => (
    <ChatComposerShell
      showTodoPopup={options.showTodoPopup}
      autoFocusOnMount={options.autoFocusOnMount}
      onMounted={options.onBaseComposerMounted}
    />
  ),
}

export function renderComposer(
  id: ComposerId,
  sessionId: string,
  options: ComposerRenderOptions,
): ReactNode {
  if (COMPOSER_IDS.some(builtin => builtin === id)) return composerRegistry[id as BuiltinComposerId](sessionId, options)
  const Component = registeredComposers.get(id)
  const entry = options.openedComposer
  return Component && entry?.id === id ? <OpenedComposer key={entry.key} entry={entry} Component={Component} /> : null
}

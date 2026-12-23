import { useActiveSession } from '@/stores/chat'
import { resolveHarnessControls } from '@/harness-ui/controls'
import { HandoffHarnessSubmenu, ModelSelectorFooterContext } from '../model-selector/HandoffHarnessSubmenu'

const HANDOFF_FOOTER = <HandoffHarnessSubmenu />

export function ModelSelector({ onCloseAutoFocus }: { onCloseAutoFocus?: (e: Event) => void } = {}) {
  const harness = useActiveSession((s) => s.sessionProvider ?? s.preferredProvider)
  const resolved = resolveHarnessControls(harness)
  if (!resolved) return null
  const { ModelControl } = resolved.controls
  return (
    <ModelSelectorFooterContext.Provider value={HANDOFF_FOOTER}>
      <ModelControl onCloseAutoFocus={onCloseAutoFocus} />
    </ModelSelectorFooterContext.Provider>
  )
}

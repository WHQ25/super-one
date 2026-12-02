import { useActiveSession } from '@/stores/chat'
import { resolveHarnessControls } from '@/harness-ui/controls'

export function ModelSelector({ onCloseAutoFocus }: { onCloseAutoFocus?: (e: Event) => void } = {}) {
  const harness = useActiveSession((s) => s.sessionProvider ?? s.preferredProvider)
  const resolved = resolveHarnessControls(harness)
  if (!resolved) return null
  const { ModelControl } = resolved.controls
  return <ModelControl onCloseAutoFocus={onCloseAutoFocus} />
}

import type { ChatProvider } from '@/stores/chat'
import { resolveHarnessControls } from '@/harness-ui/controls'

export function StatusBarPermission({
  activeProvider,
  compactIndicators,
}: {
  activeProvider: ChatProvider
  compactIndicators: boolean
}) {
  const resolved = resolveHarnessControls(activeProvider)
  if (!resolved) return null
  const { PermissionControl } = resolved.controls
  return <PermissionControl compact={compactIndicators} />
}

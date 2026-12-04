import { CONFIG_APPLY_FIELD, type PermissionRequest } from '@superone/shared/agent-types'
import { ConfigConfirmPrompt } from './ConfigConfirmPrompt'
import { usePermissionDecision } from './use-decision-action'

/**
 * Bridges a `config_confirm` PermissionRequest to the self-contained
 * ConfigConfirmPrompt, wiring Confirm/Reject to the shared PERMISSION_RESPONSE
 * channel via the chat store's respondToPermission.
 *
 * Response packing (flat content record, mirrors the video-gen confirm flow):
 * - confirm → allow=true,  formAnswers={ configJson: JSON.stringify(editedValues) }
 * - reject  → allow=false, formAnswers={ feedback }
 */
export function ConfigConfirmPromptContainer({ request }: { request: PermissionRequest }) {
  const { pending, respond } = usePermissionDecision(request.requestId)
  const payload = request.configConfirm
  if (!payload) return null

  const handleConfirm = (values: Record<string, unknown>): void => {
    void respond(true, { formAnswers: { [CONFIG_APPLY_FIELD]: JSON.stringify(values) } })
  }

  const handleReject = (feedback: string): void => {
    void respond(false, { formAnswers: { feedback } })
  }

  return <ConfigConfirmPrompt payload={payload} pending={pending} onConfirm={handleConfirm} onReject={handleReject} />
}

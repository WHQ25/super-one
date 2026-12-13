import type { ReactNode } from 'react'
import type { AutomationTriggerMessageMeta, CollaborationMessageMeta, WebhookTriggerMessageMeta } from '@superone/shared/agent-types'
import { automationSourceFromMeta, CollabTaskBubblePresenter } from '@superone/chat-view/presenters/CollabTaskBubble'
import { WebhookPayloadChip } from '@superone/chat-view/presenters/WebhookPayloadChip'
import { DesktopSessionLinkScope } from '@/lib/session-links'
import { CopyableMarkdown } from '../markdown/CopyableMarkdown'
import { fileLinkComponents } from '../markdown/chat-markdown-components'

/**
 * Desktop host for the parent-handed launch task: the shared presenter owns the
 * right-aligned clamp; this binds the desktop markdown renderer and the same
 * hover action row other user bubbles carry.
 */
export function CollabTaskBubble({ text, from, automationTrigger, webhookTrigger, onOpenAutomation, actions }: {
  text: string
  from?: CollaborationMessageMeta
  automationTrigger?: AutomationTriggerMessageMeta
  webhookTrigger?: WebhookTriggerMessageMeta
  onOpenAutomation?: () => void
  actions?: ReactNode
}) {
  return (
    <DesktopSessionLinkScope><CollabTaskBubblePresenter
      fromTitle={from?.fromSessionTitle}
      fromSessionId={from?.fromSessionId}
      fromEnvironmentId={from?.fromEnvironmentId}
      fromBot={from?.fromBot}
      fromAutomation={automationSourceFromMeta(webhookTrigger, automationTrigger, onOpenAutomation)}
      chips={webhookTrigger ? <WebhookPayloadChip trigger={webhookTrigger} /> : undefined}
      actions={actions}
    >
      <CopyableMarkdown text={text} isStreaming={false} components={fileLinkComponents} />
    </CollabTaskBubblePresenter></DesktopSessionLinkScope>
  )
}

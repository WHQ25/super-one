import type { HTMLAttributes, ReactNode } from 'react'
import type { BotAvatar } from '@superone/shared/bot'
import type { AutomationTriggerMessageMeta, WebhookTriggerMessageMeta } from '@superone/shared/agent-types'
import { automationSourceFromMeta, CollabTaskBubblePresenter } from './presenters/CollabTaskBubble'
import { WebhookPayloadChip } from './presenters/WebhookPayloadChip'
import { PortableMarkdown } from './PortableMarkdown'

/**
 * Phone host for the parent-handed launch task. Same right-aligned markdown
 * bubble as the desktop; the hover copy button becomes the long-press menu the
 * other user bubbles already carry, so copying works the way the phone expects.
 */
export function PortableCollabTaskBubble({
  text,
  fromTitle,
  fromSessionId,
  fromEnvironmentId,
  fromBot,
  automationTrigger,
  webhookTrigger,
  scheme,
  bubbleProps,
  menu,
}: {
  text: string
  fromTitle?: string
  /** Launching session; rendered as a session chip the shell opens. */
  fromSessionId?: string
  /** Machine the launching session lives on, when not the message's own host. */
  fromEnvironmentId?: string
  fromBot?: { id: string; name: string; emoji?: string; avatar?: BotAvatar }
  automationTrigger?: AutomationTriggerMessageMeta
  webhookTrigger?: WebhookTriggerMessageMeta
  scheme: 'light' | 'dark'
  bubbleProps?: HTMLAttributes<HTMLDivElement>
  menu?: ReactNode
}) {
  return (
    <CollabTaskBubblePresenter
      fromTitle={fromTitle}
      fromSessionId={fromSessionId}
      fromEnvironmentId={fromEnvironmentId}
      fromBot={fromBot}
      fromAutomation={automationSourceFromMeta(webhookTrigger, automationTrigger)}
      chips={webhookTrigger ? <WebhookPayloadChip trigger={webhookTrigger} /> : undefined}
      bubbleProps={bubbleProps}
      menu={menu}
    >
      <PortableMarkdown text={text} isStreaming={false} scheme={scheme} />
    </CollabTaskBubblePresenter>
  )
}

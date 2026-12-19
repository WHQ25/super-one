/** @vitest-environment jsdom */

import { describe, expect, it, vi, afterEach } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { AutomationTriggerMessageMeta, WebhookTriggerMessageMeta } from '@superone/shared/agent-types'
import { automationSourceFromMeta, CollabTaskBubblePresenter } from '@superone/chat-view/presenters/CollabTaskBubble'
import { WebhookPayloadChip } from '@superone/chat-view/presenters/WebhookPayloadChip'

const TRIGGER: WebhookTriggerMessageMeta = {
  automationId: 'auto-1',
  automationName: 'GitHub PR Review',
  webhookId: 'wh-1',
  webhookName: 'GitHub Router',
  deliveryId: 'deliv_12345',
  receivedAt: '2026-12-13T09:18:10Z',
  summary: 'PR #42: Fix webhook UX',
  payload: { action: 'opened', number: 42 },
}

describe('Webhook trigger bubble presenters', () => {
  afterEach(() => {
    cleanup()
  })

  it('renders ClipboardList icon, WebhookChip, and opens WebhookPayloadChip popover', () => {
    const onOpenWebhook = vi.fn()

    render(
      <CollabTaskBubblePresenter
        fromAutomation={automationSourceFromMeta(TRIGGER, undefined, onOpenWebhook)}
        chips={<WebhookPayloadChip trigger={TRIGGER} />}
      >
        <div>Review PR</div>
      </CollabTaskBubblePresenter>,
    )

    expect(document.querySelector('.lucide-clipboard-list')).toBeInTheDocument()
    const webhookChip = screen.getByRole('button', { name: 'GitHub Router' })
    expect(webhookChip.querySelector('.lucide-webhook')).toBeInTheDocument()
    expect(webhookChip.querySelector('.lucide-calendar-clock')).toBeNull()
    expect(screen.getByText(/Task triggered by/)).toBeInTheDocument()
    fireEvent.click(webhookChip)
    expect(onOpenWebhook).toHaveBeenCalledTimes(1)

    const payloadChip = screen.getByRole('button', { name: 'PR #42: Fix webhook UX' })
    fireEvent.click(payloadChip)

    expect(screen.getByText('deliv_12345')).toBeInTheDocument()
    expect(screen.getByText(/"number": 42/)).toBeInTheDocument()
  })

  it('renders ClipboardList icon and AutomationChip for scheduled automation trigger', () => {
    const onOpenAutomation = vi.fn()
    const scheduled: AutomationTriggerMessageMeta = {
      automationId: 'auto-2',
      automationName: 'Daily Standup Summary',
    }

    render(
      <CollabTaskBubblePresenter
        fromAutomation={automationSourceFromMeta(undefined, scheduled, onOpenAutomation)}
      >
        <div>Summarize yesterday</div>
      </CollabTaskBubblePresenter>,
    )

    expect(document.querySelector('.lucide-clipboard-list')).toBeInTheDocument()
    expect(document.querySelector('.lucide-webhook')).toBeNull()
    const chip = screen.getByRole('button', { name: 'Daily Standup Summary' })
    expect(chip.querySelector('.lucide-calendar-clock')).toBeInTheDocument()
    fireEvent.click(chip)
    expect(onOpenAutomation).toHaveBeenCalledTimes(1)
  })
})

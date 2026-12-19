/** @vitest-environment jsdom */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { WebhookToolBlockPresenter } from '@superone/chat-view/presenters/WebhookToolBlock'

describe('WebhookToolBlockPresenter', () => {
  afterEach(() => {
    cleanup()
  })

  it('renders webhook_list summary and expands rows', () => {
    render(
      <WebhookToolBlockPresenter
        toolName="webhook_list"
        params={{}}
        result={JSON.stringify({
          status: 'ok',
          total: 2,
          webhooks: [
            { id: 'wh-1', name: 'GitHub Router', enabled: true, methods: ['POST'], source: { path: 'webhooks/github' } },
            { id: 'wh-2', name: 'Stripe Billing', enabled: false, methods: ['POST'], source: { path: 'webhooks/stripe' } },
          ],
        })}
      />,
    )

    const title = screen.getByText('Webhooks Listed')
    expect(screen.getByText('2 webhooks')).toBeInTheDocument()
    const grid = document.querySelector('[style*="grid-template-rows"]')
    expect(grid).toHaveStyle({ gridTemplateRows: '0fr' })
    fireEvent.click(title)
    expect(grid).toHaveStyle({ gridTemplateRows: '1fr' })
    expect(screen.getByText('GitHub Router')).toBeInTheDocument()
    expect(screen.getByText('Stripe Billing')).toBeInTheDocument()
  })

  it('renders webhook_apply create success with clickable webhook chip', () => {
    const onOpenWebhook = vi.fn()
    render(
      <WebhookToolBlockPresenter
        toolName="webhook_apply"
        params={{ action: 'create', name: 'Payload Printer', path: 'webhooks/printer' }}
        result={JSON.stringify({
          status: 'ok',
          action: 'create',
          webhook: {
            id: 'wh-9',
            name: 'Payload Printer',
            enabled: true,
            methods: ['POST'],
            source: { path: 'webhooks/printer' },
            targets: [{ key: 'print', automationId: 'auto-1', automationName: 'Print Task' }],
          },
        })}
        onOpenWebhook={onOpenWebhook}
      />,
    )

    expect(screen.getByText('Webhook Created')).toBeInTheDocument()
    const chip = screen.getByRole('button', { name: 'Payload Printer' })
    fireEvent.click(chip)
    expect(onOpenWebhook).toHaveBeenCalledWith(expect.objectContaining({ id: 'wh-9' }))
  })

  it('renders denied and error states with verb-noun labels', () => {
    const { rerender } = render(
      <WebhookToolBlockPresenter
        toolName="webhook_apply"
        params={{ action: 'create', name: 'Blocked Hook' }}
        result={JSON.stringify({ status: 'cancelled', message: 'User did not approve.' })}
      />,
    )
    expect(screen.getByText('Create Webhook')).toBeInTheDocument()
    expect(screen.getByText('Denied')).toBeInTheDocument()

    rerender(
      <WebhookToolBlockPresenter
        toolName="webhook_delete"
        params={{ ids: ['wh-1'] }}
        isError
        result={JSON.stringify({ status: 'error', message: 'Webhook not found' })}
      />,
    )
    expect(screen.getByText('Delete Webhooks')).toBeInTheDocument()
    expect(screen.getByText('Error')).toBeInTheDocument()
    expect(screen.getByText('Webhook not found')).toBeInTheDocument()
  })

  it('renders webhook_list read detail and collapses under allowExpand=false', () => {
    render(
      <WebhookToolBlockPresenter
        toolName="webhook_list"
        params={{ id: 'wh-1' }}
        allowExpand={false}
        result={JSON.stringify({
          status: 'ok',
          webhook: {
            id: 'wh-1',
            name: 'GitHub Router',
            enabled: true,
            methods: ['POST'],
            source: { path: 'webhooks/github' },
          },
        })}
      />,
    )
    expect(screen.getByText('Webhook Read')).toBeInTheDocument()
    expect(screen.getByText('GitHub Router')).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })
})

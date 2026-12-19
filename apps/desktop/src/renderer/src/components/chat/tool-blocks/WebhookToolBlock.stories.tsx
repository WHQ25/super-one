import type { Meta, StoryObj } from '@storybook/react-vite'
import { WebhookToolBlockPresenter } from '@superone/chat-view/presenters/WebhookToolBlock'

const meta: Meta<typeof WebhookToolBlockPresenter> = {
  title: 'Tool UI/SuperOne MCP/Webhook',
  component: WebhookToolBlockPresenter,
  decorators: [(Story) => <div className="w-[540px] max-w-full p-4"><Story /></div>],
}

export default meta
type Story = StoryObj<typeof WebhookToolBlockPresenter>

export const ListPopulated: Story = {
  args: {
    toolName: 'webhook_list',
    params: {},
    result: JSON.stringify({
      status: 'ok',
      total: 2,
      webhooks: [
        { id: 'wh-1', name: 'GitHub Router', enabled: true, methods: ['POST'], source: { path: 'webhooks/github' } },
        { id: 'wh-2', name: 'Stripe Billing', enabled: false, methods: ['POST'], source: { path: 'webhooks/stripe' } },
      ],
    }),
  },
}

export const ListEmpty: Story = {
  args: {
    toolName: 'webhook_list',
    params: {},
    result: JSON.stringify({ status: 'ok', total: 0, webhooks: [] }),
  },
}

export const ListStreaming: Story = {
  args: {
    toolName: 'webhook_list',
    params: {},
    isStreaming: true,
  },
}

export const ApplyCreated: Story = {
  args: {
    toolName: 'webhook_apply',
    params: { action: 'create', name: 'GitHub Router', path: 'webhooks/github' },
    result: JSON.stringify({
      status: 'ok',
      action: 'create',
      webhook: {
        id: 'wh-1',
        name: 'GitHub Router',
        enabled: true,
        methods: ['POST'],
        source: { path: 'webhooks/github' },
        targets: [{ key: 'pr', automationId: 'auto-1', automationName: 'PR Review' }],
        webhookUrl: 'https://relay.example.com/hooks/tok_1',
      },
    }),
    onOpenWebhook: () => {},
  },
}

export const ApplyDenied: Story = {
  args: {
    toolName: 'webhook_apply',
    params: { action: 'create', name: 'GitHub Router' },
    result: JSON.stringify({ status: 'cancelled', message: 'User did not approve.' }),
  },
}

export const ApplyError: Story = {
  args: {
    toolName: 'webhook_apply',
    params: { action: 'create', name: 'Broken Hook' },
    isError: true,
    result: JSON.stringify({ status: 'error', message: 'Handler file missing' }),
  },
}

export const DeleteDone: Story = {
  args: {
    toolName: 'webhook_delete',
    params: { ids: ['wh-1'] },
    result: JSON.stringify({
      status: 'ok',
      deleted: [{ id: 'wh-1', name: 'GitHub Router' }],
    }),
  },
}

export const NestedCompact: Story = {
  args: {
    toolName: 'webhook_list',
    params: { id: 'wh-1' },
    allowExpand: false,
    result: JSON.stringify({
      status: 'ok',
      webhook: { id: 'wh-1', name: 'GitHub Router', enabled: true, methods: ['POST'] },
    }),
  },
}

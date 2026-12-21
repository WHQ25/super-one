import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, within } from 'storybook/test'
import type { ChatMessage } from '@superone/shared/agent-types'
import { PortableMessage } from './PortableMessage'
import { withCodexContent } from '@superone/shared/codex-content'

function FailedTurn({ provider = 'codex', width = 390, withUsage = true, scheme = 'light' }: {
  provider?: 'codex' | 'claude'
  width?: number
  withUsage?: boolean
  scheme?: 'light' | 'dark'
}) {
  const text = 'I checked the implementation before the request failed.'
  const raw = 'The request failed before the response finished. Please try again.\n'
    + 'Additional diagnostic details from the provider. '.repeat(4)
  const message: ChatMessage = {
    id: 'failed-turn', role: 'assistant', status: 'error', providerId: provider,
    createdAt: '2026-09-14T00:00:00.000Z',
    content: [
      { type: 'text', text },
      { type: 'notice', id: 'error-notice', level: 'error', text: raw },
    ],
    metadata: {
      ...(withUsage ? { durationMs: 45_000, consumedTokens: { input: 18_400, output: 2_600 } } : {}),
      errorInfo: {
        code: provider === 'codex' ? 'cyberPolicy' : 'overloaded',
        terminalReason: 'api_error',
        subtype: 'error_during_execution',
        model: 'claude-opus-5',
        requestId: 'request_' + 'a'.repeat(100),
        raw,
      },
      ...(provider === 'codex' ? {
        codex: { threadId: 'thread', usage: null, items: [] },
      } : {}),
    },
  }
  return (
    <div className="max-w-full p-3" style={{ width }}>
      <PortableMessage message={withCodexContent(message)} scheme={scheme} pendingPermission={null}
        isLastAssistant sessionStreaming={false} />
    </div>
  )
}

const meta = {
  title: 'Chat/Portable/PortableTurnFooter',
  component: FailedTurn,
  parameters: { layout: 'padded' },
  render: (args, context) => <FailedTurn {...args} scheme={context.globals.theme ?? 'light'} />,
} satisfies Meta<typeof FailedTurn>
export default meta
type Story = StoryObj<typeof meta>

export const Collapsed: Story = {}

export const CodexExpanded: Story = {
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { expanded: false }))
    const dialog = await within(canvasElement.ownerDocument.body).findByRole('dialog')
    const details = within(dialog).queryByRole('button', { expanded: false })
    if (details) await userEvent.click(details)
  },
}

export const ClaudeExpanded: Story = {
  args: { provider: 'claude' },
  play: CodexExpanded.play,
}

export const Narrow: Story = {
  args: { width: 320 },
  play: CodexExpanded.play,
}

export const NarrowClaude: Story = {
  args: { provider: 'claude', width: 320 },
  play: CodexExpanded.play,
}

export const WithoutUsage: Story = {
  args: { withUsage: false },
  play: CodexExpanded.play,
}

export const CapacityAfterRetry: Story = {
  render: (_args, context) => {
    const scheme = context.globals.theme ?? 'light'
    const raw = 'resource-exhausted: The model is currently at capacity due to high demand. '
      + 'Please try again in a few minutes, or use a higher service tier for priority processing: '
      + 'https://docs.x.ai/developers/advanced-api-usage/priority-processing'
    const message: ChatMessage = {
      id: 'capacity-turn',
      role: 'assistant',
      status: 'error',
      providerId: 'acp-grok',
      createdAt: '2026-09-14T00:00:00.000Z',
      content: [{ type: 'text', text: 'The turn stopped before a reply.' }],
      metadata: { errorInfo: { code: 'overloaded', httpStatus: 429, raw } },
    }
    return (
      <div className="max-w-full p-3" style={{ width: 420 }}>
        <PortableMessage message={message} scheme={scheme} pendingPermission={null}
          isLastAssistant sessionStreaming={false}
          apiRetry={{ attempt: 1, maxRetries: 2, delayMs: 0, phase: 'retrying', message: raw }} />
      </div>
    )
  },
  play: async ({ canvas }) => {
    await canvas.findByRole('button', { name: 'Service Busy' })
    expect(canvas.queryByText(/Retrying API request/)).toBeNull()
  },
}

export const WithUnifiedNotices: Story = {
  render: (_args, context) => {
    const scheme = context.globals.theme ?? 'light'
    const message: ChatMessage = {
      id: 'unified-turn',
      role: 'assistant',
      status: 'complete',
      providerId: 'codex',
      createdAt: '2026-09-14T00:00:00.000Z',
      content: [
        { type: 'text', text: 'I finished applying the patch, though several runtime notices were emitted.' },
        { type: 'notice', id: 'inline-1', level: 'error', text: 'Codex requires strict safety review for this turn.' },
      ],
      metadata: {
        durationMs: 24_000,
        consumedTokens: { input: 540, output: 738 },
        codex: {
          threadId: 'thread',
          usage: null,
          items: [],
          mcpStartup: [{ name: 'linear', status: 'failed', failureReason: 'reauthenticationRequired' }],
        },
      },
    }
    const attached: ChatMessage[] = [
      {
        id: 'sn-storage',
        role: 'assistant',
        status: 'complete',
        providerId: 'system',
        createdAt: '2026-09-14T00:00:01.000Z',
        content: [{ type: 'text', text: 'disk full' }],
        metadata: {
          systemNotice: {
            source: 'Claude Code',
            kind: 'storage',
            level: 'warning',
            code: 'ENOSPC',
            details: { lost: ['transcript'], transcriptSessionIds: ['current-session'] },
          },
        },
      },
    ]
    return (
      <div className="max-w-full p-3" style={{ width: 390 }}>
        <PortableMessage
          message={message}
          attachedNotices={attached}
          compactError="context too small"
          scheme={scheme}
          pendingPermission={null}
          isLastAssistant
          sessionStreaming={false}
        />
      </div>
    )
  },
}

import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeAll, describe, expect, it } from 'vitest'
import type { ChatMessage } from '@superone/shared/agent-types'
import { initializeChatViewI18n } from './i18n'
import { PortableMessage } from './PortableMessage'

beforeAll(async () => {
  await initializeChatViewI18n('en')
})

function turn(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: 'live',
    role: 'assistant',
    status: 'streaming',
    content: [{ type: 'text', text: 'typing' }],
    createdAt: new Date(Date.now() - 5000).toISOString(),
    providerId: 'claude',
    ...overrides,
  }
}

function render(message: ChatMessage, props: Partial<Parameters<typeof PortableMessage>[0]> = {}): string {
  return renderToStaticMarkup(createElement(PortableMessage, {
    message,
    scheme: 'dark',
    pendingPermission: null,
    ...props,
  }))
}

describe('the live-turn indicator', () => {
  it('spins for the last turn while the session is producing it', () => {
    const html = render(turn(), { isLastAssistant: true, sessionStreaming: true })
    expect(html).toContain('animate-spin')
    expect(html).not.toContain('Sending…')
  })

  it('keeps the spinner without the sending label once a reply starts', () => {
    // Under a second there is no duration yet, and the footer is the only place
    // the phone shows that a turn is running.
    const html = render(turn({ createdAt: new Date().toISOString() }), {
      isLastAssistant: true,
      sessionStreaming: true,
    })
    expect(html).toContain('animate-spin')
    expect(html).not.toContain('Sending…')
  })

  // The bug: an interrupt or a dropped connection can leave a turn marked
  // `streaming` for the rest of the session. Reading only the message's own
  // status made the phone spin on it forever.
  it('does not spin on a stale streaming turn once the session is idle', () => {
    const html = render(turn(), { isLastAssistant: true, sessionStreaming: false })
    expect(html).not.toContain('animate-spin')
  })

  it('does not spin on an older turn while a newer one streams', () => {
    const html = render(turn(), { isLastAssistant: false, sessionStreaming: true })
    expect(html).not.toContain('animate-spin')
  })
})

describe('Grok live reasoning then text', () => {
  it('paints the text that follows reasoning while the turn is still streaming', () => {
    const html = render(turn({
      content: [
        { type: 'thinking', thinking: 'Check the mapper before answering.' },
        { type: 'text', text: 'The token block is visible.' },
      ],
    }), { isLastAssistant: true, sessionStreaming: true })
    expect(html).toContain('thinking-node')
    expect(html).toContain('The token block is visible.')
    expect(html).toContain('after-thinking')
  })

  it('keeps reasoning live when it is still the last segment', () => {
    const html = render(turn({
      content: [{ type: 'thinking', thinking: 'Still reasoning.' }],
    }), { isLastAssistant: true, sessionStreaming: true })
    expect(html).not.toContain('Still reasoning.')
    expect(html).toContain('thinking-node')
    expect(html).toContain('animate-pulse')
    expect(html).not.toContain('after-thinking')
  })
})

describe('Grok turn summary chrome', () => {
  it('prefixes the summary the same way the desktop footer does', () => {
    const html = render(turn({
      status: 'complete',
      metadata: { durationMs: 12_000, turnSummary: 'Fixed the footer inset' },
    }))
    expect(html).toContain('Summary:')
    expect(html).toContain('Fixed the footer inset')
    expect(html).toContain('data-turn-meta="summary"')
  })
})

describe('the settled turn footer', () => {
  it('shows the recorded spend and duration a turn actually cost', () => {
    const html = render(turn({
      status: 'complete',
      metadata: { durationMs: 42_000, consumedTokens: { input: 1200, output: 340 } },
    }))
    expect(html).toContain('42s')
    expect(html).toContain('1.2k')
    expect(html).toContain('340')
  })

  it('names a failure in the same words the desktop badge uses', () => {
    const html = render(turn({
      status: 'error',
      metadata: { errorInfo: { raw: 'Overloaded', httpStatus: 529 } },
    }))
    expect(html).toContain('Service Busy')
  })
})

describe('collaboration bubbles', () => {
  it('labels a user-authored host wake such as a scheduled prompt', () => {
    const html = render(turn({
      role: 'user',
      status: 'complete',
      content: [{ type: 'text', text: '/pr-babysit check' }],
      metadata: { source: 'task-notification', userAuthored: true },
    }))
    expect(html).toContain('System wake')
  })

  it.each([
    'A collaboration mailbox message is ready. It is from SuperOne session p.',
    '<task_notification source="browser_download" task_id="bdl_1" status="completed">\npath: /tmp/a.usdz\n</task_notification>',
    'Your collaboration child SuperOne session c ("C") stopped (idle) without sending you a message.',
    '/pr-babysit check',
  ])('renders nothing for a model-only wake left in history: %s', (text) => {
    const wake = turn({ role: 'user', status: 'complete', content: [{ type: 'text', text }] })
    expect(render({ ...wake, metadata: { source: 'task-notification' } })).toBe('')
    // The same words typed by the user stay visible.
    expect(render(wake)).not.toBe('')
  })
})

describe('portable session runtime footer', () => {
  it.each(['claude', 'codex', 'acp', 'opencode', 'cursor', 'dsh'] as const)('puts %s retries in the message footer with neutral styling', providerId => {
    const html = render(turn({ providerId }), {
      isLastAssistant: true, sessionStreaming: true,
      apiRetry: { attempt: 2, delayMs: 4000, maxRetries: 5 },
    })
    expect(html).toContain('data-turn-retry')
    expect(html).toContain('Retrying API request (2/5)')
    expect(html).not.toMatch(/bg-warning|text-warning|bg-error|text-error/)
    expect(html.match(/animate-spin/g)).toHaveLength(1)
  })

  it('shows MCP startup in the same footer until the turn produces output', () => {
    const message = turn({ content: [], metadata: { codex: { threadId: 't', usage: null, items: [], mcpStartup: [
      { name: 'one', status: 'ready' }, { name: 'two', status: 'starting' },
    ] } } })
    const props = { isLastAssistant: true, sessionStreaming: true }
    expect(render(message, props)).toContain('Starting MCP servers 1/2')
    expect(render({ ...message, content: [{ type: 'text', text: 'Reply started' }] }, props)).not.toContain('Starting MCP servers')
  })

  it('shows the error badge instead of a leftover in-progress retry once the turn has failed', () => {
    const html = render(turn({
      status: 'error',
      metadata: {
        errorInfo: {
          code: 'overloaded',
          httpStatus: 429,
          raw: 'resource-exhausted: The model is currently at capacity due to high demand.',
        },
      },
    }), {
      isLastAssistant: true,
      sessionStreaming: false,
      apiRetry: { attempt: 1, maxRetries: 2, delayMs: 0, phase: 'retrying' },
    })
    expect(html).toContain('Service Busy')
    expect(html).not.toContain('data-turn-retry')
  })

  it('replaces the entire portable footer with the retry indicator without token spend', () => {
    const html = render(turn({ metadata: { consumedTokens: { input: 271300, output: 17200 } } }), {
      isLastAssistant: true, sessionStreaming: true,
      apiRetry: { attempt: 3, delayMs: 4000, maxRetries: 15 },
    })
    expect(html).toContain('Retrying API request (3/15)')
    expect(html).not.toContain('271.3k')
    expect(html).not.toContain('17.2k')
  })

  it('renders Codex failed MCP server, inline error notice, attached systemNotice, and compactError in the portable footer', () => {
    const message = turn({
      status: 'complete',
      content: [
        { type: 'text', text: 'Answer text' },
        { type: 'notice', id: 'inline-1', level: 'error', text: 'strict review required' },
      ],
      metadata: {
        codex: {
          threadId: 't',
          usage: null,
          items: [],
          mcpStartup: [{ name: 'linear', status: 'failed', failureReason: 'reauthenticationRequired' }],
        },
      },
    })
    const attachedNotice: ChatMessage = {
      id: 'sn-1',
      role: 'assistant',
      status: 'complete',
      providerId: 'system',
      createdAt: '2026-09-14T00:00:00.000Z',
      content: [{ type: 'text', text: 'disk full' }],
      metadata: { systemNotice: { source: 'Claude Code', kind: 'storage', level: 'warning', code: 'ENOSPC', details: { lost: ['transcript'] } } },
    }
    const html = render(message, {
      attachedNotices: [attachedNotice],
      compactError: 'context too small',
    })
    expect(html).not.toContain('strict review required')
    expect(html).toContain('Error')
    expect(html).toContain('MCP Sign-in Required')
    expect(html).toContain('Storage Warning')
    expect(html).toContain('Compaction failed')
  })
})

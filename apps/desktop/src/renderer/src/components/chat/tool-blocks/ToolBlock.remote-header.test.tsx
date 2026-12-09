/** @vitest-environment jsdom */

import { act, fireEvent, render, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { ChatMessage, ContentBlock } from '@superone/shared/agent-types'
import { projectWindowMessage } from '@superone/runtime/stream/delivery/window-projection'
import { DetailViews } from '@superone/runtime/stream/delivery/projection'
import { DEDICATED_HEADER_FIXTURES, type DedicatedHeaderFixture } from '@superone/runtime/stream/delivery/dedicated-tool-headers.test-fixtures'
import { createDetailClient, type DetailTransport } from '@superone/chat-core'
import { DetailScopeProvider } from '@superone/chat-view/detail-scope'
import { ToolBlock } from './ToolBlock'

// The screenshot fixture paints its thumbnail through the preload bridge.
Object.defineProperty(window, 'app', {
  value: { ...window.app, readFileAsDataUri: vi.fn().mockResolvedValue({ ok: true, dataUri: 'data:image/png;base64,iVBORw0KGgo=' }) },
  configurable: true,
})

function source(fixture: DedicatedHeaderFixture): ChatMessage {
  return { id: 'turn', role: 'assistant', status: 'complete', createdAt: '', providerId: 'claude', content: [
    { type: 'tool_use', toolName: fixture.toolName, toolUseId: 'call', input: JSON.stringify(fixture.input), status: 'complete' },
    { type: 'tool_result', toolUseId: 'call', summary: fixture.summary, isError: fixture.isError },
  ] }
}

type ToolUse = Extract<ContentBlock, { toolUseId: string; toolName: string }>
type ToolResult = Extract<ContentBlock, { type: 'tool_result' }>

function blocks(message: ChatMessage): { call: ToolUse; result: ToolResult } {
  const call = message.content.find((block): block is ToolUse => 'toolName' in block)!
  const result = message.content.find((block): block is ToolResult => block.type === 'tool_result')!
  return { call, result }
}

/** The row's surface, its header line, and what a reader sees of it. */
function row(container: HTMLElement) {
  const surface = container.firstElementChild as HTMLElement
  const header = surface.firstElementChild as HTMLElement
  return {
    surface,
    header,
    view: {
      text: header.textContent,
      tone: surface.className,
      chevron: header.querySelector('.lucide-chevron-right') !== null,
      running: container.querySelector('.animate-shimmer') !== null,
    },
  }
}

function renderFull(fixture: DedicatedHeaderFixture) {
  const { call, result } = blocks(source(fixture))
  return render(<ToolBlock {...call} result={result.summary} isError={result.isError} />)
}

function renderShell(fixture: DedicatedHeaderFixture) {
  const full = source(fixture)
  const { call, result } = blocks(projectWindowMessage(full))
  const views = new DetailViews()
  views.open('session')
  const subscribe = vi.fn<DetailTransport['subscribe']>(async (target, subscriptionId) => views.subscribe('session', subscriptionId, target.detailRef, full))
  const client = createDetailClient({ subscribe, unsubscribe: () => {} }, { newId: () => crypto.randomUUID() })
  const view = render(
    <DetailScopeProvider scope={{ client, environmentId: 'node', sessionId: 'session' }}>
      <ToolBlock {...call} result={result.summary} isError={result.isError} isTimedOut={result.isTimedOut} />
    </DetailScopeProvider>,
  )
  return { ...view, subscribe }
}

describe('a remote row painted from its collapsed header', () => {
  it.each(DEDICATED_HEADER_FIXTURES.map((fixture) => [fixture.name, fixture] as const))('%s', async (_name, fixture) => {
    const full = renderFull(fixture)
    const expected = row(full.container)
    const shell = renderShell(fixture)
    const painted = row(shell.container)

    // First paint: the settled status and summary, before any detail arrives.
    expect(painted.view).toEqual(expected.view)
    expect(painted.view.running).toBe(false)
    await act(async () => {})
    expect(shell.subscribe).not.toHaveBeenCalled()
    if (!expected.view.chevron) return

    // Opening the row loads the detail and shows what the full row shows.
    fireEvent.click(expected.header)
    await act(async () => { fireEvent.click(painted.header) })
    expect(shell.subscribe).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(row(shell.container).surface.textContent).toBe(expected.surface.textContent))
  })
})

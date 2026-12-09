/** @vitest-environment jsdom */

import { act, fireEvent, render as renderPlain, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { PortableMessage } from '@superone/chat-view/PortableMessage'
import { installFakeNativeHost } from '@superone/chat-view/fixtures/native-host'
import { projectWindowMessage } from '@superone/runtime/stream/delivery/window-projection'
import { toolDetail } from '@superone/runtime/stream/delivery/progressive-tools'
import { DEDICATED_HEADER_FIXTURES, type DedicatedHeaderFixture } from '@superone/runtime/stream/delivery/dedicated-tool-headers.test-fixtures'
import { sanitizeRemoteToolInput } from '@superone/shared/remote-tool-input'
import type { ChatMessage } from '@superone/shared/agent-types'
import { renderWithNativeDetails } from './portable-detail.test-fixtures'

function source(fixture: DedicatedHeaderFixture, remote = false): ChatMessage {
  const input = JSON.stringify(fixture.input)
  return { id: 'turn', role: 'assistant', status: 'complete', createdAt: '2026-01-01T00:00:00.000Z', providerId: 'claude', content: [
    { type: 'tool_use', toolName: fixture.toolName, toolUseId: 'call', input: remote ? sanitizeRemoteToolInput(fixture.toolName, input) : input, status: 'complete' },
    { type: 'tool_result', toolUseId: 'call', summary: fixture.summary, isError: fixture.isError },
  ] }
}

/** The row's surface and header line, as the phone draws them. */
function row(container: HTMLElement) {
  const surface = container.querySelector<HTMLElement>('.tool-node')!
  const header = surface.firstElementChild as HTMLElement
  return {
    surface,
    header,
    view: {
      text: header.textContent,
      tone: surface.className,
      chevron: header.querySelector('.lucide-chevron-right') !== null,
      running: container.querySelector('.animate-shimmer') !== null,
      images: surface.querySelectorAll('img').length,
    },
  }
}

let restore: () => void = () => undefined
afterEach(() => restore())

describe('a remote row on the phone painted from its collapsed header', () => {
  it.each(DEDICATED_HEADER_FIXTURES.map((fixture) => [fixture.name, fixture] as const))('%s', async (_name, fixture) => {
    const full = source(fixture)
    const requested: string[] = []
    restore = installFakeNativeHost((message, reply) => {
      if (message.action !== 'subscribeDetail') return
      requested.push(String(message.payload?.detailRef))
      queueMicrotask(() => reply({ result: { subscriptionId: message.payload?.subscriptionId, revision: 0, offset: 0, text: toolDetail(full, 'call') } }))
    })
    // What the remote row shows once loaded: the full result, the input as sanitized for remote copies.
    const plain = renderPlain(<PortableMessage message={source(fixture, true)} scheme="dark" pendingPermission={null} />)
    const expected = row(plain.container)
    const shell = renderWithNativeDetails(<PortableMessage message={projectWindowMessage(full)} scheme="dark" pendingPermission={null} />)
    const painted = row(shell.container)

    expect(painted.view).toEqual(expected.view)
    expect(painted.view.running).toBe(false)
    await act(async () => {})
    // A thumbnail the collapsed row draws from the result's media path.
    expect(row(shell.container).view).toEqual(row(plain.container).view)
    expect(requested).toEqual([])
    if (!expected.view.chevron) return

    fireEvent.click(expected.header)
    await act(async () => { fireEvent.click(painted.header) })
    expect(requested).toHaveLength(1)
    await waitFor(() => expect(row(shell.container).surface.textContent).toBe(expected.surface.textContent))
  })
})

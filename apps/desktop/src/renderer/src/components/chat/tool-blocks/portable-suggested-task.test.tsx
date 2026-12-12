/** @vitest-environment jsdom */

import { act, render as renderPlain } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { PortableMessage } from '@superone/chat-view/PortableMessage'
import { installFakeNativeHost } from '@superone/chat-view/fixtures/native-host'
import { projectWindowMessage } from '@superone/runtime/stream/delivery/window-projection'
import { toolDetail } from '@superone/runtime/stream/delivery/progressive-tools'
import type { ChatMessage } from '@superone/shared/agent-types'
import { renderWithNativeDetails } from './portable-detail.test-fixtures'

const call = { type: 'tool_use' as const, toolName: 'mcp__superone__session_suggest_task', toolUseId: 'call', status: 'complete' as const,
  input: JSON.stringify({ title: 'Fix login', tldr: 'The clock leaks.', prompt: 'Restore the mock clock.' }) }
const result = { type: 'tool_result' as const, toolUseId: 'call', summary: '{"taskId":"0b9f3c1e-2a4d-4e5f-8a6b-7c8d9e0f1a2b","status":"pending"}' }
const turn = (content: ChatMessage['content']): ChatMessage =>
  ({ id: 'turn', role: 'assistant', status: 'streaming', createdAt: '2026-01-01T00:00:00.000Z', providerId: 'claude', content })

const launch = (container: HTMLElement) => [...container.querySelectorAll('button')].some(button => button.textContent === 'Launch')

let restore: () => void = () => undefined
afterEach(() => restore())

describe('a suggested-task card on the phone', () => {
  it('offers Launch when its detail never arrives', async () => {
    restore = installFakeNativeHost(() => undefined)
    const view = renderWithNativeDetails(<PortableMessage message={projectWindowMessage(turn([call, result]))} scheme="dark" pendingPermission={null} />)
    await act(async () => {})
    expect(launch(view.container)).toBe(true)
  })

  // A Claude call is complete once its input has streamed; the result lands
  // after the tool runs. A card mounted in that gap caches a result-less detail.
  it('offers Launch when its result lands after the detail was read', async () => {
    const running = turn([call])
    restore = installFakeNativeHost((message, reply) => {
      if (message.action !== 'subscribeDetail') return
      queueMicrotask(() => reply({ result: { subscriptionId: message.payload?.subscriptionId, revision: 0, offset: 0, text: toolDetail(running, 'call') } }))
    })
    const view = renderWithNativeDetails(<PortableMessage message={projectWindowMessage(running)} scheme="dark" pendingPermission={null} />)
    await act(async () => {})
    view.rerender(<PortableMessage message={projectWindowMessage(turn([call, result]))} scheme="dark" pendingPermission={null} />)
    await act(async () => {})
    expect(launch(view.container)).toBe(true)
  })

  it('draws the same card as the full transcript once its detail loads', async () => {
    const full = turn([call, result])
    restore = installFakeNativeHost((message, reply) => {
      if (message.action !== 'subscribeDetail') return
      queueMicrotask(() => reply({ result: { subscriptionId: message.payload?.subscriptionId, revision: 0, offset: 0, text: toolDetail(full, 'call') } }))
    })
    const plain = renderPlain(<PortableMessage message={full} scheme="dark" pendingPermission={null} />)
    const view = renderWithNativeDetails(<PortableMessage message={projectWindowMessage(full)} scheme="dark" pendingPermission={null} />)
    await act(async () => {})
    expect(launch(view.container)).toBe(true)
    expect(view.container.textContent).toBe(plain.container.textContent)
  })
})

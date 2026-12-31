// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ChatMessage } from '@superone/shared/agent-types'
import { revealBoundaries, useLiveHomeMessage } from './use-live-reveal'

afterEach(() => vi.unstubAllGlobals())

it('keeps embeds, links, code and UTF-16 pairs whole', () => {
  for (const rich of ['![diagram](/file.png)', '[open](https://example.com)', '```ts\nconst x = 2\n```']) {
    const text = 'abc🚀 follow up\n\n' + rich
    const steps = revealBoundaries(text)
    expect(steps).not.toContain(4)
    expect(steps.filter((n) => n > text.indexOf(rich))).toEqual([text.length])
  }
})

it('reveals prose before the card, without replaying on remount or reduced motion', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  let tick!: FrameRequestCallback
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { tick = fn; return 1 })
  vi.stubGlobal('cancelAnimationFrame', () => {})
  const message = {
    id: 'entry', role: 'assistant', metadata: { botHome: { entryId: 'entry', liveReveal: true } },
    content: [{ type: 'text', text: 'Results are ready.' }, { type: 'tool_use', toolUseId: 'card' }],
  } as ChatMessage
  const hook = renderHook(() => useLiveHomeMessage(message))
  expect(hook.result.current.content).toEqual([{ type: 'text', text: 'Resu' }])
  act(() => tick(performance.now() + 1000))
  expect(hook.result.current).toBe(message)
  hook.unmount()
  const remounted = renderHook(() => useLiveHomeMessage(message))
  expect(remounted.result.current).toBe(message)
  remounted.unmount()
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  const immediate = renderHook(() => useLiveHomeMessage({ ...message }))
  expect(immediate.result.current.content).toHaveLength(2)
  immediate.unmount()
})

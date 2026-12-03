/** @vitest-environment jsdom */
import { describe, expect, it } from 'vitest'
import { forwardUiStallTrace, UI_STALL_TRACE_SOURCE } from '@superone/shared/ui-stall-trace'
import { formatEventStall, formatFrameStall } from './stall-monitor'

describe('formatFrameStall', () => {
  it('names the longest scripts first with file, position and invoker', () => {
    const line = formatFrameStall({
      duration: 2412.4,
      blockingDuration: 2360,
      scripts: [
        { invoker: 'Response.json.then', sourceURL: 'file:///app/out/renderer/assets/index-abc.js?v=1', sourceFunctionName: 'hydrate', sourceCharPosition: 120, duration: 300 },
        { invoker: 'BUTTON.onpointerdown', sourceURL: 'file:///app/out/renderer/assets/chat-def.js', sourceFunctionName: '', sourceCharPosition: 9, duration: 1900 },
      ],
    })
    expect(line).toBe('[stall] renderer frame 2412ms blocking=2360ms scripts=[anonymous@chat-def.js:9 1900ms (BUTTON.onpointerdown); hydrate@index-abc.js:120 300ms (Response.json.then)]')
  })
})

describe('formatEventStall', () => {
  it('splits a slow click into input wait, handler and paint', () => {
    const target = document.createElement('button')
    target.setAttribute('title', 'Default permissions')
    const line = formatEventStall({ name: 'pointerdown', startTime: 1000, duration: 2600, processingStart: 3400, processingEnd: 3450, target })
    expect(line).toBe('[stall] renderer pointerdown on button[Default permissions] 2600ms input=2400ms handler=50ms paint=150ms')
  })
})

describe('forwardUiStallTrace', () => {
  it('forwards only stall lines on the stall source', () => {
    expect(forwardUiStallTrace(UI_STALL_TRACE_SOURCE, '[stall] renderer frame 600ms')).toBe('[stall] renderer frame 600ms')
    expect(forwardUiStallTrace('session.worktree', '[stall] x')).toBeNull()
    expect(forwardUiStallTrace(UI_STALL_TRACE_SOURCE, 'anything else')).toBeNull()
    expect(forwardUiStallTrace(UI_STALL_TRACE_SOURCE, { line: '[stall] x' })).toBeNull()
  })
})

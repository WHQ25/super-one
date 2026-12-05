/** @vitest-environment jsdom */
import { describe, expect, it, vi } from 'vitest'
import { forwardUiStallTrace, UI_STALL_TRACE_SOURCE } from '@superone/shared/ui-stall-trace'
import {
  createScrollJankTracker,
  formatEventStall,
  formatFrameStall,
  formatScrollStall,
} from './stall-monitor'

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

describe('formatScrollStall', () => {
  it('summarizes slow scroll frames and top scripts', () => {
    const target = document.createElement('div')
    target.setAttribute('data-room-viewport', '')
    const line = formatScrollStall({
      target,
      frames: 12,
      slowFrames: 4,
      maxFrameMs: 142.3,
      totalSlowMs: 360.8,
      scripts: [
        { invoker: 'DIV.onscroll', sourceURL: 'file:///app/out/renderer/assets/chat.js', sourceFunctionName: 'measure', sourceCharPosition: 44, duration: 95 },
      ],
    })
    expect(line).toBe('[stall] renderer scroll on div[room-viewport] frames=12 slow=4 max=142ms total=361ms scripts=[measure@chat.js:44 95ms (DIV.onscroll)]')
  })
})

describe('createScrollJankTracker', () => {
  it('reports a janky scroll burst once idle and enforces cooldown', () => {
    const onReport = vi.fn()
    const tracker = createScrollJankTracker(onReport)
    const target = document.createElement('div')
    target.setAttribute('data-slot', 'scroll-area-viewport')

    expect(tracker.onScroll(target, 1000)).toBe(true)
    expect(tracker.onFrame(1016)).toBe(true)
    tracker.onScroll(target, 1020)
    tracker.onLoaf({
      duration: 140,
      blockingDuration: 90,
      scripts: [{ invoker: 'RAF', sourceURL: 'file:///chat.js', sourceFunctionName: 'render', sourceCharPosition: 10, duration: 110 }],
    }, 1156)
    expect(tracker.onFrame(1156)).toBe(true)
    expect(tracker.onFrame(1420)).toBe(false)

    expect(onReport).toHaveBeenCalledTimes(1)
    expect(onReport).toHaveBeenCalledWith(expect.objectContaining({
      target,
      frames: 3,
      slowFrames: 2,
      maxFrameMs: 264,
    }))

    expect(tracker.onScroll(target, 2000)).toBe(true)
    expect(tracker.onFrame(2180)).toBe(true)
    expect(tracker.onFrame(2460)).toBe(false)
    expect(onReport).toHaveBeenCalledTimes(1)
  })

  it('ignores smooth scroll bursts', () => {
    const onReport = vi.fn()
    const tracker = createScrollJankTracker(onReport)
    const target = document.createElement('div')

    tracker.onScroll(target, 1000)
    for (let t = 1016; t <= 1280; t += 16) {
      const keepGoing = tracker.onFrame(t)
      if (!keepGoing) break
    }
    expect(onReport).not.toHaveBeenCalled()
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

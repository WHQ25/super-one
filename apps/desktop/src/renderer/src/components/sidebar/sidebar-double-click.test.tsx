/** @vitest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  recordSidebarFocusClick,
  resetSidebarDoubleClick,
  shouldAllowSidebarFocusDoubleClick,
} from './sidebar-double-click'

describe('sidebar double-click guard', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    resetSidebarDoubleClick()
  })

  afterEach(() => {
    resetSidebarDoubleClick()
    vi.useRealTimers()
  })

  it('allows double-clicking the same target', () => {
    const focusA = vi.fn()
    render(
      <button
        type="button"
        onClick={(e) => recordSidebarFocusClick(e, 'env:a')}
        onDoubleClick={(e) => {
          if (shouldAllowSidebarFocusDoubleClick(e, 'env:a')) focusA()
        }}
      >
        Env A
      </button>,
    )

    const button = screen.getByRole('button', { name: 'Env A' })
    fireEvent.click(button, { detail: 1 })
    fireEvent.click(button, { detail: 2 })
    fireEvent.doubleClick(button, { detail: 2 })

    expect(focusA).toHaveBeenCalledTimes(1)
  })

  it('blocks a native dblclick when click 1 landed on a different focusable target', () => {
    const focusA = vi.fn()
    const focusB = vi.fn()
    render(
      <div>
        <button
          type="button"
          onClick={(e) => recordSidebarFocusClick(e, 'env:a')}
          onDoubleClick={(e) => {
            if (shouldAllowSidebarFocusDoubleClick(e, 'env:a')) focusA()
          }}
        >
          Env A
        </button>
        <button
          type="button"
          onClick={(e) => recordSidebarFocusClick(e, 'project:b')}
          onDoubleClick={(e) => {
            if (shouldAllowSidebarFocusDoubleClick(e, 'project:b')) focusB()
          }}
        >
          Project B
        </button>
      </div>,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Env A' }), { detail: 1 })
    vi.advanceTimersByTime(180)
    const projectB = screen.getByRole('button', { name: 'Project B' })
    fireEvent.click(projectB, { detail: 2 })
    fireEvent.doubleClick(projectB, { detail: 2 })

    expect(focusA).not.toHaveBeenCalled()
    expect(focusB).not.toHaveBeenCalled()
  })

  it('allows a standalone dblclick after the guard window expires', () => {
    const focusB = vi.fn()
    render(
      <div>
        <button type="button" onClick={(e) => recordSidebarFocusClick(e, 'env:a')}>
          Env A
        </button>
        <button
          type="button"
          onDoubleClick={(e) => {
            if (shouldAllowSidebarFocusDoubleClick(e, 'env:b')) focusB()
          }}
        >
          Env B
        </button>
      </div>,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Env A' }), { detail: 1 })
    vi.advanceTimersByTime(700)
    fireEvent.doubleClick(screen.getByRole('button', { name: 'Env B' }), { detail: 2 })

    expect(focusB).toHaveBeenCalledTimes(1)
  })
})

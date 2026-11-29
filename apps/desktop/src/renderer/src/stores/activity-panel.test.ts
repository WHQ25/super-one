/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it } from 'vitest'
import { useActivityPanelStore } from './activity-panel'

describe('useActivityPanelStore independent side per workspace mode', () => {
  beforeEach(() => {
    localStorage.clear()
    useActivityPanelStore.setState({
      side: 'left',
      sideMode: 'session',
      sessionSide: 'left',
      botSide: 'left',
    })
  })

  it('tracks sessionSide and botSide independently across mode switches', () => {
    const store = useActivityPanelStore
    store.getState().setSide('left')
    store.getState().setSideMode('bot')
    store.getState().toggleSide()

    expect(store.getState().side).toBe('right')
    expect(store.getState().botSide).toBe('right')
    expect(store.getState().sessionSide).toBe('left')

    store.getState().setSideMode('session')
    expect(store.getState().side).toBe('left')

    store.getState().toggleSide()
    expect(store.getState().sessionSide).toBe('right')
    expect(store.getState().botSide).toBe('right')

    store.getState().setSide('left')
    expect(store.getState().sessionSide).toBe('left')
    expect(store.getState().botSide).toBe('right')

    store.getState().setSideMode('bot')
    expect(store.getState().side).toBe('right')
  })

  it('migrates legacy shared side into both sessionSide and botSide', () => {
    const opts = useActivityPanelStore.persist.getOptions()
    const merged = opts.merge!(
      { side: 'right', panelWidth: 620 } as never,
      useActivityPanelStore.getState(),
    )
    expect(merged.sessionSide).toBe('right')
    expect(merged.botSide).toBe('right')
    expect(merged.side).toBe('right')
    expect(merged.panelWidth).toBe(620)
  })
})

// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/stores/app'
import { useChatStore } from '@/stores/chat'
import { useSettingsStore } from '@/stores/settings'
import { useProviderScopeSync } from './useProviderScopeSync'

afterEach(cleanup)

describe('useProviderScopeSync', () => {
  it('settles while the sidebar host has switched but the open project has not followed yet', () => {
    let writes = 0
    useSettingsStore.setState({
      providerScope: 'local',
      setProviderScope: (scope: string) => { writes += 1; useSettingsStore.setState({ providerScope: scope }) },
    } as never)
    useAppStore.setState({ selectedHostConnectionId: 'desktop-2' } as never)
    useChatStore.setState({ activeProject: '/Users/dev/app' } as never)

    // Model selector and chat suggestions mount together in the composer.
    renderHook(() => { useProviderScopeSync(); useProviderScopeSync() })
    expect(useSettingsStore.getState().providerScope).toBe('local')
    expect(writes).toBe(0)

    act(() => { useChatStore.setState({ activeProject: null } as never) })
    expect(useSettingsStore.getState().providerScope).toBe('desktop-2')
    const settledWrites = writes

    act(() => { useChatStore.setState({ activeProject: 'remote:desktop-2:/work/app' } as never) })
    expect(useSettingsStore.getState().providerScope).toBe('desktop-2')
    expect(writes).toBe(settledWrites)
  })

  it('follows the settings target while settings is open, then the chat again', () => {
    useSettingsStore.setState({
      providerScope: 'local',
      setProviderScope: (scope: string) => { useSettingsStore.setState({ providerScope: scope }) },
    } as never)
    useAppStore.setState({ view: 'main', selectedHostConnectionId: 'local', currentFolder: 'remote:node-1:/work/app' } as never)
    useChatStore.setState({ activeProject: 'remote:node-1:/work/app' } as never)
    renderHook(() => useProviderScopeSync())
    expect(useSettingsStore.getState().providerScope).toBe('node-1')

    // Settings opens on this machine even though the chat runs on node-1.
    act(() => { useAppStore.getState().navigateTo('settings') })
    expect(useAppStore.getState().settingsTarget).toEqual({ connectionId: 'local', projectPath: null })
    expect(useSettingsStore.getState().providerScope).toBe('local')

    act(() => { useAppStore.getState().setSettingsHost('node-1') })
    expect(useAppStore.getState().settingsTarget).toEqual({ connectionId: 'node-1', projectPath: 'remote:node-1:/work/app' })
    expect(useSettingsStore.getState().providerScope).toBe('node-1')

    act(() => { useAppStore.getState().setSettingsHost('local') })
    act(() => { useAppStore.getState().navigateTo('main') })
    expect(useSettingsStore.getState().providerScope).toBe('node-1')
  })
})

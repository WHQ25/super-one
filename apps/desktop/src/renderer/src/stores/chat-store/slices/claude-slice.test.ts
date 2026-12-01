/** @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ModelOption } from '@superone/shared/agent-types'

const fetchRemoteHarnessResources = vi.hoisted(() => vi.fn())
vi.mock('@/lib/remote-harness-resources', () => ({
  fetchRemoteHarnessResourcesForProject: fetchRemoteHarnessResources,
  extractClaudeModels: (bundle: { claude?: { models?: ModelOption[] } } | null) => bundle?.claude?.models ?? [],
}))

const listRemoteModels = vi.fn(async () => [] as ModelOption[])
vi.stubGlobal('window', {
  agent: new Proxy({}, { get: () => () => Promise.resolve(undefined) }),
  app: { trace: vi.fn(), getAppSettings: vi.fn().mockResolvedValue({}) },
  environment: { listRemoteModels },
  localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {} },
  dispatchEvent: () => true,
  addEventListener: () => {},
  removeEventListener: () => {},
})

// Evaluate the chat-store graph from its entry point first (see agent-defaults.test.ts).
const { useChatStore } = await import('../index')
const { createDefaultPerSessionState, createDefaultProjectState } = await import('../defaults')

const key = 'remote:conn-1:/repo'
const opus: ModelOption = { id: 'opus', name: 'Opus 5.5', description: '' }

function seedRemoteProject() {
  const session = createDefaultPerSessionState()
  session.sessionProvider = 'claude'
  const project = createDefaultProjectState()
  project._sessions = { s1: session }
  project._activeSessionId = 's1'
  useChatStore.setState({ activeProject: key, projectSessions: { [key]: project }, claudeResourcesLoading: false })
}
const project = () => useChatStore.getState().projectSessions[key]!

beforeEach(() => {
  vi.useFakeTimers()
  fetchRemoteHarnessResources.mockReset()
  seedRemoteProject()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('remote Claude catalog', () => {
  it('does not cache an empty catalog, and asks the node again', async () => {
    fetchRemoteHarnessResources.mockResolvedValueOnce({ claude: { models: [] } })
    await useChatStore.getState().refreshClaudeResources(false)
    expect(project().claudeModels).toEqual([])
    expect(project().claudeModelsByProvider).toEqual({})

    fetchRemoteHarnessResources.mockResolvedValueOnce({ claude: { models: [opus] } })
    await vi.advanceTimersByTimeAsync(30_000)
    expect(project().claudeModels).toEqual([opus])
    expect(project().claudeModelsByProvider).toEqual({ __default__: [opus] })
    expect(project()._sessions.s1!.selectedModel).toBe('opus')
  })

  it('reloads after an empty answer instead of serving it from cache', async () => {
    fetchRemoteHarnessResources.mockResolvedValueOnce({ claude: { models: [] } })
    await useChatStore.getState().refreshClaudeResources(false)
    fetchRemoteHarnessResources.mockResolvedValueOnce({ claude: { models: [opus] } })
    await useChatStore.getState().loadClaudeModels(key, null)
    expect(project().claudeModels).toEqual([opus])
  })
})

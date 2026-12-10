/** @vitest-environment jsdom */
import { createRef } from 'react'
import { act, render, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { agentMentionTargetsFromProfiles } from '@superone/shared/agent-mention-tags'
import { useChatStore } from '@/stores/chat'
import { SessionScopeProvider } from '@/stores/chat-store/session-scope'
import { clearMentionCatalogCache } from '@/lib/mention-catalog'
import { clearAgentMentionTargetsCache } from '@/lib/agent-mention-targets'
import { clearAgentMentionEnvironmentsCache } from '@/lib/agent-mention-environments'
import { MentionPopup, type MentionPopupHandle } from './MentionPopup'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

const PROJECT = 'remote:node-b:/srv/repo'
const agents = agentMentionTargetsFromProfiles([
  { id: 'claude-base', name: 'Claude (Base)', harnessId: 'claude' },
  { id: 'codex-base', name: 'Codex (Base)', harnessId: 'codex' },
])

function popup(query: string, onSelect = vi.fn(), ref = createRef<MentionPopupHandle>()) {
  return (
    <SessionScopeProvider value={{ projectPath: PROJECT, sessionId: 'remote-chat' }}>
      <MentionPopup ref={ref} query={query} selectedIndex={0} onSelect={onSelect} onSetSelectedIndex={() => {}} onClose={() => {}} />
    </SessionScopeProvider>
  )
}

describe('@agent <env> <name> in a node session pane', () => {
  beforeEach(() => {
    clearMentionCatalogCache()
    clearAgentMentionTargetsCache()
    clearAgentMentionEnvironmentsCache()
    useChatStore.getState().ensureSession(PROJECT)
    Object.assign(window.environment, {
      listDirectory: vi.fn(async () => []), searchMentions: vi.fn(async () => []),
      searchSessionsByTitle: vi.fn(async () => []), listRemoteCollabProfiles: vi.fn(async () => []),
      getMentionCatalog: vi.fn(async () => ({ capabilityIds: [], apps: [], environments: [] })),
      listAgentMentionEnvironments: vi.fn(async () => [
        { environmentId: 'env-mbp', label: "25's MBP 16", agents },
        { environmentId: 'env-lab', label: 'lab', agents: agents.slice(1) },
      ]),
    })
    Object.assign(window.app, {
      getGitMentionCapabilities: vi.fn(async () => ({ repo: 'ready', github: true })),
      listGitMentionRefs: vi.fn(async () => ({ ok: true, refs: [] })),
    })
  })

  it('asks for other machines only once the portal opens, for the pane host', async () => {
    const view = render(popup(''))
    await waitFor(() => expect(view.container.textContent).toContain('chat.mentionPopup.capabilityAgentEnvironment'))
    expect(window.environment.listAgentMentionEnvironments).not.toHaveBeenCalled()
    view.rerender(popup('agent '))
    await waitFor(() => expect(view.container.textContent).toContain("25's MBP 16"))
    expect(window.environment.listAgentMentionEnvironments).toHaveBeenCalledWith('node-b')
    expect(view.container.textContent).toContain('lab')
  })

  it('opens a spaced machine label on Enter, then inserts a chip carrying that machine', async () => {
    const onSelect = vi.fn()
    const ref = createRef<MentionPopupHandle>()
    const view = render(popup('agent ', onSelect, ref))
    await waitFor(() => expect(view.container.textContent).toContain("25's MBP 16"))
    act(() => ref.current!.confirmEnter())
    expect(onSelect).toHaveBeenLastCalledWith("agent 25's MBP 16 ", 'navigate')

    view.rerender(popup("agent 25's MBP 16 codex", onSelect, ref))
    await waitFor(() => expect(ref.current!.getItemCount()).toBe(1))
    act(() => ref.current!.confirmEnter())
    expect(onSelect).toHaveBeenLastCalledWith('codex-base@env-mbp', 'select', 'agent-profile', "Codex · 25's MBP 16")
  })

  it('says so when no other machine can run a collaborator, and when listing fails', async () => {
    vi.mocked(window.environment.listAgentMentionEnvironments).mockResolvedValueOnce([])
    const view = render(popup('agent '))
    await waitFor(() => expect(view.container.textContent).toContain('chat.mentionPopup.noAgentEnvironmentTargets'))
    clearAgentMentionEnvironmentsCache()
    vi.mocked(window.environment.listAgentMentionEnvironments).mockRejectedValueOnce(new Error('offline'))
    view.unmount()
    const failed = render(popup('agent '))
    await waitFor(() => expect(failed.container.textContent).toContain('chat.mentionPopup.agentEnvironmentsFailed'))
  })
})

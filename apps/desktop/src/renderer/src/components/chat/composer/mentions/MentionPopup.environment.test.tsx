/** @vitest-environment jsdom */
import { createRef } from 'react'
import { act, render, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/stores/app'
import { useChatStore } from '@/stores/chat'
import { SessionScopeProvider } from '@/stores/chat-store/session-scope'
import { clearMentionCatalogCache, loadMentionCatalog } from '@/lib/mention-catalog'
import { clearAgentMentionTargetsCache } from '@/lib/agent-mention-targets'
import { MentionPopup, type MentionPopupHandle } from './MentionPopup'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
const PROJECT = 'remote:node-b:/srv/repo'
const ROOT = 'remote:node-b:/srv/worktree'
const scope = { projectPath: PROJECT, sessionId: 'remote-chat' }
function popup(query: string) {
  return <SessionScopeProvider value={scope}><MentionPopup query={query} selectedIndex={0}
    onSelect={() => {}} onSetSelectedIndex={() => {}} onClose={() => {}} /></SessionScopeProvider>
}

describe('mention resources in a remote session pane', () => {
  beforeEach(() => {
    clearMentionCatalogCache()
    clearAgentMentionTargetsCache()
    useAppStore.setState({ currentFolder: '/local/repo', _worktrees: {} })
    useChatStore.getState().ensureSession(PROJECT)
    const project = useChatStore.getState().projectSessions[PROJECT]!
    useChatStore.setState({ activeProject: '/local/repo', projectSessions: {
      ...useChatStore.getState().projectSessions,
      [PROJECT]: { ...project, _activeSessionId: scope.sessionId, _sessions: {
        ...project._sessions, [scope.sessionId]: { ...Object.values(project._sessions)[0]!, cwd: '/srv/worktree' },
      } },
    } })
    Object.assign(window.environment, {
      listDirectory: vi.fn(async () => []), searchMentions: vi.fn(async () => []),
      searchSessionsByTitle: vi.fn(async () => []), listRemoteCollabProfiles: vi.fn(async () => [
        { id: 'remote-reviewer', name: 'Remote reviewer', harnessId: 'codex' },
      ]),
      getMentionCatalog: vi.fn(async () => ({ capabilityIds: [], apps: [] })),
    })
    Object.assign(window.app, {
      getGitMentionCapabilities: vi.fn(async () => ({ repo: 'ready', github: true })),
      listGitMentionRefs: vi.fn(async () => ({ ok: true, refs: [] })),
      getAppSettings: vi.fn(async () => ({ cdpEnabled: true, computerUseEnabled: true })),
      listComputerUseInstalledApps: vi.fn(async () => [{ bundleId: 'local-only', app: 'Local only', aliases: [] }]),
    })
  })

  it('uses the pane host and its session checkout for git, GitHub, files and collaborators', async () => {
    const view = render(popup('git branch '))
    await waitFor(() => expect(window.app.listGitMentionRefs).toHaveBeenCalledWith(ROOT, 'branch', ''))
    expect(window.app.getGitMentionCapabilities).toHaveBeenCalledWith(ROOT)
    expect(window.environment.listRemoteCollabProfiles).toHaveBeenCalledWith('node-b')
    view.rerender(popup('gh pr '))
    await waitFor(() => expect(window.app.listGitMentionRefs).toHaveBeenCalledWith(ROOT, 'pr', ''))
    view.rerender(popup(''))
    await waitFor(() => expect(window.environment.listDirectory).toHaveBeenCalledWith(ROOT, ''))
    view.rerender(popup('session '))
    await waitFor(() => expect(window.environment.searchSessionsByTitle).toHaveBeenCalledWith('node-b', '', 50, undefined))
  })

  it('shows the node catalog and never loads controller application icons', async () => {
    vi.mocked(window.environment.getMentionCatalog).mockResolvedValue({ capabilityIds: ['computer'], apps: [
      { kind: 'miniapp', path: 'remote-board', label: 'Remote board' },
      { kind: 'desktop-app', path: 'remote-editor', label: 'Remote editor' },
    ], environments: [{ role: 'local', id: 'env-b', label: 'Build node', status: 'connected' }] })
    const resolveIcon = vi.fn()
    Object.assign(window.app, { resolveComputerUseAppIcon: resolveIcon })
    const view = render(popup('Remote'))
    await waitFor(() => expect(view.container.textContent).toContain('Remote board'))
    expect(view.container.textContent).toContain('Remote editor')
    expect(resolveIcon).not.toHaveBeenCalled()
    view.rerender(popup('env '))
    await waitFor(() => expect(view.container.textContent).toContain('Build node'))
  })

  it('does not advertise the controller desktop capabilities or installed apps', async () => {
    const { container } = render(popup(''))
    await waitFor(() => expect(window.environment.getMentionCatalog).toHaveBeenCalledWith(PROJECT))
    expect(window.app.getAppSettings).not.toHaveBeenCalled()
    expect(window.app.listComputerUseInstalledApps).not.toHaveBeenCalled()
    expect(container.textContent).not.toContain('Local only')
  })

  it('renders cached computer and browser capabilities enabled immediately on remount', async () => {
    vi.mocked(window.environment.getMentionCatalog).mockResolvedValueOnce({
      capabilityIds: ['computer', 'browser', 'widget'],
      apps: [],
      environments: [],
    })
    await loadMentionCatalog(PROJECT)

    let resolveRefresh!: (value: { capabilityIds: string[]; apps: []; environments: [] }) => void
    vi.mocked(window.environment.getMentionCatalog).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveRefresh = resolve as typeof resolveRefresh
      }),
    )

    const { container } = render(popup(''))
    const buttons = Array.from(container.querySelectorAll('button'))
    const computerBtn = buttons.find((b) => b.textContent?.includes('chat.mentionPopup.capabilityComputer'))
    const browserBtn = buttons.find((b) => b.textContent?.includes('chat.mentionPopup.capabilityBrowser'))
    expect(computerBtn?.disabled).toBe(false)
    expect(browserBtn?.disabled).toBe(false)
    expect(container.textContent).not.toContain('chat.mentionPopup.computerUseDisabledHint')
    expect(container.textContent).not.toContain('chat.mentionPopup.browserDisabledHint')

    resolveRefresh({ capabilityIds: ['computer', 'browser', 'widget'], apps: [], environments: [] })
    await waitFor(() => expect(window.environment.getMentionCatalog).toHaveBeenCalledTimes(2))
  })

  it('does not flash capability rows as disabled while cold catalog is loading', async () => {
    let resolveCatalog!: (value: { capabilityIds: string[]; apps: []; environments: [] }) => void
    vi.mocked(window.environment.getMentionCatalog).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveCatalog = resolve as typeof resolveCatalog
      }),
    )

    const { container } = render(popup(''))
    const buttons = Array.from(container.querySelectorAll('button'))
    const computerBtn = buttons.find((b) => b.textContent?.includes('chat.mentionPopup.capabilityComputer'))
    const browserBtn = buttons.find((b) => b.textContent?.includes('chat.mentionPopup.capabilityBrowser'))
    expect(computerBtn?.disabled).toBe(false)
    expect(browserBtn?.disabled).toBe(false)
    expect(computerBtn?.getAttribute('aria-busy')).toBe('true')
    expect(browserBtn?.getAttribute('aria-busy')).toBe('true')
    expect(container.textContent).not.toContain('chat.mentionPopup.computerUseDisabledHint')

    resolveCatalog({ capabilityIds: ['widget'], apps: [], environments: [] })
    await waitFor(() => {
      const updated = Array.from(container.querySelectorAll('button'))
      expect(updated.find((b) => b.textContent?.includes('chat.mentionPopup.capabilityComputer'))?.disabled).toBe(true)
      expect(updated.find((b) => b.textContent?.includes('chat.mentionPopup.capabilityBrowser'))?.disabled).toBe(true)
    })
  })

  it('resolves desktop app icons on demand for local sessions and supports uncontrolled selection', async () => {
    const localProject = '/local/repo'
    const iconUri = 'data:image/png;base64,LOCALICON'
    const resolveIcon = vi.fn(async () => iconUri)
    vi.mocked(window.environment.getMentionCatalog).mockResolvedValue({
      capabilityIds: ['computer'],
      apps: [
        { kind: 'desktop-app', path: 'com.apple.Safari', label: 'Safari' },
        { kind: 'desktop-app', path: 'com.apple.Notes', label: 'Notes' },
      ],
      environments: [],
    })
    Object.assign(window.app, { resolveComputerUseAppIcon: resolveIcon })
    const onSelect = vi.fn()
    const popupRef = createRef<MentionPopupHandle>()
    const localScope = { projectPath: localProject, sessionId: 'local-chat' }
    const view = render(
      <SessionScopeProvider value={localScope}>
        <MentionPopup ref={popupRef} query="com.apple." onSelect={onSelect} onClose={() => {}} />
      </SessionScopeProvider>,
    )

    await waitFor(() => {
      const img = view.container.querySelector('img')
      expect(img?.getAttribute('src')).toBe(iconUri)
    })
    expect(resolveIcon).toHaveBeenCalledWith('com.apple.Safari')

    act(() => {
      popupRef.current?.moveSelection?.(1)
    })
    act(() => {
      popupRef.current?.confirmEnter()
    })
    // Equal matches: the shorter id ranks first, so the second row is Safari.
    expect(onSelect).toHaveBeenCalledWith('com.apple.Safari', 'select', 'desktop-app', 'Safari')
  })
})

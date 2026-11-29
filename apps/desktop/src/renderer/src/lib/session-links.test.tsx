/** @vitest-environment jsdom */
import { fireEvent, render, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SessionChip } from '@superone/chat-view/presenters/SessionChip'
import {
  BotPanelSessionLinkProvider,
  DesktopSessionLinkScope,
  desktopSessionLinkPorts,
  openSessionLink,
  openSessionLinkInBotPanel,
} from './session-links'

const m = vi.hoisted(() => ({ state: { activeProject: '/source', projectSessions: { '/source': { _activeSessionId: 'source' } } } as { activeProject: string; projectSessions: Record<string, { _activeSessionId: string; sessions?: Array<{ sessionId: string; title?: string }> }> }, target: vi.fn(), load: vi.fn(), metadata: vi.fn(), source: vi.fn(), switch: vi.fn(), mount: vi.fn(), focus: vi.fn(), hydrate: vi.fn(), toast: vi.fn(), settings: vi.fn(), navigate: vi.fn(), openBotTab: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: m.toast } }))
vi.mock('i18next', () => ({ default: { t: () => 'Remote host is offline or reconnecting. Try again in a moment.' } }))
vi.mock('@/stores/chat', () => ({ useChatStore: { getState: () => ({ ...m.state, switchToSession: m.switch, mountSession: m.mount }) } }))
vi.mock('@/stores/app', () => ({ useAppStore: { getState: () => ({ setSettingsTab: m.settings, navigateTo: m.navigate }) } }))
vi.mock('@/stores/chat-store/session-scope', () => ({ useSessionScope: vi.fn() }))
vi.mock('@/components/mosaic/mosaic-store', () => ({ useMosaicStore: { getState: () => ({ mode: 'single', focusOrReplaceFocused: m.focus }) } }))
vi.mock('@/components/activity/activity-panel-api', () => ({ openBotSessionTab: m.openBotTab }))
vi.mock('./remote-session-ops', () => ({ hydrateRemoteSessionWithCatalog: m.hydrate }))
const ref = { environmentId: 'node', sessionId: 'target' }
beforeEach(() => {
  vi.clearAllMocks()
  desktopSessionLinkPorts.cache.clear()
  m.state.activeProject = '/source'
  m.state.projectSessions = { '/source': { _activeSessionId: 'source' } }
  m.target.mockResolvedValue({ ref, projectPath: '/target', connectionId: null })
  m.load.mockResolvedValue({})
  m.metadata.mockResolvedValue([])
  m.source.mockResolvedValue('node')
  m.switch.mockImplementation(async (projectPath: string, sessionId: string) => {
    m.state.activeProject = projectPath
    m.state.projectSessions[projectPath] = { _activeSessionId: sessionId }
  })
  Object.assign(window, {
    environment: {
      sessionLinkTarget: m.target,
      getSession: m.load,
      sessionLinkMetadata: m.metadata,
      sessionSource: m.source,
    },
  })
})
describe('desktop session link navigation', () => {
  it('shows actionable offline copy while preserving identity and permission failures', () => {
    desktopSessionLinkPorts.onError(new Error("Error invoking remote method 'environment:sessionLinkTarget': Error: health probe failed for loopback http://127.0.0.1:7789/health: fetch failed"))
    expect(m.toast).toHaveBeenLastCalledWith('Remote host is offline or reconnecting. Try again in a moment.')
    desktopSessionLinkPorts.onError(new Error('environment identity mismatch: expected node, got replacement'))
    expect(m.toast).toHaveBeenLastCalledWith('environment identity mismatch: expected node, got replacement')
    desktopSessionLinkPorts.onError(new Error('Permission denied'))
    expect(m.toast).toHaveBeenLastCalledWith('Permission denied')
    expect(m.navigate).not.toHaveBeenCalled()
  })
  it('shows the underlying IPC error while retaining unknown-host navigation', () => {
    desktopSessionLinkPorts.onError(new Error("Error invoking remote method 'environment:sessionLinkTarget': Error: Session is unavailable"))
    expect(m.toast).toHaveBeenLastCalledWith('Session is unavailable')
    expect(m.navigate).not.toHaveBeenCalled()
    desktopSessionLinkPorts.onError(new Error("Error invoking remote method 'environment:sessionLinkTarget': Error: Unknown session environment: missing"))
    expect(m.toast).toHaveBeenLastCalledWith('Unknown session environment: missing')
    expect(m.settings).toHaveBeenCalledWith('remote')
    expect(m.navigate).toHaveBeenCalledWith('settings')
  })
  it('keeps the source untouched when target restoration fails', async () => {
    m.load.mockResolvedValue(null)
    await expect(openSessionLink(ref)).rejects.toThrow('restored')
    expect(m.switch).not.toHaveBeenCalled()
    expect(m.focus).not.toHaveBeenCalled()
  })
  it('does not commit an old link after the user switches projects during preflight', async () => {
    m.load.mockImplementation(async () => { m.state.activeProject = '/manual'; return {} })
    await openSessionLink(ref)
    expect(m.switch).not.toHaveBeenCalled()
  })
  it('commits only the requested target after preflight and avoids reopening the current session', async () => {
    await openSessionLink(ref)
    expect(m.load).toHaveBeenCalledWith('local', 'target')
    expect(m.switch).toHaveBeenCalledWith('/target', 'target')
    expect(m.focus).toHaveBeenCalledWith('/target', 'target', { navigate: false })
    m.state.activeProject = '/source'
    m.target.mockResolvedValue({ ref: { environmentId: 'desktop', sessionId: 'source' }, projectPath: '/source', connectionId: null })
    m.load.mockClear(); m.switch.mockClear()
    await openSessionLink({ environmentId: 'desktop', sessionId: 'source' })
    expect(m.load).not.toHaveBeenCalled()
    expect(m.switch).not.toHaveBeenCalled()
  })
  it('opens session links in the bot panel without replacing the active session', async () => {
    m.target.mockResolvedValueOnce({ ref, projectPath: '/target', connectionId: null, title: 'Target Title' })
    await openSessionLinkInBotPanel(ref)
    expect(m.load).toHaveBeenCalledWith('local', 'target')
    expect(m.openBotTab).toHaveBeenCalledWith('/target', 'target', 'Target Title')
    expect(m.switch).not.toHaveBeenCalled()
    expect(m.focus).not.toHaveBeenCalled()

    m.load.mockResolvedValueOnce(null)
    await expect(openSessionLinkInBotPanel(ref)).rejects.toThrow('restored')
  })
  it('routes SessionChip clicks inside BotPanelSessionLinkProvider to the bot panel', async () => {
    m.state.projectSessions['/target'] = { _activeSessionId: 'other', sessions: [{ sessionId: 'target', title: 'Cached Session Title' }] }
    const { getByRole } = render(
      <BotPanelSessionLinkProvider>
        <DesktopSessionLinkScope projectPath="/bot-home">
          <SessionChip href="session://node/target" label="Target" />
        </DesktopSessionLinkScope>
      </BotPanelSessionLinkProvider>,
    )
    fireEvent.click(getByRole('link'))
    await waitFor(() => expect(m.openBotTab).toHaveBeenCalledWith('/target', 'target', 'Cached Session Title'))
    expect(m.switch).not.toHaveBeenCalled()
  })
})

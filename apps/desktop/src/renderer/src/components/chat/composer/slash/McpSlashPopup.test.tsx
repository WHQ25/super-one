/** @vitest-environment jsdom */

import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { McpServerInfo } from '@superone/shared/agent-types'

vi.mock('@/stores/chat', () => {
  const state = {
    activeProject: '/project',
    _activeSessionId: 'sid-1',
    sessionProvider: null as 'claude' | 'codex' | 'opencode' | 'acp-grok' | 'acp-antigravity' | 'dsh' | null,
    preferredProvider: 'claude' as 'claude' | 'codex' | 'opencode' | 'acp-grok' | 'acp-antigravity' | 'dsh',
    acpAgentId: null as string | null,
    mcpServers: [] as Array<{ name: string; status: string }>,
    mcpInitProgress: null as { connected: number; total: number } | null,
  }
  return {
    useSessionScope: () => null,
    useChatStore: (selector: (s: typeof state) => unknown) => selector(state),
    useActiveSession: (selector: (s: typeof state) => unknown) => selector(state),
    __setMockChatState: (next: Partial<typeof state>) => Object.assign(state, next),
  }
})

vi.mock('@/stores/app', () => {
  const navigateTo = vi.fn()
  const setSettingsTab = vi.fn()
  const setSettingsProvider = vi.fn()
  return {
    useAppStore: (selector: (s: { navigateTo: typeof navigateTo; setSettingsTab: typeof setSettingsTab; setSettingsProvider: typeof setSettingsProvider }) => unknown) =>
      selector({ navigateTo, setSettingsTab, setSettingsProvider }),
    __navigateTo: navigateTo,
    __setSettingsTab: setSettingsTab,
    __setSettingsProvider: setSettingsProvider,
  }
})

import { McpSlashPopup } from './McpSlashPopup'
import * as chatMock from '@/stores/chat'
import * as appMock from '@/stores/app'

const setChat = (chatMock as unknown as { __setMockChatState: (n: Record<string, unknown>) => void }).__setMockChatState
const navigateToMock = (appMock as unknown as { __navigateTo: ReturnType<typeof vi.fn> }).__navigateTo
const setSettingsTabMock = (appMock as unknown as { __setSettingsTab: ReturnType<typeof vi.fn> }).__setSettingsTab
const setSettingsProviderMock = (appMock as unknown as { __setSettingsProvider: ReturnType<typeof vi.fn> }).__setSettingsProvider

function mockWindow(agentStatus: McpServerInfo[], probeStatus: McpServerInfo[]) {
  const w = window as unknown as Record<string, unknown>
  w.environment = { callSession: vi.fn(async (_connection: string, _sid: string, method: string) => method === 'session.mcpStatus' ? agentStatus : undefined) }
  w.app = {
    checkMcpServers: vi.fn().mockResolvedValue({ status: probeStatus, meta: {} }),
  }
}

describe('McpSlashPopup', () => {
  beforeEach(() => {
    setChat({
      activeProject: '/project',
      sessionProvider: null,
      preferredProvider: 'claude',
      acpAgentId: null,
      mcpServers: [],
      mcpInitProgress: null,
    })
    navigateToMock.mockClear()
    setSettingsTabMock.mockClear()
    setSettingsProviderMock.mockClear()
  })

  it('renders live status when active session exposes MCP servers', async () => {
    mockWindow(
      [
        { name: 'context7', status: 'connected', toolCount: 3, tools: [
          { name: 'query-docs', description: 'Fetch library documentation' },
          { name: 'resolve-library-id', description: 'Resolve library names' },
          { name: 'list-versions' },
        ] },
        { name: 'broken', status: 'failed', error: 'spawn ENOENT' },
      ],
      [],
    )

    render(<McpSlashPopup onClose={vi.fn()} />)

    expect(await screen.findByText('context7')).toBeInTheDocument()
    expect(screen.getByText('broken')).toBeInTheDocument()
    expect(screen.getByText(/Live · Claude session/)).toBeInTheDocument()
    expect(screen.getByText('3 tools')).toBeInTheDocument()
    // The error renders as a compact badge after the name, not inline; the detail is collapsed.
    expect(screen.getByText('error')).toBeInTheDocument()
    expect(screen.queryByText('spawn ENOENT')).not.toBeInTheDocument()
  })

  it('renders the server name + error badge for a failed server and reveals the detail on expand', async () => {
    const longError = 'Streamable HTTP error: Error POSTing to endpoint: {"error":"invalid_token","error_description":"Missing or invalid access token"}'
    mockWindow([{ name: 'linear', status: 'failed', error: longError }], [])

    render(<McpSlashPopup onClose={vi.fn()} />)

    // Name stays visible; the long error is NOT rendered inline (it used to squeeze the name out).
    const name = await screen.findByText('linear')
    expect(name).toBeInTheDocument()
    expect(screen.getByText('error')).toBeInTheDocument()
    expect(screen.queryByText(longError)).not.toBeInTheDocument()

    fireEvent.mouseDown(name.closest('button')!)

    expect(await screen.findByText(longError)).toBeInTheDocument()
  })

  it('falls back to probe results when session has no MCP servers loaded', async () => {
    mockWindow(
      [],
      [
        { name: 'planner', status: 'connected', toolCount: 2 },
      ],
    )

    render(<McpSlashPopup onClose={vi.fn()} />)

    expect(await screen.findByText('planner')).toBeInTheDocument()
    expect(screen.getByText(/Probed from config/)).toBeInTheDocument()
  })

  it('shows empty state when neither live nor probe returns servers', async () => {
    mockWindow([], [])

    render(<McpSlashPopup onClose={vi.fn()} />)

    expect(await screen.findByText('No MCP servers configured for this project')).toBeInTheDocument()
  })

  it('expands tools list on row click when tools are available', async () => {
    mockWindow(
      [{ name: 'context7', status: 'connected', toolCount: 1, tools: [{ name: 'query-docs', description: 'Fetch docs' }] }],
      [],
    )

    render(<McpSlashPopup onClose={vi.fn()} />)

    const row = await screen.findByText('context7')
    fireEvent.mouseDown(row.closest('button')!)

    expect(await screen.findByText('query-docs')).toBeInTheDocument()
    expect(screen.getByText('Fetch docs')).toBeInTheDocument()
  })

  it('navigates to MCP settings when settings button clicked', async () => {
    mockWindow([], [])

    const onClose = vi.fn()
    render(<McpSlashPopup onClose={onClose} />)

    await waitFor(() => expect(screen.getByText(/No MCP servers configured/)).toBeInTheDocument())

    const settingsBtn = screen.getByTitle('Manage in Settings')
    fireEvent.click(settingsBtn)

    expect(setSettingsProviderMock).toHaveBeenCalledWith('claude')
    expect(setSettingsTabMock).toHaveBeenCalledWith('mcp')
    expect(navigateToMock).toHaveBeenCalledWith('settings', { settingsHost: 'local' })
    expect(onClose).toHaveBeenCalled()
  })

  it('opens the codex MCP settings when the session is codex', async () => {
    setChat({ sessionProvider: 'codex' })
    mockWindow([], [])
    render(<McpSlashPopup onClose={vi.fn()} />)

    const settingsBtn = await screen.findByTitle('Manage in Settings')
    fireEvent.click(settingsBtn)

    expect(setSettingsProviderMock).toHaveBeenCalledWith('codex')
    expect(setSettingsTabMock).toHaveBeenCalledWith('mcp')
    expect(navigateToMock).toHaveBeenCalledWith('settings', { settingsHost: 'local' })
  })

  it('opens the dsh MCP settings when the session is dsh', async () => {
    setChat({ sessionProvider: 'dsh' })
    mockWindow([], [])
    render(<McpSlashPopup onClose={vi.fn()} />)

    const settingsBtn = await screen.findByTitle('Manage in Settings')
    fireEvent.click(settingsBtn)

    expect(setSettingsProviderMock).toHaveBeenCalledWith('dsh')
    expect(setSettingsTabMock).toHaveBeenCalledWith('mcp')
    expect(navigateToMock).toHaveBeenCalledWith('settings', { settingsHost: 'local' })
  })

  it('calls onClose when X button clicked', async () => {
    mockWindow([], [])
    const onClose = vi.fn()
    render(<McpSlashPopup onClose={onClose} />)

    await waitFor(() => expect(screen.getByText(/No MCP servers configured/)).toBeInTheDocument())

    fireEvent.click(screen.getByTitle('Close'))
    expect(onClose).toHaveBeenCalled()
  })

  it('shows a catalog error without marking the server disconnected', async () => {
    mockWindow([{
      name: 'docs',
      status: 'connected',
      toolCount: 0,
      tools: [],
      toolsError: 'discovery timed out',
    }], [])

    render(<McpSlashPopup onClose={vi.fn()} />)

    const name = await screen.findByText('docs')
    expect(name).toBeInTheDocument()
    expect(screen.getByText('error')).toBeInTheDocument()
    expect(screen.queryByText('discovery timed out')).not.toBeInTheDocument()
    fireEvent.mouseDown(name.closest('button')!)
    expect(await screen.findByText('discovery timed out')).toBeInTheDocument()
  })

  it('shows Codex harness label when sessionProvider is codex', async () => {
    setChat({ sessionProvider: 'codex' })
    mockWindow([{ name: 'srv', status: 'connected', toolCount: 0 }], [])

    render(<McpSlashPopup onClose={vi.fn()} />)

    expect(await screen.findByText(/Live · Codex session/)).toBeInTheDocument()
  })

  it('authenticates a Grok MCP server that needs auth', async () => {
    setChat({ sessionProvider: 'acp-grok', acpAgentId: 'grok-build' })
    mockWindow([{ name: 'github', status: 'needs-auth' }], [])
    const agent = (window as unknown as { environment: { callSession: ReturnType<typeof vi.fn> } }).environment

    render(<McpSlashPopup onClose={vi.fn()} />)

    fireEvent.click(await screen.findByRole('button', { name: /authenticate github/i }))
    await waitFor(() => expect(agent.callSession).toHaveBeenCalledWith('local', 'sid-1', 'session.mcpAuthenticate', { serverName: 'github' }))
  })

  it('authenticates an OpenCode MCP server and refreshes live status', async () => {
    setChat({ sessionProvider: 'opencode' })
    mockWindow([{ name: 'linear', status: 'needs-auth' }], [])
    const agent = (window as unknown as { environment: { callSession: ReturnType<typeof vi.fn> } }).environment
    agent.callSession
      .mockResolvedValueOnce([{ name: 'linear', status: 'needs-auth' }])
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce([{ name: 'linear', status: 'connected', toolCount: 2 }])

    render(<McpSlashPopup onClose={vi.fn()} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Authenticate linear' }))

    await waitFor(() => expect(agent.callSession).toHaveBeenCalledWith('local', 'sid-1', 'session.mcpAuthenticate', { serverName: 'linear' }))
    await waitFor(() => expect(screen.getByText('2 tools')).toBeInTheDocument())
    expect(screen.queryByText('auth')).not.toBeInTheDocument()
  })

  it('probes the codex config (not claude) when a codex session has no live status', async () => {
    setChat({ sessionProvider: 'codex' })
    // No active codex connection → live empty → fall back to a probe scoped to codex,
    // so the handler reads codex config.toml rather than Claude's MCP config.
    mockWindow([], [{ name: 'codex-srv', status: 'connected', toolCount: 2 }])

    render(<McpSlashPopup onClose={vi.fn()} />)

    expect(await screen.findByText('codex-srv')).toBeInTheDocument()
    expect((window as unknown as { app: { checkMcpServers: ReturnType<typeof vi.fn> } }).app.checkMcpServers)
      .toHaveBeenCalledWith('/project', 'codex')
  })

  it('probes the claude config for a claude session', async () => {
    setChat({ sessionProvider: 'claude' })
    mockWindow([], [{ name: 'context7', status: 'connected', toolCount: 2 }])

    render(<McpSlashPopup onClose={vi.fn()} />)

    expect(await screen.findByText('context7')).toBeInTheDocument()
    expect((window as unknown as { app: { checkMcpServers: ReturnType<typeof vi.fn> } }).app.checkMcpServers)
      .toHaveBeenCalledWith('/project', 'claude')
  })

  it('shows the Grok live badge for an ACP Grok session', async () => {
    setChat({ sessionProvider: 'acp-grok', preferredProvider: 'acp-grok', acpAgentId: 'grok-build' })
    mockWindow([{ name: 'github', status: 'connected', toolCount: 2 }], [])

    render(<McpSlashPopup onClose={vi.fn()} />)

    expect(await screen.findByText(/Live · Grok session/)).toBeInTheDocument()
  })

  it('renders live Grok MCP status from the session store without waiting on probe', async () => {
    setChat({
      sessionProvider: 'acp-grok',
      preferredProvider: 'acp-grok',
      acpAgentId: 'grok-build',
      mcpServers: [{ name: 'linear', status: 'connected' }],
      mcpInitProgress: { connected: 1, total: 3 },
    })
    mockWindow([], [])

    render(<McpSlashPopup onClose={vi.fn()} />)

    expect(await screen.findByText('linear')).toBeInTheDocument()
    expect(screen.getByText(/Connecting 1\/3/)).toBeInTheDocument()
  })
})

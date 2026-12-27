/** @vitest-environment jsdom */

import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ReactElement } from 'react'
import type { RemoteAgentProfiles, SessionAgentProfile, SessionAgentRequestPayload } from '@superone/shared/agent-types'
import type { EnvironmentBucket } from '@/lib/multi-host/types'
import { useMultiHostSidebarStore } from '@/stores/multi-host-sidebar'
import { useChatStore } from '@/stores/chat'
import { SessionAgentsConfirmPrompt } from './SessionAgentsConfirmPrompt'

/** Shortcuts only fire while focus is inside [data-chat-root]. */
function renderInChat(ui: ReactElement) {
  const result = render(<div data-chat-root="" tabIndex={-1}>{ui}</div>)
  ;(result.container.querySelector('[data-chat-root]') as HTMLElement).focus()
  return result
}

afterEach(() => {
  delete (window as { environment?: unknown }).environment
  useMultiHostSidebarStore.setState({ environments: [] })
  useChatStore.setState({ activeProject: null })
})

function environment(label: string, connectionId = 'local'): EnvironmentBucket {
  return {
    environmentId: connectionId === 'local' ? 'desktop' : `env-${connectionId}`,
    connectionId,
    label,
    kind: connectionId === 'local' ? 'local' : 'cli-node',
    connection: 'connected',
    projectsStatus: 'ready',
    projectsError: null,
    checkouts: [],
  }
}

function mockRemoteCatalog(answer: (environmentId: string) => Promise<RemoteAgentProfiles>) {
  const remoteAgentProfiles = vi.fn(answer)
  ;(window as unknown as { environment: { remoteAgentProfiles: typeof remoteAgentProfiles } }).environment = { remoteAgentProfiles }
  return remoteAgentProfiles
}

/** The target machine's own Claude: other models and a key this machine does not have. */
const STUDIO_CLAUDE: SessionAgentProfile = {
  id: 'claude-base',
  name: 'Claude',
  harnessId: 'claude',
  defaultConfig: { model: 'claude-opus', effort: 'high' },
  models: [{ id: 'claude-opus', name: 'Studio Opus' }, { id: 'claude-haiku', name: 'Studio Haiku' }],
  efforts: ['medium', 'high'],
  apiProviders: [{ id: 'studio-key', name: 'Bedrock', keyName: 'Studio account' }],
}

function remoteLaunchPayload(model?: string): SessionAgentRequestPayload {
  const remote = payload()
  remote.launches = [remote.launches[0]]
  delete remote.launches[0].config.cwd
  delete remote.launches[0].config.effort
  if (model) remote.launches[0].config.model = model
  else delete remote.launches[0].config.model
  remote.launches[0].config.remote = {
    environmentId: 'env-b',
    label: 'Studio Mac',
    repository: 'github.com/acme/app',
    cloneUrl: 'git@github.com:acme/app.git',
    projectId: 'p-app',
    projectPath: '/Users/b/app',
    baseRef: 'origin/HEAD',
    unpushedCommits: 0,
    uncommittedChanges: 0,
  }
  return remote
}

function payload(): SessionAgentRequestPayload {
  return {
    profiles: [
      {
        id: 'claude-base',
        name: 'Claude',
        harnessId: 'claude',
        defaultConfig: { model: 'claude-sonnet', effort: 'high' },
        models: [{ id: 'claude-sonnet', name: 'Claude Sonnet' }],
        efforts: ['low', 'high'],
        apiProviders: [{ id: 'anthropic', name: 'Anthropic' }],
      },
      {
        id: 'codex-base',
        name: 'Codex',
        harnessId: 'codex',
        defaultConfig: { model: 'gpt-5.4', effort: 'medium', fastMode: false },
        models: [{
          id: 'gpt-5.4',
          name: 'GPT5.4',
          serviceTiers: [{ id: 'priority', name: 'Fast', description: 'Lower latency' }],
        }],
        efforts: ['medium', 'high'],
        apiProviders: [{ id: 'openai-key', name: 'OpenAI', brand: 'openai', keyName: 'codex2' }],
      },
    ],
    launches: [
      {
        launchId: 'review-tests',
        agentId: 'claude-base',
        summary: 'Review failing tests',
        title: 'DiffBot - Reviewer',
        config: {
          cwd: '/Users/me/projects/super-one',
          model: 'claude-sonnet',
          effort: 'low',
          permissionMode: 'default',
          sandboxMode: 'on',
        },
      },
      {
        launchId: 'inspect-types',
        agentId: 'codex-base',
        summary: 'Classify typecheck errors',
        title: 'TypeBot - Analyst',
        config: {
          cwd: '/Users/me/projects/super-one',
          model: 'gpt-5.4',
          effort: 'high',
          fastMode: false,
          permissionMode: 'plan',
          sandboxMode: 'off',
          worktree: { enabled: true, baseBranch: 'main', mode: 'branch', branchName: 'agent/types' },
        },
      },
    ],
  }
}

describe('session agents confirm prompt', () => {
  it('shows only the active agent summary and switches panels with Tab', () => {
    renderInChat(<SessionAgentsConfirmPrompt payload={payload()} onConfirm={vi.fn()} onReject={vi.fn()} />)

    expect(screen.getByText('Review failing tests')).toBeInTheDocument()
    expect(screen.queryByText('Classify typecheck errors')).toBeNull()

    fireEvent.keyDown(window, { key: 'Tab' })
    expect(screen.getByText('Classify typecheck errors')).toBeInTheDocument()
    expect(screen.queryByText('Review failing tests')).toBeNull()
    // Shift+Tab walks back the other way.
    fireEvent.keyDown(window, { key: 'Tab', shiftKey: true })
    expect(screen.getByText('Review failing tests')).toBeInTheDocument()
  })

  it('renders the summary as non-clickable text without clamping', () => {
    renderInChat(<SessionAgentsConfirmPrompt payload={payload()} onConfirm={vi.fn()} onReject={vi.fn()} />)

    const summary = screen.getByText('Review failing tests')
    expect(summary).not.toHaveClass('line-clamp-2')
    expect(screen.queryByRole('button', { name: 'Review failing tests' })).toBeNull()
  })

  it('keeps agent-owned fields read-only while exposing the permission mode picker', () => {
    renderInChat(<SessionAgentsConfirmPrompt payload={payload()} onConfirm={vi.fn()} onReject={vi.fn()} />)

    // No editors for summary / cwd / worktree / sandbox — those are the agent's decision.
    // The only text field on the prompt is the feedback box.
    expect(screen.getAllByRole('textbox')).toHaveLength(1)
    expect(screen.getByRole('textbox')).toHaveAttribute('data-feedback')
    expect(screen.queryByDisplayValue('/Users/me/projects/super-one')).toBeNull()
    expect(screen.queryByRole('switch')).toBeNull()
    // Read-only context is still visible.
    expect(screen.getByText('super-one')).toBeInTheDocument()
    // Model/effort/provider and permission mode remain user-tunable.
    expect(screen.getByRole('button', { name: /Claude Sonnet/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Normal' })).toBeInTheDocument()
  })

  it('shows and confirms profile defaults when the requesting agent omits model and effort', () => {
    const value = payload()
    delete value.launches[0].config.model
    delete value.launches[0].config.effort
    const onConfirm = vi.fn()

    renderInChat(<SessionAgentsConfirmPrompt payload={value} onConfirm={onConfirm} onReject={vi.fn()} />)

    // Effort chip uses the same title-case labels as the main chat selector ("High").
    expect(screen.getByRole('button', { name: /Claude Sonnet.*High/i })).toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'Enter' })
    expect(onConfirm.mock.calls[0][0][0].config).toMatchObject({
      model: 'claude-sonnet',
      effort: 'high',
    })
  })

  it('offers the sandbox switch only to harnesses that honour one', () => {
    renderInChat(<SessionAgentsConfirmPrompt payload={payload()} onConfirm={vi.fn()} onReject={vi.fn()} />)

    // Claude implements sandbox modes, so its launch gets the same chip as the status bar.
    expect(screen.getByRole('button', { name: 'On' })).toBeInTheDocument()

    // Codex expresses isolation through its permission presets — no sandbox chip.
    fireEvent.keyDown(window, { key: 'Tab' })
    expect(screen.queryByRole('button', { name: /^(On|Off|Auto)$/ })).toBeNull()
  })

  it('uses profile display names for Codex models (not raw model ids)', () => {
    const value = payload()
    // Raw id would be `gpt-5.4`; the profile already carries the formatted label.
    value.profiles[1].models = [{ id: 'gpt-5.4', name: 'GPT5.4' }]
    value.launches[1].config.model = 'gpt-5.4'
    renderInChat(<SessionAgentsConfirmPrompt payload={value} onConfirm={vi.fn()} onReject={vi.fn()} />)

    fireEvent.keyDown(window, { key: 'Tab' })
    expect(screen.getByRole('button', { name: /GPT5\.4/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /gpt-5\.4/ })).toBeNull()
  })

  it('shows and confirms Fast Mode inside the Codex model picker', () => {
    const onConfirm = vi.fn()
    renderInChat(<SessionAgentsConfirmPrompt payload={payload()} onConfirm={onConfirm} onReject={vi.fn()} />)

    fireEvent.keyDown(window, { key: 'Tab' })
    expect(screen.queryByRole('button', { name: 'Fast Mode' })).toBeNull()
    const trigger = screen.getByRole('button', { name: /GPT5\.4/ })
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false })
    fireEvent.click(trigger)
    const fastSwitch = screen.getByRole('switch', { name: 'Fast' })
    expect(fastSwitch).toHaveAttribute('aria-checked', 'false')
    fireEvent.click(fastSwitch)
    expect(screen.getByRole('switch', { name: 'Fast' })).toHaveAttribute('aria-checked', 'true')
    fireEvent.keyDown(fastSwitch, { key: 'Escape' })
    expect(screen.queryByRole('switch', { name: 'Fast' })).toBeNull()
    expect(screen.getByRole('button', { name: /GPT5\.4/ }).querySelector('[aria-label="Fast"]')).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Approve/ }))

    expect(onConfirm.mock.calls[0][0][1].config.fastMode).toBe(true)
  })

  it('gives each agent the permission vocabulary of its own harness', () => {
    renderInChat(<SessionAgentsConfirmPrompt payload={payload()} onConfirm={vi.fn()} onReject={vi.fn()} />)

    // Claude tab: Claude's own mode names.
    expect(screen.getByRole('button', { name: 'Normal' })).toBeInTheDocument()

    // Codex tab: Codex sandbox presets. 'plan' has no Codex spelling, so it reads as the
    // preset a plain PermissionMode actually maps to on the codex backend.
    fireEvent.keyDown(window, { key: 'Tab' })
    expect(screen.queryByRole('button', { name: 'Normal' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Default' })).toBeInTheDocument()
  })

  it('describes the working location with the same wording as the chat status bar', () => {
    const withDetach = payload()
    withDetach.launches[0].config.worktree = { enabled: true, baseBranch: 'main', mode: 'detach' }
    const { unmount } = renderInChat(<SessionAgentsConfirmPrompt payload={withDetach} onConfirm={vi.fn()} onReject={vi.fn()} />)

    // detach → the status bar's "create from" phrasing; branch → its "create branch" phrasing.
    expect(screen.getByTitle('Create worktree from main')).toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'Tab' })
    expect(screen.getByTitle('Create worktree branch agent/types')).toBeInTheDocument()
    unmount()

    // No worktree at all reads as plain "Local", exactly like the status bar.
    const noWorktree = payload()
    delete noWorktree.launches[1].config.worktree
    renderInChat(<SessionAgentsConfirmPrompt payload={noWorktree} onConfirm={vi.fn()} onReject={vi.fn()} />)
    expect(screen.getByTitle('Local')).toBeInTheDocument()
  })

  it('shows the target machine, the clone and what this checkout keeps back for a remote launch', async () => {
    mockRemoteCatalog(async () => ({ supported: false }))
    const remote = payload()
    remote.launches = [remote.launches[0]]
    delete remote.launches[0].config.cwd
    delete remote.launches[0].config.model
    delete remote.launches[0].config.effort
    remote.launches[0].config.remote = {
      environmentId: 'env-b',
      label: 'Studio Mac',
      repository: 'github.com/acme/app',
      cloneUrl: 'git@github.com:acme/app.git',
      cloneInto: '~/SuperOne/Projects',
      baseRef: 'origin/HEAD',
      unpushedCommits: 3,
      uncommittedChanges: 2,
    }
    const onConfirm = vi.fn()
    renderInChat(<SessionAgentsConfirmPrompt payload={remote} onConfirm={onConfirm} onReject={vi.fn()} />)

    expect(screen.getByTitle('Runs on Studio Mac')).toHaveTextContent('Studio Mac')
    expect(screen.getByTitle('Clones git@github.com:acme/app.git into ~/SuperOne/Projects')).toHaveTextContent('Clone github.com/acme/app')
    expect(screen.getByTitle('Works on a new branch from origin/HEAD')).toBeInTheDocument()
    expect(screen.getByText(/3 unpushed commit\(s\) and 2 uncommitted file\(s\)/)).toBeInTheDocument()
    // No local working-location label for a child that runs elsewhere.
    expect(screen.queryByTitle('Local')).not.toBeInTheDocument()

    // An older target cannot list its catalog: this machine's list does not apply there, its defaults are used.
    expect(await screen.findByText("Studio Mac's default model")).toBeInTheDocument()
    expect(screen.queryByText('Claude Sonnet')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /Approve/ }))
    const confirmed = onConfirm.mock.calls[0][0][0].config
    expect(confirmed.remote).toMatchObject({ environmentId: 'env-b', cloneInto: '~/SuperOne/Projects' })
    expect(confirmed).not.toHaveProperty('effort')
  })

  it('picks a remote launch model from the target catalog, replacing one the target lacks', async () => {
    const fetchCatalog = mockRemoteCatalog(async () => ({ supported: true, profiles: [STUDIO_CLAUDE] }))
    const onConfirm = vi.fn()
    renderInChat(<SessionAgentsConfirmPrompt payload={remoteLaunchPayload('claude-sonnet')} onConfirm={onConfirm} onReject={vi.fn()} />)

    expect(await screen.findByText('claude-sonnet is not available on Studio Mac; the model selected here is used instead.')).toBeInTheDocument()
    expect(fetchCatalog).toHaveBeenCalledWith('env-b')
    // The target's catalog, not this machine's (whose Claude Sonnet the agent named).
    expect(screen.getAllByText(/Studio Opus/).length).toBeGreaterThan(0)
    expect(screen.queryByText(/Claude Sonnet/)).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /Approve/ }))
    expect(onConfirm.mock.calls[0][0][0].config).toMatchObject({ model: 'claude-opus', effort: 'high' })
  })

  it('keeps a requested model the target offers and shows loading, then a retryable failure', async () => {
    let fail = true
    const fetchCatalog = mockRemoteCatalog(() => (fail
      ? Promise.reject(new Error('Studio Mac is not connected'))
      : Promise.resolve({ supported: true, profiles: [STUDIO_CLAUDE] })))
    const onConfirm = vi.fn()
    renderInChat(<SessionAgentsConfirmPrompt payload={remoteLaunchPayload('claude-haiku')} onConfirm={onConfirm} onReject={vi.fn()} />)

    expect(screen.getByText("Loading Studio Mac's models…")).toBeInTheDocument()
    expect(await screen.findByText("Could not load Studio Mac's models")).toBeInTheDocument()
    fail = false
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(screen.queryByText("Could not load Studio Mac's models")).not.toBeInTheDocument())
    expect(fetchCatalog).toHaveBeenCalledTimes(2)
    expect(screen.queryByText(/is not available on Studio Mac/)).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /Approve/ }))
    expect(onConfirm.mock.calls[0][0][0].config).toMatchObject({ model: 'claude-haiku' })
  })

  it('confirms every launch, carrying per-tab overrides and untouched agent config', () => {
    const onConfirm = vi.fn()
    renderInChat(<SessionAgentsConfirmPrompt payload={payload()} onConfirm={onConfirm} onReject={vi.fn()} />)

    fireEvent.keyDown(window, { key: 'Enter' })

    expect(onConfirm).toHaveBeenCalledTimes(1)
    const launches = onConfirm.mock.calls[0][0]
    expect(launches).toHaveLength(2)
    expect(launches[1].config.worktree).toEqual({
      enabled: true,
      baseBranch: 'main',
      mode: 'branch',
      branchName: 'agent/types',
    })
    expect(launches[0].summary).toBe('Review failing tests')
    expect(launches[0]).not.toHaveProperty('task')
  })

  it('uses the human-selected permission instead of the agent draft', async () => {
    const onConfirm = vi.fn()
    renderInChat(<SessionAgentsConfirmPrompt payload={payload()} onConfirm={onConfirm} onReject={vi.fn()} />)

    fireEvent.click(screen.getByRole('button', { name: 'Normal' }))
    fireEvent.click(await screen.findByRole('button', { name: /Bypass all permission checks/ }))
    fireEvent.click(screen.getByRole('button', { name: /Approve/ }))

    expect(onConfirm.mock.calls[0][0][0].config.permissionMode).toBe('bypassPermissions')
  })

  it('rejects on Escape', () => {
    const onReject = vi.fn()
    renderInChat(<SessionAgentsConfirmPrompt payload={payload()} onConfirm={vi.fn()} onReject={onReject} />)

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onReject).toHaveBeenCalledTimes(1)
  })

  it('hands the typed reason back on reject only — approving ignores it', () => {
    const onReject = vi.fn()
    const onConfirm = vi.fn()
    const { unmount } = renderInChat(<SessionAgentsConfirmPrompt payload={payload()} onConfirm={vi.fn()} onReject={onReject} />)

    fireEvent.change(screen.getByRole('textbox'), { target: { value: '  too many agents  ' } })
    fireEvent.click(screen.getByRole('button', { name: /Reject/ }))
    expect(onReject).toHaveBeenCalledWith('too many agents')
    unmount()

    renderInChat(<SessionAgentsConfirmPrompt payload={payload()} onConfirm={onConfirm} onReject={vi.fn()} />)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'ignored on approve' } })
    fireEvent.click(screen.getByRole('button', { name: /Approve/ }))
    expect(onConfirm).toHaveBeenCalledWith(expect.any(Array))
  })

  it('submits a rejection when Enter is pressed inside the feedback box', () => {
    const onConfirm = vi.fn()
    const onReject = vi.fn()
    renderInChat(<SessionAgentsConfirmPrompt payload={payload()} onConfirm={onConfirm} onReject={onReject} />)

    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'not now' } })
    input.focus()
    fireEvent.keyDown(window, { key: 'Enter' })

    expect(onReject).toHaveBeenCalledWith('not now')
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('walks Tab past the last agent onto the feedback box', () => {
    renderInChat(<SessionAgentsConfirmPrompt payload={payload()} onConfirm={vi.fn()} onReject={vi.fn()} />)
    const input = screen.getByRole('textbox')

    fireEvent.keyDown(window, { key: 'Tab' })   // agent 1 → agent 2
    expect(document.activeElement).not.toBe(input)
    fireEvent.keyDown(window, { key: 'Tab' })   // past the last agent → feedback
    expect(document.activeElement).toBe(input)
  })

  it('shows Work with + the peer as a session chip for link launches (no model editors)', () => {
    const linkPayload: SessionAgentRequestPayload = {
      profiles: payload().profiles,
      launches: [{
        launchId: 'link-1',
        mode: 'link',
        agentId: '',
        sessionId: 'peer-session-id',
        peerTitle: 'API review session',
        peerProjectPath: '/Users/me/projects/super-one',
        peerHarnessId: 'claude',
        peerHarnessName: 'Claude',
        peerBrandKey: 'claude',
        summary: 'Sync on API types',
        title: 'API review session',
        config: { title: 'API review session' },
      }],
    }

    useMultiHostSidebarStore.setState({ environments: [environment('Work Mac')] })
    renderInChat(<SessionAgentsConfirmPrompt payload={linkPayload} onConfirm={vi.fn()} onReject={vi.fn()} />)

    expect(screen.getByText('Work with:')).toBeInTheDocument()
    // The chip resolves the peer's host and project itself when opened.
    expect(screen.getByRole('link', { name: 'API review session' })).toHaveAttribute('href', 'session://localhost/peer-session-id')
    // A peer on this desktop is placed on it, and its id stays behind the chip.
    expect(screen.getByText('Work Mac')).toBeInTheDocument()
    expect(screen.queryByText(/peer-ses/)).toBeNull()
    // No model / permission editors for link.
    expect(screen.queryByRole('button', { name: /Claude Sonnet/ })).toBeNull()
  })

  it('places a node session\'s link peer on that node, not on this desktop', () => {
    useChatStore.setState({ activeProject: 'remote:c1:/home/node/app' })
    useMultiHostSidebarStore.setState({ environments: [environment('Work Mac'), environment('GCP Node', 'c1')] })
    const linkPayload: SessionAgentRequestPayload = {
      profiles: payload().profiles,
      launches: [{
        launchId: 'link-node',
        mode: 'link',
        agentId: '',
        sessionId: 'node-peer',
        peerTitle: 'Node peer',
        summary: 'Compare notes',
        title: 'Node peer',
        config: { title: 'Node peer' },
      }],
    }

    renderInChat(<SessionAgentsConfirmPrompt payload={linkPayload} onConfirm={vi.fn()} onReject={vi.fn()} />)

    expect(screen.getByText('GCP Node')).toBeInTheDocument()
    expect(screen.queryByText('Work Mac')).toBeNull()
  })

  it('names the machine of a link peer there and opens the peer on it', () => {
    const linkPayload: SessionAgentRequestPayload = {
      profiles: payload().profiles,
      launches: [{
        launchId: 'link-remote',
        mode: 'link',
        agentId: '',
        sessionId: 'remote-peer',
        peerTitle: 'Nightly build',
        summary: 'Compare notes',
        title: 'Nightly build',
        config: { title: 'Nightly build', remotePeer: { environmentId: 'env-b', label: 'Studio Mac' } },
      }],
    }

    useMultiHostSidebarStore.setState({ environments: [environment('Work Mac')] })
    renderInChat(<SessionAgentsConfirmPrompt payload={linkPayload} onConfirm={vi.fn()} onReject={vi.fn()} />)

    expect(screen.getByText('Studio Mac')).toBeInTheDocument()
    expect(screen.queryByText('Work Mac')).toBeNull()
    expect(screen.getByRole('link', { name: 'Nightly build' })).toHaveAttribute('href', 'session://env-b/remote-peer')
  })
})

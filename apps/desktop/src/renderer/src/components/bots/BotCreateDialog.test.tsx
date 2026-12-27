// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { SessionAgentProfile } from '@superone/shared/agent-types'
import type { BotSummary } from '@superone/shared/bot'
import { botApiFixture } from './bot-api-fixture'
import { MAIN_BOT_FIXTURE } from '../sidebar/bot-fixtures'
import { BotSidebarSearchBar } from '../sidebar/BotSidebarView'
import { BotsSection } from '../sidebar/BotsSection'
import { BotCreateDialog } from './BotCreateDialog'

vi.mock('@/harness-ui/controls', () => {
  const controls = {
    LaunchModelControl: ({
      profile,
      model,
      effort,
      offerPersistentEffort,
      onChange,
    }: {
      profile?: { name: string }
      model?: string | null
      effort?: string | null
      offerPersistentEffort?: boolean
      onChange: (patch: { model?: string; effort?: string; fastMode?: boolean; serviceTier?: string | null }) => void
    }) => (
      <div>
        <span data-testid="mock-model-label">{profile?.name} · {model ?? 'default'} · {effort ?? 'default'} · {offerPersistentEffort ? 'persistent-ok' : 'no-persistent'}</span>
        <button type="button" onClick={() => onChange({ model: 'gpt-5.4', effort: 'high', fastMode: true, serviceTier: 'priority' })}>
          Select Model & Effort
        </button>
      </div>
    ),
  }
  return {
    HARNESS_CONTROLS: new Proxy({}, { get: () => controls }),
    resolveHarnessControls: (harnessId: string) => (harnessId ? { harnessId, controls } : null),
  }
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const profiles: SessionAgentProfile[] = [
  {
    id: 'claude-base',
    name: 'Claude Code',
    harnessId: 'claude',
    followsDefaults: true,
    defaultConfig: { model: 'claude-sonnet-4-6', effort: 'medium' },
    models: [{ id: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6', supportedEffortLevels: ['low', 'medium', 'high'] }],
    efforts: ['low', 'medium', 'high'],
    apiProviders: [],
  },
  {
    id: 'codex-base',
    name: 'Codex',
    harnessId: 'codex',
    followsDefaults: true,
    defaultConfig: { model: 'gpt-5.4', effort: 'medium' },
    models: [{ id: 'gpt-5.4', name: 'GPT-5.4', supportedEffortLevels: ['low', 'medium', 'high'] }],
    efforts: ['low', 'medium', 'high'],
    apiProviders: [],
  },
]

describe('BotCreateDialog', () => {
  it('creates a bot across the 3 steps reusing SuggestedTaskLaunchControls', async () => {
    const user = userEvent.setup()
    const api = botApiFixture([MAIN_BOT_FIXTURE], { agentProfiles: profiles })
    const createSpy = vi.spyOn(api, 'create')
    const onCreated = vi.fn()
    const onClose = vi.fn()

    render(
      <BotCreateDialog
        open
        existingNames={[MAIN_BOT_FIXTURE.name]}
        environments={[]}
        api={api}
        onClose={onClose}
        onCreated={onCreated}
      />,
    )

    const nextBtn = screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement
    expect(nextBtn.disabled).toBe(true)

    const nameInput = screen.getByLabelText('Name')
    await user.type(nameInput, 'SuperBot')
    expect(screen.getByRole('alert').textContent).toContain('already exists')
    expect((screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(true)

    await user.clear(nameInput)
    await user.type(nameInput, 'QA Runner')
    await user.click(screen.getByRole('button', { name: 'Catbot' }))
    await user.click(screen.getByRole('button', { name: 'Next' }))

    await screen.findByRole('button', { name: 'Agent' })
    await user.click(screen.getByRole('button', { name: 'Agent' }))
    await user.click(await screen.findByRole('menuitemradio', { name: 'Codex' }))
    expect(screen.getByTestId('mock-model-label').textContent).toContain('persistent-ok')
    await user.click(screen.getByRole('button', { name: 'Select Model & Effort' }))
    await user.click(screen.getByRole('button', { name: 'Next' }))

    const sandbox = screen.getByRole('radio', { name: /^Sandbox(?! \(GUI\))/i })
    const sandboxGui = screen.getByRole('radio', { name: /Sandbox \(GUI\)/i })
    expect((sandbox as HTMLButtonElement).disabled).toBe(true)
    expect((sandboxGui as HTMLButtonElement).disabled).toBe(true)
    expect(sandbox.textContent).toContain('Coming soon')
    expect(sandboxGui.textContent).toContain('Coming soon')
    expect(screen.getByRole('radio', { name: /This machine/i }).getAttribute('aria-checked')).toBe('true')
    await user.click(screen.getByRole('button', { name: 'Create Bot' }))

    await waitFor(() => expect(createSpy).toHaveBeenCalledTimes(1))
    const arg = createSpy.mock.calls[0]![0]
    expect(arg.spec.name).toBe('QA Runner')
    expect(arg.spec.description).toBe('')
    expect(arg.spec.avatar?.preset).toBe('catbot')
    expect(arg.spec.runtime).toEqual({
      harnessId: 'codex',
      model: 'gpt-5.4',
      effort: 'high',
      options: { fastMode: true },
      serviceTier: 'priority',
    })
    expect(arg.spec.computer).toEqual({ kind: 'host' })
    expect(onClose).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1))
  })

  it('adjusts runtime when a selected remote machine does not support the chosen harness', async () => {
    const user = userEvent.setup()
    const api = botApiFixture([MAIN_BOT_FIXTURE], { agentProfiles: profiles })
    const createSpy = vi.spyOn(api, 'create')
    const remoteProfile: SessionAgentProfile = {
      id: 'codex-base',
      name: 'Codex',
      harnessId: 'codex',
      followsDefaults: true,
      defaultConfig: {},
      models: [{ id: 'gpt-5.4', name: 'GPT-5.4' }],
      efforts: ['medium', 'high'],
      apiProviders: [],
    }
    Object.defineProperty(window, 'environment', {
      configurable: true,
      value: {
        remoteAgentProfiles: vi.fn(async () => ({ supported: true, profiles: [remoteProfile] })),
      },
    })

    render(
      <BotCreateDialog
        open
        existingNames={[]}
        environments={[{ environmentId: 'env-linux', label: 'Build Server', connected: true, harnessIds: ['codex'] }]}
        api={api}
        onClose={vi.fn()}
      />,
    )

    await user.type(screen.getByLabelText('Name'), 'Remote Ops')
    await user.click(screen.getByRole('button', { name: 'Next' }))
    await screen.findByRole('button', { name: 'Agent' })
    await user.click(screen.getByRole('button', { name: 'Next' }))

    await user.click(screen.getByRole('radio', { name: /Build Server/i }))
    expect(await screen.findByText(/is not available on Build Server/)).toBeTruthy()

    await user.click(screen.getByRole('button', { name: 'Create Bot' }))
    await waitFor(() => expect(createSpy).toHaveBeenCalledTimes(1))
    expect(createSpy.mock.calls[0]![0].spec).toMatchObject({
      name: 'Remote Ops',
      runtime: { harnessId: 'codex' },
      computer: { kind: 'remote', environmentId: 'env-linux' },
    })
  })
})

describe('Sidebar Bot Actions Menu', () => {
  it('replaces Create Bot with SuperBot with New Bot in BotSidebarSearchBar and BotsSection', async () => {
    const user = userEvent.setup()
    const api = botApiFixture([MAIN_BOT_FIXTURE], { agentProfiles: profiles })
    const openHome = vi.fn(async (botId: string) => ({ botId, sessionId: `home-${botId}`, projectPath: `/bots/${botId}` }))

    const sidebarView = render(
      <BotSidebarSearchBar
        bots={[MAIN_BOT_FIXTURE]}
        openHome={openHome}
        onSwitchSession={vi.fn()}
        api={api}
      />,
    )
    await user.click(screen.getByRole('button', { name: 'Bot Actions' }))
    expect(screen.queryByText(/Create Bot with/i)).toBeNull()
    expect(screen.getByRole('menuitem', { name: 'New Bot' })).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: 'New Bot Group' })).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: 'Import Bot' })).toBeTruthy()

    fireEvent.click(screen.getByRole('menuitem', { name: 'New Bot' }))
    expect(await screen.findByRole('dialog')).toBeTruthy()
    expect(openHome).not.toHaveBeenCalled()
    sidebarView.unmount()

    render(
      <BotsSection
        bots={[MAIN_BOT_FIXTURE] as BotSummary[]}
        activeFolder={null}
        activeSessionId={null}
        openHome={openHome}
        onSwitchSession={vi.fn()}
        api={api}
      />,
    )
    await user.click(screen.getByRole('button', { name: 'Bot Actions' }))
    expect(screen.queryByText(/Create Bot with/i)).toBeNull()
    expect(screen.getByRole('menuitem', { name: 'New Bot' })).toBeTruthy()
  })
})

/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotConfirmPayload, BotSpec } from '@superone/shared/bot'
import { BotConfirmPrompt } from './BotConfirmPrompt'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}))

vi.mock('@/stores/chat', () => ({
  useScopedSessionActions: () => ({ respondToPermission: vi.fn() }),
}))

vi.mock('../../launch-runtime/LaunchRuntimeEditor', () => ({
  LaunchRuntimeEditor: ({ catalogMode, editor, draft }: { catalogMode?: string; editor: { agent?: { id: string } }; draft: { model?: string } }) => (
    <div data-testid="launch-runtime-editor" data-catalog-mode={catalogMode} data-agent-id={editor.agent?.id ?? ''} data-model={draft.model ?? ''} />
  ),
}))

const baseSpec: BotSpec = {
  version: 1,
  name: 'CI Watcher',
  description: 'Watches CI.',
  avatar: { emoji: '🛠️' },
  runtime: { harnessId: 'claude', model: 'claude-opus' },
  computer: { kind: 'host' },
  projects: [{ remote: 'git@github.com:acme/app.git', path: '/Users/me/src/app' }],
}

describe('BotConfirmPrompt', () => {
  beforeEach(() => {
    window.app = {
      listHarnesses: vi.fn().mockResolvedValue([
        { id: 'claude', enabled: true, state: 'ready' },
        { id: 'codex', enabled: true, state: 'ready' },
      ]),
      selectFolder: vi.fn().mockResolvedValue('/Users/me/src/new-repo'),
      bots: {
        gitOrigin: vi.fn().mockResolvedValue('git@github.com:acme/new-repo.git'),
      },
    } as never
    window.environment = {
      listItems: vi.fn().mockResolvedValue([
        {
          connectionId: 'conn-gpu',
          environmentId: 'env-gpu',
          label: 'GPU Node',
          kind: 'remote',
          state: 'connected',
          capabilities: { harnessIds: ['codex'] },
          endpointProfiles: [],
        },
      ]),
      listProjects: vi.fn().mockResolvedValue([]),
      remoteAgentProfiles: vi.fn().mockResolvedValue({
        supported: true,
        profiles: [{
          id: 'codex',
          name: 'Codex',
          harnessId: 'codex',
          defaultConfig: { model: 'gpt-5' },
          models: [{ id: 'gpt-5', name: 'GPT-5' }],
          efforts: ['medium'],
          apiProviders: [],
        }],
      }),
    } as never
  })

  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('denies on Enter when the Deny button has focus, and approves on Enter elsewhere in the card', () => {
    const onConfirm = vi.fn()
    const onReject = vi.fn()
    render(
      <div data-chat-root=""><BotConfirmPrompt payload={{ operation: 'create', bots: [{ spec: baseSpec }] }} onConfirm={onConfirm} onReject={onReject} /></div>,
    )
    const deny = screen.getByRole('button', { name: /chat\.permission\.deny/ })
    deny.focus()
    fireEvent.keyDown(deny, { key: 'Enter' })
    expect(onReject).toHaveBeenCalledTimes(1)
    expect(onConfirm).not.toHaveBeenCalled()

    const allow = screen.getByRole('button', { name: /chat\.permission\.allow/ })
    allow.focus()
    fireEvent.keyDown(allow, { key: 'Enter' })
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })

  it('allows editing identity, projects, and soul on create and submits BotConfirmDraft', async () => {
    const onConfirm = vi.fn()
    const payload: BotConfirmPayload = {
      operation: 'create',
      bots: [{ spec: baseSpec, soul: 'Initial soul' }],
    }
    render(<BotConfirmPrompt payload={payload} onConfirm={onConfirm} onReject={vi.fn()} />)

    const nameInput = screen.getByLabelText('chat.permission.bot.fields.name') as HTMLInputElement
    fireEvent.change(nameInput, { target: { value: 'Release Bot' } })
    fireEvent.keyDown(nameInput, { key: 'Enter' })
    expect(onConfirm).not.toHaveBeenCalled()

    const descInput = screen.getByLabelText('chat.permission.bot.fields.description') as HTMLTextAreaElement
    fireEvent.change(descInput, { target: { value: 'Handles releases.' } })

    fireEvent.click(screen.getByLabelText('chat.permission.bot.removeProject'))

    fireEvent.click(screen.getByRole('button', { name: 'chat.permission.bot.fields.soul' }))
    const soulInput = screen.getByLabelText('chat.permission.bot.fields.soul') as HTMLTextAreaElement
    fireEvent.change(soulInput, { target: { value: 'Updated soul' } })

    fireEvent.click(screen.getByRole('button', { name: /chat\.permission\.allow/ }))
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(onConfirm.mock.calls[0]?.[0]).toMatchObject({
      name: 'Release Bot',
      description: 'Handles releases.',
      projects: [],
      soul: 'Updated soul',
    })
  })

  it('hides soul editor on update and locks computer switching for main bot', () => {
    const payload: BotConfirmPayload = {
      operation: 'update',
      bots: [{ id: 'main', isMain: true, spec: baseSpec }],
      changes: [{ field: 'description', from: 'Old', to: 'Watches CI.' }],
    }
    render(<BotConfirmPrompt payload={payload} onConfirm={vi.fn()} onReject={vi.fn()} />)

    expect(screen.queryByText('chat.permission.bot.fields.soul')).toBeNull()
    expect(screen.queryByText('chat.permission.bot.fields.projects')).toBeNull()
    const computerButton = screen.getByRole('button', { name: 'chat.permission.bot.fields.computer' }) as HTMLButtonElement
    expect(computerButton.disabled).toBe(true)
  })

  it('uses remote profile catalogMode when computer is remote', async () => {
    const payload: BotConfirmPayload = {
      operation: 'create',
      bots: [{
        spec: {
          ...baseSpec,
          computer: { kind: 'remote', environmentId: 'env-gpu' },
          runtime: { harnessId: 'codex', model: 'gpt-5' },
        },
      }],
    }
    render(<BotConfirmPrompt payload={payload} onConfirm={vi.fn()} onReject={vi.fn()} />)

    await waitFor(() => {
      const editor = screen.getByTestId('launch-runtime-editor')
      expect(editor.getAttribute('data-catalog-mode')).toBe('profile')
      expect(editor.getAttribute('data-agent-id')).toBe('codex')
    })
  })

  it('keeps the bots\' data on delete unless the box is ticked', () => {
    const onConfirm = vi.fn()
    const payload: BotConfirmPayload = { operation: 'delete', bots: [{ id: 'bot-ci', spec: baseSpec }] }
    const { unmount } = render(<BotConfirmPrompt payload={payload} onConfirm={onConfirm} onReject={vi.fn()} />)
    expect(screen.getByTestId('bot-delete-data-note').textContent).toBe('settings.bots.deleteData.keep')
    fireEvent.click(screen.getByRole('button', { name: /chat\.permission\.allow/ }))
    expect(onConfirm).toHaveBeenLastCalledWith(undefined)
    unmount()

    render(<BotConfirmPrompt payload={payload} onConfirm={onConfirm} onReject={vi.fn()} />)
    fireEvent.click(screen.getByTestId('bot-delete-data'))
    expect(screen.getByTestId('bot-delete-data-note').textContent).toBe('settings.bots.deleteData.purge')
    fireEvent.click(screen.getByRole('button', { name: /chat\.permission\.allow/ }))
    expect(onConfirm).toHaveBeenLastCalledWith({ deleteData: true })
  })

  it('says which Bot Groups a delete ends, and nothing when it ends none', () => {
    const payload: BotConfirmPayload = { operation: 'delete', bots: [{ id: 'bot-ci', spec: baseSpec }], rooms: ['Release', 'Triage'] }
    const { unmount } = render(<BotConfirmPrompt payload={payload} onConfirm={vi.fn()} onReject={vi.fn()} />)
    expect(screen.getByTestId('bot-delete-rooms').textContent).toBe('settings.bots.deleteData.rooms')
    unmount()
    render(<BotConfirmPrompt payload={{ operation: 'delete', bots: [{ id: 'bot-ci', spec: baseSpec }] }} onConfirm={vi.fn()} onReject={vi.fn()} />)
    expect(screen.queryByTestId('bot-delete-rooms')).toBeNull()
  })
})

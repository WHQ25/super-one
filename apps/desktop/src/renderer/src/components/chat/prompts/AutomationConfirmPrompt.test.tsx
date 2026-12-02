/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AutomationConfirmPayload } from '@superone/shared/agent-types'
import { AutomationConfirmPrompt } from './AutomationConfirmPrompt'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}))

vi.mock('@/stores/app', () => ({
  useAppStore: (selector: (s: unknown) => unknown) =>
    selector({ sandboxCapability: { supportLevel: 'always' } }),
}))

vi.mock('@/stores/chat', () => ({
  useChatStore: (selector: (s: unknown) => unknown) =>
    selector({ harnessResources: {} }),
  useScopedSessionActions: () => ({ respondToPermission: vi.fn() }),
}))

vi.mock('../is-focus-in-chat', () => ({
  canAutofocusInChatRoot: () => false,
  isFocusInChat: () => false,
  useChatRootRef: () => ({ current: null }),
}))

vi.mock('@/harness-ui/acp/launch-model', () => ({
  AcpLaunchModel: ({
    harnessId,
    acpAgentId,
    model,
    onChange,
  }: {
    harnessId: string
    acpAgentId?: string | null
    model?: string
    onChange: (patch: { model?: string }) => void
  }) => (
    <div
      data-testid="acp-launch-model"
      data-harness-id={harnessId}
      data-acp-agent-id={acpAgentId ?? ''}
      data-model={model ?? ''}
    >
      <button type="button" onClick={() => onChange({ model: 'next-model' })}>
        Pick model
      </button>
    </div>
  ),
}))

vi.mock('../HarnessPermissionPopover', () => ({
  HarnessPermissionPopover: ({
    harnessId,
    value,
    onChange,
  }: {
    harnessId: string
    value?: string
    onChange: (mode: 'bypassPermissions') => void
  }) => (
    <button
      type="button"
      data-testid="harness-permission-popover"
      data-harness-id={harnessId}
      data-value={value ?? ''}
      onClick={() => onChange('bypassPermissions')}
    >
      Permission
    </button>
  ),
}))

function makePayload(
  type: AutomationConfirmPayload['items'][number]['agent'] extends infer A
    ? A extends { type: infer T }
      ? T
      : never
    : never,
  acpAgentId?: string,
): AutomationConfirmPayload {
  return {
    operation: 'create',
    items: [
      {
        name: 'Daily Check',
        enabled: true,
        agent: {
          type,
          ...(acpAgentId ? { acpAgentId } : {}),
          model: 'initial-model',
          permissionMode: 'default',
        },
      },
    ],
  }
}

describe('AutomationConfirmPrompt', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('renders acp antigravity without crashing and preserves acpAgentId on edit', () => {
    const onConfirm = vi.fn()
    render(
      <AutomationConfirmPrompt
        payload={makePayload('acp', 'antigravity')}
        onConfirm={onConfirm}
        onReject={vi.fn()}
      />,
    )

    const modelControl = screen.getByTestId('acp-launch-model')
    expect(modelControl.getAttribute('data-harness-id')).toBe('acp-antigravity')
    expect(modelControl.getAttribute('data-acp-agent-id')).toBe('antigravity')

    const permControl = screen.getByTestId('harness-permission-popover')
    expect(permControl.getAttribute('data-harness-id')).toBe('acp-antigravity')

    fireEvent.click(screen.getByRole('button', { name: 'Pick model' }))
    fireEvent.click(permControl)
    fireEvent.click(screen.getByRole('button', { name: /chat\.permission\.allow/ }))

    expect(onConfirm).toHaveBeenCalledWith({
      agentConfig: {
        type: 'acp',
        acpAgentId: 'antigravity',
        model: 'next-model',
        permissionMode: 'bypassPermissions',
      },
      enabled: true,
    })
  })

  it('renders acp grok-build without crashing and resolves to acp-grok', () => {
    render(
      <AutomationConfirmPrompt
        payload={makePayload('acp', 'grok-build')}
        onConfirm={vi.fn()}
        onReject={vi.fn()}
      />,
    )

    const modelControl = screen.getByTestId('acp-launch-model')
    expect(modelControl.getAttribute('data-harness-id')).toBe('acp-grok')
    expect(modelControl.getAttribute('data-acp-agent-id')).toBe('grok-build')

    const permControl = screen.getByTestId('harness-permission-popover')
    expect(permControl.getAttribute('data-harness-id')).toBe('acp-grok')
  })

  it('renders unrecognized agent type fallback without crashing', () => {
    render(
      <AutomationConfirmPrompt
        payload={makePayload('unknown-agent' as never)}
        onConfirm={vi.fn()}
        onReject={vi.fn()}
      />,
    )

    expect(screen.queryByTestId('acp-launch-model')).toBeNull()
    expect(screen.getAllByText('unknown-agent').length).toBeGreaterThan(0)
  })
})

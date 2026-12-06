import { expect, it, jest } from '@jest/globals'
import type { RemoteHarnessOption } from '@superone/shared/agent-types'
import { renderWithTheme } from '../test-render'
import { GitChips, HarnessIcon } from '../ui'
import { NewSessionLanding } from './new-session-landing'

jest.mock('../ui', () => ({
  HarnessIcon: jest.fn(() => null),
  HarnessTabs: () => null,
  ProjectSelect: () => null,
  GitChips: jest.fn(() => null),
  ProviderBrand: () => null,
}))


const options: RemoteHarnessOption[] = [
  { key: 'claude', provider: 'claude', acpAgentId: null, label: 'Claude Code' },
  { key: 'acp-grok', provider: 'acp-grok', acpAgentId: 'grok-build', label: 'Grok Build' },
  { key: 'acp-antigravity', provider: 'acp-antigravity', acpAgentId: 'antigravity', label: 'Antigravity' },
  { key: 'opencode', provider: 'opencode', acpAgentId: null, label: 'OpenCode' },
]


it.each(options)('passes the selected $label identity to the landing icon', async (option) => {
  jest.mocked(HarnessIcon).mockClear()
  await renderWithTheme(<NewSessionLanding
    provider={option.provider}
    harnessOptions={options}
    activeHarnessKey={option.key}
    onHarness={jest.fn()}
    onOpenProject={jest.fn()}
    worktreeSelection={{ kind: 'local' }}
    onWorktree={jest.fn()}
    onBranch={jest.fn()}
  />)
  expect(jest.mocked(HarnessIcon).mock.calls.map(([props]) => props)).toEqual(expect.arrayContaining([
    expect.objectContaining({
      provider: option.provider,
      acpAgentId: option.acpAgentId,
      renderLevel: 'rich',
    }),
  ]))
})

it('fills its parent so the harness mark can sit in the transcript, not against the composer', async () => {
  const view = await renderWithTheme(<NewSessionLanding
    provider="claude"
    harnessOptions={options}
    activeHarnessKey="claude"
    onHarness={jest.fn()}
    onOpenProject={jest.fn()}
    worktreeSelection={{ kind: 'local' }}
    onWorktree={jest.fn()}
    onBranch={jest.fn()}
  />)
  const scroll = view.getByTestId('new-session-landing-scroll')
  expect(scroll).toHaveStyle({ flex: 1 })
  expect(scroll.props.contentContainerStyle).toEqual(expect.objectContaining({
    flexGrow: 1,
    justifyContent: 'center',
  }))
})

it('puts only the branch / worktree chips under the project; the device lives under the title', async () => {
  jest.mocked(GitChips).mockClear()
  const onBranch = jest.fn()
  const view = await renderWithTheme(<NewSessionLanding
    provider="claude"
    harnessOptions={options}
    activeHarnessKey="claude"
    onHarness={jest.fn()}
    projectName="super-one"
    onOpenProject={jest.fn()}
    worktreeSelection={{ kind: 'local' }}
    branch="main"
    dirtyFiles={2}
    onWorktree={jest.fn()}
    onBranch={onBranch}
  />)

  expect(view.queryByTestId('landing-workspace-device-indicator')).toBeNull()
  expect(jest.mocked(GitChips).mock.calls.at(-1)?.[0]).toMatchObject({ branch: 'main', dirty: true, onBranch })
})

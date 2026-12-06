import { beforeAll, expect, it, jest } from '@jest/globals'
import { fireEvent } from '@testing-library/react-native'
import { View } from 'react-native'
import type { RemoteHarnessOption } from '@superone/shared/agent-types'
import type { MobileEnvironmentBucket } from '../multi-device-state'
import { renderWithTheme } from '../test-render'
import { HarnessIcon } from '../ui'
import { NewSessionLanding } from './new-session-landing'

jest.mock('../ui', () => ({
  HarnessIcon: jest.fn(() => null),
  HarnessTabs: () => null,
  ProjectSelect: () => null,
  GitChips: () => null,
  ProviderBrand: () => null,
}))

beforeAll(() => {
  const measure = View.prototype.measureInWindow as jest.Mock<typeof View.prototype.measureInWindow>
  measure.mockImplementation((callback: (x: number, y: number, width: number, height: number) => void) => callback(90, 320, 170, 32))
})

const options: RemoteHarnessOption[] = [
  { key: 'claude', provider: 'claude', acpAgentId: null, label: 'Claude Code' },
  { key: 'acp-grok', provider: 'acp-grok', acpAgentId: 'grok-build', label: 'Grok Build' },
  { key: 'acp-antigravity', provider: 'acp-antigravity', acpAgentId: 'antigravity', label: 'Antigravity' },
  { key: 'opencode', provider: 'opencode', acpAgentId: null, label: 'OpenCode' },
]

const remoteBucket: MobileEnvironmentBucket = {
  environmentId: 'env-linux',
  connectionId: 'conn-linux',
  label: 'Linux Builder',
  kind: 'cli-node',
  connection: 'connected',
  activePath: 'lan',
  isLocalHost: false,
  projectsStatus: 'ready',
  projects: [],
}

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

it('renders unified WorkspaceDeviceIndicator and passes measured anchor rect to onOpenWorkspaceDevice on press', async () => {
  const onOpenWorkspaceDevice = jest.fn()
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
    onBranch={jest.fn()}
    multiHostVisible
    activeEnvironment={remoteBucket}
    onOpenWorkspaceDevice={onOpenWorkspaceDevice}
  />)

  const indicator = view.getByTestId('landing-workspace-device-indicator')
  expect(indicator).toHaveStyle({
    borderWidth: 0,
    backgroundColor: 'transparent',
    borderRadius: 8,
  })
  expect(indicator).not.toHaveStyle({ borderRadius: 999 })
  expect(view.getByTestId('landing-workspace-device-indicator-env-name')).toHaveTextContent('Linux Builder')
  expect(view.getByTestId('landing-workspace-device-indicator-location')).toHaveTextContent('main')
  expect(view.getByTestId('landing-workspace-device-indicator-dirty-dot')).toBeTruthy()
  expect(view.getByTestId('landing-workspace-device-indicator-chevron')).toBeTruthy()

  await fireEvent.press(indicator)
  expect(onOpenWorkspaceDevice).toHaveBeenCalledTimes(1)
  expect(onOpenWorkspaceDevice).toHaveBeenCalledWith(
    expect.objectContaining({ width: 170, height: 32 }),
  )
})

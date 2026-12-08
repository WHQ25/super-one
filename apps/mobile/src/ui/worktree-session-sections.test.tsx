import { expect, jest, test } from '@jest/globals'
import { fireEvent, screen, waitFor } from '@testing-library/react-native'
import type { GitDirtyStatus, WorktreeAssignResult, WorktreeHandoffResult } from '@superone/shared/agent-types'
import { renderWithTheme } from '../test-render'
import { ForkToWorktreeSection, WorktreeSessionBody } from './worktree-session-sections'

const DIRTY: GitDirtyStatus = { files: 2, insertions: 5, deletions: 1 }

function renderBody(overrides: Partial<Parameters<typeof WorktreeSessionBody>[0]> = {}) {
  const props = {
    worktreePath: '/repo/.worktrees/x',
    label: 'abc1234',
    detached: true,
    dirty: null,
    branches: ['main', 'feat/taken'],
    checkedOutBranches: ['main'],
    onAssignBranch: jest.fn(async (): Promise<WorktreeAssignResult> => ({ ok: true, branch: 'feat/new' })),
    loadHandoffPreview: jest.fn(async (): Promise<GitDirtyStatus | null> => null),
    onHandoff: jest.fn(async (): Promise<WorktreeHandoffResult> => ({ ok: true })),
    onDone: jest.fn(),
    ...overrides,
  }
  return { props, view: renderWithTheme(<WorktreeSessionBody {...props} />) }
}

test('fork carries local changes by default, and the choice can be dropped', async () => {
  const onFork = jest.fn()
  await renderWithTheme(<ForkToWorktreeSection dirty={DIRTY} onFork={onFork} />)

  await fireEvent.press(screen.getByRole('button', { name: 'Fork Session' }))
  expect(onFork).toHaveBeenLastCalledWith(true)
  await fireEvent.press(screen.getByRole('checkbox', { name: 'Carry Local Changes' }))
  await fireEvent.press(screen.getByRole('button', { name: 'Fork Session' }))
  expect(onFork).toHaveBeenLastCalledWith(false)
})

test('a clean checkout has nothing to carry, so the fork offers no choice', async () => {
  await renderWithTheme(<ForkToWorktreeSection dirty={{ files: 0, insertions: 0, deletions: 0 }} onFork={jest.fn()} />)
  expect(screen.queryByRole('checkbox')).toBeNull()
})

test('a detached worktree refuses a branch name that is taken before sending it', async () => {
  const { props, view } = renderBody()
  await view

  await fireEvent.changeText(screen.getByLabelText('Branch Name'), 'main')
  expect(screen.getByText('That branch is checked out in another worktree')).toBeTruthy()
  await fireEvent.changeText(screen.getByLabelText('Branch Name'), 'feat/taken')
  expect(screen.getByText('That branch already exists')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Assign Branch' })).toBeDisabled()

  await fireEvent.changeText(screen.getByLabelText('Branch Name'), 'feat/new')
  await fireEvent.press(screen.getByRole('button', { name: 'Assign Branch' }))
  await waitFor(() => expect(props.onDone).toHaveBeenCalledTimes(1))
  expect(props.onAssignBranch).toHaveBeenCalledWith('feat/new')
})

test('a worktree on a branch has no branch to assign', async () => {
  await renderBody({ label: 'feat/a', detached: false }).view
  expect(screen.queryByLabelText('Branch Name')).toBeNull()
})

test('handoff waits for something to hand off, and says why it failed in place', async () => {
  const loadHandoffPreview = jest.fn(async () => DIRTY)
  const onHandoff = jest.fn(async (): Promise<WorktreeHandoffResult> => ({ ok: false, reason: 'local-dirty' }))
  const { props, view } = renderBody({ label: 'feat/a', detached: false, loadHandoffPreview, onHandoff })
  await view

  const button = screen.getByRole('button', { name: 'Hand Off' })
  await waitFor(() => expect(button).toBeEnabled())
  // The preview differs from the header's dirty stat, so its wider scope is spelled out.
  expect(screen.getByText(/Will carry/)).toBeTruthy()
  await fireEvent.press(button)
  expect(await screen.findByText('The main checkout has uncommitted changes. Commit or stash them first.')).toBeTruthy()
  expect(props.onDone).not.toHaveBeenCalled()
})

test('handoff stays disabled when the worktree has no changes', async () => {
  const loadHandoffPreview = jest.fn(async () => null)
  await renderBody({ loadHandoffPreview }).view
  await waitFor(() => expect(loadHandoffPreview).toHaveBeenCalledTimes(1))
  expect(screen.getByRole('button', { name: 'Hand Off' })).toBeDisabled()
})

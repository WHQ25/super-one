import { expect, jest, test } from '@jest/globals'
import { act, fireEvent, screen } from '@testing-library/react-native'
import { renderWithTheme } from '../test-render'
import { WorkDirChip } from './work-dir-chip'

const LONG = 'feat/optimize-skill-and-prompt-for-agent-collaboration-handoff'
const noop = () => {}

test('a pending plan reads as one sentence to screen readers but keeps its name as a separate unit', async () => {
  // The prefix and the value group are siblings so the value group can drop
  // to its own line as a whole when the name is long.
  await renderWithTheme(<WorkDirChip selection={{ kind: 'create', baseBranch: LONG, mode: 'detach', branchName: '', carryLocalChanges: false }}
    onOpen={noop} />)

  expect(screen.getByLabelText(`Create Worktree From ${LONG}`)).toBeTruthy()
  expect(screen.getByText('Create Worktree From')).toBeTruthy()
  expect(screen.getByText(LONG)).toHaveStyle({ flexShrink: 1 })
})

test('the main checkout is one chip naming its branch, and it opens the one Local / Worktree menu', async () => {
  const onOpen = jest.fn()
  await renderWithTheme(<WorkDirChip selection={{ kind: 'local' }} branch="main" dirty onOpen={onOpen} />)

  expect(screen.getAllByRole('button')).toHaveLength(1)
  expect(screen.getByText('main')).toBeTruthy()
  expect(screen.getByLabelText('Uncommitted Changes')).toBeTruthy()
  await act(async () => { fireEvent.press(screen.getByLabelText('Local: main')) })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 80)) })
  expect(onOpen).toHaveBeenCalledTimes(1)
})

test('a checkout without a branch reads Local, and a started session cannot open the menu', async () => {
  const onOpen = jest.fn()
  await renderWithTheme(<WorkDirChip selection={{ kind: 'local' }} locked onOpen={onOpen} />)

  const chip = screen.getByLabelText('Local')
  expect(chip).toBeDisabled()
  await act(async () => { fireEvent.press(chip) })
  expect(onOpen).not.toHaveBeenCalled()
})

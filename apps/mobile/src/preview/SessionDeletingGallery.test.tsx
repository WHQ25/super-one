import { afterEach, beforeEach, expect, jest, test } from '@jest/globals'
import { act, fireEvent, screen } from '@testing-library/react-native'
import { renderWithTheme } from '../test-render'
import { SessionDeletingGallery } from './SessionDeletingGallery'

beforeEach(() => { jest.useFakeTimers() })
afterEach(() => { jest.useRealTimers() })

test('shows the deleting glyph on pinned and selected rows, then drops a row the host deleted', async () => {
  await renderWithTheme(<SessionDeletingGallery width={240} />)
  expect(screen.getAllByTestId('session-deleting')).toHaveLength(2)
  expect(screen.getAllByRole('progressbar', { name: 'Deleting' })).toHaveLength(2)

  await act(async () => { fireEvent.press(screen.getByRole('button', { name: 'Delete (succeeds)' })) })
  expect(screen.getAllByTestId('session-deleting')).toHaveLength(3)
  await act(async () => { jest.advanceTimersByTime(1_200) })
  expect(screen.queryByText('Delete this remote session')).toBeNull()
})

test('restores the row when the host fails', async () => {
  await renderWithTheme(<SessionDeletingGallery width={240} />)
  await act(async () => { fireEvent.press(screen.getByRole('button', { name: 'Delete (fails)' })) })
  expect(screen.getAllByTestId('session-deleting')).toHaveLength(3)
  await act(async () => { jest.advanceTimersByTime(1_200) })
  expect(screen.getAllByTestId('session-deleting')).toHaveLength(2)
  expect(screen.getByText('Delete this remote session')).toBeTruthy()
})

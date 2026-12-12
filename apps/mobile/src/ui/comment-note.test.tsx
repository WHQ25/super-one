import { expect, jest, test } from '@jest/globals'
import { act, fireEvent, screen } from '@testing-library/react-native'
import { stickyForIndex } from '@superone/ui/lib/annotations/sticky-palette'
import { renderWithTheme } from '../test-render'
import { CommentNoteEditor, type CommentNote } from './comment-note'

const PINK = stickyForIndex(1)

function mount(note: CommentNote) {
  const calls = { onSave: jest.fn(), onDelete: jest.fn(), onDismiss: jest.fn() }
  return { calls, render: () => renderWithTheme(<CommentNoteEditor note={note} swatch={PINK} {...calls} />, 'light', 'zh') }
}

test('writes in the pin color and saves trimmed text when the user taps outside', async () => {
  const { calls, render } = mount({ quote: 'passage', text: '' })
  await render()
  expect(screen.getByTestId('comment-note-quote')).toHaveTextContent('passage')
  expect(screen.getByTestId('comment-note-input')).toHaveStyle({ color: PINK.text })
  await act(async () => { fireEvent.changeText(screen.getByTestId('comment-note-input'), '  为什么？ ') })
  await act(async () => { fireEvent.press(screen.getByTestId('comment-note-scrim')) })
  expect(calls.onSave).toHaveBeenCalledWith('为什么？')
})

test('an empty new note is not kept, and its X cancels', async () => {
  const { calls, render } = mount({ quote: 'passage', text: '' })
  await render()
  await act(async () => { fireEvent.press(screen.getByTestId('comment-note-scrim')) })
  await act(async () => { fireEvent.press(screen.getByLabelText('取消')) })
  expect(calls.onDismiss).toHaveBeenCalledTimes(2)
  expect(calls.onSave).not.toHaveBeenCalled()
  expect(calls.onDelete).not.toHaveBeenCalled()
})

test('a saved note deletes from its X, and leaving it empty deletes it too', async () => {
  const { calls, render } = mount({ id: 'c1', quote: 'passage', text: 'why' })
  await render()
  await act(async () => { fireEvent.press(screen.getByLabelText('删除评论')) })
  await act(async () => { fireEvent.changeText(screen.getByTestId('comment-note-input'), ' ') })
  await act(async () => { fireEvent.press(screen.getByTestId('comment-note-scrim')) })
  expect(calls.onDelete).toHaveBeenCalledTimes(2)
  expect(calls.onSave).not.toHaveBeenCalled()
})

import { beforeAll, expect, jest, test } from '@jest/globals'
import { View } from 'react-native'
import { act, fireEvent, screen } from '@testing-library/react-native'
import { renderWithTheme } from '../test-render'
import { EMPTY_COMPOSER_QUOTES } from '../composer-quotes'
import { PREVIEW_QUOTES } from '../preview/CommentsGallery'
import { ComposerQuoteChips } from './composer-quote-chips'
import { CommentNoteSheet } from './comment-note-sheet'

jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) }))

// The comments list anchors on the chip's measured frame; the host mock measures nothing.
beforeAll(() => {
  const proto = View.prototype as unknown as { measureInWindow: jest.Mock<(cb: (x: number, y: number, w: number, h: number) => void) => void> }
  proto.measureInWindow.mockImplementation((callback) => callback(20, 300, 80, 32))
})

function chips(overrides: Partial<Parameters<typeof ComposerQuoteChips>[0]> = {}) {
  const props = { quotes: PREVIEW_QUOTES, onRemoveSelection: jest.fn(), onOpenComment: jest.fn(), onRemoveComment: jest.fn(), onClearComments: jest.fn(), ...overrides }
  return { props, ui: <ComposerQuoteChips {...props} /> }
}

test('quote chips remove one selection, clear the comments, and open a comment from the list', async () => {
  const { props, ui } = chips()
  await renderWithTheme(ui)
  await act(async () => { fireEvent.press(screen.getByLabelText('Remove Quote: src/auth/session.ts:L42-44')) })
  expect(props.onRemoveSelection).toHaveBeenCalledWith(1)
  await act(async () => { fireEvent.press(screen.getByLabelText('Remove Comments')) })
  expect(props.onClearComments).toHaveBeenCalledTimes(1)
  await act(async () => { fireEvent.press(screen.getByLabelText('3 comments')) })
  await act(async () => { fireEvent.press(screen.getByTestId('composer-comment-2')) })
  expect(props.onOpenComment).toHaveBeenCalledWith('c3')
})

test('no quotes leave no strip', async () => {
  const { ui } = chips({ quotes: EMPTY_COMPOSER_QUOTES })
  await renderWithTheme(ui)
  expect(screen.queryByTestId('composer-quote-chips')).toBeNull()
})

test('a new note saves trimmed text and cancels without saving', async () => {
  const onSave = jest.fn(); const onDismiss = jest.fn(); const onDelete = jest.fn()
  await renderWithTheme(<CommentNoteSheet note={{ quote: 'passage', text: '' }} onSave={onSave} onDismiss={onDismiss} onDelete={onDelete} />, 'light', 'zh')
  expect(screen.getByText('passage')).toBeTruthy()
  expect(screen.getByTestId('prompt-approve')).toBeDisabled()
  await act(async () => { fireEvent.changeText(screen.getByTestId('comment-note-input'), '  为什么？ ') })
  await act(async () => { fireEvent.press(screen.getByTestId('prompt-approve')) })
  expect(onSave).toHaveBeenCalledWith('为什么？')
  await act(async () => { fireEvent.press(screen.getByTestId('prompt-reject')) })
  expect(onDismiss).toHaveBeenCalledTimes(1)
  expect(onDelete).not.toHaveBeenCalled()
})

test('a saved note deletes, and saving it empty deletes it too', async () => {
  const onSave = jest.fn(); const onDelete = jest.fn()
  await renderWithTheme(<CommentNoteSheet note={{ id: 'c1', quote: 'passage', text: 'why' }} onSave={onSave} onDismiss={jest.fn()} onDelete={onDelete} />)
  expect(screen.getByText('Delete Comment')).toBeTruthy()
  await act(async () => { fireEvent.changeText(screen.getByTestId('comment-note-input'), ' ') })
  await act(async () => { fireEvent.press(screen.getByTestId('prompt-approve')) })
  expect(onDelete).toHaveBeenCalledTimes(1)
  expect(onSave).not.toHaveBeenCalled()
})

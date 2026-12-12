import { beforeAll, expect, jest, test } from '@jest/globals'
import { View } from 'react-native'
import { act, fireEvent, screen } from '@testing-library/react-native'
import { renderWithTheme } from '../test-render'
import { EMPTY_COMPOSER_QUOTES } from '../composer-quotes'
import { PREVIEW_QUOTES } from '../preview/CommentsGallery'
import { ComposerQuoteChips } from './composer-quote-chips'

jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) }))

// The comments list anchors on the chip's measured frame; the host mock measures nothing.
beforeAll(() => {
  const proto = View.prototype as unknown as { measureInWindow: jest.Mock<(cb: (x: number, y: number, w: number, h: number) => void) => void> }
  proto.measureInWindow.mockImplementation((callback) => callback(20, 300, 80, 32))
})

function chips(overrides: Partial<Parameters<typeof ComposerQuoteChips>[0]> = {}) {
  const props = { quotes: PREVIEW_QUOTES, onRemoveSelection: jest.fn(), onClearSelections: jest.fn(), onOpenComment: jest.fn(), onRemoveComment: jest.fn(), onClearComments: jest.fn(), ...overrides }
  return { props, ui: <ComposerQuoteChips {...props} /> }
}

test('quote chips group multiple selections like desktop, remove one selection, clear all, and open a comment', async () => {
  const { props, ui } = chips()
  await renderWithTheme(ui)
  await act(async () => { fireEvent.press(screen.getByLabelText('2 quotes')) })
  await act(async () => { fireEvent.press(screen.getByLabelText('Remove Quote: session.ts L42-L44')) })
  expect(props.onRemoveSelection).toHaveBeenCalledWith(1)
  await act(async () => { fireEvent.press(screen.getByLabelText('Close 2 quoted selections')) })
  await act(async () => { fireEvent.press(screen.getByLabelText('Remove Quotes')) })
  expect(props.onClearSelections).toHaveBeenCalledTimes(1)
  await act(async () => { fireEvent.press(screen.getByLabelText('Remove Comments')) })
  expect(props.onClearComments).toHaveBeenCalledTimes(1)
  await act(async () => { fireEvent.press(screen.getByLabelText('3 comments')) })
  await act(async () => { fireEvent.press(screen.getByTestId('composer-comment-2')) })
  expect(props.onOpenComment).toHaveBeenCalledWith('c3')
})

test('single file quote renders filename and line range like desktop', async () => {
  const { props, ui } = chips({
    quotes: { userSelections: ['src/auth/session.ts:L42-L44\nconst token = await refresh()'], replyComments: [] },
  })
  await renderWithTheme(ui)
  expect(screen.getByLabelText('session.ts L42-L44')).toBeTruthy()
  await act(async () => { fireEvent.press(screen.getByLabelText('Remove Quote: session.ts L42-L44')) })
  expect(props.onClearSelections).toHaveBeenCalledTimes(1)
})

test('no quotes leave no strip', async () => {
  const { ui } = chips({ quotes: EMPTY_COMPOSER_QUOTES })
  await renderWithTheme(ui)
  expect(screen.queryByTestId('composer-quote-chips')).toBeNull()
})

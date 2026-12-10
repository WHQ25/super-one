/** @vitest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeAll, expect, it } from 'vitest'
import i18n from 'i18next'

let stories: typeof import('./ChatComposerShell.stories')
beforeAll(async () => {
  // jsdom has no FontFaceSet; the editor waits for browser font metrics.
  Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: Promise.resolve() } })
  // jsdom has no Range geometry; ProseMirror measures the caret in a text draft to scroll it into view.
  Range.prototype.getClientRects ??= () => ({ length: 0, item: () => null, [Symbol.iterator]: function* () {} }) as unknown as DOMRectList
  Range.prototype.getBoundingClientRect ??= () => new DOMRect(0, 0, 0, 0)
  stories = await import('./ChatComposerShell.stories')
  window.app.collaborationMailbox = { list: async () => [], onChanged: () => () => {} }
}, 60_000)

it.each([
  ['en', false, 'PasteOnlyDraft'],
  ['en', true, 'PasteOnlyDraftDark'],
  ['zh', false, 'PasteOnlyDraftChinese'],
  ['zh', true, 'PasteOnlyDraftNarrow'],
] as const)('restores a paste-only draft after reopening the composer (%s, dark=%s, %s)', async (locale, dark, name) => {
  const previousLocale = i18n.language
  const previousDark = document.documentElement.classList.contains('dark')
  await i18n.changeLanguage(locale)
  document.documentElement.classList.toggle('dark', dark)
  const view = render(stories[name].render!({ showTodoPopup: false }, {} as never))
  try {
    const expectPaste = () => expect(view.container.querySelector('[data-paste-chip]')).not.toBeNull()
    await waitFor(expectPaste)
    fireEvent.click(screen.getByRole('button', { name: 'Reopen composer' }))
    await waitFor(expectPaste)
  } finally {
    view.unmount()
    document.documentElement.classList.toggle('dark', previousDark)
    await i18n.changeLanguage(previousLocale)
  }
})

/** Bridge calls the control banners and a reopened composer make that jsdom's mock lacks; returns the restore. */
function stubEnvironment(): () => void {
  const environment = window.environment
  window.environment = { ...environment, callSession: async () => null, listItems: async () => [],
    onScheduledSendChanged: () => () => {}, onStatusEvent: () => () => {}, onProjectsChanged: () => () => {} } as unknown as typeof environment
  return () => { window.environment = environment }
}

it('names a phone-link device driving a local session and gives the session back on Disconnect', async () => {
  const restore = stubEnvironment()
  const view = render(stories.HeldByPhoneLinkDevice.render!({ showTodoPopup: false }, {} as never))
  try {
    await screen.findByText(i18n.t('chat.remoteController.controlling', { label: 'Studio Mac' }))
    fireEvent.click(screen.getByRole('button', { name: i18n.t('chat.remoteController.disconnect') }))
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull())
  } finally {
    view.unmount()
    restore()
  }
})

it('names a phone routed through this computer to a remote session and offers Disconnect', async () => {
  const restore = stubEnvironment()
  const view = render(stories.RoutedPhoneDisconnectError.render!({ showTodoPopup: false }, {} as never))
  try {
    await screen.findByText(i18n.t('chat.remoteController.controlling', { label: 'Studio Mac' }))
    fireEvent.click(screen.getByRole('button', { name: i18n.t('chat.remoteController.disconnect') }))
    // The routed lease could not be ended, so the banner stays and says why.
    await screen.findByText(i18n.t('chat.remoteController.disconnectFailed', { message: 'The other computer is offline.' }))
    expect(screen.getByRole('status')).toBeTruthy()
  } finally {
    view.unmount()
    restore()
  }
})

it.each(['ImageEditStaged', 'ImageEditStagedNarrow'] as const)('keeps an image edit\'s inline chips after reopening the composer (%s)', async (name) => {
  const view = render(stories[name].render!({ showTodoPopup: false }, {} as never))
  try {
    const expectChips = () => expect(view.container.querySelectorAll('[data-testid="image-edit-chip"]')).toHaveLength(3)
    await waitFor(expectChips)
    expect(view.container.querySelector('[data-image-edit]')?.closest('[data-chat-input-editor]')).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Reopen composer' }))
    await waitFor(expectChips)
  } finally {
    view.unmount()
  }
})

import Placeholder from '@tiptap/extension-placeholder'
import StarterKit from '@tiptap/starter-kit'

export const COMPOSER_EDITOR_ATTRIBUTES = {
  class: 'w-full min-h-9 max-h-30 overflow-y-auto text-sm leading-6 outline-none text-foreground',
  'data-chat-input-editor': 'true',
} as const

export function createComposerBaseExtensions(
  getPlaceholder: () => string,
  options?: { showOnlyWhenEditable?: boolean },
) {
  return [
    StarterKit.configure({
      heading: false,
      blockquote: false,
      bulletList: false,
      orderedList: false,
      codeBlock: false,
      horizontalRule: false,
      listItem: false,
      code: false,
      bold: false,
      italic: false,
      strike: false,
      link: false,
      underline: false,
      dropcursor: false,
    }),
    Placeholder.configure({
      placeholder: getPlaceholder,
      showOnlyWhenEditable: options?.showOnlyWhenEditable ?? true,
    }),
  ]
}

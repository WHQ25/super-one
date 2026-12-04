import type { CodeHighlighterPlugin } from '@streamdown/code'

/** Each plugin shows a single appearance, so its light and dark slots hold the same theme. */
export const CODE_THEMES = {
  dark: ['github-dark', 'github-dark'],
  light: ['github-light', 'github-light'],
} satisfies Record<string, ReturnType<CodeHighlighterPlugin['getThemes']>>

export type CodeTheme = keyof typeof CODE_THEMES
export type CodeHighlightResult = NonNullable<ReturnType<CodeHighlighterPlugin['highlight']>>

export interface CodeHighlightRequest {
  id: number
  theme: CodeTheme
  code: string
  language: string
}

export type CodeHighlightResponse =
  | { id: number; ok: true; result: CodeHighlightResult }
  | { id: number; ok: false }

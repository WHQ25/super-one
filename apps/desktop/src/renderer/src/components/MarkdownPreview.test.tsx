/** @vitest-environment jsdom */

import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { FileContentView } from './MarkdownPreview'

const theme = vi.hoisted(() => ({ dark: false }))
vi.mock('@/hooks/use-is-dark', () => ({ useIsDark: () => theme.dark }))
vi.mock('@/components/chat/chat-shared', () => {
  const plugin = (color: string) => ({
    supportsLanguage: () => true,
    getThemes: () => [color],
    highlight: ({ code }: { code: string }) => ({ tokens: [[{ content: code, color }]] }),
  })
  return { codePlugin: plugin('white'), codePluginLight: plugin('black') }
})

afterEach(cleanup)

it('refreshes file tokens on theme changes and same-length edits', () => {
  const { rerender, getByText } = render(<FileContentView code="abc" language="js" />)
  expect(getByText('abc').style.color).toBe('black')
  theme.dark = true
  rerender(<FileContentView code="abc" language="js" />)
  expect(getByText('abc').style.color).toBe('white')
  rerender(<FileContentView code="xyz" language="js" />)
  expect(getByText('xyz').style.color).toBe('white')
})

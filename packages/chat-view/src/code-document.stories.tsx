import type { Meta, StoryObj } from '@storybook/react-vite'
import { CODE_HIGHLIGHT_MAX_CHARS, CodeDocumentContent } from './CodeDocumentView'

const SOURCE = `import { useState } from 'react'

/** A counter that never goes below zero. */
export function Counter({ start = 0 }: { start?: number }) {
  const [count, setCount] = useState(start)
  return (
    <button onClick={() => setCount((value) => Math.max(0, value + 1))}>
      Clicked {count} times
    </button>
  )
}
`

/**
 * A text file as the phone's file preview lists it (`code-document` view
 * mode): numbered rows the desktop's selection quoting reads, the cited line
 * marked and scrolled to.
 */
const meta = {
  title: 'Chat/Portable/CodeDocumentContent',
  component: CodeDocumentContent,
  parameters: { layout: 'fullscreen' },
  decorators: [(Story) => <div className="h-[640px] w-[390px] overflow-auto"><Story /></div>],
  args: {
    document: { text: SOURCE, path: '/Users/me/proj/src/Counter.tsx', line: 5 },
    scheme: 'dark' as const,
  },
  render: (args, context) => (
    <CodeDocumentContent {...args} scheme={context.globals.theme === 'light' ? 'light' : args.scheme} />
  ),
} satisfies Meta<typeof CodeDocumentContent>

export default meta
type Story = StoryObj<typeof meta>

export const Cited: Story = { name: 'Highlighted · cited line' }

export const Empty: Story = {
  name: 'Empty file',
  args: { document: { text: '', path: '/Users/me/proj/.gitkeep' } },
}

export const UnknownGrammar: Story = {
  name: 'Unknown grammar · plain',
  args: { document: { text: 'MIT License\n\nCopyright (c) 2026\n', path: '/Users/me/proj/LICENSE' } },
}

export const LongContent: Story = {
  name: 'Long content · long lines scroll sideways, cited line far down',
  args: {
    document: {
      path: '/Users/me/proj/src/routes.ts',
      line: 180,
      text: Array.from({ length: 240 }, (_, i) => `export const route${i + 1} = '/api/v1/${'segment/'.repeat(i % 7 + 1)}${i + 1}' // ${'note '.repeat(6)}`).join('\n'),
    },
  },
}

export const TooLargeToHighlight: Story = {
  name: 'Over the highlight cap · plain',
  args: {
    document: {
      path: '/Users/me/proj/dist/bundle.js',
      text: 'const x = 1\n'.repeat(Math.ceil(CODE_HIGHLIGHT_MAX_CHARS / 12) + 1),
    },
  },
}

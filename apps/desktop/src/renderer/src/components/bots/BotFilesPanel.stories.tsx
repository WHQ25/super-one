import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, userEvent, within } from 'storybook/test'
import { BotFilesPanel } from './BotFilesPanel'
import { botApiFixture } from './bot-api-fixture'
import { botFixture } from '../sidebar/bot-fixtures'

const SOUL = '# CI Watcher\n\nYou keep the main branch green.\n'
const note = (description: string, extra: Partial<{ deprecated: boolean; parsed: boolean; title: string }> = {}) => ({
  text: `---\ntype: Note\ndescription: ${description}\n---\nBody.\n`,
  view: { title: extra.title ?? description, description, deprecated: extra.deprecated ?? false, parsed: extra.parsed ?? true },
})

const meta = {
  title: 'Settings/Bots/BotFilesPanel',
  component: BotFilesPanel,
  render: (args) => <div className="@container max-w-3xl bg-background p-3"><BotFilesPanel {...args} /></div>,
} satisfies Meta<typeof BotFilesPanel>

export default meta
type Story = StoryObj<typeof meta>

export const Empty: Story = { args: { botId: 'bot-ci', api: botApiFixture([botFixture()]) } }

export const ManyNotes: Story = {
  args: {
    botId: 'bot-ci',
    api: botApiFixture([botFixture()], {
      soul: SOUL,
      notes: Object.fromEntries(Array.from({ length: 18 }, (_, i) => [`note-${i}.md`, note(`What the bot learned, item ${i}.`)])),
    }),
  },
}

export const GroupedFolders: Story = {
  args: {
    botId: 'bot-ci',
    api: botApiFixture([botFixture()], {
      soul: SOUL,
      notes: {
        'release-checklist.md': note('Steps to cut a release.'),
        'browser/github.com/login.md': note('Sign in with the passkey.'),
        'browser/github.com/actions.md': note('Where CI logs live.'),
        'computer/macos/com.apple.Notes/export.md': note('Export a note as PDF.'),
        'projects/github.com-acme-app-1a2b3c4d/build.md': note('The build needs bun 1.4.'),
      },
    }),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(await canvas.findByRole('button', { name: /browser\/github\.com\// }))
    await expect(canvas.getByText('login.md')).toBeVisible()
  },
}

const siteNote = { 'browser/github.com/login.md': note('Sign in with the passkey.') }
const openSiteNote = async (canvasElement: HTMLElement) => {
  const canvas = within(canvasElement)
  await userEvent.click(await canvas.findByRole('button', { name: /browser\/github\.com\// }))
  await userEvent.click(canvas.getByRole('button', { name: /login\.md/ }))
  return canvas
}

/** A site note can be copied into the machine's store; a top-level or project note cannot. */
export const CopySiteNoteToMachine: Story = {
  args: { botId: 'bot-ci', api: botApiFixture([botFixture()], { notes: { ...siteNote, 'release-checklist.md': note('Steps to cut a release.') } }) },
  play: async ({ canvasElement }) => {
    const canvas = await openSiteNote(canvasElement)
    const copy = await canvas.findByRole('button', { name: /Copy to This Machine/ })
    await expect(copy).toBeEnabled()
    await userEvent.click(copy)
    await userEvent.click(canvas.getByRole('button', { name: /release-checklist\.md/ }))
    await expect(canvas.queryByRole('button', { name: /Copy to This Machine/ })).toBeNull()
  },
}

export const CopyToMachineFails: Story = {
  args: { botId: 'bot-ci', api: botApiFixture([botFixture()], { notes: siteNote, copyError: 'The note needs a description in its frontmatter before it can be copied.' }) },
  play: async ({ canvasElement }) => {
    const canvas = await openSiteNote(canvasElement)
    await userEvent.click(await canvas.findByRole('button', { name: /Copy to This Machine/ }))
  },
}

/** A note that cannot be read leaves an empty, locked editor: the previous file's text is never saved over it. */
export const NoteReadFails: Story = {
  args: {
    botId: 'bot-ci',
    api: (() => {
      const api = botApiFixture([botFixture()], { soul: SOUL, notes: { 'release-checklist.md': note('Steps to cut a release.') } })
      return { ...api, readFile: async (botId, file) => { if (file.kind === 'note') throw new Error('The note could not be read.'); return api.readFile(botId, file) } }
    })(),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(await canvas.findByRole('button', { name: /release-checklist\.md/ }))
    const editor = await canvas.findByRole('textbox')
    await expect(editor).toBeDisabled()
    await expect(editor).toHaveValue('')
    await expect(canvas.getByRole('button', { name: /Save/ })).toBeDisabled()
  },
}

export const NoteWithoutFrontmatter: Story = {
  args: {
    botId: 'bot-ci',
    api: botApiFixture([botFixture()], { notes: { 'scratch.md': { text: 'Just text.\n', view: { title: 'scratch', description: '', deprecated: false, parsed: false } } } }),
  },
}

export const DeprecatedNote: Story = {
  args: {
    botId: 'bot-ci',
    api: botApiFixture([botFixture()], { notes: { 'old-flow.md': note('How releases used to work.', { deprecated: true }), 'new-flow.md': note('How releases work now.') } }),
  },
}

export const LongSoul: Story = {
  args: {
    botId: 'bot-ci',
    api: botApiFixture([botFixture()], { soul: Array.from({ length: 120 }, (_, i) => `- Rule ${i}: keep it short and specific.`).join('\n') }),
  },
}

export const Narrow: Story = {
  args: GroupedFolders.args,
  render: (args) => <div className="@container w-80 bg-background p-2"><BotFilesPanel {...args} /></div>,
}

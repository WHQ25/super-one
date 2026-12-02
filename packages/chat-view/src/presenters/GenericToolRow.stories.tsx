import type { Meta, StoryObj } from '@storybook/react-vite'
import { GenericToolRowPresenter, type GenericToolRowPorts } from './GenericToolRow'

const ports: GenericToolRowPorts = {
  cwd: '/tmp/proj',
  homedir: '/Users/me',
  stallLevel: 'normal',
  renderFileChip: ({ name }) => name,
  renderFileDiff: () => null,
  renderArtifactLink: ({ url, label }) => <a href={url}>{label}</a>,
  renderCount: (value) => value,
  renderJson: (text) => text,
  renderQuestionPreview: ({ content }) => content,
}

const meta = {
  title: 'Tool UI/General/GenericToolRow',
  component: GenericToolRowPresenter,
  args: {
    toolName: 'Bash',
    input: '{"command":"rm -rf build"}',
    status: 'complete',
    allowExpand: true,
    autoExpandFileDiffs: false,
    ports,
  },
} satisfies Meta<typeof GenericToolRowPresenter>

export default meta
type Story = StoryObj<typeof meta>

export const AutoDeny: Story = {
  args: {
    isError: true,
    result: 'Tool `Bash` was not executed: Auto mode blocked this action (shell)',
  },
}

export const DeniedPrefix: Story = {
  args: {
    result: '[denied] User denied permission',
  },
}

export const DeniedWithReason: Story = {
  name: 'Denied with a reason · expanded',
  // The header only says it was denied; the reason sits at the bottom of the expanded row.
  args: {
    isError: true,
    result: '[denied] Keep the build folder, the release script still reads it.',
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByText('Denied'))
  },
}

export const Error: Story = {
  args: {
    isError: true,
    result: 'command exited 1',
  },
}

export const AskedQuestion: Story = {
  name: 'Asked question · harness title stays out of the header',
  args: {
    toolName: 'AskUserQuestion',
    status: 'complete',
    defaultExpanded: true,
    toolSummary: 'Ask: Which layout should the phone keep using?',
    input: JSON.stringify({
      questions: [{
        question: 'Which layout should the phone keep using?',
        header: 'Layout',
        options: [{ label: 'Compact' }, { label: 'Comfortable' }],
      }],
      answers: { 'Which layout should the phone keep using?': 'Compact' },
    }),
    result: '"Which layout should the phone keep using?"="Compact"',
    ports: { ...ports, preferSentSummary: true },
  },
}

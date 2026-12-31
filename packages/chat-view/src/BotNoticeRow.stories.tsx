import type { Meta, StoryObj } from '@storybook/react-vite'
import type { BotNoticeMeta } from '@superone/shared/bot'
import { PortableMessage } from './PortableMessage'
import { BotLearnedRow } from './presenters/BotNoticeRow'

type Learned = Extract<BotNoticeMeta, { kind: 'learned' }>
const learned = (notes: Learned['notes']): Learned => ({ kind: 'learned', botId: 'bot-ci', notes })

/** The row a self-learning review leaves in the Home Thread, rendered the way a transcript shows it. */
const meta = {
  title: 'Chat/BotLearnedRow',
  component: BotLearnedRow,
  parameters: { layout: 'padded' },
  render: ({ meta: notice }, context) => (
    <PortableMessage
      message={{ id: 'learned', role: 'assistant', status: 'complete', providerId: 'system', createdAt: new Date().toISOString(), content: [{ type: 'text', text: 'Learned' }], metadata: { botNotice: notice } }}
      scheme={context.globals.theme ?? 'light'}
      pendingPermission={null}
    />
  ),
  decorators: [(Story) => <div className="w-[28rem]"><Story /></div>],
} satisfies Meta<typeof BotLearnedRow>

export default meta
type Story = StoryObj<typeof meta>

export const OneNote: Story = { args: { meta: learned([{ path: 'ci-flaky-tests.md', change: 'added' }]) } }
export const Several: Story = {
  args: { meta: learned([{ path: 'release-checklist.md', change: 'updated' }, { path: 'browser/github.com/actions.md', change: 'added' }, { path: 'nightly-build.md', change: 'updated' }]) },
}
export const Playbook: Story = { args: { meta: learned([{ path: 'playbook-rerun-flaky-job.md', change: 'added' }]) } }
export const UserDirective: Story = { args: { meta: learned([{ path: 'USER.md', change: 'updated' }]) } }
export const DeprecatedNote: Story = { args: { meta: learned([{ path: 'old-release-flow.md', change: 'deprecated' }, { path: 'release-flow.md', change: 'added' }]) } }
export const Narrow: Story = {
  args: Several.args,
  decorators: [(Story) => <div className="w-56"><Story /></div>],
}

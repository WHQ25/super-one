import type { Meta, StoryObj } from '@storybook/react-vite'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@superone/ui/components/ui/dialog'
import { useTranslation } from 'react-i18next'
import { SessionDeleteDescription } from './SessionDeleteDescription'
import { getDeleteSessionRecovery } from './session-delete-helpers'

const meta = {
  title: 'Sidebar/SessionDeleteDescription',
  component: SessionDeleteDescription,
  args: {
    title: 'Review the project',
    folderPath: '/workspace/project',
    recovery: getDeleteSessionRecovery('claude', 'session-1'),
  },
  decorators: [(Story) => {
    const { t } = useTranslation()
    return <Dialog open><DialogContent showCloseButton={false} className="max-w-sm">
      <DialogHeader>
        <DialogTitle>{t('sidebar.deleteSession.title')}</DialogTitle>
        <DialogDescription asChild><Story /></DialogDescription>
      </DialogHeader>
    </DialogContent></Dialog>
  }],
} satisfies Meta<typeof SessionDeleteDescription>
export default meta
type Story = StoryObj<typeof meta>
export const Claude: Story = {}
export const Codex: Story = { args: { recovery: getDeleteSessionRecovery('codex', 'thread-1') } }
export const OpenCode: Story = { args: { recovery: getDeleteSessionRecovery('opencode', 'session-1') } }
export const DeepSeekHarness: Story = { args: { recovery: getDeleteSessionRecovery('dsh', 'session-1') } }
export const Antigravity: Story = { args: { recovery: getDeleteSessionRecovery('acp-antigravity', 'session-1') } }
export const Grok: Story = { args: { recovery: getDeleteSessionRecovery('acp-grok', 'session-1') } }
export const ChineseDark: Story = { ...DeepSeekHarness, globals: { locale: 'zh', theme: 'dark' } }
export const LongTitleNarrow: Story = {
  ...Antigravity,
  args: { ...Antigravity.args, title: 'Review a project with a very long session title for the deletion confirmation' },
  globals: { locale: 'zh' },
  parameters: { viewport: { defaultViewport: 'mobile1' } },
}

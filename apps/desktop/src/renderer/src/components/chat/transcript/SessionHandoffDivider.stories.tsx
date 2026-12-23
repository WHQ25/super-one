import type { Meta, StoryObj } from '@storybook/react-vite'
import { ChatMessagePresenter } from '@superone/chat-view/presenters/ChatMessage'
import { SessionHandoffBadge, SessionHandoffDividerView } from './SessionHandoffDivider'

function HandoffDividerStory({
  title = 'Refactor Collaboration Layer',
  loading = false,
  error = null,
  empty = false,
  showPredecessor = true,
}: {
  title?: string | null
  loading?: boolean
  error?: string | null
  empty?: boolean
  showPredecessor?: boolean
}) {
  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-1.5 rounded-xl border bg-card p-4">
      <div className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
        <span>New Session Title</span>
        <SessionHandoffBadge />
        <SessionHandoffBadge compact />
      </div>
      {showPredecessor && !loading && !error && !empty && (
        <>
          <ChatMessagePresenter
            isUser
            isCollaboration={false}
            interrupted={false}
            interruptedLabel="Interrupted"
            body={<p className="text-sm">Investigate why our long session keeps hitting quota limits.</p>}
          />
          <ChatMessagePresenter
            isUser={false}
            isCollaboration={false}
            interrupted={false}
            interruptedLabel="Interrupted"
            body={<p className="text-sm">The prompt cache expired after 5 minutes at 340K context tokens. Handing off keeps collaboration channels active.</p>}
          />
        </>
      )}
      <SessionHandoffDividerView
        projectPath="/repo"
        predecessorId="prev-1"
        predecessorTitle={title}
        loading={loading}
        error={error}
        empty={empty}
        onRetry={() => undefined}
      />
      <ChatMessagePresenter
        isUser
        isCollaboration={false}
        interrupted={false}
        interruptedLabel="Interrupted"
        body={<p className="text-sm">Continue implementing phase 2 here.</p>}
      />
    </div>
  )
}

const meta: Meta<typeof SessionHandoffDividerView> = {
  title: 'Chat/SessionHandoffDivider',
  component: SessionHandoffDividerView,
  parameters: { layout: 'padded' },
}

export default meta
type Story = StoryObj<typeof SessionHandoffDividerView>

export const Default: Story = {
  render: () => <HandoffDividerStory />,
}

export const Loading: Story = {
  render: () => <HandoffDividerStory loading />,
}

export const LoadError: Story = {
  render: () => <HandoffDividerStory error="Network error" />,
}

export const EmptyPredecessor: Story = {
  render: () => <HandoffDividerStory empty />,
}

export const LongTitleNarrow: Story = {
  render: () => (
    <div className="w-80">
      <HandoffDividerStory
        title="Very long predecessor session title that should truncate gracefully in narrow panes"
      />
    </div>
  ),
}

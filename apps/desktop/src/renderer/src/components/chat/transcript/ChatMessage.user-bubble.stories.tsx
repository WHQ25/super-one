import type { Meta, StoryObj } from '@storybook/react-vite'
import { useEffect } from 'react'
import type { ChatMessage as ChatMessageType } from '@superone/shared/agent-types'
import { userBubbleGoalMessage, userBubbleLegacyPasteMessage, userBubbleMessage, userBubbleChipsOnlyMessage, userBubbleImageEditMessage, USER_BUBBLE_ANNOTATIONS, USER_BUBBLE_IMAGE_EDITS } from '@superone/chat-view/fixtures/user-bubble'
import { createDefaultPerSessionState, createDefaultProjectState, useChatStore } from '@/stores/chat'
import { ChatMessage } from './ChatMessage'

/**
 * The desktop's user bubble, drawn by the shared presenter with the desktop's
 * ports: hover cards, the file menu and drag, the image viewer. The phone's
 * story (`Chat/Portable user message/Bubble`) draws the same messages.
 */
function DesktopBubble({ message, width = 640 }: { message: ChatMessageType; width?: number }) {
  useEffect(() => {
    useChatStore.setState({
      activeProject: '/storybook/user-bubble',
      projectSessions: {
        '/storybook/user-bubble': {
          ...createDefaultProjectState(),
          _activeSessionId: 'story-session',
          _sessions: { 'story-session': { ...createDefaultPerSessionState(), sessionProvider: 'claude' } },
        },
      },
    })
  }, [])
  return (
    <div className="@container mx-auto" style={{ width, maxWidth: '100%' }}>
      <ChatMessage message={message} sessionStatus="idle" isLastAssistant={false} />
    </div>
  )
}

const meta = {
  title: 'Chat/UserBubble/Chips',
  component: DesktopBubble,
  parameters: { layout: 'padded' },
  args: { message: userBubbleMessage() },
} satisfies Meta<typeof DesktopBubble>

export default meta
type Story = StoryObj<typeof meta>

/** Every chip: mentions of each kind, keywords, attachments, a paste, quotes and contexts. */
export const AllChips: Story = {}

/** A narrow pane: chips wrap with the prose. */
export const Narrow: Story = { args: { width: 320 } }

/** A goal shows its objective under a Goal label; only `ultrathink` applied after `/goal`. */
export const Goal: Story = { args: { message: userBubbleGoalMessage() } }

/** A message from before pastes were marked: its long run still shows as a paste chip. */
export const LegacyPaste: Story = { args: { message: userBubbleLegacyPasteMessage() } }

/** A parent-handed task: markdown bubble; hover shows the time and copy under it, like any user bubble. */
export const InitialTask: Story = {
  args: {
    message: {
      id: 'story-initial-task',
      role: 'user',
      status: 'complete',
      createdAt: '2026-10-14T09:30:00Z',
      providerId: 'claude',
      content: [{ type: 'text', text: '## Review request\n\nReview the diff in `apps/mobile/src/ui/file-preview.tsx` and report anything that would **regress on Android**.' }],
      metadata: {
        source: 'collaboration',
        collaboration: { kind: 'initial_task', direction: 'inbound', fromSessionId: 'parent-1', fromSessionTitle: 'Mobile file preview review' },
      },
    },
  },
}

/** Browser annotations sent with no prompt: the annotation chip alone, no empty bubble. */
export const AnnotationsOnly: Story = { args: { message: userBubbleChipsOnlyMessage({ contexts: USER_BUBBLE_ANNOTATIONS }) } }

/** One annotation sent with a prompt: the chip shows its comment under the bubble. */
export const AnnotationWithPrompt: Story = {
  args: { message: userBubbleChipsOnlyMessage({ content: [{ type: 'text', text: 'Fix this spacing' }], contexts: USER_BUBBLE_ANNOTATIONS.slice(0, 1) }) },
}

/** An AI image edit as the chat input sends it: each change an inline chip in the text, opening on hover what the agent read for it. */
export const ImageEditInline: Story = { args: { message: userBubbleImageEditMessage() } }

/** The same edit in a narrow pane: the chips wrap with the text. */
export const ImageEditInlineNarrow: Story = { args: { width: 320, message: userBubbleImageEditMessage() } }

/** An image edit from an older message, sent with no prompt: one chip per change above the bubble, each opening the text the agent read for it. */
export const ImageEditOnly: Story = { args: { message: userBubbleChipsOnlyMessage({ contexts: USER_BUBBLE_IMAGE_EDITS }) } }

/** One change sent with a prompt, in a narrow pane: the chip stays inside the row. */
export const ImageEditWithPrompt: Story = {
  args: { width: 320, message: userBubbleChipsOnlyMessage({ content: [{ type: 'text', text: 'Keep the neon signs readable' }], contexts: USER_BUBBLE_IMAGE_EDITS.slice(1, 2) }) },
}

/** Reply comments sent with no prompt: the comment chip inside the bubble. */
export const CommentsOnly: Story = {
  args: { message: userBubbleChipsOnlyMessage({ replyComments: [{ quote: 'use a Range', text: 'why not marks?' }] }) },
}

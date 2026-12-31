import type { Meta, StoryObj } from '@storybook/react-vite'
import { useEffect, useState, type ReactNode } from 'react'
import { expect, userEvent, within } from 'storybook/test'
import { botHomeIdFor, type BotHomeEntry, type BotHomeSuggestionRecord } from '@superone/shared/bot-home'
import { projectBotHomeEntryToChatMessage } from '@superone/shared/bot-home-projection'
import type { TaskSuggestionSpec } from '@superone/shared/generative-ui/native-widgets'
import { BotTaskSuggestionCard } from '@superone/chat-view/presenters/BotTaskSuggestionCard'
import { PortableMessage } from '@superone/chat-view/PortableMessage'
import { installHostBridge } from '@superone/chat-view/bridge'
import { renderToolMarkdown } from './presenters/tool-markdown'

const PENDING_SPEC: TaskSuggestionSpec = {
  suggestionId: 'sug-ci-cache',
  botId: 'bot-ci',
  title: 'Cache bun lockfile in CI',
  tldr: 'Cuts average PR test runtime from 6m to 2m without changing test coverage.',
  prompt: '## Goal\nAdd a cache step keyed by `bun.lock` in `.github/workflows/ci.yml`.',
  state: 'pending',
}

function Frame({ children, width = 520 }: { children: ReactNode; width?: number }) {
  return <div className="@container space-y-3" style={{ width, maxWidth: '100%' }}>{children}</div>
}

function InteractiveDesktopSuggestion({ initialState = 'pending' as TaskSuggestionSpec['state'] }) {
  const [state, setState] = useState<TaskSuggestionSpec['state']>(initialState)
  return (
    <BotTaskSuggestionCard
      spec={{ ...PENDING_SPEC, state }}
      renderMarkdown={renderToolMarkdown}
      onLaunch={async () => {
        setState('launched')
      }}
    />
  )
}

function MobileBotHomeRichPosts() {
  const [launched, setLaunched] = useState(false)
  useEffect(() => {
    const off = installHostBridge(() => {})
    const respond = (event: MessageEvent) => {
      const request = event.data
      if (request?.type !== 'requestNative' || request.action !== 'launchBotHomeSuggestion') return
      setLaunched(true)
      window.postMessage({ type: 'nativeActionResult', requestId: request.requestId, result: { ok: true } }, '*')
    }
    window.addEventListener('message', respond)
    return () => { off(); window.removeEventListener('message', respond) }
  }, [])

  const suggestionRecord: BotHomeSuggestionRecord = {
    suggestionId: PENDING_SPEC.suggestionId,
    homeId: botHomeIdFor('bot-ci'),
    botId: 'bot-ci',
    entryId: 'e-widget-only',
    sourceEnvironmentId: 'local',
    sourceSessionId: 's-home-1',
    title: PENDING_SPEC.title,
    tldr: PENDING_SPEC.tldr,
    prompt: PENDING_SPEC.prompt,
    state: launched ? 'launched' : 'pending',
    createdAt: '2026-01-01T00:00:00.000Z',
  }

  const widgetOnlyEntry: BotHomeEntry = {
    entryId: 'e-widget-only',
    homeId: botHomeIdFor('bot-ci'),
    botId: 'bot-ci',
    position: 1,
    revision: 1,
    changeSeq: 1,
    authorKind: 'bot',
    authorId: 'bot-ci',
    requestId: 'req-1',
    status: 'completed',
    text: '',
    widgets: [{
      id: 'w-sug-1',
      template: '@native/ui/task-suggestion',
      title: PENDING_SPEC.title,
      data: PENDING_SPEC,
    }],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }

  const unavailableEntry: BotHomeEntry = {
    entryId: 'e-unavail',
    homeId: botHomeIdFor('bot-ci'),
    botId: 'bot-ci',
    position: 2,
    revision: 1,
    changeSeq: 2,
    authorKind: 'bot',
    authorId: 'bot-ci',
    requestId: 'req-1',
    status: 'completed',
    text: 'Dashboard snapshot',
    appView: {
      viewId: 'v-gone',
      appId: 'metrics',
      resourceUri: 'ui://metrics/main',
      title: 'Cluster Metrics',
      environmentId: 'env-mac',
      state: 'unavailable',
      unavailableReason: 'Remote node offline',
    },
    artifacts: [{ artifactId: 'a-gone', kind: 'file', label: 'trace.zip', summary: 'Expired' }],
    createdAt: '2026-01-01T00:01:00.000Z',
    updatedAt: '2026-01-01T00:01:00.000Z',
  }

  const failedAttachmentEntry: BotHomeEntry = {
    entryId: 'e-user-att',
    homeId: botHomeIdFor('bot-ci'),
    botId: 'bot-ci',
    position: 3,
    revision: 1,
    changeSeq: 3,
    authorKind: 'user',
    authorId: 'phone:1',
    requestId: 'req-2',
    replyToEntryId: 'e-unavail',
    quoteText: 'Dashboard snapshot',
    status: 'completed',
    text: 'Check this failure log',
    attachments: [{
      id: 'att-fail',
      refId: 'ref-fail',
      name: 'error.log',
      mimeType: 'text/plain',
      status: 'unavailable',
      unavailableReason: 'Upload interrupted',
    }],
    createdAt: '2026-01-01T00:02:00.000Z',
    updatedAt: '2026-01-01T00:02:00.000Z',
  }

  const suggestionsById = new Map([[suggestionRecord.suggestionId, suggestionRecord]])
  const messages = [widgetOnlyEntry, unavailableEntry, failedAttachmentEntry].map((entry) =>
    projectBotHomeEntryToChatMessage(entry, { providerId: 'claude', suggestionsById }),
  )

  return (
    <Frame width={375}>
      {messages.map((message) => (
        <PortableMessage
          key={message.id}
          message={message}
          scheme="light"
          pendingPermission={null}
          isLastAssistant={false}
          sessionStreaming={false}
        />
      ))}
    </Frame>
  )
}

const meta: Meta = {
  title: 'Tool UI/SuperOne MCP/BotHomeTaskSuggestion',
  parameters: { layout: 'padded' },
}

export default meta
type Story = StoryObj

export const DesktopPendingAndLaunch: Story = {
  render: () => <Frame><InteractiveDesktopSuggestion /></Frame>,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(canvas.getByRole('button', { name: 'Launch' }))
    await expect(await canvas.findByText('Launched')).toBeVisible()
    await expect(canvas.queryByRole('button', { name: 'Launch' })).toBeNull()
  },
}

export const DesktopStatesAndNarrow: Story = {
  render: () => (
    <Frame width={300}>
      <BotTaskSuggestionCard spec={{ ...PENDING_SPEC, state: 'launched' }} renderMarkdown={renderToolMarkdown} />
      <BotTaskSuggestionCard spec={{ ...PENDING_SPEC, state: 'dismissed' }} renderMarkdown={renderToolMarkdown} />
      <BotTaskSuggestionCard spec={PENDING_SPEC} unavailableReason="Bot Home is read-only on this host." renderMarkdown={renderToolMarkdown} />
    </Frame>
  ),
}

export const MobileRichPostsAndSuggestionLaunch: Story = {
  render: () => <MobileBotHomeRichPosts />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(canvas.getByText(/App View unavailable: Cluster Metrics/)).toBeVisible()
    await expect(canvas.getByText(/Attachment unavailable: error.log/)).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Launch' }))
    await expect(await canvas.findByText('Launched')).toBeVisible()
    await expect(canvas.queryByRole('button', { name: 'Launch' })).toBeNull()
  },
}

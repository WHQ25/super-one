import { lazy, Suspense } from 'react'
import { BotPanelSessionLinkProvider } from '@/lib/session-links'
import { CopyableMarkdown } from '@/components/chat/markdown/CopyableMarkdown'
import { fileLinkComponents } from '@/components/chat/markdown/chat-markdown-components'

const RoomView = lazy(() => import('./RoomView').then((m) => ({ default: m.RoomView })))

const renderRoomMarkdown = (text: string) => (
  <CopyableMarkdown text={text} isStreaming={false} components={fileLinkComponents} />
)

export function RoomPane({ roomId, markRead = true }: { roomId: string; markRead?: boolean }) {
  return (
    <BotPanelSessionLinkProvider>
      <Suspense fallback={null}>
        <RoomView
          key={roomId}
          roomId={roomId}
          markRead={markRead}
          renderMarkdown={renderRoomMarkdown}
        />
      </Suspense>
    </BotPanelSessionLinkProvider>
  )
}

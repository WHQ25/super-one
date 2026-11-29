import { lazy, Suspense } from 'react'
import { BotPanelSessionLinkProvider } from '@/lib/session-links'
import { useAppStore } from '@/stores/app'
import { CopyableMarkdown } from '../chat/CopyableMarkdown'
import { fileLinkComponents } from '../chat/chat-markdown-components'

const RoomView = lazy(() => import('./RoomView').then((m) => ({ default: m.RoomView })))

/** The open bot room, drawn over the main chat area until it is closed or a session is opened. */
export function RoomOverlay() {
  const roomId = useAppStore((s) => s.openRoomId)
  const enabled = useAppStore((s) => s.experimentalBotsEnabled)
  const close = useAppStore((s) => s.setOpenRoomId)
  if (!roomId || !enabled) return null
  return (
    <div className="absolute inset-0 z-30 bg-card">
      <BotPanelSessionLinkProvider>
        <Suspense fallback={null}>
          <RoomView
            roomId={roomId}
            onClose={() => close(null)}
            renderMarkdown={(text) => <CopyableMarkdown text={text} isStreaming={false} components={fileLinkComponents} />}
          />
        </Suspense>
      </BotPanelSessionLinkProvider>
    </div>
  )
}

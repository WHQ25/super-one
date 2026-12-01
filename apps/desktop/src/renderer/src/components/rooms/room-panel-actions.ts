import { toast } from 'sonner'
import { closeRoomLayoutPanels, roomLayoutKey } from '@/components/activity/activity-panel-api'
import { useActivityViewStateStore } from '@/stores/activity-view-state'
import { useAppStore } from '@/stores/app'
import { useChatStore } from '@/stores/chat'
import { switchToProjectSession } from '@/stores/chat-store/helpers/switch-to-session'

/** Leave the group for a member's Home Thread. */
export async function openRoomMemberHome(botId: string): Promise<void> {
  try {
    const home = await window.app.bots.openHome(botId)
    useAppStore.getState().setOpenRoomId(null)
    await switchToProjectSession(() => useChatStore.getState(), home.projectPath, home.sessionId)
  } catch (err) {
    toast.error(err instanceof Error ? err.message : String(err))
  }
}

/** A deleted group takes its tabs with it, on screen or parked. */
export function leaveDeletedRoom(roomId: string): void {
  closeRoomLayoutPanels(roomId)
  const app = useAppStore.getState()
  if (app.openRoomId === roomId) app.setOpenRoomId(null)
  useActivityViewStateStore.getState().clearForSession(roomLayoutKey(roomId))
}

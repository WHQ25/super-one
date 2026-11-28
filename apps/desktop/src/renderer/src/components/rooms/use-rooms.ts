import { useCallback, useEffect, useState } from 'react'
import type { RoomMessage, RoomSummary } from '@superone/shared/bot-rooms'
import type { BotManagementAPI } from '@superone/shared/bot-management'

/** Every room, re-read when any room changes. Empty while bots are off. */
export function useRooms(enabled: boolean, api: BotManagementAPI | undefined = window.app?.bots): RoomSummary[] {
  const [rooms, setRooms] = useState<RoomSummary[]>([])
  useEffect(() => {
    if (!enabled || !api) {
      setRooms([])
      return
    }
    let alive = true
    const load = () => { void api.rooms().then((next) => { if (alive) setRooms(next) }).catch(() => {}) }
    load()
    const stopRooms = api.onRoomsChanged(load)
    const stopBots = api.onChanged(load)
    return () => { alive = false; stopRooms(); stopBots() }
  }, [enabled, api])
  return rooms
}

/** One room's log and state, live. */
export function useRoom(roomId: string, api: BotManagementAPI) {
  const [messages, setMessages] = useState<RoomMessage[] | null>(null)
  const [summary, setSummary] = useState<RoomSummary | null>(null)
  const load = useCallback(async () => {
    const [log, rooms] = await Promise.all([api.roomMessages(roomId), api.rooms()])
    setMessages(log)
    setSummary(rooms.find((room) => room.id === roomId) ?? null)
  }, [api, roomId])
  useEffect(() => {
    setMessages(null)
    void load()
    return api.onRoomsChanged((changed) => { if (changed === roomId) void load() })
  }, [api, roomId, load])
  return { messages, summary, reload: load }
}

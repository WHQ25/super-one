import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { RoomMessage, RoomSummary } from '@superone/shared/bot-rooms'
import type { BotManagementAPI } from '@superone/shared/bot-management'

// Shared so resetting to empty bails out of a re-render instead of looping when `api` changes identity.
const NO_ROOMS: RoomSummary[] = []

/** Every room, re-read when any room changes. Empty while bots are off. */
export function useRooms(enabled: boolean, api: BotManagementAPI | undefined = window.app?.bots): RoomSummary[] {
  const [rooms, setRooms] = useState<RoomSummary[]>(NO_ROOMS)
  // Disabled reads as empty, reset while rendering; the effect below stops writing then.
  if ((!enabled || !api) && rooms !== NO_ROOMS) setRooms(NO_ROOMS)
  useEffect(() => {
    if (!enabled || !api) return
    let alive = true
    const load = () => { void api.rooms().then((next) => { if (alive) setRooms(next) }).catch(() => {}) }
    load()
    const stopRooms = api.onRoomsChanged(load)
    const stopBots = api.onChanged(load)
    return () => { alive = false; stopRooms(); stopBots() }
  }, [enabled, api])
  return rooms
}

/** One room's log and state, live. A load that fails is reported; one that returns after the room changed is dropped. */
export function useRoom(roomId: string, api: BotManagementAPI) {
  const [messages, setMessages] = useState<RoomMessage[] | null>(null)
  const [summary, setSummary] = useState<RoomSummary | null>(null)
  const [error, setError] = useState<string | null>(null)
  const shown = useRef(roomId)
  useLayoutEffect(() => { shown.current = roomId })
  const load = useCallback(async () => {
    try {
      const [log, rooms] = await Promise.all([api.roomMessages(roomId), api.rooms()])
      if (shown.current !== roomId) return
      setMessages(log)
      setSummary(rooms.find((room) => room.id === roomId) ?? null)
      setError(null)
    } catch (err) {
      if (shown.current === roomId) setError(err instanceof Error ? err.message : String(err))
    }
  }, [api, roomId])
  // Another room (or API) starts from an empty log, reset while rendering.
  const [loadedFor, setLoadedFor] = useState({ api, roomId })
  if (loadedFor.api !== api || loadedFor.roomId !== roomId) {
    setLoadedFor({ api, roomId })
    setMessages(null)
    setSummary(null)
    setError(null)
  }
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- load sets state only after awaiting the room reads
    void load()
    return api.onRoomsChanged((changed) => { if (changed === roomId) void load() })
  }, [api, roomId, load])
  return { messages, summary, error, reload: load }
}

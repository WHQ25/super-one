import { createContext, useContext, type ReactNode } from 'react'
import { Users } from 'lucide-react'
import { ROOM_MENTION_ALL, type RoomMember } from '@superone/shared/bot-rooms'
import { BotMascotAvatar } from './BotMascotAvatar'

/**
 * The members of the room a mention is written in. Inside a room an `agent`
 * mention names a member, so its chip shows the member's own avatar, in the
 * composer and in the sent bubble alike.
 */
const RoomMentionMembersContext = createContext<readonly RoomMember[] | null>(null)

export function RoomMentionMembersProvider({ members, children }: { members: readonly RoomMember[]; children: ReactNode }) {
  return <RoomMentionMembersContext.Provider value={members}>{children}</RoomMentionMembersContext.Provider>
}

/** A room's `@all` row and chip. */
export function RoomMentionAllIcon({ className }: { className?: string }) {
  return <Users className={className ?? 'text-foreground'} />
}

/** The icon of an `agent` mention inside a room; null outside one, or for a name no member has. */
export function useRoomAgentMentionIcon(kind: string, value: string): ReactNode {
  const members = useContext(RoomMentionMembersContext)
  if (!members || kind !== 'agent') return null
  const key = value.toLowerCase()
  // What the user writes: from the user, `@all` is everyone even beside a member called "all".
  if (key === ROOM_MENTION_ALL) return <RoomMentionAllIcon />
  const member = members.find((item) => item.slug.toLowerCase() === key || item.botId === value)
  return member ? <BotMascotAvatar bot={member} size="xs" interactive={false} /> : null
}

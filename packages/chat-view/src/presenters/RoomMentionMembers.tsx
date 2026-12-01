import { createContext, useContext, type ReactNode } from 'react'
import { MessagesSquare } from 'lucide-react'
import { ROOM_MENTION_ALL, type RoomMember } from '@superone/shared/bot-rooms'
import { cn } from '@superone/ui/lib/utils'
import { BotMascotAvatar } from './BotMascotAvatar'

const RoomMentionMembersContext = createContext<readonly RoomMember[] | null>(null)

export function RoomMentionMembersProvider({ members, children }: { members: readonly RoomMember[]; children: ReactNode }) {
  return <RoomMentionMembersContext.Provider value={members}>{children}</RoomMentionMembersContext.Provider>
}

function roomGroupAvatarSurfaceClass(size: 'xs' | 'md', isActive?: boolean) {
  if (size === 'xs') {
    return 'bg-foreground/[0.08] ring-1 ring-inset ring-foreground/[0.08]'
  }
  return isActive
    ? 'bg-sidebar-accent-foreground/[0.12] ring-1 ring-inset ring-sidebar-accent-foreground/[0.12]'
    : 'bg-sidebar-foreground/[0.08] ring-1 ring-inset ring-sidebar-foreground/[0.08]'
}

export function RoomGroupAvatar({
  members,
  isActive,
  size = 'md',
  className,
}: {
  members: readonly RoomMember[]
  isActive?: boolean
  size?: 'xs' | 'md'
  className?: string
}) {
  const isSmall = size === 'xs'
  const outerSizeClass = isSmall ? 'size-4 rounded' : 'size-8 rounded-lg'
  const surfaceClass = roomGroupAvatarSurfaceClass(size, isActive)

  if (members.length === 0) {
    return (
      <span
        data-room-group-avatar="empty"
        className={cn(
          'flex shrink-0 items-center justify-center',
          outerSizeClass,
          isSmall ? 'text-foreground/70' : 'text-sidebar-foreground/70',
          surfaceClass,
          className,
        )}
      >
        <MessagesSquare className={isSmall ? 'size-2.5' : 'size-4'} />
      </span>
    )
  }

  if (members.length === 1) {
    return (
      <span
        data-room-group-avatar="single"
        className={cn('flex shrink-0 items-center justify-center overflow-hidden', outerSizeClass, className)}
      >
        <BotMascotAvatar
          bot={members[0]!}
          size={isSmall ? 'xs' : 'md'}
          interactive={false}
          className={isSmall ? 'size-full rounded' : 'rounded-lg'}
        />
      </span>
    )
  }

  const isThreeGrid = members.length >= 5
  const visible = members.slice(0, isThreeGrid ? 9 : 4)
  const cellRadiusClass = isSmall
    ? (isThreeGrid ? 'rounded-[1px]' : 'rounded-[1.5px]')
    : (isThreeGrid ? 'rounded-[2px]' : 'rounded-[3px]')

  const grid = (
    <span
      data-room-group-avatar={isThreeGrid ? '3x3' : '2x2'}
      className={cn(
        'grid content-center',
        isSmall
          ? 'size-full'
          : cn('size-8 overflow-hidden rounded-lg p-0.5', surfaceClass, className),
        isThreeGrid ? 'grid-cols-3 gap-px' : (isSmall ? 'grid-cols-2 gap-px' : 'grid-cols-2 gap-0.5'),
      )}
    >
      {visible.map((member) => (
        <BotMascotAvatar
          key={member.botId}
          bot={member}
          size="xs"
          interactive={false}
          className={cn('aspect-square h-auto w-full', cellRadiusClass)}
        />
      ))}
    </span>
  )

  if (!isSmall) return grid

  return (
    <span
      className={cn(
        'flex size-4 shrink-0 items-center justify-center overflow-hidden rounded p-px',
        surfaceClass,
        className,
      )}
    >
      {grid}
    </span>
  )
}

export function RoomMentionAllIcon({ className }: { className?: string }) {
  const members = useContext(RoomMentionMembersContext) ?? []
  return <RoomGroupAvatar members={members} size="xs" className={className} />
}

export function useRoomAgentMentionIcon(kind: string, value: string): ReactNode {
  const members = useContext(RoomMentionMembersContext)
  if (!members || kind !== 'agent') return null
  const key = value.toLowerCase()
  if (key === ROOM_MENTION_ALL) return <RoomGroupAvatar members={members} size="xs" />
  const member = members.find((item) => item.slug.toLowerCase() === key || item.botId === value)
  return member ? <BotMascotAvatar bot={member} size="xs" interactive={false} /> : null
}

import type { CSSProperties } from 'react'
import {
  BOT_AVATAR_COLORS,
  BOT_AVATAR_PRESETS,
  type BotAvatar,
  type BotAvatarPreset,
  type BotState,
} from '@superone/shared/bot'
import { cn } from '@superone/ui/lib/utils'

const SIZE_CLASSES = {
  xs: 'size-4 rounded text-[11px]',
  sm: 'size-5 rounded-md text-xs',
  md: 'size-8 rounded-lg text-base',
  lg: 'size-11 rounded-xl text-2xl',
  xl: 'size-14 rounded-2xl text-3xl',
} as const

export type BotMascotAvatarSize = keyof typeof SIZE_CLASSES

export interface BotMascotAvatarBot {
  name: string
  avatar?: BotAvatar
  state?: BotState
  isMain?: boolean
}

export interface BotMascotAvatarProps {
  bot: BotMascotAvatarBot
  state?: BotState
  size?: BotMascotAvatarSize
  className?: string
  interactive?: boolean
}

function hashName(name: string): number {
  let hash = 2166136261
  for (let i = 0; i < name.length; i++) {
    hash ^= name.charCodeAt(i)
    hash = Math.imul(hash, 16777619) >>> 0
  }
  return hash
}

export function resolveBotAvatar(bot: Pick<BotMascotAvatarBot, 'name' | 'avatar' | 'isMain'>): {
  preset: BotAvatarPreset
  color: string
  customEmoji?: string
} {
  const hash = hashName(bot.name || 'bot')
  const defaultPreset: BotAvatarPreset = bot.isMain ? 'visor' : BOT_AVATAR_PRESETS[hash % BOT_AVATAR_PRESETS.length]!
  const defaultColor = bot.isMain ? BOT_AVATAR_COLORS[0] : BOT_AVATAR_COLORS[hash % BOT_AVATAR_COLORS.length]!
  const emoji = bot.avatar?.emoji?.trim()
  const customEmoji = !bot.avatar?.preset && emoji && emoji !== '🤖' ? emoji : undefined
  return {
    preset: bot.avatar?.preset ?? defaultPreset,
    color: bot.avatar?.color ?? defaultColor,
    ...(customEmoji ? { customEmoji } : {}),
  }
}

const KEYFRAMES = `
@keyframes sb-blink{0%,92%,100%{transform:scaleY(1)}96%{transform:scaleY(0.12)}}
@keyframes sb-breathe{0%,100%{transform:translateY(0px)}50%{transform:translateY(-1px)}}
@keyframes sb-think{0%,100%{transform:translateX(-1.2px)}50%{transform:translateX(1.2px)}}
@keyframes sb-pulse{0%,100%{opacity:.9}50%{opacity:.45}}
@keyframes sb-ring{0%,100%{transform:scale(1);opacity:.55}50%{transform:scale(1.08);opacity:.18}}
`

function MascotEyes({
  preset,
  state,
}: {
  preset: BotAvatarPreset
  state: BotState
}) {
  if (state === 'paused') {
    return (
      <g stroke="#e2e8f0" strokeWidth="2" strokeLinecap="round" fill="none" opacity="0.75">
        <path d="M12.5 18.5 Q14.5 20 16.5 18.5" />
        <path d="M19.5 18.5 Q21.5 20 23.5 18.5" />
      </g>
    )
  }

  const eyeColor = state === 'waiting' ? '#fbbf24' : '#ffffff'
  const eyeStyle: CSSProperties = state === 'working'
    ? { animation: 'sb-think 0.9s ease-in-out infinite', transformOrigin: 'center' }
    : state === 'idle'
      ? { animation: 'sb-blink 4.2s ease-in-out infinite', transformOrigin: '18px 18px' }
      : {}

  if (preset === 'orb') {
    return (
      <g style={eyeStyle}>
        <circle cx="18" cy="18" r="3.4" fill={eyeColor} />
        <circle cx="19" cy="17" r="1.1" fill="#0f172a" opacity="0.45" />
      </g>
    )
  }

  if (preset === 'cube') {
    return (
      <g style={eyeStyle} fill={eyeColor}>
        <rect x="12.5" y="16" width="3.2" height="3.8" rx="0.8" />
        <rect x="20.3" y="16" width="3.2" height="3.8" rx="0.8" />
      </g>
    )
  }

  if (preset === 'spark') {
    return (
      <g style={eyeStyle} fill={eyeColor}>
        <polygon points="12.5,17 16.2,18 13,19.8" />
        <polygon points="23.5,17 19.8,18 23,19.8" />
      </g>
    )
  }

  const ry = state === 'waiting' ? 2.5 : 2.1
  return (
    <g style={eyeStyle} fill={eyeColor}>
      <ellipse cx="14.5" cy="18" rx="1.7" ry={ry} />
      <ellipse cx="21.5" cy="18" rx="1.7" ry={ry} />
    </g>
  )
}

function MascotSvg({
  preset,
  color,
  state,
}: {
  preset: BotAvatarPreset
  color: string
  state: BotState
}) {
  const bodyAnim: CSSProperties = state === 'working'
    ? { animation: 'sb-breathe 1.1s ease-in-out infinite' }
    : state === 'idle'
      ? { animation: 'sb-breathe 3.4s ease-in-out infinite' }
      : {}

  const pulseStyle: CSSProperties = state === 'working'
    ? { animation: 'sb-pulse 1s ease-in-out infinite' }
    : {}

  return (
    <svg viewBox="0 0 36 36" className="size-full select-none" aria-hidden>
      <style>{KEYFRAMES}</style>
      <defs>
        <linearGradient id={`sb-bg-${preset}-${color.slice(1)}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.22" />
          <stop offset="100%" stopColor={color} stopOpacity="0.08" />
        </linearGradient>
      </defs>
      <rect x="0" y="0" width="36" height="36" rx="9" fill={`url(#sb-bg-${preset}-${color.slice(1)})`} />
      {state === 'working' && (
        <circle
          cx="18"
          cy="18"
          r="15"
          fill="none"
          stroke={color}
          strokeWidth="1.2"
          style={{ animation: 'sb-ring 1.4s ease-in-out infinite', transformOrigin: '18px 18px' }}
        />
      )}
      <g style={bodyAnim}>
        {preset === 'antenna' && (
          <>
            <line x1="18" y1="5.5" x2="18" y2="10" stroke={color} strokeWidth="2" strokeLinecap="round" />
            <circle cx="18" cy="4.8" r="2" fill={color} style={pulseStyle} />
            <rect x="7" y="10" width="22" height="18" rx="7" fill={color} />
            <rect x="9.5" y="13" width="17" height="10" rx="4.5" fill="#0f172a" />
          </>
        )}
        {preset === 'visor' && (
          <>
            <rect x="6.5" y="9" width="23" height="19" rx="8.5" fill={color} />
            <rect x="8.5" y="13" width="19" height="9.5" rx="4.75" fill="#0f172a" />
            <circle cx="18" cy="25" r="1.1" fill="#ffffff" opacity="0.55" />
          </>
        )}
        {preset === 'cube' && (
          <>
            <rect x="7.5" y="9.5" width="21" height="18" rx="4.5" fill={color} />
            <rect x="10" y="12.5" width="16" height="11" rx="2.5" fill="#0f172a" />
            <rect x="14.5" y="25" width="7" height="1.4" rx="0.7" fill="#ffffff" opacity="0.5" />
          </>
        )}
        {preset === 'orb' && (
          <>
            <circle cx="18" cy="18.5" r="10.5" fill={color} />
            <ellipse cx="18" cy="18" rx="7.5" ry="6.2" fill="#0f172a" />
            <path d="M9 14.5 Q18 10 27 14.5" fill="none" stroke="#ffffff" strokeWidth="1" opacity="0.35" />
          </>
        )}
        {preset === 'spark' && (
          <>
            <polygon points="18,6 21,10.5 15,10.5" fill={color} style={pulseStyle} />
            <path d="M8 13 C8 10.5 10.5 9.5 18 9.5 C25.5 9.5 28 10.5 28 13 L26.5 24 C26 26.5 23 28 18 28 C13 28 10 26.5 9.5 24 Z" fill={color} />
            <rect x="10" y="13.5" width="16" height="9" rx="4" fill="#0f172a" />
          </>
        )}
        {preset === 'catbot' && (
          <>
            <polygon points="9,14 10.5,6.5 16,11.5" fill={color} />
            <polygon points="27,14 25.5,6.5 20,11.5" fill={color} />
            <rect x="7.5" y="10.5" width="21" height="17" rx="7.5" fill={color} />
            <rect x="10" y="13.5" width="16" height="9.5" rx="4.5" fill="#0f172a" />
          </>
        )}
        <MascotEyes preset={preset} state={state} />
      </g>
    </svg>
  )
}

export function BotMascotAvatar({
  bot,
  state: explicitState,
  size = 'md',
  className,
  interactive = true,
}: BotMascotAvatarProps) {
  const state = explicitState ?? bot.state ?? 'idle'
  const resolved = resolveBotAvatar(bot)
  return (
    <span
      aria-hidden
      data-bot-avatar={resolved.preset}
      data-bot-state={state}
      className={cn(
        'relative inline-flex shrink-0 items-center justify-center overflow-hidden leading-none',
        SIZE_CLASSES[size],
        interactive && 'transition-transform duration-200 hover:scale-105',
        state === 'paused' && 'opacity-65 grayscale-[25%]',
        state === 'waiting' && 'ring-2 ring-amber-400/70',
        className,
      )}
      style={resolved.customEmoji ? { backgroundColor: `${resolved.color}24` } : undefined}
    >
      {resolved.customEmoji
        ? <span>{resolved.customEmoji}</span>
        : <MascotSvg preset={resolved.preset} color={resolved.color} state={state} />}
    </span>
  )
}

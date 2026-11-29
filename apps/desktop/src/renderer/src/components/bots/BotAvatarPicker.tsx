import { useTranslation } from 'react-i18next'
import { Input } from '@superone/ui/components/ui/input'
import { Button } from '@superone/ui/components/ui/button'
import { cn } from '@superone/ui/lib/utils'
import { BOT_AVATAR_COLORS, BOT_AVATAR_PRESETS, type BotAvatar, type BotAvatarPreset } from '@superone/shared/bot'
import { BotMascotAvatar, resolveBotAvatar } from '@superone/chat-view/presenters/BotMascotAvatar'

const P = 'settings.bots'

export function BotAvatarPicker({
  name,
  value,
  onChange,
  compact = false,
  allowEmoji = true,
}: {
  name: string
  value?: BotAvatar
  onChange: (next: BotAvatar) => void
  compact?: boolean
  allowEmoji?: boolean
}) {
  const { t } = useTranslation()
  const resolved = resolveBotAvatar({ name: name || 'Bot', avatar: value })
  const preset = value?.preset ?? resolved.preset
  const color = value?.color ?? resolved.color
  const emoji = value?.emoji ?? ''

  const setPreset = (nextPreset: BotAvatarPreset) => {
    onChange({ preset: nextPreset, color, ...(emoji ? { emoji } : {}) })
  }

  const setColor = (nextColor: string) => {
    onChange({ preset, color: nextColor, ...(emoji ? { emoji } : {}) })
  }

  const setEmoji = (nextEmoji: string) => {
    const trimmed = nextEmoji.trim()
    onChange({ preset, color, ...(trimmed ? { emoji: trimmed } : {}) })
  }

  return (
    <div className="space-y-2">
      <div className={cn('grid gap-1.5', compact ? 'grid-cols-6' : 'grid-cols-6 gap-2')}>
        {BOT_AVATAR_PRESETS.map((item) => {
          const selected = !emoji && preset === item
          return (
            <button
              key={item}
              type="button"
              aria-label={t(`${P}.avatarPresets.${item}`)}
              aria-pressed={selected}
              onClick={() => onChange({ preset: item, color })}
              className={cn(
                'flex flex-col items-center gap-1 rounded-lg border transition-colors',
                compact ? 'p-1' : 'p-1.5',
                selected ? 'border-primary bg-primary/10' : 'border-border/60 hover:bg-muted/50',
              )}
            >
              <BotMascotAvatar
                bot={{ name: name || 'Bot', avatar: { preset: item, color } }}
                size={compact ? 'sm' : 'md'}
                interactive={false}
              />
              <span className="text-[10px] text-muted-foreground">{t(`${P}.avatarPresets.${item}`)}</span>
            </button>
          )
        })}
      </div>
      <div className="flex flex-wrap items-center gap-2 pt-0.5">
        {BOT_AVATAR_COLORS.map((item) => {
          const selected = color.toLowerCase() === item.toLowerCase()
          return (
            <button
              key={item}
              type="button"
              aria-label={item}
              aria-pressed={selected}
              onClick={() => setColor(item)}
              className={cn(
                'rounded-full transition-transform hover:scale-110',
                compact ? 'size-5' : 'size-6',
                selected && 'ring-2 ring-foreground ring-offset-2 ring-offset-background',
              )}
              style={{ backgroundColor: item }}
            />
          )
        })}
        {allowEmoji && (
          <div className="ml-auto flex items-center gap-1">
            <Input
              value={emoji}
              onChange={(e) => setEmoji(e.target.value)}
              placeholder={t('chat.permission.bot.emojiPlaceholder')}
              aria-label={t('chat.permission.bot.emojiLabel')}
              maxLength={8}
              className="h-6 w-16 px-1.5 text-center text-xs"
            />
            {emoji && (
              <Button type="button" size="sm" variant="ghost" className="h-6 px-1.5 text-[11px]" onClick={() => setPreset(preset)}>
                ×
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

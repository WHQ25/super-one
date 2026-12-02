import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown } from 'lucide-react'
import { Input } from '@superone/ui/components/ui/input'
import { cn } from '@superone/ui/lib/utils'
import { BOT_DESCRIPTION_MAX, BOT_NAME_MAX, type BotAvatar as BotAvatarValue } from '@superone/shared/bot'
import { BotAvatar } from '../../../sidebar/BotRow'
import { BotAvatarPicker } from '../../../bots/BotAvatarPicker'

const P = 'chat.permission.bot'

export function BotConfirmIdentity({
  name,
  description,
  avatar,
  onChangeName,
  onChangeDescription,
  onChangeAvatar,
}: {
  name: string
  description: string
  avatar?: BotAvatarValue
  onChangeName: (name: string) => void
  onChangeDescription: (description: string) => void
  onChangeAvatar: (avatar: BotAvatarValue) => void
}) {
  const { t } = useTranslation()
  const [avatarOpen, setAvatarOpen] = useState(false)

  return (
    <div className="space-y-2">
      <div className="flex min-w-0 items-center gap-2">
        <button
          type="button"
          onClick={() => setAvatarOpen((open) => !open)}
          aria-expanded={avatarOpen}
          aria-label={t(`${P}.editAvatar`)}
          title={t(`${P}.editAvatar`)}
          className="inline-flex shrink-0 items-center gap-0.5 rounded-md border border-border/70 bg-background/60 p-1 transition-colors hover:bg-muted/70"
        >
          <BotAvatar bot={{ name: name || 'Bot', avatar }} />
          <ChevronDown className={cn('size-3 text-muted-foreground transition-transform', avatarOpen && 'rotate-180')} />
        </button>
        <Input
          value={name}
          maxLength={BOT_NAME_MAX}
          onChange={(e) => onChangeName(e.target.value)}
          placeholder={t(`${P}.namePlaceholder`)}
          aria-label={t(`${P}.fields.name`)}
          className="h-7 min-w-0 flex-1 text-xs font-medium"
        />
      </div>
      {avatarOpen && (
        <div className="rounded-md border border-border/60 bg-muted/20 p-2">
          <BotAvatarPicker
            name={name}
            value={avatar}
            onChange={onChangeAvatar}
            compact
            allowEmoji
          />
        </div>
      )}
      <div className="space-y-1">
        <span className="block text-xs text-muted-foreground">{t(`${P}.fields.description`)}</span>
        <textarea
          value={description}
          maxLength={BOT_DESCRIPTION_MAX}
          rows={2}
          onChange={(e) => onChangeDescription(e.target.value)}
          placeholder={t(`${P}.descriptionPlaceholder`)}
          aria-label={t(`${P}.fields.description`)}
          className="w-full resize-y rounded-md border border-border/70 bg-background/60 px-2 py-1.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
        />
      </div>
    </div>
  )
}

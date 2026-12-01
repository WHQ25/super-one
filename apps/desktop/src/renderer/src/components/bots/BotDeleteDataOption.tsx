import { useTranslation } from 'react-i18next'
import { Checkbox } from '@superone/ui/components/ui/checkbox'
import type { BotSpec } from '@superone/shared/bot'

const P = 'settings.bots.deleteData'

/**
 * What deleting bots does to their data, with the choice to delete it for
 * good. Shared by the Bot Settings dialog and the `bot_delete` confirm card.
 * Unticked, the home folder is archived and the bot can be restored.
 */
export function BotDeleteDataOption({
  bots,
  rooms,
  deleteData,
  onDeleteDataChange,
  disabled,
}: {
  bots: ReadonlyArray<Pick<BotSpec, 'computer'>>
  /** Bot Groups the deletion leaves with one bot, by name: they are deleted too. */
  rooms?: readonly string[]
  deleteData: boolean
  onDeleteDataChange: (deleteData: boolean) => void
  disabled?: boolean
}) {
  const { t } = useTranslation()
  const count = bots.length
  const elsewhere = bots.some((bot) => bot.computer.kind !== 'host')
  return (
    <div className="space-y-2 text-xs">
      <p className="text-muted-foreground" data-testid="bot-delete-data-note">
        {t(deleteData ? `${P}.purge` : `${P}.keep`, { count })}
        {elsewhere && <> {t(`${P}.elsewhere`)}</>}
      </p>
      {rooms?.length ? (
        <p className="break-words text-foreground" data-testid="bot-delete-rooms">{t(`${P}.rooms`, { count: rooms.length, names: rooms.join(', ') })}</p>
      ) : null}
      <label className="flex cursor-pointer select-none items-start gap-2 text-foreground">
        <Checkbox
          checked={deleteData}
          disabled={disabled}
          onCheckedChange={(checked) => onDeleteDataChange(checked === true)}
          className="mt-0.5"
          data-testid="bot-delete-data"
        />
        <span className="leading-snug text-muted-foreground">{t(`${P}.label`, { count })}</span>
      </label>
    </div>
  )
}

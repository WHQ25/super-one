import { useTranslation } from 'react-i18next'
import { Checkbox } from '@superone/ui/components/ui/checkbox'
import type { BotSpec } from '@superone/shared/bot'

const P = 'settings.bots.deleteData'

/**
 * What deleting bots does to their data, with the choice to delete it too.
 * Shared by the Bot Settings dialog and the `bot_delete` confirm card. Like
 * removing a project, conversations and the home folder are kept unless ticked.
 */
export function BotDeleteDataOption({
  bots,
  deleteData,
  onDeleteDataChange,
  disabled,
}: {
  bots: ReadonlyArray<Pick<BotSpec, 'computer'>>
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

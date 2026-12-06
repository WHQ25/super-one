import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@superone/ui/components/ui/button'
import { Checkbox } from '@superone/ui/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@superone/ui/components/ui/dialog'
import { Input } from '@superone/ui/components/ui/input'
import type { BotSummary } from '@superone/shared/bot'
import { ROOM_MEMBERS_MAX, ROOM_MEMBERS_MIN, ROOM_NAME_MAX, ROOM_TURN_LIMIT_MAX, type RoomSummary } from '@superone/shared/bot-rooms'
import type { BotManagementAPI } from '@superone/shared/bot-management'
import { BotAvatar } from '../sidebar/BotRow'

const P = 'settings.bots.rooms'

export interface RoomDraft {
  id?: string
  name: string
  botIds: string[]
  /** Bot turns between two of the user's messages; null for no limit. */
  turnLimit?: number | null
}

function turnLimitValid(value: number | null | undefined): boolean {
  return value == null || (Number.isInteger(value) && value >= 1 && value <= ROOM_TURN_LIMIT_MAX)
}

export function RoomEditorDialog({
  draft,
  bots,
  api,
  onClose,
  onSaved,
}: {
  draft: RoomDraft | null
  bots: BotSummary[]
  api: BotManagementAPI
  onClose: () => void
  onSaved?: (room: RoomSummary) => void
}) {
  const { t } = useTranslation()
  const [editing, setEditing] = useState<RoomDraft | null>(draft)
  const [busy, setBusy] = useState(false)

  // A new draft replaces the one being edited, adopted while rendering.
  const [draftFor, setDraftFor] = useState(draft)
  if (draftFor !== draft) {
    setDraftFor(draft)
    setEditing(draft)
  }

  const toggle = (botId: string, checked: boolean) => {
    setEditing((current) => {
      if (!current) return current
      return {
        ...current,
        botIds: checked
          ? [...current.botIds, botId].slice(0, ROOM_MEMBERS_MAX)
          : current.botIds.filter((id) => id !== botId),
      }
    })
  }

  const save = async () => {
    if (!editing || busy) return
    setBusy(true)
    try {
      const input = { name: editing.name.trim(), botIds: editing.botIds, turnLimit: editing.turnLimit ?? null }
      const saved = editing.id
        ? await api.updateRoom({ id: editing.id, ...input })
        : await api.createRoom(input)
      onClose()
      onSaved?.(saved)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={!!editing} onOpenChange={(open) => { if (!open && !busy) onClose() }}>
      <DialogContent showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>{t(editing?.id ? `${P}.editTitle` : `${P}.createTitle`)}</DialogTitle>
          <DialogDescription>{t(`${P}.hint`, { min: ROOM_MEMBERS_MIN, max: ROOM_MEMBERS_MAX })}</DialogDescription>
        </DialogHeader>
        {editing && (
          <div className="space-y-3">
            <label className="block space-y-1 text-sm">
              <span>{t(`${P}.name`)}</span>
              <Input
                value={editing.name}
                maxLength={ROOM_NAME_MAX}
                onChange={(e) => setEditing({ ...editing, name: e.target.value })}
              />
            </label>
            <fieldset className="space-y-1.5">
              <legend className="text-sm">{t(`${P}.members`)}</legend>
              {bots.map((bot) => (
                <label key={bot.id} className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={editing.botIds.includes(bot.id)}
                    disabled={!editing.botIds.includes(bot.id) && editing.botIds.length >= ROOM_MEMBERS_MAX}
                    onCheckedChange={(checked) => toggle(bot.id, checked === true)}
                  />
                  <BotAvatar bot={bot} />
                  <span className="truncate">{bot.name}</span>
                </label>
              ))}
              {bots.length < ROOM_MEMBERS_MIN && (
                <p className="text-xs text-muted-foreground" role="note" data-room-too-few-bots>{t(`${P}.tooFewBots`, { min: ROOM_MEMBERS_MIN })}</p>
              )}
            </fieldset>
            <label className="block space-y-1 text-sm">
              <span>{t(`${P}.turnLimit`)}</span>
              <Input
                type="number"
                inputMode="numeric"
                min={1}
                max={ROOM_TURN_LIMIT_MAX}
                step={1}
                value={editing.turnLimit ?? ''}
                aria-invalid={!turnLimitValid(editing.turnLimit)}
                data-room-turn-limit=""
                onChange={(e) => setEditing({ ...editing, turnLimit: e.target.value === '' ? null : Number(e.target.value) })}
              />
              <span className="block text-xs text-muted-foreground">{t(`${P}.turnLimitHint`, { max: ROOM_TURN_LIMIT_MAX })}</span>
            </label>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>{t('common.cancel')}</Button>
          <Button
            onClick={() => void save()}
            disabled={busy || !editing?.name.trim() || (editing?.botIds.length ?? 0) < ROOM_MEMBERS_MIN || !turnLimitValid(editing?.turnLimit)}
          >
            {busy && <Loader2 className="size-4 animate-spin" />}
            {t('common.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function RoomDeleteDialog({
  room,
  api,
  onClose,
  onDeleted,
}: {
  room: Pick<RoomSummary, 'id' | 'name'> | null
  api: BotManagementAPI
  onClose: () => void
  onDeleted?: () => void
}) {
  const { t } = useTranslation()
  const [busy, setBusy] = useState(false)

  const confirm = async () => {
    if (!room || busy) return
    setBusy(true)
    try {
      await api.deleteRoom(room.id)
      onClose()
      onDeleted?.()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={!!room} onOpenChange={(open) => { if (!open && !busy) onClose() }}>
      <DialogContent showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>{t(`${P}.deleteTitle`, { name: room?.name })}</DialogTitle>
          <DialogDescription>{t(`${P}.deleteHint`)}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>{t('common.cancel')}</Button>
          <Button variant="destructive" disabled={busy} onClick={() => void confirm()}>
            {busy && <Loader2 className="size-4 animate-spin" />}
            {t('common.delete')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2, MessagesSquare, Plus } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@superone/ui/components/ui/button'
import { Input } from '@superone/ui/components/ui/input'
import { Checkbox } from '@superone/ui/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@superone/ui/components/ui/dialog'
import type { BotSummary } from '@superone/shared/bot'
import { ROOM_MEMBERS_MAX, ROOM_NAME_MAX, type RoomSummary } from '@superone/shared/bot-rooms'
import type { BotManagementAPI } from '@superone/shared/bot-management'
import { BotAvatar } from '../sidebar/BotRow'
import { useRooms } from './use-rooms'

const P = 'settings.bots.rooms'

type Editing = { id?: string; name: string; botIds: string[] }

/** Rooms the user creates: a name and the bots in it. Opening one shows it over the chat. */
export function BotRoomsPanel({ api, bots, onOpenRoom }: { api: BotManagementAPI; bots: BotSummary[]; onOpenRoom?: (roomId: string) => void }) {
  const { t } = useTranslation()
  const rooms = useRooms(true, api)
  const [editing, setEditing] = useState<Editing | null>(null)
  const [deleting, setDeleting] = useState<RoomSummary | null>(null)
  const [busy, setBusy] = useState(false)

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true)
    try {
      await action()
      return true
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
      return false
    } finally {
      setBusy(false)
    }
  }
  const save = () => editing && run(async () => {
    const input = { name: editing.name.trim(), botIds: editing.botIds }
    if (editing.id) await api.updateRoom({ id: editing.id, ...input })
    else await api.createRoom(input)
  }).then((ok) => { if (ok) setEditing(null) })
  const toggle = (botId: string, checked: boolean) => editing && setEditing({
    ...editing,
    botIds: checked ? [...editing.botIds, botId].slice(0, ROOM_MEMBERS_MAX) : editing.botIds.filter((id) => id !== botId),
  })

  return (
    <div className="px-3 py-2.5" data-bot-rooms>
      {rooms.length === 0
        ? <p className="text-xs text-muted-foreground">{t(`${P}.empty`)}</p>
        : (
          <ul className="divide-y divide-border/60">
            {rooms.map((room) => (
              <li key={room.id} className="flex min-w-0 items-center gap-2 py-2">
                <MessagesSquare className="size-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{room.name}</p>
                  <p className="truncate text-xs text-muted-foreground">{room.members.map((member) => member.name).join(', ')}</p>
                </div>
                {onOpenRoom && <Button size="sm" variant="ghost" onClick={() => onOpenRoom(room.id)}>{t(`${P}.open`)}</Button>}
                <Button size="sm" variant="ghost" onClick={() => setEditing({ id: room.id, name: room.name, botIds: room.members.map((member) => member.botId) })}>{t('common.edit')}</Button>
                <Button size="sm" variant="ghost" onClick={() => setDeleting(room)}>{t('common.delete')}</Button>
              </li>
            ))}
          </ul>
        )}
      <Button size="sm" variant="outline" className="mt-2" disabled={bots.length === 0} onClick={() => setEditing({ name: '', botIds: [] })}>
        <Plus className="size-4" />{t(`${P}.create`)}
      </Button>
      <Dialog open={!!editing} onOpenChange={(open) => { if (!open && !busy) setEditing(null) }}>
        <DialogContent showCloseButton={!busy}>
          <DialogHeader>
            <DialogTitle>{t(editing?.id ? `${P}.editTitle` : `${P}.createTitle`)}</DialogTitle>
            <DialogDescription>{t(`${P}.hint`, { max: ROOM_MEMBERS_MAX })}</DialogDescription>
          </DialogHeader>
          {editing && (
            <div className="space-y-3">
              <label className="block space-y-1 text-sm">
                <span>{t(`${P}.name`)}</span>
                <Input value={editing.name} maxLength={ROOM_NAME_MAX} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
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
              </fieldset>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditing(null)} disabled={busy}>{t('common.cancel')}</Button>
            <Button onClick={() => void save()} disabled={busy || !editing?.name.trim() || !editing?.botIds.length}>{busy && <Loader2 className="size-4 animate-spin" />}{t('common.save')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={!!deleting} onOpenChange={(open) => { if (!open && !busy) setDeleting(null) }}>
        <DialogContent showCloseButton={!busy}>
          <DialogHeader><DialogTitle>{t(`${P}.deleteTitle`, { name: deleting?.name })}</DialogTitle><DialogDescription>{t(`${P}.deleteHint`)}</DialogDescription></DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleting(null)} disabled={busy}>{t('common.cancel')}</Button>
            <Button variant="destructive" disabled={busy} onClick={() => deleting && void run(() => api.deleteRoom(deleting.id)).then((ok) => { if (ok) setDeleting(null) })}>{t('common.delete')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

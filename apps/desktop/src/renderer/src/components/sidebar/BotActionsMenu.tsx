import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Bot, MessagesSquare, Upload } from 'lucide-react'
import { toast } from 'sonner'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@superone/ui/components/ui/dropdown-menu'
import type { BotSummary } from '@superone/shared/bot'
import type { BotImportPreview, BotManagementAPI } from '@superone/shared/bot-management'
import { BotCreateDialog } from '../bots/BotCreateDialog'
import { BotImportDialog } from '../bots/BotImportDialog'
import { RoomEditorDialog, type RoomDraft } from '../rooms/RoomDialogs'
import { useOpenBot } from './use-open-bot'

export interface BotActionsMenuProps {
  trigger: ReactNode
  bots: BotSummary[]
  openHome: (botId: string) => Promise<{ sessionId: string; projectPath: string }>
  onSwitchSession: (folderPath: string, sessionId: string) => void | Promise<void>
  onOpenRoom?: (roomId: string) => void
  onClearRoom?: () => void
  location?: string | null
  api: BotManagementAPI
}

export function BotActionsMenu({
  trigger,
  bots,
  openHome,
  onSwitchSession,
  onOpenRoom,
  onClearRoom,
  location,
  api,
}: BotActionsMenuProps) {
  const { t } = useTranslation()
  const [creatingBot, setCreatingBot] = useState(false)
  const [creatingRoom, setCreatingRoom] = useState<RoomDraft | null>(null)
  const [importing, setImporting] = useState<BotImportPreview | null>(null)
  const { open: openBot } = useOpenBot({ openHome, onSwitchSession, onClearRoom, location })

  const startImport = async () => {
    try {
      const preview = await api.importPreview()
      if (preview) setImporting(preview)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => setCreatingBot(true)}>
            <Bot className="size-4" />
            {t('bots.actions.newBot')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setCreatingRoom({ name: '', botIds: [] })}>
            <MessagesSquare className="size-4" />
            {t('bots.actions.newRoom')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void startImport()}>
            <Upload className="size-4" />
            {t('bots.actions.importBot')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <BotCreateDialog
        open={creatingBot}
        existingNames={bots.map((bot) => bot.name)}
        api={api}
        onClose={() => setCreatingBot(false)}
        onCreated={async (created) => {
          await openBot(created)
        }}
      />

      <RoomEditorDialog
        draft={creatingRoom}
        bots={bots}
        api={api}
        onClose={() => setCreatingRoom(null)}
        onSaved={(room) => onOpenRoom?.(room.id)}
      />

      {importing && (
        <BotImportDialog
          preview={importing}
          onCancel={() => { void api.importCancel(importing.token); setImporting(null) }}
          onImport={async (spec, choices) => {
            try {
              const created = await api.importBot({ token: importing.token, spec, ...choices })
              setImporting(null)
              toast.success(t('settings.bots.import.done', { name: created.name }))
              await openBot(created)
            } catch (err) {
              toast.error(err instanceof Error ? err.message : String(err))
            }
          }}
        />
      )}
    </>
  )
}

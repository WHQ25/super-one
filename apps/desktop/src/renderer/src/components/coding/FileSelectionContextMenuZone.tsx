import { useState } from 'react'
import { Copy, MessageSquarePlus, StickyNote } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { openCodeCommentDraft } from '@/components/annotations/code-comment-note'
import { useChatStore } from '@/stores/chat'
import { useAppStore } from '@/stores/app'
import { shouldUseNativeContextMenu } from '@/lib/liquid-glass-platform'
import { showNativeContextMenu } from '@/lib/native-context-menu'
import { SelectionMenu } from '@/components/chat/SelectionContextMenu'
import { captureFileSelection, type CapturedFileSelection } from '@superone/ui/lib/selection/file-selection'

interface MenuState {
  x: number
  y: number
  copyText: string
  quoteText: string
  addComment: () => void
}

interface FileSelectionContextMenuZoneProps {
  filePath: string
  fileContent?: string | null
  captureSelection?: () => CapturedFileSelection | null
  children: React.ReactNode
  className?: string
}

export function FileSelectionContextMenuZone({ filePath, fileContent, captureSelection, children, className }: FileSelectionContextMenuZoneProps) {
  const { t } = useTranslation()
  const [menu, setMenu] = useState<MenuState | null>(null)
  const addUserSelection = useChatStore((s) => s.addUserSelection)
  const liquidGlass = useAppStore((s) => s.liquidGlass)

  const handleContextMenu = (event: React.MouseEvent<HTMLDivElement>) => {
    event.preventDefault()
    const captured = captureSelection ? captureSelection() : captureFileSelection(filePath, window.getSelection(), fileContent)
    if (!captured) return
    if (!captured.copyText && !captured.quoteText) return
    const quote = captured.quoteText
    const addComment = () => openCodeCommentDraft(quote, event.clientX, event.clientY)
    if (shouldUseNativeContextMenu(liquidGlass, window.app)) {
      void showNativeContextMenu([
        { id: 'copy', label: t('chat.selectionMenu.copy'), icon: Copy, onSelect: () => navigator.clipboard.writeText(captured.copyText) },
        { id: 'addToChat', label: t('chat.selectionMenu.addToChat'), icon: MessageSquarePlus, onSelect: () => addUserSelection(quote) },
        { id: 'addComment', label: t('chat.selectionMenu.addComment'), icon: StickyNote, onSelect: addComment },
      ])
      return
    }
    setMenu({ x: event.clientX, y: event.clientY, copyText: captured.copyText, quoteText: quote, addComment })
  }

  return (
    <div className={className} onContextMenu={handleContextMenu}>
      {children}
      {menu && (
        <SelectionMenu
          pos={{ x: menu.x, y: menu.y }}
          onCopy={() => navigator.clipboard.writeText(menu.copyText)}
          onAddToChat={() => addUserSelection(menu.quoteText)}
          onAddComment={menu.addComment}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  )
}

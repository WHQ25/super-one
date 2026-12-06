import { useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Save } from 'lucide-react'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { PasteTextDialog } from '@superone/chat-view/presenters/PasteChip'
import { PASTE_TEXT_DIALOG, PASTE_TEXT_EDITOR } from '@superone/ui/lib/chat/paste-chip-presentation'

/** A composer paste chip's full text, editable; ⌘/Ctrl+Enter saves it back into the chip. */
export function PasteChipPreview({ open, onOpenChange, text, onSave }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  text: string
  onSave: (text: string) => void
}) {
  const { t } = useTranslation()
  const [draft, setDraft] = useState(text)

  // Opening (or new text while open) restarts the draft during render.
  const [draftFor, setDraftFor] = useState([open, text])
  if (draftFor[0] !== open || draftFor[1] !== text) {
    setDraftFor([open, text])
    if (open) setDraft(text)
  }

  const dirty = draft !== text

  const handleSave = useCallback(() => {
    if (!dirty) return
    onSave(draft)
    onOpenChange(false)
  }, [onSave, dirty, draft, onOpenChange])

  return (
    <PasteTextDialog
      open={open}
      onOpenChange={onOpenChange}
      text={draft}
      titleExtra={dirty && <span className="ml-2 text-xs font-normal text-muted-foreground">{t('chat.pasteChip.unsaved')}</span>}
      actions={(
        <IconButton
          size="sm"
          className="disabled:opacity-40"
          onClick={handleSave}
          disabled={!dirty}
          tooltip={t('tooltips.save', { shortcut: '⌘/Ctrl+Enter' })}
        >
          <Save />
        </IconButton>
      )}
    >
      <textarea
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
            e.preventDefault()
            handleSave()
          }
        }}
        spellCheck={false}
        className="block w-full resize-none border-0 bg-transparent font-mono text-foreground outline-none focus:outline-none focus-visible:outline-none"
        style={{ ...PASTE_TEXT_EDITOR, lineHeight: `${PASTE_TEXT_EDITOR.lineHeight}px`, height: `${PASTE_TEXT_DIALOG.editorHeightRatio * 100}vh` }}
      />
    </PasteTextDialog>
  )
}

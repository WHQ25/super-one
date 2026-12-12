import { useState } from 'react'
import { View } from 'react-native'
import { StickyNote } from 'lucide-react-native'
import { PromptSheet } from '../prompts/PromptSheet'
import { PromptActions, PromptInput } from '../prompts/PromptControls'
import { monospace } from '../prompts/styles'
import { useMobileTheme } from '../theme/context'
import { Text } from './text'

/** The note being written: a new comment on `quote`, or the saved comment `id`. */
export interface CommentNote {
  id?: string
  quote: string
  text: string
}

/**
 * The desktop's sticky note, as a native sheet: the passage it is about, and
 * the comment. Saving an emptied saved comment deletes it, as on desktop.
 */
export function CommentNoteSheet({ note, onSave, onDelete, onDismiss }: {
  note: CommentNote
  onSave: (text: string) => void
  onDelete: () => void
  onDismiss: () => void
}) {
  const { tokens: { colors, radius } } = useMobileTheme()
  const [text, setText] = useState(note.text)
  const saved = note.id !== undefined
  const save = () => {
    const trimmed = text.trim()
    if (trimmed) onSave(trimmed)
    else if (saved) onDelete()
  }
  return (
    <PromptSheet title="Comment" icon={StickyNote} onDismiss={onDismiss}
      footer={<PromptActions tone="submit" approveLabel="Save" rejectLabel={saved ? 'Delete Comment' : 'Cancel'}
        disabled={!saved && !text.trim()} onApprove={save} onReject={saved ? onDelete : onDismiss} />}>
      <View testID="comment-note-quote" style={{ borderLeftWidth: 2, borderLeftColor: colors.border, borderRadius: radius.sm, backgroundColor: colors.muted, paddingHorizontal: 10, paddingVertical: 8 }}>
        <Text numberOfLines={6} style={{ fontFamily: monospace, fontSize: 12, lineHeight: 18, color: colors.mutedForeground }}>{note.quote}</Text>
      </View>
      <PromptInput testID="comment-note-input" accessibilityLabel="Comment" placeholder="Add a comment…" multiline autoFocus
        value={text} onChangeText={setText} style={{ minHeight: 96, textAlignVertical: 'top' }} />
    </PromptSheet>
  )
}

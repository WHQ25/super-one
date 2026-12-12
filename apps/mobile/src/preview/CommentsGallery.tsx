import { useState } from 'react'
import { View } from 'react-native'
import type { ComposerQuotes } from '../composer-quotes'
import { useMobileTheme } from '../theme/context'
import { Button } from '../ui'
import { stickyForComment, stickyForDraft } from '@superone/ui/lib/annotations/sticky-palette'
import { CommentNoteEditor, type CommentNote } from '../ui/comment-note'
import { ComposerQuoteChips } from '../ui/composer-quote-chips'
import { Text } from '../ui/text'

const LONG = 'The refresh handler retries the request after rotating the token, but the retry reuses the stale header. '.repeat(4)

export const PREVIEW_QUOTES: ComposerQuotes = {
  userSelections: ['`retry()` runs twice when the token expires mid-request', 'src/auth/session.ts:L42-L44\nconst token = await refresh()\nreturn retry(request)\n'],
  replyComments: [
    { id: 'c1', messageId: 'a1', anchorText: 'rotating the token', quote: 'rotating the token', text: 'Why rotate here instead of in the interceptor?' },
    { id: 'c2', messageId: 'a1', anchorText: 'stale header', quote: LONG, text: '这里的重试是不是应该先刷新 header？'.repeat(3) },
    { id: 'c3', messageId: null, anchorText: '', surface: 'code', quote: 'src/auth/session.ts:L42\nconst token = await refresh()', text: 'Await before retry.' },
  ],
}

/** Production quote chips and Post-it comment note, with every callback logged instead of sent. */
export function CommentsGallery() {
  const { tokens: { colors } } = useMobileTheme()
  const [quotes, setQuotes] = useState(PREVIEW_QUOTES)
  const [note, setNote] = useState<CommentNote | null>(null)
  const [log, setLog] = useState('Tap a chip, a comment, or a button below.')
  const record = (line: string) => setLog(line)
  return <View style={{ padding: 16, gap: 8 }}>
    <Text accessibilityRole="header" style={{ color: colors.foreground, fontSize: 16 }}>Composer quotes and comments</Text>
    <View style={{ borderWidth: 1, borderColor: colors.border, borderRadius: 12, minHeight: 44 }}>
      <ComposerQuoteChips quotes={quotes}
        onRemoveSelection={(index) => { record(`removeSelection(${index})`); setQuotes((q) => ({ ...q, userSelections: q.userSelections.filter((_, i) => i !== index) })) }}
        onClearSelections={() => { record('clearSelections()'); setQuotes((q) => ({ ...q, userSelections: [] })) }}
        onOpenComment={(id) => {
          const comment = quotes.replyComments.find((c) => c.id === id)
          record(`openComment(${id})`)
          if (comment) setNote({ id, quote: comment.quote, text: comment.text })
        }}
        onRemoveComment={(id) => { record(`removeComment(${id})`); setQuotes((q) => ({ ...q, replyComments: q.replyComments.filter((c) => c.id !== id) })) }}
        onClearComments={() => { record('clearComments()'); setQuotes((q) => ({ ...q, replyComments: [] })) }} />
    </View>
    <Button label="New comment" onPress={() => setNote({ quote: 'rotating the token', text: '' })} />
    <Button label="New comment on a long passage" onPress={() => setNote({ quote: LONG, text: '' })} />
    <Button label="Reset chips" onPress={() => setQuotes(PREVIEW_QUOTES)} />
    <Text selectable style={{ color: colors.mutedForeground, fontSize: 12 }}>{log}</Text>
    {note ? <CommentNoteEditor key={note.id ?? 'new'} note={note}
      swatch={note.id !== undefined ? stickyForComment(note.id, quotes.replyComments) : stickyForDraft(quotes.replyComments.length)} onDismiss={() => { record('dismiss()'); setNote(null) }}
      onSave={(text) => { record(`save(${JSON.stringify(text)})`); setNote(null) }}
      onDelete={() => { record(`delete(${note.id})`); setNote(null) }} /> : null}
  </View>
}

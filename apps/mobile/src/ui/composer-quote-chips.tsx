import type { ReactNode } from 'react'
import { Pressable, View } from 'react-native'
import { StickyNote, TextQuote, X } from 'lucide-react-native'
import { stickyForIndex } from '@superone/ui/lib/annotations/sticky-palette'
import type { ComposerComment, ComposerQuotes } from '../composer-quotes'
import { useMobileLocale } from '../i18n/context'
import { monospace } from '../prompts/styles'
import { useMobileTheme } from '../theme/context'
import { AnchoredMenu, useMenuAnchor } from './anchored-menu'
import { Text } from './text'

/**
 * What the next turn quotes, above the composer field: one chip per Add to
 * Chat selection, and the comments as one counted chip whose list opens each
 * note — numbered and colored like its pin on the transcript, as on desktop.
 */
export function ComposerQuoteChips({ quotes, onRemoveSelection, onOpenComment, onRemoveComment, onClearComments }: {
  quotes: ComposerQuotes
  onRemoveSelection: (index: number) => void
  onOpenComment: (id: string) => void
  onRemoveComment: (id: string) => void
  onClearComments: () => void
}) {
  const { userSelections, replyComments } = quotes
  if (!userSelections.length && !replyComments.length) return null
  return (
    <View testID="composer-quote-chips" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, padding: 6 }}>
      {userSelections.map((quote, index) => (
        <SelectionChip key={`${index}:${quote}`} quote={quote} onRemove={() => onRemoveSelection(index)} />
      ))}
      {replyComments.length ? <CommentsChip comments={replyComments} onOpen={onOpenComment} onRemove={onRemoveComment} onClear={onClearComments} /> : null}
    </View>
  )
}

function Chip({ icon, label, removeLabel, onPress, onRemove, anchorRef }: {
  icon: ReactNode; label: string; removeLabel: string; onPress: () => void; onRemove: () => void
  anchorRef: ReturnType<typeof useMenuAnchor>['ref']
}) {
  const { tokens: { colors, radius } } = useMobileTheme()
  return (
    <View style={{ maxWidth: '100%', flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: radius.sm, backgroundColor: colors.muted, paddingHorizontal: 6, paddingVertical: 2 }}>
      <Pressable ref={anchorRef} accessibilityRole="button" accessibilityLabel={label} onPress={onPress} hitSlop={{ top: 10, bottom: 10, left: 6 }}
        style={{ flexShrink: 1, flexDirection: 'row', alignItems: 'center', gap: 4 }}>
        {icon}
        <Text numberOfLines={1} style={{ flexShrink: 1, maxWidth: 220, fontSize: 12, color: colors.foreground }}>{label}</Text>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={removeLabel} hitSlop={10} onPress={onRemove} style={{ marginLeft: 2, opacity: 0.7 }}>
        <X size={10} color={colors.mutedForeground} />
      </Pressable>
    </View>
  )
}

function QuoteText({ quote, lines }: { quote: string; lines?: number }) {
  const { tokens: { colors, radius } } = useMobileTheme()
  return (
    <Text numberOfLines={lines} style={{ borderRadius: radius.sm, backgroundColor: colors.muted, padding: 8, fontFamily: monospace, fontSize: 12, lineHeight: 18, color: colors.mutedForeground }}>
      {quote}
    </Text>
  )
}

function SelectionChip({ quote, onRemove }: { quote: string; onRemove: () => void }) {
  const { ref, ...menu } = useMenuAnchor()
  const { tokens: { colors } } = useMobileTheme()
  const { t } = useMobileLocale()
  const firstLine = quote.split('\n').find((line) => line.trim())?.trim() ?? quote
  return (
    <>
      <Chip anchorRef={ref} icon={<TextQuote size={12} color={colors.mutedForeground} />} label={firstLine}
        removeLabel={`${t('Remove Quote')}: ${firstLine}`} onPress={menu.open} onRemove={onRemove} />
      <AnchoredMenu anchor={menu.anchor} title={t('Add to Chat')} onDismiss={menu.close} width={640}>
        <View style={{ paddingHorizontal: 4, paddingBottom: 4 }}><QuoteText quote={quote} /></View>
      </AnchoredMenu>
    </>
  )
}

function CommentsChip({ comments, onOpen, onRemove, onClear }: {
  comments: ComposerComment[]; onOpen: (id: string) => void; onRemove: (id: string) => void; onClear: () => void
}) {
  const { ref, ...menu } = useMenuAnchor()
  const { tokens: { colors } } = useMobileTheme()
  const { t } = useMobileLocale()
  const count = t(comments.length === 1 ? '{{count}} comment' : '{{count}} comments').replace('{{count}}', String(comments.length))
  return (
    <>
      <Chip anchorRef={ref} icon={<StickyNote size={12} color={colors.primary} />} label={count}
        removeLabel={t('Remove Comments')} onPress={menu.open} onRemove={onClear} />
      <AnchoredMenu anchor={menu.anchor} title={count} onDismiss={menu.close} width={640}>
        <View style={{ gap: 8, paddingHorizontal: 4, paddingBottom: 4 }}>
          {comments.map((comment, index) => (
            <CommentRow key={comment.id} comment={comment} index={index}
              onOpen={() => { menu.close(); onOpen(comment.id) }} onRemove={() => onRemove(comment.id)} />
          ))}
        </View>
      </AnchoredMenu>
    </>
  )
}

function CommentRow({ comment, index, onOpen, onRemove }: { comment: ComposerComment; index: number; onOpen: () => void; onRemove: () => void }) {
  const { tokens: { colors, radius } } = useMobileTheme()
  const { t } = useMobileLocale()
  const swatch = stickyForIndex(index)
  return (
    <View style={{ gap: 6, borderRadius: radius.sm, backgroundColor: colors.background, padding: 6 }}>
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
        <Pressable testID={`composer-comment-${index}`} accessibilityRole="button" accessibilityLabel={comment.text} onPress={onOpen}
          style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
          <View style={{ width: 16, height: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: swatch.paper.base }}>
            <Text style={{ fontSize: 9, fontWeight: '600', color: swatch.text }}>{index + 1}</Text>
          </View>
          <Text style={{ flex: 1, fontSize: 13, lineHeight: 19, color: colors.foreground }}>{comment.text}</Text>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel={`${t('Delete Comment')}: ${comment.text}`} hitSlop={10} onPress={onRemove} style={{ opacity: 0.7, paddingTop: 2 }}>
          <X size={12} color={colors.mutedForeground} />
        </Pressable>
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel={comment.text} onPress={onOpen}><QuoteText quote={comment.quote} lines={4} /></Pressable>
    </View>
  )
}

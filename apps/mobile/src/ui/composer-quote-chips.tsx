import type { ReactNode } from 'react'
import { Pressable, View } from 'react-native'
import { Quote, StickyNote, X } from 'lucide-react-native'
import { parseFilePrefix } from '@superone/shared/file-quote-prefix'
import { stickyForIndex } from '@superone/ui/lib/annotations/sticky-palette'
import type { ComposerComment, ComposerQuotes } from '../composer-quotes'
import { useMobileLocale } from '../i18n/context'
import { monospace } from '../prompts/styles'
import { useMobileTheme } from '../theme/context'
import { AnchoredMenu, useMenuAnchor } from './anchored-menu'
import { CHIP_HEIGHT, CHIP_HIT_SLOP } from './chip-metrics'
import { FileTypeIcon } from './file-icon'
import { Text } from './text'

/**
 * What the next turn quotes, above the composer field: one grouped chip for
 * Add to Chat selections (matching desktop's `UserSelectionChip`), and the
 * comments as one counted chip whose list opens each note.
 */
export function ComposerQuoteChips({ quotes, onRemoveSelection, onClearSelections, onOpenComment, onRemoveComment, onClearComments }: {
  quotes: ComposerQuotes
  onRemoveSelection: (index: number) => void
  onClearSelections?: () => void
  onOpenComment: (id: string) => void
  onRemoveComment: (id: string) => void
  onClearComments: () => void
}) {
  const { userSelections, replyComments } = quotes
  if (!userSelections.length && !replyComments.length) return null
  const clearSelections = onClearSelections ?? (() => {
    for (let i = userSelections.length - 1; i >= 0; i--) onRemoveSelection(i)
  })
  return (
    <View testID="composer-quote-chips" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, padding: 8 }}>
      {userSelections.length ? (
        <SelectionChip selections={userSelections} onRemoveAt={onRemoveSelection} onClear={clearSelections} />
      ) : null}
      {replyComments.length ? <CommentsChip comments={replyComments} onOpen={onOpenComment} onRemove={onRemoveComment} onClear={onClearComments} /> : null}
    </View>
  )
}

function previewOf(text: string, max = 60): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max)}…` : flat
}

function basenameOf(path: string): string {
  return path.split(/[/\\]/).pop() || path
}

function Chip({ icon, label, accessibilityLabel, removeLabel, onPress, onRemove, anchorRef }: {
  icon: ReactNode; label: ReactNode; accessibilityLabel: string; removeLabel: string; onPress: () => void; onRemove: () => void
  anchorRef: ReturnType<typeof useMenuAnchor>['ref']
}) {
  const { tokens: { colors, radius } } = useMobileTheme()
  return (
    <View style={{ maxWidth: '100%', minHeight: CHIP_HEIGHT, flexDirection: 'row', alignItems: 'center', gap: 6, borderRadius: radius.md, backgroundColor: colors.muted, paddingHorizontal: 10, paddingVertical: 5 }}>
      <Pressable ref={anchorRef} accessibilityRole="button" accessibilityLabel={accessibilityLabel} onPress={onPress} hitSlop={CHIP_HIT_SLOP}
        style={{ flexShrink: 1, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        {icon}
        {typeof label === 'string'
          ? <Text numberOfLines={1} style={{ flexShrink: 1, maxWidth: 240, fontSize: 13, color: colors.foreground }}>{label}</Text>
          : label}
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={removeLabel} hitSlop={10} onPress={onRemove} style={{ marginLeft: 2, padding: 2, opacity: 0.75 }}>
        <X size={14} color={colors.mutedForeground} />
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

function SelectionChip({ selections, onRemoveAt, onClear }: {
  selections: string[]; onRemoveAt: (index: number) => void; onClear: () => void
}) {
  const { ref, ...menu } = useMenuAnchor()
  const { tokens: { colors } } = useMobileTheme()
  const { t } = useMobileLocale()
  const isMulti = selections.length > 1
  const firstParsed = !isMulti ? parseFilePrefix(selections[0]) : null
  const firstBasename = firstParsed ? basenameOf(firstParsed.filePath) : ''
  const countLabel = t(selections.length === 1 ? '{{count}} quote' : '{{count}} quotes').replace('{{count}}', String(selections.length))
  const menuTitle = selections.length === 1
    ? t('Quoted selection')
    : t('{{count}} quoted selections').replace('{{count}}', String(selections.length))

  let icon: ReactNode
  let label: ReactNode
  let accessibilityLabel: string
  if (isMulti) {
    icon = <Quote size={14} color={colors.primary} />
    label = countLabel
    accessibilityLabel = countLabel
  } else if (firstParsed) {
    icon = <FileTypeIcon name={firstBasename} size={15} />
    accessibilityLabel = `${firstBasename} ${firstParsed.rangeText}`
    label = (
      <View style={{ flexShrink: 1, maxWidth: 240, flexDirection: 'row', alignItems: 'center', gap: 5 }}>
        <Text numberOfLines={1} style={{ fontSize: 13, fontWeight: '500', color: colors.foreground }}>{firstBasename}</Text>
        <Text numberOfLines={1} style={{ flexShrink: 1, fontFamily: monospace, fontSize: 13, color: colors.mutedForeground }}>{firstParsed.rangeText}</Text>
      </View>
    )
  } else {
    const preview = previewOf(selections[0])
    icon = <Quote size={14} color={colors.primary} />
    label = preview
    accessibilityLabel = preview
  }

  return (
    <>
      <Chip anchorRef={ref} icon={icon} label={label} accessibilityLabel={accessibilityLabel}
        removeLabel={isMulti ? t('Remove Quotes') : `${t('Remove Quote')}: ${accessibilityLabel}`} onPress={menu.open} onRemove={onClear} />
      <AnchoredMenu anchor={menu.anchor} title={menuTitle} onDismiss={menu.close} width={640}>
        <View style={{ gap: 8, paddingHorizontal: 4, paddingBottom: 4 }}>
          {selections.map((quote, index) => (
            <SelectionRow key={`${index}:${quote}`} quote={quote} onRemove={() => onRemoveAt(index)} />
          ))}
        </View>
      </AnchoredMenu>
    </>
  )
}

function SelectionRow({ quote, onRemove }: { quote: string; onRemove: () => void }) {
  const { tokens: { colors, radius } } = useMobileTheme()
  const { t } = useMobileLocale()
  const parsed = parseFilePrefix(quote)
  const basename = parsed ? basenameOf(parsed.filePath) : ''
  const itemLabel = parsed ? `${basename} ${parsed.rangeText}` : previewOf(quote)
  return (
    <View style={{ gap: 6, borderRadius: radius.sm, backgroundColor: colors.background, padding: 6 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        {parsed ? (
          <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 4 }}>
            <FileTypeIcon name={basename} size={12} />
            <Text numberOfLines={1} style={{ fontSize: 12, fontWeight: '500', color: colors.foreground }}>{basename}</Text>
            <Text numberOfLines={1} style={{ flexShrink: 1, fontFamily: monospace, fontSize: 12, color: colors.mutedForeground }}>{parsed.rangeText}</Text>
          </View>
        ) : <View style={{ flex: 1 }} />}
        <Pressable accessibilityRole="button" accessibilityLabel={`${t('Remove Quote')}: ${itemLabel}`} hitSlop={10} onPress={onRemove} style={{ opacity: 0.7 }}>
          <X size={12} color={colors.mutedForeground} />
        </Pressable>
      </View>
      <QuoteText quote={parsed ? parsed.body : quote} />
    </View>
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
      <Chip anchorRef={ref} icon={<StickyNote size={14} color={colors.primary} />} label={count} accessibilityLabel={count}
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

import { memo, type ReactNode } from 'react'
import { Platform, Pressable, StyleSheet, View, type TextStyle, type ViewStyle } from 'react-native'
import {
  Bell,
  Bot,
  Folder,
  Globe,
  Info,
  MessageSquare,
  MessageSquareText,
  Network,
  Paintbrush,
  Settings,
  Smartphone,
  type LucideIcon,
} from 'lucide-react-native'
import { formatCompactAge } from '@superone/shared/relative-time'
import { sessionTagHits } from '@superone/shared/session-title-search'
import {
  findHighlightSegments,
  type GlobalSearchResultItem,
  type GlobalSearchSettingIconKey,
} from '../global-search-state'
import { useMobileLocale } from '../i18n/context'
import { useMobileTheme } from '../theme/context'
import { EnvironmentKindIcon } from './environment-kind-icon'
import { FileTypeIcon } from './file-icon'
import { Text } from './text'

const SETTING_ICONS: Record<GlobalSearchSettingIconKey, LucideIcon> = {
  appearance: Paintbrush,
  language: Globe,
  mesh: Network,
  devices: Smartphone,
  voice: Bell,
  about: Info,
}

const MONO_FONT = Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' })

function HighlightedText({
  text,
  query,
  explicitIndices,
  numberOfLines = 1,
  style,
}: {
  text: string
  query: string
  explicitIndices?: readonly number[]
  numberOfLines?: number
  style?: TextStyle
}) {
  const { tokens: { colors } } = useMobileTheme()
  const segments = findHighlightSegments(text, query, explicitIndices)
  return (
    <Text numberOfLines={numberOfLines} style={style}>
      {segments.map((segment, index) => (
        segment.matched ? (
          <Text key={index} style={{ color: colors.primary, fontWeight: '600' }}>
            {segment.text}
          </Text>
        ) : (
          segment.text
        )
      ))}
    </Text>
  )
}

const MAX_VISIBLE_SESSION_TAGS = 3

function MetaChip({ icon, tinted = false, style, children }: { icon?: ReactNode; tinted?: boolean; style?: ViewStyle; children: ReactNode }) {
  const { tokens: { colors } } = useMobileTheme()
  return (
    <View style={[{
      flexDirection: 'row', alignItems: 'center', gap: 3, minWidth: 0, paddingHorizontal: 5, paddingVertical: 1, borderRadius: 4,
      backgroundColor: tinted ? `${colors.primary}1F` : colors.muted,
    }, style]}>
      {icon}
      {children}
    </View>
  )
}

/**
 * Tags a query word hit come first with the hit highlighted like the title,
 * so a tag-only match explains itself; a tag the query names in full is tinted
 * whole. Tags the query missed shrink first when the row runs out of room.
 */
function SessionTagChips({ tags, query }: { tags: readonly string[]; query: string }) {
  const { tokens: { colors } } = useMobileTheme()
  const hits = sessionTagHits(tags, query)
  const ordered = [...tags.filter((tag) => hits.has(tag)), ...tags.filter((tag) => !hits.has(tag))]
  const visible = ordered.slice(0, MAX_VISIBLE_SESSION_TAGS)
  const overflow = ordered.length - visible.length
  return (
    <>
      {visible.map((tag) => {
        const hitLength = hits.get(tag) ?? 0
        const whole = hitLength === tag.length
        return (
          <MetaChip key={tag} tinted={whole} style={{ flexShrink: hitLength === 0 ? 6 : 1 }}>
            <HighlightedText
              text={tag}
              query=""
              explicitIndices={Array.from({ length: hitLength }, (_, i) => i)}
              style={{ fontSize: 11, lineHeight: 16, color: whole ? colors.primary : colors.mutedForeground, flexShrink: 1 }}
            />
          </MetaChip>
        )
      })}
      {overflow > 0 ? (
        <Text style={{ fontSize: 11, color: colors.mutedForeground, flexShrink: 0 }}>+{overflow}</Text>
      ) : null}
    </>
  )
}

export interface GlobalSearchResultRowProps {
  item: GlobalSearchResultItem
  highlightQuery: string
  showEnvironment: boolean
  onSelect: (item: GlobalSearchResultItem) => void
}

export const GlobalSearchResultRow = memo(function GlobalSearchResultRow({
  item,
  highlightQuery,
  showEnvironment,
  onSelect,
}: GlobalSearchResultRowProps) {
  const { tokens } = useMobileTheme()
  const { colors, radius, spacing } = tokens
  const { locale } = useMobileLocale()

  const iconBoxStyle = {
    width: 30,
    height: 30,
    borderRadius: radius.sm,
    backgroundColor: colors.muted,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    flexShrink: 0,
  }

  const rowBaseStyle = {
    flexDirection: 'row' as const,
    alignItems: item.kind === 'session-content' ? ('flex-start' as const) : ('center' as const),
    gap: spacing.sm,
    paddingHorizontal: spacing.sm,
    paddingVertical: 9,
    borderRadius: radius.md,
  }

  if (item.kind === 'session-title') {
    const age = item.lastActiveAt ? formatCompactAge(item.lastActiveAt, { locale }) : ''
    return (
      <Pressable
        testID={`global-search-row-${item.key}`}
        accessibilityRole="button"
        onPress={() => onSelect(item)}
        style={({ pressed }) => [rowBaseStyle, { backgroundColor: pressed ? colors.muted : 'transparent' }]}
      >
        <View style={iconBoxStyle}>
          <MessageSquare size={15} color={colors.mutedForeground} />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <HighlightedText
            text={item.title}
            query={highlightQuery}
            style={{ fontSize: 14, fontWeight: '500', color: colors.foreground }}
          />
          <View testID={`global-search-row-meta-${item.key}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4, overflow: 'hidden' }}>
            <MetaChip icon={<Folder size={11} color={colors.mutedForeground} />} style={{ flexShrink: 1 }}>
              <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 16, color: colors.mutedForeground, flexShrink: 1 }}>
                {item.folderName}
              </Text>
            </MetaChip>
            {showEnvironment ? (
              <MetaChip
                icon={<EnvironmentKindIcon kind={item.environmentKind ?? (item.connectionId === 'local' ? 'local' : 'cli-node')} activePath={item.environmentActivePath} size={11} />}
                style={{ flexShrink: 0, maxWidth: 120 }}
              >
                <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 16, color: colors.mutedForeground, flexShrink: 1 }}>
                  {item.environmentLabel}
                </Text>
              </MetaChip>
            ) : null}
            {item.row.tags?.length ? <SessionTagChips tags={item.row.tags} query={highlightQuery} /> : null}
          </View>
        </View>
        {age ? <Text style={{ fontSize: 12, color: colors.mutedForeground }}>{age}</Text> : null}
      </Pressable>
    )
  }

  if (item.kind === 'session-content') {
    const age = item.createdAt ? formatCompactAge(item.createdAt, { locale }) : ''
    const metaParts = [
      item.folderName,
      ...(showEnvironment ? [item.environmentLabel] : []),
      ...(age ? [age] : []),
    ].filter(Boolean)
    return (
      <Pressable
        testID={`global-search-row-${item.key}`}
        accessibilityRole="button"
        onPress={() => onSelect(item)}
        style={({ pressed }) => [rowBaseStyle, { backgroundColor: pressed ? colors.muted : 'transparent' }]}
      >
        <View style={[iconBoxStyle, { marginTop: 2 }]}>
          <MessageSquareText size={15} color={colors.mutedForeground} />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.xs }}>
            <Text numberOfLines={1} style={{ fontSize: 13, fontWeight: '600', color: colors.foreground, flex: 1 }}>
              {item.title}
            </Text>
            <Text numberOfLines={1} style={{ fontSize: 11, color: colors.mutedForeground, flexShrink: 1 }}>
              {metaParts.join(' · ')}
            </Text>
          </View>
          <HighlightedText
            text={item.snippet}
            query={highlightQuery}
            numberOfLines={2}
            style={{ fontSize: 12, lineHeight: 17, color: colors.mutedForeground, marginTop: 2 }}
          />
        </View>
      </Pressable>
    )
  }

  if (item.kind === 'file') {
    const pillText = showEnvironment
      ? `${item.projectName} · ${item.environmentLabel}`
      : item.projectName
    return (
      <Pressable
        testID={`global-search-row-${item.key}`}
        accessibilityRole="button"
        onPress={() => onSelect(item)}
        style={({ pressed }) => [rowBaseStyle, { backgroundColor: pressed ? colors.muted : 'transparent' }]}
      >
        <View style={iconBoxStyle}>
          <FileTypeIcon name={item.name} directory={item.isDirectory} size={16} />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <HighlightedText
            text={item.name}
            query={highlightQuery}
            explicitIndices={item.matchIndices.length > 0 ? item.matchIndices : undefined}
            style={{ fontSize: 14, fontWeight: '500', color: colors.foreground }}
          />
          {item.parentDir ? (
            <Text numberOfLines={1} style={{ fontSize: 11, fontFamily: MONO_FONT, color: colors.mutedForeground, marginTop: 2 }}>
              {item.parentDir}
            </Text>
          ) : null}
        </View>
        <View
          style={{
            maxWidth: 140,
            paddingHorizontal: 7,
            paddingVertical: 3,
            borderRadius: radius.sm,
            backgroundColor: colors.muted,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: colors.border,
          }}
        >
          <Text numberOfLines={1} style={{ fontSize: 11, color: colors.mutedForeground }}>
            {pillText}
          </Text>
        </View>
      </Pressable>
    )
  }

  if (item.kind === 'bot') {
    return (
      <Pressable
        testID={`global-search-row-${item.key}`}
        accessibilityRole="button"
        onPress={() => onSelect(item)}
        style={({ pressed }) => [rowBaseStyle, { backgroundColor: pressed ? colors.muted : 'transparent' }]}
      >
        <View style={iconBoxStyle}>
          <Bot size={15} color={colors.mutedForeground} />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <HighlightedText
            text={item.name}
            query={highlightQuery}
            style={{ fontSize: 14, fontWeight: '500', color: colors.foreground }}
          />
          {item.description ? (
            <Text numberOfLines={1} style={{ fontSize: 12, color: colors.mutedForeground, marginTop: 2 }}>
              {item.description}
            </Text>
          ) : null}
        </View>
      </Pressable>
    )
  }

  const SettingIcon = SETTING_ICONS[item.iconKey] ?? Settings
  return (
    <Pressable
      testID={`global-search-row-${item.key}`}
      accessibilityRole="button"
      onPress={() => onSelect(item)}
      style={({ pressed }) => [rowBaseStyle, { backgroundColor: pressed ? colors.muted : 'transparent' }]}
    >
      <View style={iconBoxStyle}>
        <SettingIcon size={15} color={colors.mutedForeground} />
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
          {item.parentLabel && item.parentLabel !== item.title ? (
            <>
              <Text numberOfLines={1} style={{ fontSize: 12, color: colors.mutedForeground }}>
                {item.parentLabel}
              </Text>
              <Text style={{ fontSize: 12, color: colors.mutedForeground }}>/</Text>
            </>
          ) : null}
          <HighlightedText
            text={item.title}
            query={highlightQuery}
            style={{ fontSize: 14, fontWeight: '500', color: colors.foreground, flexShrink: 1 }}
          />
        </View>
        {item.description ? (
          <HighlightedText
            text={item.description}
            query={highlightQuery}
            style={{ fontSize: 12, color: colors.mutedForeground, marginTop: 2 }}
          />
        ) : null}
      </View>
    </Pressable>
  )
})

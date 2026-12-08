import { useMemo } from 'react'
import { Pressable, ScrollView, StyleSheet, View } from 'react-native'
import { availableScopes, type GlobalSearchScope } from '../global-search-state'
import { useMobileLocale } from '../i18n/context'
import { useMobileTheme } from '../theme/context'
import { Text } from './text'

const SCOPE_LABELS: Record<GlobalSearchScope, string> = {
  all: 'All',
  sessions: 'Sessions',
  files: 'Files',
  settings: 'Settings',
  bots: 'Bots',
}

export interface GlobalSearchFiltersProps {
  scope: GlobalSearchScope
  onScopeChange: (scope: GlobalSearchScope) => void
  botsEnabled?: boolean
  totalCount: number
}

export function GlobalSearchFilters({
  scope,
  onScopeChange,
  botsEnabled = false,
  totalCount,
}: GlobalSearchFiltersProps) {
  const { tokens } = useMobileTheme()
  const { colors, radius, spacing } = tokens
  const { t } = useMobileLocale()
  const scopes = useMemo(() => availableScopes(botsEnabled), [botsEnabled])

  const countLabel = totalCount === 1
    ? t('1 result')
    : t('{{count}} results').replace('{{count}}', String(totalCount))

  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: spacing.xs, paddingLeft: spacing.md, paddingRight: spacing.sm, gap: spacing.sm, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border }}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}
        style={{ flex: 1 }}
      >
        {scopes.map((id) => {
          const active = scope === id
          return (
            <Pressable
              key={id}
              testID={`global-search-scope-${id}`}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              onPress={() => onScopeChange(id)}
              style={({ pressed }) => ({
                paddingHorizontal: 12,
                paddingVertical: 6,
                borderRadius: radius.pill,
                backgroundColor: active ? colors.primary : colors.muted,
                opacity: pressed ? 0.75 : 1,
              })}
            >
              <Text style={{ fontSize: 13, fontWeight: active ? '600' : '500', color: active ? colors.primaryForeground : colors.foreground }}>
                {t(SCOPE_LABELS[id])}
              </Text>
            </Pressable>
          )
        })}
      </ScrollView>

      {totalCount > 0 ? (
        <Text testID="global-search-result-count" style={{ fontSize: 12, color: colors.mutedForeground }}>
          {countLabel}
        </Text>
      ) : null}
    </View>
  )
}

import { useMemo } from 'react'
import { Pressable, ScrollView, StyleSheet, View } from 'react-native'
import { Folder, Monitor, X } from 'lucide-react-native'
import {
  availableScopes,
  type EnvironmentFilterValue,
  type GlobalSearchScope,
  type ProjectFilterValue,
} from '../global-search-state'
import { useMobileLocale } from '../i18n/context'
import type { MobileEnvironmentBucket } from '../multi-device-state'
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
  buckets: readonly MobileEnvironmentBucket[]
  environmentFilter: EnvironmentFilterValue
  projectFilter: ProjectFilterValue
  currentProjectKey?: string | null
  onClearEnvironment?: () => void
  onClearProject?: () => void
  onClearAllFilters?: () => void
  onOpenFilterSheet?: () => void
}

export function GlobalSearchFilters({
  scope,
  onScopeChange,
  botsEnabled = false,
  totalCount,
  buckets,
  environmentFilter,
  projectFilter,
  currentProjectKey,
  onClearEnvironment,
  onClearProject,
  onClearAllFilters,
  onOpenFilterSheet,
}: GlobalSearchFiltersProps) {
  const { tokens } = useMobileTheme()
  const { colors, radius, spacing } = tokens
  const { t } = useMobileLocale()
  const scopes = useMemo(() => availableScopes(botsEnabled), [botsEnabled])

  const envLabel = useMemo(() => {
    if (environmentFilter === 'all' || environmentFilter.length === 0) return null
    if (environmentFilter.length === 1) {
      const target = buckets.find((b) => b.environmentId === environmentFilter[0])
      return target?.label ?? environmentFilter[0]
    }
    return `${t('Environments')} (${environmentFilter.length})`
  }, [environmentFilter, buckets, t])

  const projectLabel = useMemo(() => {
    if (projectFilter === 'default' || projectFilter === 'all') return null
    if (projectFilter === 'current') {
      if (!currentProjectKey) return null
      for (const bucket of buckets) {
        const match = bucket.projects.find((p) => p.key === currentProjectKey)
        if (match) return match.project.name
      }
      return t('Current Project')
    }
    if (projectFilter.length === 0) return null
    if (projectFilter.length === 1) {
      for (const bucket of buckets) {
        const match = bucket.projects.find((p) => p.key === projectFilter[0])
        if (match) return match.project.name
      }
      return projectFilter[0]
    }
    return `${t('Projects')} (${projectFilter.length})`
  }, [projectFilter, currentProjectKey, buckets, t])

  const hasFilterPills = Boolean(envLabel || projectLabel)
  const countLabel = totalCount === 1
    ? t('1 result')
    : t('{{count}} results').replace('{{count}}', String(totalCount))

  return (
    <View style={{ borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: spacing.xs, paddingLeft: spacing.md, paddingRight: spacing.sm, gap: spacing.sm }}>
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

      {hasFilterPills ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: spacing.xs,
            paddingHorizontal: spacing.md,
            paddingBottom: spacing.sm,
          }}
        >
          {envLabel ? (
            <View
              testID="global-search-env-pill"
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 4,
                paddingLeft: 8,
                paddingRight: 4,
                paddingVertical: 4,
                borderRadius: radius.pill,
                borderWidth: 1,
                borderColor: colors.primary,
                backgroundColor: colors.surface,
              }}
            >
              <Pressable accessibilityRole="button" onPress={onOpenFilterSheet} style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                <Monitor size={12} color={colors.primary} />
                <Text numberOfLines={1} style={{ fontSize: 12, color: colors.foreground, maxWidth: 140 }}>{envLabel}</Text>
              </Pressable>
              {onClearEnvironment ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t('Clear')}
                  onPress={onClearEnvironment}
                  style={{ padding: 2 }}
                >
                  <X size={12} color={colors.mutedForeground} />
                </Pressable>
              ) : null}
            </View>
          ) : null}

          {projectLabel ? (
            <View
              testID="global-search-project-pill"
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 4,
                paddingLeft: 8,
                paddingRight: 4,
                paddingVertical: 4,
                borderRadius: radius.pill,
                borderWidth: 1,
                borderColor: colors.primary,
                backgroundColor: colors.surface,
              }}
            >
              <Pressable accessibilityRole="button" onPress={onOpenFilterSheet} style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                <Folder size={12} color={colors.primary} />
                <Text numberOfLines={1} style={{ fontSize: 12, color: colors.foreground, maxWidth: 140 }}>{projectLabel}</Text>
              </Pressable>
              {onClearProject ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t('Clear')}
                  onPress={onClearProject}
                  style={{ padding: 2 }}
                >
                  <X size={12} color={colors.mutedForeground} />
                </Pressable>
              ) : null}
            </View>
          ) : null}

          {onClearAllFilters ? (
            <Pressable
              testID="global-search-pills-clear-all"
              accessibilityRole="button"
              onPress={onClearAllFilters}
              style={({ pressed }) => ({ paddingHorizontal: 8, paddingVertical: 4, opacity: pressed ? 0.6 : 1 })}
            >
              <Text style={{ fontSize: 12, color: colors.mutedForeground }}>{t('Clear all')}</Text>
            </Pressable>
          ) : null}
        </ScrollView>
      ) : null}
    </View>
  )
}

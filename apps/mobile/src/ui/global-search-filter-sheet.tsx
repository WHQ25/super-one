import { useMemo, useState } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'
import { Check, Folder, ListFilter } from 'lucide-react-native'
import {
  countActiveFilters,
  isBucketSearchable,
  type EnvironmentFilterValue,
  type FilterSheetTab,
  type ProjectFilterValue,
} from '../global-search-state'
import { useMobileLocale } from '../i18n/context'
import { isBucketUnreachable, type MobileEnvironmentBucket, type MobileEnvironmentProject } from '../multi-device-state'
import { useMobileTheme } from '../theme/context'
import { EnvironmentKindIcon } from './environment-kind-icon'
import { Sheet } from './primitives'
import { Text } from './text'

export type FilterSheetEntry =
  | { kind: 'env'; key: string; bucket: MobileEnvironmentBucket; selected: boolean; disabled: boolean }
  | { kind: 'project'; key: string; project: MobileEnvironmentProject; environmentLabel: string; selected: boolean; isCurrent: boolean; disabled: boolean }

export function buildFilterSheetEntries(
  tab: FilterSheetTab,
  buckets: readonly MobileEnvironmentBucket[],
  environmentFilter: EnvironmentFilterValue,
  projectFilter: ProjectFilterValue,
  currentProjectKey?: string | null,
): FilterSheetEntry[] {
  const selectedEnvSet = new Set(environmentFilter === 'all' ? [] : environmentFilter)
  const envEntries: Array<Extract<FilterSheetEntry, { kind: 'env' }>> = buckets.map((bucket) => ({
    kind: 'env',
    key: `env:${bucket.environmentId}`,
    bucket,
    selected: selectedEnvSet.has(bucket.environmentId),
    disabled: !isBucketSearchable(bucket),
  }))

  const scopedBuckets = selectedEnvSet.size === 0
    ? buckets
    : buckets.filter((bucket) => selectedEnvSet.has(bucket.environmentId))

  const allProjects: Array<{ project: MobileEnvironmentProject; environmentLabel: string }> = []
  for (const bucket of scopedBuckets) {
    for (const project of bucket.projects) {
      allProjects.push({ project, environmentLabel: bucket.label })
    }
  }

  const orderedProjects = currentProjectKey && allProjects.some((item) => item.project.key === currentProjectKey)
    ? [
        ...allProjects.filter((item) => item.project.key === currentProjectKey),
        ...allProjects.filter((item) => item.project.key !== currentProjectKey),
      ]
    : allProjects

  const selectedProjectSet = Array.isArray(projectFilter)
    ? new Set(projectFilter)
    : projectFilter === 'current' && currentProjectKey
      ? new Set([currentProjectKey])
      : new Set<string>()

  const projectEntries: Array<Extract<FilterSheetEntry, { kind: 'project' }>> = orderedProjects.map(({ project, environmentLabel }) => ({
    kind: 'project',
    key: `project:${project.key}`,
    project,
    environmentLabel,
    selected: selectedProjectSet.has(project.key),
    isCurrent: currentProjectKey === project.key,
    disabled: Boolean(project.project.missing),
  }))

  if (tab === 'environments') return envEntries
  if (tab === 'projects') return projectEntries
  return [...envEntries.filter((entry) => entry.selected), ...projectEntries.filter((entry) => entry.selected)]
}

export interface GlobalSearchFilterSheetProps {
  visible: boolean
  onDismiss: () => void
  buckets: readonly MobileEnvironmentBucket[]
  environmentFilter: EnvironmentFilterValue
  projectFilter: ProjectFilterValue
  currentProjectKey?: string | null
  onToggleEnvironment: (environmentId: string) => void
  onToggleProject: (projectKey: string) => void
  onClearEnvironment: () => void
  onClearProject: () => void
  onClearAll: () => void
}

export function GlobalSearchFilterSheet({
  visible,
  onDismiss,
  buckets,
  environmentFilter,
  projectFilter,
  currentProjectKey,
  onToggleEnvironment,
  onToggleProject,
  onClearEnvironment,
  onClearProject,
  onClearAll,
}: GlobalSearchFilterSheetProps) {
  const { tokens } = useMobileTheme()
  const { colors, radius, spacing } = tokens
  const { t } = useMobileLocale()
  const counts = countActiveFilters(environmentFilter, projectFilter, currentProjectKey)
  const [activeTab, setActiveTab] = useState<FilterSheetTab>(() => (counts.total > 0 ? 'selected' : 'environments'))

  const entries = useMemo(
    () => buildFilterSheetEntries(activeTab, buckets, environmentFilter, projectFilter, currentProjectKey),
    [activeTab, buckets, environmentFilter, projectFilter, currentProjectKey],
  )
  const showEnvironmentLabel = buckets.length > 1

  const tabs: Array<{ id: FilterSheetTab; label: string; count: number }> = [
    { id: 'selected', label: t('Selected'), count: counts.total },
    { id: 'environments', label: t('Environments'), count: counts.envCount },
    { id: 'projects', label: t('Projects'), count: counts.projectCount },
  ]

  const activeTabCount = activeTab === 'environments'
    ? counts.envCount
    : activeTab === 'projects'
      ? counts.projectCount
      : counts.total

  const handleClearActive = () => {
    if (activeTab === 'environments') onClearEnvironment()
    else if (activeTab === 'projects') onClearProject()
    else onClearAll()
  }

  return (
    <Sheet visible={visible} title="Filters" icon={ListFilter} onDismiss={onDismiss}>
      <View testID="global-search-filter-sheet" style={{ gap: spacing.md }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm }}>
          <View
            accessibilityRole="tablist"
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              backgroundColor: colors.muted,
              borderRadius: radius.md,
              padding: 3,
              gap: 2,
              flexShrink: 1,
            }}
          >
            {tabs.map((tab) => {
              const active = activeTab === tab.id
              return (
                <Pressable
                  key={tab.id}
                  testID={`global-search-filter-tab-${tab.id}`}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: active }}
                  onPress={() => setActiveTab(tab.id)}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 4,
                    paddingHorizontal: 10,
                    paddingVertical: 6,
                    borderRadius: radius.sm,
                    backgroundColor: active ? colors.surface : 'transparent',
                  }}
                >
                  <Text style={{ fontSize: 13, fontWeight: active ? '600' : '500', color: active ? colors.foreground : colors.mutedForeground }}>
                    {tab.label}
                  </Text>
                  {tab.count > 0 ? (
                    <Text style={{ fontSize: 11, fontWeight: '600', color: colors.primary }}>{tab.count}</Text>
                  ) : null}
                </Pressable>
              )
            })}
          </View>

          {activeTabCount > 0 ? (
            <Pressable
              testID="global-search-filter-clear-all"
              accessibilityRole="button"
              onPress={handleClearActive}
              style={({ pressed }) => ({ paddingHorizontal: 8, paddingVertical: 6, opacity: pressed ? 0.6 : 1 })}
            >
              <Text style={{ fontSize: 13, color: colors.primary, fontWeight: '500' }}>
                {activeTab === 'selected' ? t('Clear all') : t('Clear')}
              </Text>
            </Pressable>
          ) : null}
        </View>

        {entries.length === 0 ? (
          <View testID="global-search-filter-empty" style={{ alignItems: 'center', paddingVertical: spacing.xl, gap: spacing.xs }}>
            <Text style={{ fontSize: 14, color: colors.mutedForeground }}>
              {activeTab === 'selected' ? t('No filters selected') : t('No available items')}
            </Text>
            {activeTab === 'selected' ? (
              <Text style={{ fontSize: 12, color: colors.mutedForeground, textAlign: 'center' }}>
                {t('Choose environments or projects in the other tabs.')}
              </Text>
            ) : null}
          </View>
        ) : (
          <View style={{ borderRadius: radius.md, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border, overflow: 'hidden' }}>
            {entries.map((entry, idx) => {
              const isLast = idx === entries.length - 1
              const handlePress = () => {
                if (entry.disabled) return
                if (entry.kind === 'env') onToggleEnvironment(entry.bucket.environmentId)
                else onToggleProject(entry.project.key)
              }
              return (
                <Pressable
                  key={entry.key}
                  testID={`global-search-filter-option-${entry.key}`}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: entry.selected, disabled: entry.disabled }}
                  disabled={entry.disabled}
                  onPress={handlePress}
                  style={({ pressed }) => ({
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: spacing.sm,
                    minHeight: 46,
                    paddingHorizontal: spacing.md,
                    paddingVertical: 10,
                    backgroundColor: entry.selected ? colors.muted : colors.surface,
                    opacity: entry.disabled ? 0.45 : pressed ? 0.75 : 1,
                    borderBottomWidth: isLast ? 0 : StyleSheet.hairlineWidth,
                    borderBottomColor: colors.border,
                  })}
                >
                  <View
                    style={{
                      width: 18,
                      height: 18,
                      borderRadius: 4,
                      borderWidth: 1.5,
                      borderColor: entry.selected ? colors.primary : colors.border,
                      backgroundColor: entry.selected ? colors.primary : 'transparent',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    {entry.selected ? <Check size={12} color={colors.primaryForeground} strokeWidth={2.5} /> : null}
                  </View>

                  {entry.kind === 'env' ? (
                    <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}>
                      <EnvironmentKindIcon
                        kind={entry.bucket.kind}
                        connection={entry.bucket.connection}
                        activePath={entry.bucket.activePath}
                        unreachable={isBucketUnreachable(entry.bucket)}
                        size={15}
                      />
                      <Text numberOfLines={1} style={{ fontSize: 14, color: colors.foreground, flexShrink: 1 }}>
                        {entry.bucket.label}
                      </Text>
                      {entry.disabled ? (
                        <Text style={{ fontSize: 12, color: colors.mutedForeground }}>
                          ({t('Disconnected')})
                        </Text>
                      ) : null}
                    </View>
                  ) : (
                    <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}>
                      <Folder size={15} color={colors.mutedForeground} />
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                          <Text numberOfLines={1} style={{ fontSize: 14, color: colors.foreground, flexShrink: 1 }}>
                            {entry.project.project.name}
                          </Text>
                          {entry.isCurrent ? (
                            <View style={{ backgroundColor: colors.muted, borderRadius: radius.sm, paddingHorizontal: 6, paddingVertical: 1 }}>
                              <Text style={{ fontSize: 10, color: colors.mutedForeground }}>{t('Current')}</Text>
                            </View>
                          ) : null}
                        </View>
                        {showEnvironmentLabel ? (
                          <Text numberOfLines={1} style={{ fontSize: 11, color: colors.mutedForeground, marginTop: 1 }}>
                            {entry.environmentLabel}
                          </Text>
                        ) : null}
                      </View>
                    </View>
                  )}
                </Pressable>
              )
            })}
          </View>
        )}
      </View>
    </Sheet>
  )
}

import { useMemo, useState } from 'react'
import { Check, Folder, FolderOpen, Search } from 'lucide-react-native'
import { ActivityIndicator, FlatList, Pressable, ScrollView, TextInput, View } from 'react-native'
import { useMobileLocale } from '../i18n/context'
import {
  isBucketUnreachable,
  multiHostChromeVisible,
  partitionEnvironmentBuckets,
  type MobileEnvironmentBucket,
  type MobileEnvironmentProject,
} from '../multi-device-state'
import {
  ALL_ENVIRONMENTS_FILTER,
  buildProjectPickerSections,
  filterProjects,
  type ProjectPickerSection,
  type ProjectPickerSelection,
} from '../project-picker-state'
import type { Project } from '../project-types'
import { useMobileStyles, useMobileTheme } from '../theme/context'
import { ListRow } from '../ui'
import { EnvironmentKindIcon } from '../ui/environment-kind-icon'
import { Text } from '../ui/text'

export interface ProjectPickerScreenProps {
  projects: Project[]
  activePath?: string
  onSelect: (project: Project) => void
  buckets?: readonly MobileEnvironmentBucket[]
  activeEnvironmentId?: string | null
  activeProjectKey?: string | null
  initialFilterEnvironmentId?: string | null
  onFilterEnvironmentChange?: (environmentId: string | null) => void
  onSelectEnvironmentProject?: (selection: ProjectPickerSelection) => void
}

export function ProjectPickerScreen(props: ProjectPickerScreenProps) {
  const styles = useMobileStyles()
  const { tokens } = useMobileTheme()
  const { colors } = tokens
  const { t } = useMobileLocale()
  const [query, setQuery] = useState('')
  const initialFilter = props.initialFilterEnvironmentId || ALL_ENVIRONMENTS_FILTER
  const [selectedEnvFilter, setSelectedEnvFilter] = useState<string>(initialFilter)
  const [appliedInitialFilter, setAppliedInitialFilter] = useState(props.initialFilterEnvironmentId)
  if (appliedInitialFilter !== props.initialFilterEnvironmentId) {
    setAppliedInitialFilter(props.initialFilterEnvironmentId)
    setSelectedEnvFilter(initialFilter)
  }

  const handleSelectFilter = (next: string) => {
    setSelectedEnvFilter(next)
    props.onFilterEnvironmentChange?.(next === ALL_ENVIRONMENTS_FILTER ? null : next)
  }

  const multiDevice = Boolean(props.buckets && multiHostChromeVisible(props.buckets))

  const orderedBuckets = useMemo(() => {
    if (!props.buckets) return []
    const { live, offline } = partitionEnvironmentBuckets(props.buckets)
    return [...live, ...offline]
  }, [props.buckets])

  const effectiveFilter = selectedEnvFilter === ALL_ENVIRONMENTS_FILTER
    || orderedBuckets.some((bucket) => bucket.environmentId === selectedEnvFilter)
    ? selectedEnvFilter
    : ALL_ENVIRONMENTS_FILTER

  const sections = useMemo(
    () => (multiDevice && props.buckets
      ? buildProjectPickerSections(props.buckets, effectiveFilter, query)
      : []),
    [multiDevice, props.buckets, effectiveFilter, query],
  )

  const matches = useMemo(
    () => (multiDevice ? [] : filterProjects(props.projects, query)),
    [multiDevice, props.projects, query],
  )

  const handleSelectMultiProject = (item: MobileEnvironmentProject) => {
    if (props.onSelectEnvironmentProject) {
      props.onSelectEnvironmentProject({
        project: item.project,
        environmentId: item.environmentId,
        connectionId: item.connectionId,
        key: item.key,
      })
      return
    }
    props.onSelect(item.project)
  }

  const isSelectedProject = (item: MobileEnvironmentProject): boolean => {
    if (props.activeProjectKey) return item.key === props.activeProjectKey
    if (props.activeEnvironmentId) {
      return item.environmentId === props.activeEnvironmentId && item.project.path === props.activePath
    }
    return item.project.path === props.activePath
  }

  return (
    <View style={{ flex: 1 }}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
          paddingHorizontal: 12,
          borderBottomWidth: 1,
          borderBottomColor: colors.border,
        }}
      >
        <Search size={15} color={colors.mutedForeground} />
        <TextInput
          value={query}
          onChangeText={setQuery}
          accessibilityLabel={t('Search projects')}
          placeholder={t('Search projects…')}
          placeholderTextColor={colors.mutedForeground}
          autoCapitalize="none"
          autoCorrect={false}
          style={{ flex: 1, minHeight: 44, fontSize: 14, color: colors.foreground }}
        />
      </View>

      {multiDevice ? (
        <>
          <View style={{ borderBottomWidth: 1, borderBottomColor: colors.border }}>
            <ScrollView
              testID="project-picker-device-chips"
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{ paddingHorizontal: 12, paddingVertical: 8, gap: 8, alignItems: 'center' }}
            >
              <FilterChip
                testID="project-picker-filter-all"
                label={t('All Devices')}
                selected={effectiveFilter === ALL_ENVIRONMENTS_FILTER}
                onPress={() => handleSelectFilter(ALL_ENVIRONMENTS_FILTER)}
              />
              {orderedBuckets.map((bucket) => {
                const offline = bucket.connection === 'offline' || isBucketUnreachable(bucket)
                return (
                  <FilterChip
                    key={bucket.environmentId}
                    testID={`project-picker-filter-${bucket.environmentId}`}
                    label={bucket.label}
                    selected={effectiveFilter === bucket.environmentId}
                    offline={offline}
                    leading={(
                      <EnvironmentKindIcon
                        kind={bucket.kind}
                        connection={bucket.connection}
                        activePath={bucket.activePath}
                        unreachable={isBucketUnreachable(bucket)}
                        size={12}
                        color={effectiveFilter === bucket.environmentId ? colors.primary : colors.mutedForeground}
                        showUpgradeBadge={false}
                      />
                    )}
                    onPress={() => handleSelectFilter(bucket.environmentId)}
                  />
                )
              })}
            </ScrollView>
          </View>

          {sections.length > 0 ? (
            <ScrollView testID="project-picker-multi-list" keyboardShouldPersistTaps="handled" style={{ flex: 1 }}>
              {sections.map((section) => (
                <EnvironmentSection
                  key={section.bucket.environmentId}
                  section={section}
                  query={query}
                  isSelected={isSelectedProject}
                  onSelect={handleSelectMultiProject}
                />
              ))}
            </ScrollView>
          ) : (
            <View style={styles.emptyState}>
              <FolderOpen color={colors.border} size={48} />
              <Text style={styles.emptyTitle}>
                {t(query.trim() ? 'No projects matched' : 'No projects yet')}
              </Text>
              <Text style={styles.emptyBody}>{t('Add one with the button in the top right.')}</Text>
            </View>
          )}
        </>
      ) : matches.length ? (
        <FlatList
          data={matches}
          keyExtractor={(item) => item.path}
          renderItem={({ item }) => (
            <ListRow
              title={item.name}
              leading={<Folder color={colors.mutedForeground} size={22} />}
              trailing={item.path === props.activePath ? <Check color={colors.primary} size={16} /> : null}
              onPress={() => props.onSelect(item)}
            />
          )}
        />
      ) : (
        <View style={styles.emptyState}>
          <FolderOpen color={colors.border} size={48} />
          <Text style={styles.emptyTitle}>
            {t(query.trim() ? 'No projects matched' : 'No projects yet')}
          </Text>
          <Text style={styles.emptyBody}>{t('Add one with the button in the top right.')}</Text>
        </View>
      )}
    </View>
  )
}

function FilterChip(props: {
  testID: string
  label: string
  selected: boolean
  offline?: boolean
  leading?: React.ReactNode
  onPress: () => void
}) {
  const { tokens: { colors, radius } } = useMobileTheme()
  return (
    <Pressable
      testID={props.testID}
      accessibilityRole="button"
      accessibilityState={{ selected: props.selected }}
      onPress={props.onPress}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        minHeight: 30,
        maxWidth: 180,
        paddingHorizontal: 10,
        paddingVertical: 4,
        borderRadius: radius.pill,
        borderWidth: 1,
        borderColor: props.selected ? colors.primary : colors.border,
        backgroundColor: props.selected ? colors.muted : pressed ? colors.muted : 'transparent',
        opacity: props.offline ? 0.65 : 1,
      })}
    >
      {props.leading}
      <Text
        numberOfLines={1}
        ellipsizeMode="tail"
        style={{
          fontSize: 12,
          fontWeight: props.selected ? '600' : '400',
          color: props.selected ? colors.foreground : colors.mutedForeground,
          flexShrink: 1,
        }}
      >
        {props.label}
      </Text>
    </Pressable>
  )
}

function EnvironmentSection(props: {
  section: ProjectPickerSection
  query: string
  isSelected: (item: MobileEnvironmentProject) => boolean
  onSelect: (item: MobileEnvironmentProject) => void
}) {
  const { tokens: { colors, radius } } = useMobileTheme()
  const { t } = useMobileLocale()
  const { bucket, offline, projects } = props.section
  const needsUpgrade = bucket.connection === 'needs-upgrade' && !offline

  return (
    <View testID={`project-picker-section-${bucket.environmentId}`} style={{ opacity: offline ? 0.65 : 1 }}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
          paddingHorizontal: 12,
          paddingVertical: 8,
          backgroundColor: colors.surface,
          borderBottomWidth: 1,
          borderBottomColor: colors.border,
        }}
      >
        <EnvironmentKindIcon
          kind={bucket.kind}
          connection={bucket.connection}
          activePath={bucket.activePath}
          unreachable={isBucketUnreachable(bucket)}
          size={14}
          color={colors.mutedForeground}
        />
        <Text
          numberOfLines={1}
          ellipsizeMode="tail"
          style={{ flex: 1, fontSize: 12, fontWeight: '600', color: colors.foreground }}
        >
          {bucket.label}
        </Text>
        {offline ? (
          <View
            style={{
              paddingHorizontal: 6,
              paddingVertical: 2,
              borderRadius: radius.sm,
              backgroundColor: colors.muted,
            }}
          >
            <Text style={{ fontSize: 11, fontWeight: '500', color: colors.error }}>
              {t('Offline')}
            </Text>
          </View>
        ) : needsUpgrade ? (
          <Text style={{ fontSize: 11, color: colors.warning }}>{t('Needs upgrade')}</Text>
        ) : null}
      </View>

      {offline ? (
        <Text
          testID={`project-picker-offline-${bucket.environmentId}`}
          style={{ paddingHorizontal: 14, paddingVertical: 12, fontSize: 13, color: colors.mutedForeground }}
        >
          {t('Device offline')}
        </Text>
      ) : bucket.projectsStatus === 'loading' && projects.length === 0 ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingVertical: 12 }}>
          <ActivityIndicator size="small" color={colors.mutedForeground} />
          <Text style={{ fontSize: 13, color: colors.mutedForeground }}>{t('Loading projects…')}</Text>
        </View>
      ) : bucket.projectsStatus === 'error' && projects.length === 0 ? (
        <Text style={{ paddingHorizontal: 14, paddingVertical: 12, fontSize: 13, color: colors.destructive }}>
          {t('Could not load projects')}
        </Text>
      ) : projects.length === 0 ? (
        <Text style={{ paddingHorizontal: 14, paddingVertical: 12, fontSize: 13, color: colors.mutedForeground }}>
          {t(props.query.trim() ? 'No projects matched' : 'No projects yet')}
        </Text>
      ) : (
        projects.map((item) => (
          <ListRow
            key={item.key}
            title={item.project.name}
            leading={<Folder color={colors.mutedForeground} size={20} />}
            trailing={props.isSelected(item) ? <Check color={colors.primary} size={16} /> : null}
            onPress={() => props.onSelect(item)}
          />
        ))
      )}
    </View>
  )
}

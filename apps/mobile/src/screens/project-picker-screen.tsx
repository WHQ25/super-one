import { useMemo, useState } from 'react'
import { Check, Folder, FolderOpen, Search } from 'lucide-react-native'
import { ActivityIndicator, FlatList, ScrollView, TextInput, View } from 'react-native'
import { useMobileLocale } from '../i18n/context'
import {
  multiHostChromeVisible,
  type MobileEnvironmentBucket,
  type MobileEnvironmentProject,
} from '../multi-device-state'
import {
  buildProjectPickerSections,
  filterProjects,
  type ProjectPickerSection,
  type ProjectPickerSelection,
} from '../project-picker-state'
import type { Project } from '../project-types'
import { useMobileStyles, useMobileTheme } from '../theme/context'
import { ListRow } from '../ui'
import { Text } from '../ui/text'
import { resolveBucketForEnvironment } from '../workspace-device-state'

export interface ProjectPickerScreenProps {
  projects: Project[]
  activePath?: string
  onSelect: (project: Project) => void
  buckets?: readonly MobileEnvironmentBucket[]
  activeEnvironmentId?: string | null
  activeProjectKey?: string | null
  /** The device whose projects are listed; the local host when unset. Chosen in the new-session header, not here. */
  environmentId?: string | null
  onSelectEnvironmentProject?: (selection: ProjectPickerSelection) => void
}

export function ProjectPickerScreen(props: ProjectPickerScreenProps) {
  const styles = useMobileStyles()
  const { tokens } = useMobileTheme()
  const { colors } = tokens
  const { t } = useMobileLocale()
  const [query, setQuery] = useState('')
  const multiDevice = Boolean(props.buckets && multiHostChromeVisible(props.buckets))
  const scopedEnvironmentId = props.buckets ? resolveBucketForEnvironment(props.buckets, props.environmentId)?.environmentId : undefined
  const section = useMemo(
    () => (multiDevice && props.buckets && scopedEnvironmentId
      ? buildProjectPickerSections(props.buckets, scopedEnvironmentId, query)[0]
      : undefined),
    [multiDevice, props.buckets, scopedEnvironmentId, query],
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
          {section ? (
            <ScrollView testID="project-picker-multi-list" keyboardShouldPersistTaps="handled" style={{ flex: 1 }}>
              <EnvironmentProjects
                section={section}
                query={query}
                isSelected={isSelectedProject}
                onSelect={handleSelectMultiProject}
              />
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

/** One device's projects. The device itself is named in the new-session header, so there is no heading here. */
function EnvironmentProjects(props: {
  section: ProjectPickerSection
  query: string
  isSelected: (item: MobileEnvironmentProject) => boolean
  onSelect: (item: MobileEnvironmentProject) => void
}) {
  const { tokens: { colors } } = useMobileTheme()
  const { t } = useMobileLocale()
  const { bucket, offline, projects } = props.section

  return (
    <View testID={`project-picker-section-${bucket.environmentId}`}>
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

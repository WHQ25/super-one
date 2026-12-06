import { useCallback, useMemo, useState } from 'react'
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native'
import { ArrowLeft, ListFilter, Search, SearchX, X } from 'lucide-react-native'
import type { RelayClient } from '@superone/relay-client'
import {
  availableScopes,
  type EnvironmentFilterValue,
  type GlobalSearchBotInput,
  type GlobalSearchFileItem,
  type GlobalSearchInitialScope,
  type GlobalSearchResultGroup,
  type GlobalSearchResultItem,
  type GlobalSearchScope,
  type GlobalSearchSettingId,
  type ProjectFilterValue,
} from '../global-search-state'
import { useMobileLocale } from '../i18n/context'
import type { MobileEnvironmentBucket } from '../multi-device-state'
import { useGlobalSearch } from '../navigation/use-global-search'
import type { SessionListRow } from '../session-list-state'
import { useMobileTheme } from '../theme/context'
import { GlobalSearchFilterSheet } from '../ui/global-search-filter-sheet'
import { GlobalSearchFilters } from '../ui/global-search-filters'
import { GlobalSearchResultRow } from '../ui/global-search-result-row'
import { SessionRowContent } from '../ui/session-row-content'
import { Text } from '../ui/text'

const MONO_FONT = Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' })

export interface SessionSearchScreenProps {
  client: RelayClient | null
  onOpenSession: (session: SessionListRow) => void
  onCancel: () => void
  buckets?: readonly MobileEnvironmentBucket[]
  currentProjectKey?: string | null
  initialScope?: GlobalSearchInitialScope
  botsEnabled?: boolean
  bots?: readonly GlobalSearchBotInput[]
  onSelectSession?: (session: SessionListRow, environmentId: string, messageId?: string) => void
  onSelectFile?: (file: GlobalSearchFileItem, environmentId: string) => void
  onSelectSetting?: (settingId: GlobalSearchSettingId) => void
  onSelectBot?: (botId: string) => void
}

export function SessionSearchScreen(props: SessionSearchScreenProps) {
  const { onOpenSession, onSelectSession, onSelectFile, onSelectSetting, onSelectBot } = props
  const search = useGlobalSearch({
    client: props.client,
    buckets: props.buckets,
    currentProjectKey: props.currentProjectKey,
    initialScope: props.initialScope,
    botsEnabled: props.botsEnabled,
    bots: props.bots,
  })

  const handleSelectResult = useCallback((item: GlobalSearchResultItem) => {
    if (item.kind === 'session-title') {
      if (onSelectSession) onSelectSession(item.row, item.environmentId)
      else onOpenSession(item.row)
      return
    }
    if (item.kind === 'session-content') {
      if (onSelectSession) onSelectSession(item.row, item.environmentId, item.messageId)
      else onOpenSession(item.row)
      return
    }
    if (item.kind === 'file') {
      onSelectFile?.(item, item.environmentId)
      return
    }
    if (item.kind === 'setting') {
      onSelectSetting?.(item.settingId)
      return
    }
    if (item.kind === 'bot') {
      onSelectBot?.(item.botId)
    }
  }, [onOpenSession, onSelectSession, onSelectFile, onSelectSetting, onSelectBot])

  return (
    <SessionSearchView
      query={search.query}
      onQuery={search.setQuery}
      textQuery={search.textQuery}
      busy={search.anyLoading}
      error={search.error}
      results={[]}
      groups={search.groups}
      scope={search.scope}
      onScopeChange={search.setScope}
      botsEnabled={props.botsEnabled}
      buckets={search.buckets}
      showEnvironment={search.showEnvironment}
      environmentFilter={search.effectiveEnvironmentFilter}
      projectFilter={search.effectiveProjectFilter}
      currentProjectKey={props.currentProjectKey}
      activeFilterCount={search.activeFilterCounts.total}
      filterUnmatched={search.filterUnmatched}
      onToggleEnvironment={search.toggleEnvironment}
      onToggleProject={search.toggleProject}
      onClearEnvironmentFilter={search.clearEnvironmentFilter}
      onClearProjectFilter={search.clearProjectFilter}
      onClearAllFilters={search.clearAllFilters}
      onSelectResult={handleSelectResult}
      autoFocus
      onOpenSession={props.onOpenSession}
      onCancel={props.onCancel}
    />
  )
}

export interface SessionSearchViewProps {
  query: string
  onQuery: (value: string) => void
  busy: boolean
  error: string
  results: SessionListRow[]
  autoFocus?: boolean
  onOpenSession: (session: SessionListRow) => void
  onCancel: () => void
  groups?: readonly GlobalSearchResultGroup[]
  textQuery?: string
  scope?: GlobalSearchScope
  onScopeChange?: (scope: GlobalSearchScope) => void
  botsEnabled?: boolean
  buckets?: readonly MobileEnvironmentBucket[]
  showEnvironment?: boolean
  environmentFilter?: EnvironmentFilterValue
  projectFilter?: ProjectFilterValue
  currentProjectKey?: string | null
  activeFilterCount?: number
  filterUnmatched?: boolean
  onToggleEnvironment?: (environmentId: string) => void
  onToggleProject?: (projectKey: string) => void
  onClearEnvironmentFilter?: () => void
  onClearProjectFilter?: () => void
  onClearAllFilters?: () => void
  onSelectResult?: (item: GlobalSearchResultItem) => void
}

function GlobalSearchHelpGuide({
  botsEnabled,
  onSelectScope,
  onInsertExample,
}: {
  botsEnabled: boolean
  onSelectScope?: (scope: GlobalSearchScope) => void
  onInsertExample: (example: string) => void
}) {
  const { tokens } = useMobileTheme()
  const { colors, radius, spacing } = tokens
  const { t } = useMobileLocale()
  const quickScopes = availableScopes(botsEnabled).filter((s) => s !== 'all')
  const scopeLabels: Record<Exclude<GlobalSearchScope, 'all'>, string> = {
    sessions: 'Sessions',
    files: 'Files',
    settings: 'Settings',
    bots: 'Bots',
  }

  return (
    <View testID="global-search-help" style={{ paddingHorizontal: spacing.lg, paddingVertical: spacing.lg, gap: spacing.lg }}>
      <View style={{ gap: spacing.xs }}>
        <Text style={{ fontSize: 13, fontWeight: '600', color: colors.foreground }}>{t('Usage')}</Text>
        <Text style={{ fontSize: 13, fontFamily: MONO_FONT, color: colors.mutedForeground }}>
          {'<query> [options]'}
        </Text>
      </View>

      <View style={{ gap: spacing.sm }}>
        <Text style={{ fontSize: 13, fontWeight: '600', color: colors.foreground }}>{t('Options')}</Text>
        <View style={{ gap: spacing.xs }}>
          <Text style={{ fontSize: 12, fontFamily: MONO_FONT, color: colors.foreground }}>{'-e, --env <name,...>'}</Text>
          <Text style={{ fontSize: 12, color: colors.mutedForeground }}>{t('Filter by environment (comma-separated)')}</Text>
        </View>
        <View style={{ gap: spacing.xs }}>
          <Text style={{ fontSize: 12, fontFamily: MONO_FONT, color: colors.foreground }}>{'-p, --project <name,...>'}</Text>
          <Text style={{ fontSize: 12, color: colors.mutedForeground }}>{t('Filter by project (comma-separated)')}</Text>
        </View>
      </View>

      <View style={{ gap: spacing.sm }}>
        <Text style={{ fontSize: 13, fontWeight: '600', color: colors.foreground }}>{t('Examples')}</Text>
        {[
          { cmd: 'auth -e local', desc: t('Search “auth” on this machine') },
          { cmd: 'route -p app,api', desc: t('Search “route” in multiple projects') },
          { cmd: 'bug -e env1,env2 -p app', desc: t('Combine environment and project filters') },
        ].map((ex) => (
          <Pressable
            key={ex.cmd}
            accessibilityRole="button"
            onPress={() => onInsertExample(ex.cmd)}
            style={({ pressed }) => ({
              paddingHorizontal: spacing.sm,
              paddingVertical: spacing.xs + 2,
              borderRadius: radius.md,
              backgroundColor: colors.surface,
              borderWidth: StyleSheet.hairlineWidth,
              borderColor: colors.border,
              opacity: pressed ? 0.7 : 1,
              gap: 2,
            })}
          >
            <Text style={{ fontSize: 12, fontFamily: MONO_FONT, color: colors.foreground }}>{ex.cmd}</Text>
            <Text style={{ fontSize: 12, color: colors.mutedForeground }}>{ex.desc}</Text>
          </Pressable>
        ))}
      </View>

      {onSelectScope ? (
        <View style={{ gap: spacing.sm }}>
          <Text style={{ fontSize: 13, fontWeight: '600', color: colors.foreground }}>{t('Quick scopes')}</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs }}>
            {quickScopes.map((id) => (
              <Pressable
                key={id}
                accessibilityRole="button"
                onPress={() => onSelectScope(id)}
                style={({ pressed }) => ({
                  paddingHorizontal: 12,
                  paddingVertical: 7,
                  borderRadius: radius.pill,
                  backgroundColor: colors.muted,
                  opacity: pressed ? 0.7 : 1,
                })}
              >
                <Text style={{ fontSize: 13, color: colors.foreground, fontWeight: '500' }}>
                  {t(scopeLabels[id])}
                </Text>
              </Pressable>
            ))}
          </View>
        </View>
      ) : null}
    </View>
  )
}

export function SessionSearchView(props: SessionSearchViewProps) {
  const { tokens } = useMobileTheme()
  const { colors, radius, spacing } = tokens
  const { t } = useMobileLocale()
  const [filterSheetOpen, setFilterSheetOpen] = useState(false)

  const dim = colors.mutedForeground
  const isGlobalMode = props.groups !== undefined
  const trimmed = props.query.trim()
  const effectiveQuery = (props.textQuery ?? trimmed).trim()
  const buckets = props.buckets ?? []
  const showEnvironment = props.showEnvironment ?? buckets.length > 1
  const activeFilterCount = props.activeFilterCount ?? 0
  const providedGroups = props.groups
  const groups = useMemo(() => providedGroups ?? [], [providedGroups])
  const totalCount = useMemo(
    () => (isGlobalMode ? groups.reduce((acc, group) => acc + group.items.length, 0) : props.results.length),
    [isGlobalMode, groups, props.results.length],
  )
  const legacyItems = useMemo(
    () => props.results.map((session) => ({ session, child: false, hasChildren: false, collapsed: false })),
    [props.results],
  )
  const canOpenFilters = Boolean(props.onToggleEnvironment && props.onToggleProject)

  return (
    <View testID="session-search-screen" style={{ flex: 1, backgroundColor: colors.background }}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: spacing.sm,
          paddingHorizontal: spacing.md,
          paddingVertical: spacing.sm,
        }}
      >
        <Pressable
          testID="global-search-back"
          accessibilityRole="button"
          accessibilityLabel={t('Cancel search')}
          onPress={props.onCancel}
          style={({ pressed }) => ({
            width: 36,
            height: 36,
            borderRadius: radius.md,
            alignItems: 'center',
            justifyContent: 'center',
            opacity: pressed ? 0.6 : 1,
          })}
        >
          <ArrowLeft size={20} color={colors.foreground} />
        </Pressable>

        <View
          style={{
            flex: 1,
            flexDirection: 'row',
            alignItems: 'center',
            gap: spacing.sm,
            paddingHorizontal: spacing.md,
            borderRadius: radius.md,
            backgroundColor: colors.muted,
            minHeight: 42,
          }}
        >
          <Search size={16} color={dim} />
          <TextInput
            testID="global-search-input"
            value={props.query}
            onChangeText={props.onQuery}
            accessibilityLabel={t('Search sessions')}
            placeholder={t(isGlobalMode ? 'Search sessions, files, settings…' : 'Search all sessions…')}
            placeholderTextColor={dim}
            autoCapitalize="none"
            autoCorrect={false}
            autoFocus={props.autoFocus}
            returnKeyType="search"
            style={{ flex: 1, minHeight: 42, fontSize: 15, color: colors.foreground }}
          />
          {props.query.length > 0 ? (
            <Pressable
              testID="global-search-clear"
              accessibilityRole="button"
              accessibilityLabel={t('Clear search')}
              onPress={() => props.onQuery('')}
              style={({ pressed }) => ({ padding: 4, opacity: pressed ? 0.6 : 1 })}
            >
              <X size={16} color={dim} />
            </Pressable>
          ) : null}
        </View>

        {canOpenFilters ? (
          <Pressable
            testID="global-search-filter-button"
            accessibilityRole="button"
            accessibilityLabel={t('Open filters')}
            onPress={() => setFilterSheetOpen(true)}
            style={({ pressed }) => ({
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 4,
              minWidth: 40,
              height: 40,
              paddingHorizontal: activeFilterCount > 0 ? 10 : 8,
              borderRadius: radius.md,
              borderWidth: 1,
              borderColor: activeFilterCount > 0 ? colors.primary : colors.border,
              backgroundColor: activeFilterCount > 0 ? colors.surface : colors.muted,
              opacity: pressed ? 0.7 : 1,
            })}
          >
            <ListFilter size={17} color={activeFilterCount > 0 ? colors.primary : colors.foreground} />
            {activeFilterCount > 0 ? (
              <Text testID="global-search-filter-badge" style={{ fontSize: 12, fontWeight: '600', color: colors.primary }}>
                {activeFilterCount}
              </Text>
            ) : null}
          </Pressable>
        ) : null}
      </View>

      {isGlobalMode && props.onScopeChange ? (
        <GlobalSearchFilters
          scope={props.scope ?? 'all'}
          onScopeChange={props.onScopeChange}
          botsEnabled={props.botsEnabled}
          totalCount={totalCount}
          buckets={buckets}
          environmentFilter={props.environmentFilter ?? 'all'}
          projectFilter={props.projectFilter ?? 'default'}
          currentProjectKey={props.currentProjectKey}
          onClearEnvironment={props.onClearEnvironmentFilter}
          onClearProject={props.onClearProjectFilter}
          onClearAllFilters={props.onClearAllFilters}
          onOpenFilterSheet={canOpenFilters ? () => setFilterSheetOpen(true) : undefined}
        />
      ) : null}

      {props.error ? <Text style={{ color: colors.error, padding: spacing.lg }}>{props.error}</Text> : null}

      {isGlobalMode ? (
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: spacing.xl, flexGrow: 1 }}>
          {!effectiveQuery ? (
            <GlobalSearchHelpGuide
              botsEnabled={Boolean(props.botsEnabled)}
              onSelectScope={props.onScopeChange}
              onInsertExample={props.onQuery}
            />
          ) : groups.length === 0 ? (
            <View style={{ alignItems: 'center', justifyContent: 'center', gap: spacing.md, paddingTop: 56, paddingHorizontal: spacing.xl }}>
              {props.busy ? (
                <>
                  <ActivityIndicator color={dim} />
                  <Text style={{ color: dim, fontSize: 14 }}>{t('Searching…')}</Text>
                </>
              ) : (
                <>
                  <SearchX color={colors.border} size={44} />
                  <Text style={{ color: dim, fontSize: 14, textAlign: 'center' }}>
                    {t('No matching results found')}
                  </Text>
                </>
              )}
            </View>
          ) : (
            <View style={{ paddingHorizontal: spacing.sm, paddingTop: spacing.sm, gap: spacing.md }}>
              {groups.map((group) => (
                <View key={group.id} testID={`global-search-group-${group.id}`} style={{ gap: 2 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: spacing.sm, paddingVertical: 4 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                      <Text style={{ fontSize: 12, fontWeight: '600', color: dim }}>{t(group.labelKey)}</Text>
                      {group.items.length > 0 ? (
                        <Text style={{ fontSize: 12, color: dim }}>· {group.items.length}</Text>
                      ) : null}
                    </View>
                    {group.loading ? <ActivityIndicator size="small" color={dim} /> : null}
                  </View>
                  {group.items.map((item) => (
                    <GlobalSearchResultRow
                      key={item.key}
                      item={item}
                      highlightQuery={effectiveQuery}
                      showEnvironment={showEnvironment}
                      onSelect={(picked) => {
                        if (props.onSelectResult) props.onSelectResult(picked)
                        else if (picked.kind === 'session-title' || picked.kind === 'session-content') {
                          props.onOpenSession(picked.row)
                        }
                      }}
                    />
                  ))}
                </View>
              ))}
            </View>
          )}
        </ScrollView>
      ) : (
        <>
          {props.busy ? <ActivityIndicator style={{ padding: spacing.lg }} color={dim} /> : null}
          {!props.busy && !props.error && trimmed && !legacyItems.length ? (
            <View style={{ alignItems: 'center', gap: spacing.md, paddingTop: 48 }}>
              <SearchX color={colors.border} size={48} />
              <Text style={{ color: dim }}>{localeSessionMatch(t, trimmed)}</Text>
            </View>
          ) : null}
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: spacing.sm, paddingBottom: spacing.xl }}>
            {legacyItems.map((item) => (
              <Pressable
                key={item.session.sessionId}
                accessibilityRole="button"
                onPress={() => props.onOpenSession(item.session)}
                style={({ pressed }) => ({ borderRadius: radius.md, opacity: pressed ? 0.7 : 1 })}
              >
                <SessionRowContent item={item} surface="page" subtitle={item.session.projectName} />
              </Pressable>
            ))}
          </ScrollView>
        </>
      )}

      {canOpenFilters ? (
        <GlobalSearchFilterSheet
          visible={filterSheetOpen}
          onDismiss={() => setFilterSheetOpen(false)}
          buckets={buckets}
          environmentFilter={props.environmentFilter ?? 'all'}
          projectFilter={props.projectFilter ?? 'default'}
          currentProjectKey={props.currentProjectKey}
          onToggleEnvironment={props.onToggleEnvironment!}
          onToggleProject={props.onToggleProject!}
          onClearEnvironment={props.onClearEnvironmentFilter ?? (() => {})}
          onClearProject={props.onClearProjectFilter ?? (() => {})}
          onClearAll={props.onClearAllFilters ?? (() => {})}
        />
      ) : null}
    </View>
  )
}

function localeSessionMatch(t: (source: string) => string, query: string): string {
  return t('No sessions matched “{{query}}”').replace('{{query}}', query)
}

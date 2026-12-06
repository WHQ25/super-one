import { useCallback, useEffect, useState } from 'react'
import { View } from 'react-native'
import type { RelayClient } from '@superone/relay-client'
import { isBucketUnreachable, type MobileEnvironmentBucket, type MobileEnvironmentProject } from '../multi-device-state'
import { useMobileTheme } from '../theme/context'
import { EnvironmentKindIcon } from '../ui/environment-kind-icon'
import type { SessionListActions } from '../ui/session-list-body'
import { SettledHeading, SettledRows } from '../ui/settled-session-section'
import { Text } from '../ui/text'
import type { WorkspaceListCache } from '../workspace-list-cache'
import { settledRowActions, useSettledFold, useSettledSessions } from './use-settled-sessions'

export type FocusSettledEntry = { checkout: MobileEnvironmentProject; bucket?: MobileEnvironmentBucket }

type SharedProps = {
  client: RelayClient | null
  cache: WorkspaceListCache
  visible: boolean
  listRevision: number
  activeSessionId: string | null
  actionsFor: (checkout: MobileEnvironmentProject) => SessionListActions
}

/**
 * A focused project's settled sessions from every host, under one Settled
 * heading at the end of the list, as on the desktop. The folded count is the
 * sum of each checkout's total; once more than one host has settled rows, each
 * host's rows sit under its own label.
 */
export function FocusSettledSection(props: SharedProps & { foldKey: string; entries: readonly FocusSettledEntry[] }) {
  const fold = useSettledFold(props.cache, props.foldKey)
  const [totals, setTotals] = useState<Readonly<Record<string, number>>>({})
  const report = useCallback((key: string, total: number) => {
    setTotals((current) => (current[key] === total ? current : { ...current, [key]: total }))
  }, [])
  const withRows = props.entries.filter((entry) => (totals[entry.checkout.key] ?? 0) > 0)
  const total = withRows.reduce((sum, entry) => sum + (totals[entry.checkout.key] ?? 0), 0)
  const labelled = new Set(withRows.map((entry) => entry.checkout.environmentId)).size > 1
  const labelledKeys = new Set<string>()
  if (labelled) {
    const seen = new Set<string>()
    for (const entry of withRows) {
      if (seen.has(entry.checkout.environmentId)) continue
      seen.add(entry.checkout.environmentId)
      labelledKeys.add(entry.checkout.key)
    }
  }
  return (
    <View testID="focus-settled-section" style={{ paddingTop: total > 0 ? 2 : 0 }}>
      {total > 0 ? <SettledHeading total={total} open={fold.open} onToggle={fold.toggle} /> : null}
      {props.entries.map((entry) => (
        <FocusSettledCheckout
          key={entry.checkout.key}
          {...props}
          entry={entry}
          open={fold.open}
          showLabel={labelledKeys.has(entry.checkout.key)}
          onTotal={report}
        />
      ))}
    </View>
  )
}

function FocusSettledCheckout(props: SharedProps & {
  entry: FocusSettledEntry
  open: boolean
  showLabel: boolean
  onTotal: (key: string, total: number) => void
}) {
  const { tokens: { colors } } = useMobileTheme()
  const { checkout, bucket } = props.entry
  const settled = useSettledSessions({
    client: props.client,
    path: checkout.project.path,
    cache: props.cache,
    enabled: true,
    visible: props.visible,
    listRevision: props.listRevision,
    environmentId: checkout.isLocalHost ? undefined : checkout.environmentId,
    cacheKey: checkout.key,
  })
  const { onTotal } = props
  useEffect(() => { onTotal(checkout.key, settled.total) }, [onTotal, checkout.key, settled.total])
  if (!props.open || (settled.total <= 0 && settled.rows.length === 0)) return null
  return (
    <View testID={`focus-settled-${checkout.key}`}>
      {props.showLabel && bucket ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingTop: 4, paddingBottom: 2 }}>
          <EnvironmentKindIcon kind={bucket.kind} connection={bucket.connection} activePath={bucket.activePath} unreachable={isBucketUnreachable(bucket)} size={12} />
          <Text numberOfLines={1} style={{ flex: 1, color: colors.mutedForeground, fontSize: 11, fontWeight: '600' }}>{bucket.label}</Text>
        </View>
      ) : null}
      {settled.error ? <Text style={{ color: colors.error, paddingHorizontal: 12, paddingBottom: 8, fontSize: 13 }}>{settled.error}</Text> : null}
      <SettledRows
        rows={settled.rows}
        busy={settled.busy}
        loadingMore={settled.loadingMore}
        hasMore={settled.hasMore}
        onLoadMore={settled.loadMore}
        activeSessionId={props.activeSessionId}
        surface="panel"
        {...settledRowActions(settled, props.actionsFor(checkout))}
      />
    </View>
  )
}

import { useCallback, useEffect, useState } from 'react'
import { ScrollView, View } from 'react-native'
import type { RelayClient } from '@superone/relay-client'
import type { MobileEnvironmentBucket, MobileEnvironmentProject } from '../multi-device-state'
import { useMobileTheme } from '../theme/context'
import type { SessionListActions } from '../ui/session-list-body'
import { SettledHeading, SettledRows } from '../ui/settled-session-section'
import { Text } from '../ui/text'
import type { WorkspaceListCache } from '../workspace-list-cache'
import { FocusEnvironmentHeading } from './sidebar-focus-bar'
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
 * heading pinned below the active lists, as on the desktop. It starts folded
 * and its count is the sum of each checkout's total. Once more than one host
 * has settled rows, each host gets a heading of its own that folds its rows
 * and starts folded too.
 *
 * Every checkout stays mounted while folded: its list hook is what reports
 * the total, so unmounting it would take the count, and the heading, away.
 */
export function FocusSettledSection(props: SharedProps & { foldKey: string; entries: readonly FocusSettledEntry[] }) {
  const fold = useSettledFold(props.cache, props.foldKey)
  const [totals, setTotals] = useState<Readonly<Record<string, number>>>({})
  const [openEnvironments, setOpenEnvironments] = useState<ReadonlySet<string>>(() => new Set())
  const report = useCallback((key: string, total: number) => {
    setTotals((current) => (current[key] === total ? current : { ...current, [key]: total }))
  }, [])
  const toggleEnvironment = (environmentId: string) => {
    setOpenEnvironments((current) => {
      const next = new Set(current)
      if (!next.delete(environmentId)) next.add(environmentId)
      return next
    })
  }
  const groups = groupByEnvironment(props.entries).map((group) => ({
    ...group,
    total: group.entries.reduce((sum, entry) => sum + (totals[entry.checkout.key] ?? 0), 0),
  }))
  const total = groups.reduce((sum, group) => sum + group.total, 0)
  const grouped = groups.filter((group) => group.total > 0).length > 1
  return (
    <View testID="focus-settled-section" style={{ maxHeight: '50%', paddingHorizontal: 8, paddingBottom: total > 0 ? 8 : 0 }}>
      {total > 0 ? <SettledHeading total={total} open={fold.open} onToggle={fold.toggle} /> : null}
      <ScrollView style={{ flexGrow: 0 }} nestedScrollEnabled keyboardShouldPersistTaps="handled">
        {groups.map((group) => {
          const headingBucket = grouped && group.total > 0 ? group.bucket : undefined
          const open = !headingBucket || openEnvironments.has(group.environmentId)
          return (
            <View key={group.environmentId} style={headingBucket ? { paddingLeft: 4 } : undefined}>
              {headingBucket && fold.open ? (
                <FocusEnvironmentHeading bucket={headingBucket} expanded={open} count={group.total}
                  onToggle={() => toggleEnvironment(group.environmentId)} />
              ) : null}
              {group.entries.map((entry) => (
                <FocusSettledCheckout
                  key={entry.checkout.key}
                  {...props}
                  entry={entry}
                  open={fold.open && open}
                  onTotal={report}
                />
              ))}
            </View>
          )
        })}
      </ScrollView>
    </View>
  )
}

function groupByEnvironment(entries: readonly FocusSettledEntry[]) {
  const groups = new Map<string, { environmentId: string; bucket?: MobileEnvironmentBucket; entries: FocusSettledEntry[] }>()
  for (const entry of entries) {
    const environmentId = entry.checkout.environmentId
    const group = groups.get(environmentId)
    if (group) group.entries.push(entry)
    else groups.set(environmentId, { environmentId, bucket: entry.bucket, entries: [entry] })
  }
  return [...groups.values()]
}

function FocusSettledCheckout(props: SharedProps & {
  entry: FocusSettledEntry
  open: boolean
  onTotal: (key: string, total: number) => void
}) {
  const { tokens: { colors } } = useMobileTheme()
  const { checkout } = props.entry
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

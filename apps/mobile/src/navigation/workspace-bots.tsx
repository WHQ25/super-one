import { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Pressable, View } from 'react-native'
import type { RelayClient } from '@superone/relay-client'
import { Text } from '../ui/text'
import { useMobileTheme } from '../theme/context'
import { useMobileLocale } from '../i18n/context'
import { CollapsiblePanel, WorkspaceSectionHeading } from '../ui/workspace-section-heading'
import { runUiAction } from '../ui-action'

export interface PhoneBotRow {
  id: string
  name: string
  emoji?: string
  isMain: boolean
  state: string
  unread: number
  homeId?: string
}

export async function readBots(client: RelayClient): Promise<PhoneBotRow[]> {
  const result = await client.rpc('bots.list', {}) as { bots?: PhoneBotRow[] }
  return Array.isArray(result?.bots) ? result.bots : []
}

export async function openBotHome(
  client: RelayClient,
  botId: string,
  options?: { useBotHome?: boolean },
): Promise<{ sessionId: string; projectPath: string; homeId?: string }> {
  if (options?.useBotHome !== false) {
    try {
      const opened = await client.rpc('bot.home.open', { botId }) as {
        home?: { homeId: string; projectPath: string }
        sessionId?: string
        projectPath?: string
      }
      if (opened?.home?.homeId) {
        return {
          sessionId: opened.home.homeId,
          projectPath: opened.home.projectPath,
          homeId: opened.home.homeId,
        }
      }
      if (opened?.sessionId && opened?.projectPath) {
        return { sessionId: opened.sessionId, projectPath: opened.projectPath }
      }
    } catch (err) {
      const code = (err as { code?: string })?.code
      if (code !== 'method_not_found' && code !== 'capability_unavailable') throw err
    }
  }
  return client.rpc('bots.openHome', { botId }) as Promise<{ sessionId: string; projectPath: string; homeId?: string }>
}

/**
 * The desktop's bots, one row each with its unread count (docs/features/bots.md).
 * A host that does not serve `bots.list` (a CLI node, bots switched off) shows
 * no group at all.
 */
export function WorkspaceBots({ client, visible, listRevision, activeSessionId, onOpen }: {
  client: RelayClient | null
  visible: boolean
  listRevision: number
  activeSessionId: string | null
  onOpen: (bot: PhoneBotRow, home: { sessionId: string; projectPath: string }) => void | Promise<void>
}) {
  const { tokens: { colors, radius } } = useMobileTheme()
  const { t } = useMobileLocale()
  const [bots, setBots] = useState<PhoneBotRow[]>([])
  const [collapsed, setCollapsed] = useState(false)
  const [homes, setHomes] = useState<Record<string, string>>({})
  // Opening can take a while (a node to reach, a sandbox to start): the row shows it, and says why it failed.
  const [openingId, setOpeningId] = useState<string | null>(null)
  const [failed, setFailed] = useState<{ botId: string; message: string } | null>(null)
  const latest = useRef(0)
  const open = (bot: PhoneBotRow) => {
    if (!client) return
    const request = ++latest.current
    setOpeningId(bot.id)
    setFailed(null)
    runUiAction(async () => {
      try {
        const home = await openBotHome(client, bot.id)
        // A newer tap owns the screen.
        if (latest.current !== request) return
        setHomes((current) => ({ ...current, [bot.id]: home.sessionId }))
        await onOpen(bot, home)
      } finally {
        if (latest.current === request) setOpeningId(null)
      }
    }, (message) => { if (latest.current === request) setFailed({ botId: bot.id, message }) }, t('Could not open the bot'))
  }
  const refresh = useCallback(() => {
    if (!client) return
    readBots(client).then(setBots).catch(() => setBots([]))
  }, [client])
  useEffect(() => { if (visible) refresh() }, [visible, listRevision, refresh])
  if (!bots.length) return null
  const unread = bots.reduce((sum, bot) => sum + bot.unread, 0)
  return <View style={{ paddingBottom: 6 }} testID="workspace-bots">
    <WorkspaceSectionHeading section="bots" title={t('Bots')} count={unread || bots.length} collapsed={collapsed} onToggle={() => setCollapsed((value) => !value)} />
    <CollapsiblePanel open={!collapsed} testID="workspace-bots-panel">
      {bots.map((bot) => (
        <View key={bot.id}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={bot.name}
          accessibilityState={{ busy: openingId === bot.id }}
          onPress={() => open(bot)}
          style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 40, paddingHorizontal: 12, borderRadius: radius.md,
            backgroundColor: homes[bot.id] && homes[bot.id] === activeSessionId ? colors.muted : 'transparent', opacity: pressed ? 0.7 : 1 })}
        >
          <Text style={{ fontSize: 16 }}>{bot.emoji ?? '🤖'}</Text>
          <Text numberOfLines={1} style={{ flex: 1, color: colors.foreground, fontSize: 14, fontWeight: bot.unread ? '600' : '400' }}>{bot.name}</Text>
          {bot.isMain ? <Text style={{ color: colors.mutedForeground, fontSize: 11 }}>{t('Main')}</Text> : null}
          {openingId === bot.id ? <ActivityIndicator size="small" color={colors.mutedForeground} testID="workspace-bot-opening" />
            : bot.unread ? <View style={{ minWidth: 18, paddingHorizontal: 6, borderRadius: 9, backgroundColor: colors.primary }}>
              <Text style={{ color: colors.primaryForeground, fontSize: 11, fontWeight: '600', textAlign: 'center' }}>{bot.unread > 99 ? '99+' : String(bot.unread)}</Text>
            </View> : null}
        </Pressable>
        {failed?.botId === bot.id ? <Text accessibilityRole="alert" style={{ color: colors.destructive, fontSize: 12, paddingHorizontal: 12, paddingBottom: 6 }}>{failed.message}</Text> : null}
        </View>
      ))}
    </CollapsiblePanel>
  </View>
}

import { useCallback, useEffect, useState } from 'react'
import { Pressable, View } from 'react-native'
import type { RelayClient } from '@superone/relay-client'
import { Text } from '../ui/text'
import { useMobileTheme } from '../theme/context'
import { useMobileLocale } from '../i18n/context'
import { CollapsiblePanel, WorkspaceSectionHeading } from '../ui/workspace-section-heading'

/** A bot as the desktop's `bots.list` reports it. */
export interface PhoneBotRow {
  id: string
  name: string
  emoji?: string
  isMain: boolean
  state: string
  unread: number
}

export async function readBots(client: RelayClient): Promise<PhoneBotRow[]> {
  const result = await client.rpc('bots.list', {}) as { bots?: PhoneBotRow[] }
  return Array.isArray(result?.bots) ? result.bots : []
}

export async function openBotHome(client: RelayClient, botId: string): Promise<{ sessionId: string; projectPath: string }> {
  return client.rpc('bots.openHome', { botId }) as Promise<{ sessionId: string; projectPath: string }>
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
        <Pressable
          key={bot.id}
          accessibilityRole="button"
          accessibilityLabel={bot.name}
          onPress={() => {
            if (!client) return
            void openBotHome(client, bot.id).then((home) => {
              setHomes((current) => ({ ...current, [bot.id]: home.sessionId }))
              return onOpen(bot, home)
            }).catch(() => {})
          }}
          style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 40, paddingHorizontal: 12, borderRadius: radius.md,
            backgroundColor: homes[bot.id] && homes[bot.id] === activeSessionId ? colors.muted : 'transparent', opacity: pressed ? 0.7 : 1 })}
        >
          <Text style={{ fontSize: 16 }}>{bot.emoji ?? '🤖'}</Text>
          <Text numberOfLines={1} style={{ flex: 1, color: colors.foreground, fontSize: 14, fontWeight: bot.unread ? '600' : '400' }}>{bot.name}</Text>
          {bot.isMain ? <Text style={{ color: colors.mutedForeground, fontSize: 11 }}>{t('Main')}</Text> : null}
          {bot.unread ? <View style={{ minWidth: 18, paddingHorizontal: 6, borderRadius: 9, backgroundColor: colors.primary }}>
            <Text style={{ color: colors.primaryForeground, fontSize: 11, fontWeight: '600', textAlign: 'center' }}>{bot.unread > 99 ? '99+' : String(bot.unread)}</Text>
          </View> : null}
        </Pressable>
      ))}
    </CollapsiblePanel>
  </View>
}

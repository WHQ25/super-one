import { Box, PackageOpen } from 'lucide-react-native'
import { Pressable, View } from 'react-native'
import type { HarnessId, SandboxInfo, SandboxMode, SandboxSupportLevel } from '@superone/shared/agent-types'
import {
  harnessSandboxModes,
  harnessSandboxSupportLevel,
  harnessSupportsSandbox,
  resolveSandboxMode,
} from '@superone/shared/harness/harness-sandbox'
import { Text } from './text'
import { useMobileTheme } from '../theme/context'
import { AnchoredMenu, useMenuAnchor } from './anchored-menu'
import { CHIP_HEIGHT, CHIP_HIT_SLOP, chipTriggerBackground } from './chip-metrics'
import { useMobileLocale } from '../i18n/context'

type Presentation = {
  label: string
  description: string
  icon: typeof Box
  /** Key into the theme palette, so light and dark both stay on semantic tokens. */
  tone: 'mutedForeground' | 'success' | 'warning'
}

const PRESENTATION: Record<SandboxMode, Presentation> = {
  off: { label: 'Sandbox Off', description: 'No execution isolation', icon: PackageOpen, tone: 'mutedForeground' },
  on: { label: 'Sandbox', description: 'Commands run in a sandboxed environment', icon: Box, tone: 'success' },
  auto: { label: 'Sandbox Auto', description: 'Sandbox with auto-allow Bash', icon: Box, tone: 'warning' },
}

export type SandboxSelectorProps = {
  harness: HarnessId
  /** Claude/Cursor: the session's own setting. ACP: the sandbox Grok reported. */
  sandboxInfo: SandboxInfo | null
  permissionMode: string
  onChange: (mode: SandboxMode) => void
  disabled?: boolean
  /**
   * What the *host* can sandbox, which the harness gate cannot answer: Windows
   * has no sandbox at all, so a chip that still opened a menu there offered
   * picks the desktop silently coerced back to `off`.
   */
  sandboxSupport?: SandboxSupportLevel
}

/**
 * Sandbox chip — shown for every harness, matching the desktop status bar. Claude
 * and Cursor drive a real toggle; the rest fold sandbox into their permission
 * setting (or have none), so their chip is read-only and derived from that setting
 * rather than offering a switch that would contradict it.
 */
export function SandboxSelector({ harness, sandboxInfo, permissionMode, onChange, disabled = false, sandboxSupport = 'always' }: SandboxSelectorProps) {
  const { ref: menuRef, ...menu } = useMenuAnchor()
  const { tokens: { colors } } = useMobileTheme()
  const { t } = useMobileLocale()
  const value = resolveSandboxMode({ harnessId: harness, sandboxInfo, permissionMode })
  const current = PRESENTATION[value]
  const CurrentIcon = current.icon
  const interactive = harnessSupportsSandbox(harness)
    && harnessSandboxSupportLevel(harness, sandboxSupport) !== 'unsupported'
    && !disabled
  const available = harnessSandboxModes(harness)

  // Glyph only: the mode's colour carries the state at a glance, and the label is a
  // tap away in the menu. The row already spends its width on the model name.
  if (!interactive) {
    return <View accessibilityRole="text" accessibilityLabel={t(current.label)}
      style={{ minHeight: CHIP_HEIGHT, paddingHorizontal: 8, flexDirection: 'row', alignItems: 'center', opacity: disabled ? 0.45 : 1 }}>
      <CurrentIcon color={colors[current.tone]} size={16} />
    </View>
  }

  return <>
    <Pressable ref={menuRef} accessibilityRole="button" accessibilityLabel={`${t('Sandbox')}: ${t(current.label)}`}
      accessibilityState={{ expanded: !!menu.anchor }} onPress={menu.open} hitSlop={CHIP_HIT_SLOP}
      style={({ pressed }) => ({ minHeight: CHIP_HEIGHT, paddingHorizontal: 8, flexDirection: 'row', alignItems: 'center',
        borderRadius: 8, backgroundColor: chipTriggerBackground({ pressed, open: !!menu.anchor }, colors.muted) })}>
      <CurrentIcon color={colors[current.tone]} size={16} />
    </Pressable>
    <AnchoredMenu anchor={menu.anchor} title="Sandbox" onDismiss={menu.close} width={280}>
      {available.map((mode) => {
        const entry = PRESENTATION[mode]
        const Icon = entry.icon
        const color = colors[entry.tone]
        const active = mode === value
        return <Pressable key={mode} accessibilityRole="radio" accessibilityState={{ checked: active }}
          onPress={() => { onChange(mode); menu.close() }}
          style={({ pressed }) => ({ minHeight: 44, padding: 8, gap: 4, borderRadius: 6, backgroundColor: active || pressed ? `${color}20` : 'transparent' })}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Icon color={color} size={14} />
            <Text style={{ color, fontSize: 13, fontWeight: '500' }}>{t(entry.label)}</Text>
          </View>
          <Text style={{ color: colors.mutedForeground, fontSize: 12, lineHeight: 18 }}>{t(entry.description)}</Text>
        </Pressable>
      })}
    </AnchoredMenu>
  </>
}

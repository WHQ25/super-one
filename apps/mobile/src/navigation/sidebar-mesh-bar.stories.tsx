import type { ComponentProps } from 'react'
import { View } from 'react-native'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import type { Locale } from '@superone/shared/agent-types'
import { MobileLocaleProvider } from '../i18n/context'
import { MobileThemeProvider, useMobileTheme } from '../theme/context'
import { SidebarMeshBar } from './sidebar-mesh-bar'

type Props = ComponentProps<typeof SidebarMeshBar>

const meshes: Props['meshes'] = [
  { meshId: 'home', label: 'Home', status: 'connectedLan', current: true },
  { meshId: 'office', label: "Office Mac's mesh", status: 'onlineCloud', current: false },
  { meshId: 'archive', label: 'Old Setup', status: 'offline', current: false },
]

function Panel({ width, ...props }: Props & { width: number }) {
  const { tokens: { colors } } = useMobileTheme()
  return <View style={{ width, height: 320, backgroundColor: colors.surface }}><SidebarMeshBar {...props} /></View>
}

function Frame({ colorScheme = 'light', locale = 'en', width = 320, ...props }: Props & { colorScheme?: 'light' | 'dark'; locale?: Locale; width?: number }) {
  return (
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width, height: 640 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}>
      <MobileThemeProvider colorScheme={colorScheme}>
        <MobileLocaleProvider initialLocale={locale}>
          <Panel width={width} {...props} />
        </MobileLocaleProvider>
      </MobileThemeProvider>
    </SafeAreaProvider>
  )
}

export default { title: 'Mobile/SidebarMeshBar', component: SidebarMeshBar, render: Frame, args: { name: 'Home', meshes, onSelect: () => {} } }

/** Press the name to switch. */
export const SeveralMeshes = {}
export const SeveralMeshesDark = { args: { colorScheme: 'dark' as const } }
/** Nothing to switch to, so the name is plain text. */
export const OneMesh = { args: { meshes: meshes.slice(0, 1) } }
export const LongNameNarrowChinese = {
  args: { name: '深度研究集群的生产环境 Mesh 名称非常长', width: 240, locale: 'zh' as const, colorScheme: 'dark' as const },
}

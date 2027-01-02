import { Orbit } from 'lucide-react-native'
import { View } from 'react-native'
import type { DeviceStatus } from '../device-status'
import { useMobileLocale } from '../i18n/context'
import { useMobileTheme } from '../theme/context'
import { ConnectionStatusIndicator } from '../ui/connection-status'
import { SidebarFocusBar } from './sidebar-focus-bar'

export interface SidebarMeshBarProps {
  name: string
  /** Every mesh this phone joined, the current one included. */
  meshes: ReadonlyArray<{ meshId: string; label: string; status: DeviceStatus; current: boolean }>
  onSelect: (meshId: string) => void
}

/** The mesh the sidebar shows; pressing the name switches to another one. */
export function SidebarMeshBar({ name, meshes, onSelect }: SidebarMeshBarProps) {
  const { tokens: { colors } } = useMobileTheme()
  const { t } = useMobileLocale()
  return (
    <View testID="sidebar-mesh-bar">
      <SidebarFocusBar
        title={name}
        titleIcon={<Orbit size={16} color={colors.foreground} />}
        menuLabel={t('Switch mesh')}
        levels={[]}
        siblings={meshes.map((mesh) => ({
          id: mesh.meshId,
          label: mesh.label,
          current: mesh.current,
          icon: <ConnectionStatusIndicator status={mesh.status} showLabel={false} iconSize={15} />,
          onSelect: () => onSelect(mesh.meshId),
        }))}
        divider={false}
      />
    </View>
  )
}

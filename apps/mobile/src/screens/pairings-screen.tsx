import type { BarcodeScanningResult } from 'expo-camera'
import { useMemo, useState } from 'react'
import { ChevronDown, QrCode, RefreshCw, Settings } from 'lucide-react-native'
import { FlatList, Pressable, StyleSheet, TextInput, View } from 'react-native'
import { Text } from '../ui/text'
import type { SavedPairing } from '@superone/relay-client'
import { useMobileStyles, useMobileTheme } from '../theme/context'
import { Badge, Button, IconButton, ListRow, SectionHeader, Sheet } from '../ui'
import { DeviceRow, MeshRow, deviceLabel } from '../ui/device-row'
import type { StoredPhoneMesh } from '../mesh-channel'
import { meshLabel, meshStatusOf } from '../mesh-list'
import { PairingCode } from './pairing-code'
import { DesktopPairingFlow } from './desktop-pairing'
import type { DesktopPairingState } from '../navigation/desktop-pairing-state'
import { Wordmark } from '../ui/wordmark'
import type { DeviceStatusReader, ReconnectInfo } from '../device-status'
import { useMobileLocale } from '../i18n/context'
import { QrScanner } from './qr-scanner'

export function PairingsScreen(props: {
  scannerOpen: boolean
  paste: string
  lan: string
  code: string | null
  /** Pairing two desktops through this phone; takes over the page while set. */
  desktopPairing?: DesktopPairingState | null
  onChooseDesktop?: (index: number) => void
  onSubmitDesktopCode?: (code: string) => void
  onCancelDesktopPairing?: () => void
  pairings: SavedPairing[]
  meshEnabled?: boolean
  meshes?: StoredPhoneMesh[]
  statusOf: DeviceStatusReader
  /** Backoff of the live socket; only the active device can be retrying. */
  reconnect: ReconnectInfo | null
  activePairingId: string | null
  connectingPairingId: string | null
  activeMeshId?: string | null
  connectingMeshId?: string | null
  refreshing: boolean
  onRefresh: () => void
  onBarcodeScanned: (result: BarcodeScanningResult) => void
  onCancelScanner: () => void
  onPasteChange: (value: string) => void
  onLanChange: (value: string) => void
  onPair: () => void
  onOpenScanner: () => void
  onCancelPairing: () => void
  /** App settings are device-local, so they are reachable before any connection. */
  onOpenSettings: () => void
  onConnect: (pairing: SavedPairing) => void
  onRename: (pairing: SavedPairing, name: string) => void
  onForget: (pairing: SavedPairing) => void
  onConnectMesh?: (mesh: StoredPhoneMesh) => void
  onRenameMesh?: (mesh: StoredPhoneMesh, name: string) => void
  onForgetMesh?: (mesh: StoredPhoneMesh) => void
}) {
  const styles = useMobileStyles()
  const layout = useLayoutStyles()
  const { tokens } = useMobileTheme()
  const { locale, t } = useMobileLocale()
  const [editing, setEditing] = useState<{ kind: 'device'; pairing: SavedPairing } | { kind: 'mesh'; mesh: StoredPhoneMesh } | null>(null)
  const [developerOpen, setDeveloperOpen] = useState(false)
  const [name, setName] = useState('')
  const [named, setNamed] = useState<typeof editing>(null)
  if (named !== editing) {
    setNamed(editing)
    if (!editing) setName('')
    else if (editing.kind === 'device') setName(editing.pairing.name ?? editing.pairing.hostName ?? '')
    else setName(editing.mesh.name ?? meshLabel(editing.mesh, props.pairings, locale))
  }
  if (props.scannerOpen) {
    return (
      <View style={layout.scanner}>
        <QrScanner onSelect={props.onBarcodeScanned} onCancel={props.onCancelScanner} />
      </View>
    )
  }
  if (props.code) return <PairingCode code={props.code} onCancel={props.onCancelPairing} />
  if (props.desktopPairing) {
    return (
      <DesktopPairingFlow
        state={props.desktopPairing}
        onChoose={(index) => props.onChooseDesktop?.(index)}
        onSubmitCode={(code) => props.onSubmitDesktopCode?.(code)}
        onCancel={() => props.onCancelDesktopPairing?.()}
      />
    )
  }
  const meshMode = Boolean(props.meshEnabled)
  const meshes = props.meshes ?? []
  const activeMeshId = props.activeMeshId ?? null
  const connectingMeshId = props.connectingMeshId ?? null
  const hasItems = meshMode ? meshes.length > 0 : props.pairings.length > 0
  return (
    <View style={styles.screenSection}>
      <View style={layout.group}>
        <Wordmark />
        {hasItems ? (
          <View style={layout.devices}>
            <View style={styles.sectionHeader}>
              <SectionHeader
                title={meshMode ? 'My Meshes' : 'My Devices'}
                badge={<Badge label={`${meshMode ? meshes.length : props.pairings.length}`} />}
                action={(
                  <IconButton
                    icon={RefreshCw}
                    iconSize={16}
                    label={meshMode ? 'Refresh meshes' : 'Refresh devices'}
                    disabled={props.refreshing}
                    spinning={props.refreshing}
                    onPress={props.onRefresh}
                  />
                )}
              />
            </View>
            {meshMode ? (
              <FlatList
                testID="mesh-list"
                style={layout.list}
                data={meshes.map((mesh) => ({
                  mesh,
                  label: meshLabel(mesh, props.pairings, locale),
                  status: meshStatusOf(mesh, props.pairings, props.statusOf, { activeMeshId, connectingMeshId }),
                }))}
                keyExtractor={(item) => item.mesh.meshId}
                renderItem={({ item }) => (
                  <MeshRow
                    label={item.label}
                    status={item.status}
                    reconnect={item.mesh.meshId === activeMeshId ? props.reconnect : null}
                    disabled={props.connectingPairingId !== null && item.mesh.meshId !== connectingMeshId}
                    onPress={() => props.onConnectMesh?.(item.mesh)}
                    onRename={() => setEditing({ kind: 'mesh', mesh: item.mesh })}
                    onForget={() => props.onForgetMesh?.(item.mesh)}
                  />
                )}
              />
            ) : (
              <FlatList
                testID="device-list"
                style={layout.list}
                data={props.pairings.map((pairing) => ({ pairing, status: props.statusOf(pairing) }))}
                keyExtractor={(item) => item.pairing.id}
                renderItem={({ item }) => (
                  <DeviceRow
                    pairing={item.pairing}
                    status={item.status}
                    reconnect={props.activePairingId === item.pairing.id ? props.reconnect : null}
                    disabled={props.connectingPairingId !== null && props.connectingPairingId !== item.pairing.id}
                    onPress={() => props.onConnect(item.pairing)}
                    onRename={() => setEditing({ kind: 'device', pairing: item.pairing })}
                    onForget={() => props.onForget(item.pairing)}
                  />
                )}
              />
            )}
          </View>
        ) : null}
        <Button label={meshMode ? 'Join New Mesh' : 'Pair New Device'} icon={QrCode} onPress={props.onOpenScanner} />
        {hasItems ? null : (
          <Text style={styles.emptyBody}>
            {t(meshMode ? 'Scan the QR code from your desktop app to join a mesh.' : 'Scan the QR code from your desktop app to pair a device.')}
          </Text>
        )}
      </View>
      {/* Pinned to the corner rather than the device header, which is absent
          until something is paired — exactly when settings matter most. */}
      <IconButton icon={Settings} label="Settings" onPress={props.onOpenSettings} style={layout.settings} />
      {__DEV__ ? (
        <View style={styles.devPairing}>
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: developerOpen }} onPress={() => setDeveloperOpen(!developerOpen)} style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <Text style={styles.rowMeta}>{t('Developer pairing')}</Text><ChevronDown size={16} color={tokens.colors.mutedForeground} />
          </Pressable>
          {developerOpen ? <>
          <TextInput
            style={[styles.input, styles.multi]}
            placeholder={'superone://pair?…  or  {"relayUrl","secret"}'}
            placeholderTextColor={tokens.colors.mutedForeground}
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
            keyboardType="url"
            multiline
            value={props.paste}
            onChangeText={props.onPasteChange}
          />
          <TextInput
            style={styles.input}
            placeholder={t('optional LAN host:port')}
            placeholderTextColor={tokens.colors.mutedForeground}
            autoCapitalize="none"
            value={props.lan}
            onChangeText={props.onLanChange}
          />
          <Button label="Pair from link" onPress={props.onPair} variant="secondary" />
          </> : null}
        </View>
      ) : null}
      <Sheet
        visible={!!editing}
        title={editing?.kind === 'mesh' ? 'Rename mesh' : 'Rename device'}
        onDismiss={() => setEditing(null)}
      >
        {editing?.kind === 'device' ? (
          <ListRow title={deviceLabel(editing.pairing)} subtitle={editing.pairing.relayUrl} />
        ) : editing?.kind === 'mesh' ? (
          <ListRow title={meshLabel(editing.mesh, props.pairings, locale)} />
        ) : null}
        <TextInput
          style={styles.input}
          placeholder={t(editing?.kind === 'mesh' ? 'Mesh name' : 'Device name')}
          placeholderTextColor={tokens.colors.mutedForeground}
          value={name}
          onChangeText={setName}
        />
        <Button
          label="Rename"
          disabled={!name.trim()}
          onPress={() => {
            if (!editing) return
            if (editing.kind === 'device') props.onRename(editing.pairing, name.trim())
            else props.onRenameMesh?.(editing.mesh, name.trim())
            setEditing(null)
          }}
        />
      </Sheet>
    </View>
  )
}

function useLayoutStyles() {
  const { tokens } = useMobileTheme()
  return useMemo(() => StyleSheet.create({
    /** Centres while the group is short; only the list gives way once it is not. */
    group: { flex: 1, flexShrink: 1, gap: tokens.spacing.lg, justifyContent: 'center' },
    devices: { flexShrink: 1, gap: tokens.spacing.md },
    /** No grow: the list is as tall as its rows until the group runs out of room. */
    list: { flexGrow: 0, flexShrink: 1 },
    scanner: { flex: 1, marginHorizontal: -tokens.spacing.md, marginTop: -tokens.spacing.sm, marginBottom: tokens.spacing.xs },
    settings: { position: 'absolute', top: 0, right: 0 },
  }), [tokens])
}

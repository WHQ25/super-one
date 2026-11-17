import { ScrollView, StyleSheet, View } from 'react-native'
import type { MeshDevicesMessages } from '@superone/shared/i18n/mesh-devices'
import { Text } from '../ui/text'
import { useMobileTheme } from '../theme/context'
import {
  groupWorkspace,
  type MeshActivityEntry,
  type MeshAdminRemoval,
  type MeshAdmissionView,
  type MeshDeniedCapability,
  type MeshDevice,
  type MeshToolFileRow,
  type MeshDictationChoice,
  type MeshGrantRow,
  type MeshHandover,
  type MeshPendingRemoval,
  type WorkspaceSession,
} from '@superone/shared/mesh/devices-view'

export interface MeshDevicesScreenProps {
  copy: MeshDevicesMessages
  roster?: MeshDevice[]
  detail?: MeshDevice | null
  detailAccess?: boolean
  grants?: MeshGrantRow[]
  adminRemoval?: MeshAdminRemoval
  handover?: MeshHandover
  pendingRemoval?: MeshPendingRemoval
  workspace?: WorkspaceSession[]
  workspaceMode?: 'project' | 'device'
  picker?: MeshDevice[]
  denied?: MeshDeniedCapability
  activity?: MeshActivityEntry[]
  dictation?: MeshDictationChoice[]
  admission?: MeshAdmissionView
  toolFiles?: MeshToolFileRow[]
}

function toolFileLabel(copy: MeshDevicesMessages, state: MeshToolFileRow['state']): string {
  if (state === 'deferred') return copy.toolFile.deferred
  if (state === 'stopped') return copy.toolFile.stopped
  return copy.toolFile.retryRequired
}

function presence(copy: MeshDevicesMessages, device: MeshDevice, access: boolean | undefined): string {
  if (access === false) return copy.presence.noAccess
  if (device.presence === 'needs-upgrade') return copy.presence.needsUpgrade
  if (device.presence === 'suspended') return copy.presence.suspended
  if (device.presence === 'offline') return copy.presence.offline
  return copy.presence.online
}

/**
 * Phone Devices screen. Settings mounts this only while the experimental
 * mesh value is the stored `'1'`.
 */
export function MeshDevicesScreen(props: MeshDevicesScreenProps) {
  const { copy } = props
  const { tokens } = useMobileTheme()
  const ink = { color: tokens.colors.foreground }
  const muted = { color: tokens.colors.mutedForeground }
  const groups = props.workspace ? groupWorkspace(props.workspace, props.workspaceMode ?? 'project') : []
  return (
    <ScrollView style={[styles.page, { backgroundColor: tokens.colors.background }]} contentContainerStyle={styles.content}>
      <Text style={[styles.title, ink]}>{copy.title}</Text>
      {props.roster ? (
        <View>
          {props.roster.length === 0 ? <Text style={muted}>{copy.roster.empty}</Text> : null}
          {props.roster.map((device) => (
            <View key={device.key ?? device.id} style={styles.card}>
              <Text style={[styles.name, ink]}>{device.name}</Text>
              <Text style={ink}>{copy.kind[device.kind]} · {presence(copy, device, true)}</Text>
              {device.entry ? <Text style={ink}>{copy.roster.entry}</Text> : null}
              {device.throughEntry ? <Text style={ink}>{copy.roster.throughEntry}</Text> : null}
              {device.kind !== 'phone' && !device.entry ? <Text style={ink}>{copy.roster.connect}</Text> : null}
              {device.kind === 'node' ? <Text style={ink}>{copy.roster.lacks}</Text> : null}
            </View>
          ))}
        </View>
      ) : null}
      {props.detail ? (
        <View style={styles.card}>
          <Text style={[styles.name, ink]}>{props.detail.name}</Text>
          <Text style={ink}>{presence(copy, props.detail, props.detailAccess)}</Text>
        </View>
      ) : null}
      {props.grants?.map((grant, index) => (
        <Text key={`${grant.memberFingerprint ?? grant.member}-${grant.capability}-${index}`} style={ink}>
          {grant.member} · {grant.capability}
          {grant.fullTrust ? ` · ${copy.grants.fullTrust}` : ''}
          {grant.scope ? ` · ${copy.grants.narrowed}: ${grant.scope}` : ''}
          {grant.passedOn ? ` · ${copy.grants.passedOn} ${grant.passedOn.origin} ${grant.passedOn.path}` : ''}
          {` · ${copy.grants.writtenBy} ${grant.writtenBy}`}
        </Text>
      ))}
      {props.adminRemoval ? (
        <View>
          <Text style={[styles.name, ink]}>{copy.admin.remove}</Text>
          <Text style={ink}>{props.adminRemoval.admin}</Text>
          <Text style={ink}>{copy.admin.admitted}: {props.adminRemoval.admitted.join(', ')}</Text>
          <Text style={ink}>{copy.admin.removed}: {props.adminRemoval.removed.join(', ')}</Text>
        </View>
      ) : null}
      {props.handover ? (
        <View>
          <Text style={[styles.name, ink]}>{copy.admin.handover}</Text>
          <Text style={ink}>{copy.admin.from} {props.handover.from}</Text>
          <Text style={ink}>{copy.admin.to} {props.handover.to}</Text>
        </View>
      ) : null}
      {props.pendingRemoval ? (
        <View>
          <Text style={[styles.name, ink]}>{copy.admin.pending}</Text>
          <Text style={ink}>{copy.admin.confirmed}: {props.pendingRemoval.confirmed.join(', ')}</Text>
          <Text style={ink}>{copy.admin.pending}: {props.pendingRemoval.waiting.join(', ')}</Text>
        </View>
      ) : null}
      {groups.map((group) => (
        <View key={group.key}>
          <Text style={[styles.name, ink]}>{group.title} · {copy.workspace[group.deviceState === 'mixed' ? 'mixed' : group.deviceState]}</Text>
          {group.rows.map((row) => (
            <Text key={row.id} style={ink}>{row.title}{row.deviceName ? ` · ${row.deviceName}` : ''}</Text>
          ))}
        </View>
      ))}
      {props.picker?.map((device) => <Text key={device.id} style={ink}>{copy.picker.title}: {device.name}</Text>)}
      {props.denied ? <Text style={ink}>{copy.denied.title}: {props.denied.capability} · {props.denied.provider} · {props.denied.reason}</Text> : null}
      {props.activity?.map((entry, index) => (
        <Text key={entry.id ?? `${entry.directCaller}-${index}`} style={ink}>{copy.activity.direct} {entry.directCaller}. {copy.activity.reported}: {entry.reported.join(' → ')}</Text>
      ))}
      {props.admission ? (
        <View>
          <Text style={[styles.name, ink]}>{copy.admission[props.admission.step]}</Text>
          {props.admission.step === 'create' ? <Text style={ink}>{copy.admission.ownerLoss}</Text> : null}
          {props.admission.code ? <Text style={ink}>{copy.admission.code}: {props.admission.code}</Text> : null}
          {props.admission.state === 'error' ? <Text style={ink}>{props.admission.message || copy.admission.error}</Text> : null}
          {props.admission.state === 'expired-code' ? <Text style={ink}>{copy.admission.expiredCode}</Text> : null}
        </View>
      ) : null}
      {props.toolFiles ? (
        <View>
          <Text style={[styles.name, ink]}>{copy.toolFile.title}</Text>
          {props.toolFiles.map((row) => (
            <Text key={row.id} style={ink}>{copy.toolFile.device}: {row.deviceName}. {row.fileName}. {toolFileLabel(copy, row.state)}</Text>
          ))}
        </View>
      ) : null}
      {props.dictation ? <Text style={[styles.name, ink]}>{copy.dictation.title}</Text> : null}
      {props.dictation?.map((choice) => (
        <Text key={choice.id} style={ink}>
          {choice.kind === 'local' ? copy.dictation.thisDevice : choice.name}
          {choice.available ? '' : ` · ${copy.dictation.unavailable}`}
        </Text>
      ))}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  content: { padding: 16, gap: 8 },
  title: { fontSize: 20, fontWeight: '600' },
  name: { fontSize: 16, fontWeight: '600' },
  card: { paddingVertical: 8, gap: 2 },
})

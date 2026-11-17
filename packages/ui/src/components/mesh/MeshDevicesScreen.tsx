import type { MeshDevicesMessages } from '@superone/shared/i18n/mesh-devices'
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
  layout?: 'desktop' | 'phone'
  inMesh?: boolean
  canManageRoster?: boolean
  busy?: boolean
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
  selectedDictationId?: string
  admission?: MeshAdmissionView
  toolFiles?: MeshToolFileRow[]
  onCreateMesh?: () => void
  onLeaveMesh?: () => void
  onConnectDevice?: (device: MeshDevice) => void
  onRemoveDevice?: (device: MeshDevice) => void
  onRevokeGrant?: (grant: MeshGrantRow) => void
  onSelectDictation?: (choiceId: string) => void
}

function toolFileLabel(copy: MeshDevicesMessages, state: MeshToolFileRow['state']): string {
  if (state === 'deferred') return copy.toolFile.deferred
  if (state === 'stopped') return copy.toolFile.stopped
  return copy.toolFile.retryRequired
}

function presenceLabel(copy: MeshDevicesMessages, device: MeshDevice, access: boolean | undefined): string {
  if (access === false) return copy.presence.noAccess
  if (device.presence === 'needs-upgrade') return copy.presence.needsUpgrade
  if (device.presence === 'suspended') return copy.presence.suspended
  if (device.presence === 'offline') return copy.presence.offline
  return copy.presence.online
}

export function MeshDevicesScreen(props: MeshDevicesScreenProps) {
  const { copy } = props
  const layout = props.layout ?? 'desktop'
  const groups = props.workspace ? groupWorkspace(props.workspace, props.workspaceMode ?? 'project') : []
  return (
    <section
      data-mesh-devices=""
      data-layout={layout}
      className={layout === 'phone' ? 'flex max-w-sm flex-col gap-4 p-3 text-sm' : 'flex max-w-3xl flex-col gap-4 p-4 text-sm'}
    >
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-base font-semibold">{copy.title}</h1>
        <div className="flex items-center gap-2">
          {props.inMesh === false && props.onCreateMesh ? (
            <button
              type="button"
              disabled={props.busy}
              onClick={props.onCreateMesh}
              className="rounded-md border px-2.5 py-1 text-xs font-medium hover:bg-accent disabled:opacity-50"
            >
              {copy.admission.create}
            </button>
          ) : null}
          {props.inMesh === true && props.onLeaveMesh ? (
            <button
              type="button"
              disabled={props.busy}
              onClick={props.onLeaveMesh}
              className="rounded-md border px-2.5 py-1 text-xs font-medium hover:bg-accent disabled:opacity-50"
            >
              {copy.actions?.leave ?? 'Leave Mesh'}
            </button>
          ) : null}
        </div>
      </div>
      {props.roster ? (
        <div data-mesh-roster="">
          {props.roster.length === 0 ? <p>{copy.roster.empty}</p> : null}
          <ul className="flex flex-col gap-2">
            {props.roster.map((device) => (
              <li key={device.key ?? device.id} data-device-id={device.id} className="rounded-md border p-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="font-medium">{device.name}</div>
                  {props.canManageRoster && props.onRemoveDevice && !device.entry && device.key ? (
                    <button
                      type="button"
                      disabled={props.busy}
                      onClick={() => props.onRemoveDevice?.(device)}
                      className="rounded border px-2 py-0.5 text-xs hover:bg-accent disabled:opacity-50"
                    >
                      {copy.actions?.removeDevice ?? 'Remove'}
                    </button>
                  ) : null}
                </div>
                <div>{copy.kind[device.kind]} · {presenceLabel(copy, device, true)}</div>
                {device.entry ? <div>{copy.roster.entry}</div> : null}
                {device.throughEntry ? <div>{copy.roster.throughEntry}</div> : null}
                {device.kind !== 'phone' && !device.entry && props.onConnectDevice ? (
                  <button
                    type="button"
                    disabled={props.busy}
                    onClick={() => props.onConnectDevice?.(device)}
                    className="mt-1 rounded border px-2 py-0.5 text-xs hover:bg-accent disabled:opacity-50"
                  >
                    {copy.roster.connect}
                  </button>
                ) : device.kind !== 'phone' && !device.entry && !props.inMesh ? (
                  <button type="button">{copy.roster.connect}</button>
                ) : null}
                {device.kind === 'node' ? <p>{copy.roster.lacks}</p> : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {props.detail ? (
        <article data-mesh-detail="" data-presence={props.detailAccess === false ? 'no-access' : props.detail.presence}>
          <h2 className="font-medium">{props.detail.name}</h2>
          <p>{presenceLabel(copy, props.detail, props.detailAccess)}</p>
        </article>
      ) : null}
      {props.grants ? (
        <table data-mesh-grants="">
          <caption className="text-left font-medium">{copy.grants.title}</caption>
          <tbody>
            {props.grants.map((grant, index) => (
              <tr
                key={`${grant.memberFingerprint ?? grant.member}-${grant.capability}-${grant.passedOn?.origin ?? ''}-${index}`}
                data-capability={grant.capability}
              >
                <td>{grant.member}</td>
                <td>{grant.capability}</td>
                <td>{grant.scope ? `${copy.grants.narrowed}: ${grant.scope}` : copy.grants.scope}</td>
                <td>{grant.fullTrust ? copy.grants.fullTrust : null}</td>
                <td>{copy.grants.writtenBy} {grant.writtenBy}</td>
                {grant.passedOn ? (
                  <td>{copy.grants.passedOn}. {copy.grants.origin} {grant.passedOn.origin}. {copy.grants.path} {grant.passedOn.path}</td>
                ) : null}
                {props.onRevokeGrant && grant.memberFingerprint && !grant.passedOn ? (
                  <td>
                    <button
                      type="button"
                      disabled={props.busy}
                      onClick={() => props.onRevokeGrant?.(grant)}
                      className="rounded border px-2 py-0.5 text-xs hover:bg-accent disabled:opacity-50"
                    >
                      {copy.actions?.revokeGrant ?? 'Revoke'}
                    </button>
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {props.adminRemoval ? (
        <section data-mesh-admin-removal="">
          <h2>{copy.admin.remove}</h2>
          <p>{props.adminRemoval.admin}</p>
          <p>{copy.admin.admitted}: {props.adminRemoval.admitted.join(', ')}</p>
          <p>{copy.admin.removed}: {props.adminRemoval.removed.join(', ')}</p>
        </section>
      ) : null}
      {props.handover ? (
        <section data-mesh-handover="">
          <h2>{copy.admin.handover}</h2>
          <p>{copy.admin.from} {props.handover.from}</p>
          <p>{copy.admin.to} {props.handover.to}</p>
        </section>
      ) : null}
      {props.pendingRemoval ? (
        <section data-mesh-pending-removal="">
          <h2>{copy.admin.pending}</h2>
          <p>{props.pendingRemoval.device}</p>
          <p>{copy.admin.confirmed}: {props.pendingRemoval.confirmed.join(', ')}</p>
          <p>{copy.admin.pending}: {props.pendingRemoval.waiting.join(', ')}</p>
        </section>
      ) : null}
      {props.workspace ? (
        <section data-mesh-workspace="">
          <h2>{copy.workspace.title}</h2>
          {groups.map((group) => (
            <div key={group.key} data-group={group.key}>
              <h3>{group.title} · {copy.workspace[group.deviceState === 'mixed' ? 'mixed' : group.deviceState]}</h3>
              <ul>
                {group.rows.map((row) => (
                  <li key={row.id}>{row.title}{row.deviceName ? ` · ${row.deviceName}` : ''}</li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      ) : null}
      {props.picker ? (
        <section data-mesh-picker="">
          <h2>{copy.picker.title}</h2>
          <ul>
            {props.picker.map((device) => <li key={device.id}>{device.name}</li>)}
          </ul>
        </section>
      ) : null}
      {props.denied ? (
        <p data-mesh-denied="">{copy.denied.title}: {props.denied.capability} · {props.denied.provider} · {props.denied.reason}</p>
      ) : null}
      {props.activity ? (
        <section data-mesh-activity="">
          <h2>{copy.activity.title}</h2>
          <ul>
            {props.activity.map((entry, index) => (
              <li key={entry.id ?? `${entry.directCaller}-${entry.reported.join('-')}-${index}`}>
                {copy.activity.direct} {entry.directCaller}. {copy.activity.reported}: {entry.reported.join(' → ')}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {props.admission ? (
        <section data-mesh-admission="" data-step={props.admission.step} data-state={props.admission.state}>
          <h2 className="font-medium">{copy.admission[props.admission.step]}</h2>
          {props.admission.step === 'create' ? <p>{copy.admission.ownerLoss}</p> : null}
          {props.admission.code ? <p>{copy.admission.code}: {props.admission.code}</p> : null}
          {props.admission.state === 'error' ? <p>{props.admission.message || copy.admission.error}</p> : null}
          {props.admission.state === 'expired-code' ? <p>{copy.admission.expiredCode}</p> : null}
        </section>
      ) : null}
      {props.toolFiles ? (
        <section data-mesh-tool-files="">
          <h2 className="font-medium">{copy.toolFile.title}</h2>
          <ul>
            {props.toolFiles.map((row) => (
              <li key={row.id} data-state={row.state}>
                {copy.toolFile.device}: {row.deviceName}. {row.fileName}. {toolFileLabel(copy, row.state)}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {props.dictation ? (
        <fieldset data-mesh-dictation="" className="flex flex-col gap-1">
          <legend>{copy.dictation.title}</legend>
          {props.dictation.map((choice) => (
            <label key={choice.id} data-available={choice.available ? 'yes' : 'no'} className="flex items-center gap-1.5">
              {props.selectedDictationId !== undefined && props.onSelectDictation ? (
                <input
                  type="radio"
                  name="dictation"
                  disabled={!choice.available || props.busy}
                  checked={props.selectedDictationId === choice.id}
                  onChange={() => props.onSelectDictation?.(choice.id)}
                />
              ) : (
                <input
                  type="radio"
                  name="dictation"
                  disabled={!choice.available}
                  defaultChecked={choice.available && choice.kind === 'local'}
                />
              )}
              {choice.kind === 'local' ? copy.dictation.thisDevice : choice.name}
              {choice.available ? '' : ` · ${copy.dictation.unavailable}`}
              {choice.reason ? ` · ${choice.reason}` : ''}
            </label>
          ))}
        </fieldset>
      ) : null}
    </section>
  )
}

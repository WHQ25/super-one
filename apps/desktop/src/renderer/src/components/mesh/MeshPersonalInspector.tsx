import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowRight, LogOut, Trash2 } from 'lucide-react'
import type { MeshDevicesSnapshot } from '@superone/shared/mesh/devices-view'
import { Button } from '@superone/ui/components/ui/button'
import { DangerFooter, DrawerSection, OFFERABLE_CAPABILITIES, type MeshNodeInspectorActions } from './MeshInspectorShared'
import { MeshMachine, MeshResourceTiles } from './MeshResources'
import { MeshRoleOptions, type MeshRoleOption } from './MeshRoleOptions'
import { resolveDeviceCategory, type MeshTreeNode } from './mesh-tree-model'

const ROW = 'rounded-lg border border-border/50 bg-muted/20 px-3 py-2.5 text-xs'

/** A device of a personal mesh, this one included: its roles, what it has to use, how it is reached, and taking it out. */
export function MeshPersonalInspector(props: {
  node: MeshTreeNode
  mesh: MeshDevicesSnapshot
  selfName: string
  localHarnessIds?: readonly string[]
  /** Devices paired outside the mesh exist, so the switch that stops every device from controlling this one is shown. */
  busy: boolean
  actions: MeshNodeInspectorActions
}) {
  const { t } = useTranslation()
  const { node, mesh, busy, actions } = props
  const self = node.nodeKind === 'self'
  const phone = resolveDeviceCategory(node) === 'phone'
  const canManage = mesh.isAdmin === true
  const roles = node.roles ?? { controller: false }
  const [givingUp, setGivingUp] = useState(false)
  const otherManager = mesh.roster.some((device) => device.admin && device.key !== mesh.selfKey)
  // Drawn the way the star map draws it: from the device that controls.
  const path = [props.selfName, ...(node.viaName ? [node.viaName] : []), node.name]
  if (node.control?.ofSelf && !node.control.bySelf) path.reverse()

  const options: MeshRoleOption[] = [{
    role: 'controller',
    checked: roles.controller,
    ...(phone
      ? { locked: t('settings.remote.mesh.roles.phoneOnly') }
      : !canManage
        ? { locked: t('settings.remote.mesh.roles.changeOnController') }
        : self && !otherManager ? { locked: t('settings.remote.mesh.roles.onlyController') } : {}),
  }]
  if (!phone) {
    options.push({
      role: 'worker',
      checked: roles.worker,
      ...(self ? {} : { locked: t('settings.remote.mesh.roles.changeOn', { name: node.name }) }),
    })
  }

  return (
    <div className="space-y-4" data-mesh-inspector={self ? 'self' : 'member'} data-mesh-personal="">
      <DrawerSection title={t('settings.remote.mesh.roles.title')}>
        <MeshRoleOptions
          options={options}
          busy={busy}
          onChange={(role, checked) => {
            if (role === 'worker') actions.onSetWorker(checked)
            // Only another controller can turn it back on, so it is asked first.
            else if (self) setGivingUp(true)
            else if (node.fingerprint) actions.onSetMemberController(node.fingerprint, checked)
          }}
        />
        {givingUp && roles.controller && node.fingerprint && (
          <Question
            label={t('settings.remote.mesh.roles.giveUp')}
            question={t('settings.remote.mesh.roles.giveUpQuestion')}
            busy={busy}
            onCancel={() => setGivingUp(false)}
            onConfirm={() => {
              setGivingUp(false)
              actions.onSetMemberController(node.fingerprint!, false)
            }}
          />
        )}
      </DrawerSection>

      {!phone && (
        <DrawerSection title={t('settings.remote.mesh.personal.resources')}>
          <div className="space-y-2">
            <Resources node={node} self={self} selfController={mesh.isAdmin === true} localHarnessIds={props.localHarnessIds} />
            <MeshMachine environment={node.environment} online={node.online} />
          </div>
        </DrawerSection>
      )}

      {!self && (
        <DrawerSection title={t('settings.remote.mesh.personal.connection')}>
          <div className={`space-y-1.5 ${ROW}`} data-mesh-connection="">
            <Route names={path} />
            <p className="text-[11px] text-muted-foreground">
              {node.online
                ? node.routePath ? t(`settings.environments.path.${node.routePath}`) : t('settings.environments.state.connected')
                : t('settings.remote.mesh.personal.whenOnline')}
            </p>
          </div>
        </DrawerSection>
      )}

      {self ? (
        <EndMembership
          label={t('settings.remote.mesh.status.leaveMesh')}
          icon={<LogOut className="size-3" />}
          question={t('settings.remote.mesh.personal.leaveQuestion')}
          busy={busy}
          onConfirm={actions.onLeavePersonal}
        />
      ) : canManage && node.fingerprint ? (
        <EndMembership
          label={t('settings.remote.mesh.personal.remove')}
          icon={<Trash2 className="size-3" />}
          question={t('settings.remote.mesh.personal.removeQuestion', { name: node.name })}
          busy={busy}
          onConfirm={() => actions.onRemovePersonalMember(node.fingerprint!)}
        />
      ) : null}
    </div>
  )
}

function Resources(props: { node: MeshTreeNode; self: boolean; selfController: boolean; localHarnessIds?: readonly string[] }) {
  const { t } = useTranslation()
  const { node, self } = props
  if (node.roles?.worker === false) return <p className={`${ROW} text-muted-foreground`}>{t('settings.remote.mesh.personal.closed')}</p>
  if (!self && !props.selfController) return <p className={`${ROW} text-muted-foreground`}>{t('settings.remote.mesh.personal.notController')}</p>
  if (!self && !node.online) return <p className={`${ROW} text-muted-foreground`}>{t('settings.remote.mesh.personal.whenOnline')}</p>
  const offered = node.member?.offeredCapabilities
  const capabilities = self ? OFFERABLE_CAPABILITIES : OFFERABLE_CAPABILITIES.filter((id) => offered?.includes(id))
  const harnesses = (self ? props.localHarnessIds : node.environment?.capabilities?.harnessIds) ?? []
  if (capabilities.length === 0 && harnesses.length === 0) {
    return <p className={`${ROW} text-muted-foreground`}>{t('settings.remote.mesh.personal.noResources')}</p>
  }
  return <MeshResourceTiles capabilities={capabilities} harnessIds={harnesses} />
}

function Route(props: { names: string[] }) {
  return (
    <p className="flex flex-wrap items-center gap-1 font-medium text-foreground">
      {props.names.map((name, index) => (
        <span key={index} className="inline-flex min-w-0 items-center gap-1">
          {index > 0 && <ArrowRight className="size-3 shrink-0 text-muted-foreground" />}
          <span className="break-all">{name}</span>
        </span>
      ))}
    </p>
  )
}

/** Ask once more in place before something that cannot be undone here. */
function Question(props: { label: string; question: string; busy: boolean; onCancel: () => void; onConfirm: () => void }) {
  const { t } = useTranslation()
  return (
    <div className="space-y-2.5 rounded-lg border border-destructive/30 bg-destructive/5 p-3" role="alertdialog" aria-label={props.label}>
      <p className="text-xs text-foreground">{props.question}</p>
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" className="h-7 text-xs" disabled={props.busy} onClick={props.onCancel}>{t('common.cancel')}</Button>
        <Button size="sm" variant="destructive" className="h-7 text-xs" disabled={props.busy} onClick={props.onConfirm}>{props.label}</Button>
      </div>
    </div>
  )
}

/** Take a device out of the mesh. */
function EndMembership(props: { label: string; icon: ReactNode; question: string; busy: boolean; onConfirm: () => void }) {
  const [asking, setAsking] = useState(false)
  return (
    <DangerFooter>
      {asking ? (
        <Question {...props} onCancel={() => setAsking(false)} />
      ) : (
        <div className="flex justify-end">
          <Button
            size="sm"
            variant="ghost"
            className="h-7 gap-1 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
            disabled={props.busy}
            onClick={() => setAsking(true)}
          >
            {props.icon}
            {props.label}
          </Button>
        </div>
      )}
    </DangerFooter>
  )
}

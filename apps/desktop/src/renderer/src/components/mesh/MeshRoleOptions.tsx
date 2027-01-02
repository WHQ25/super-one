import { useId } from 'react'
import { useTranslation } from 'react-i18next'
import { Lock } from 'lucide-react'
import type { MeshRoles } from '@superone/shared/mesh/devices-view'
import { Checkbox } from '@superone/ui/components/ui/checkbox'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@superone/ui/components/ui/tooltip'
import { cn } from '@superone/ui/lib/utils'

export type MeshRole = keyof MeshRoles

export interface MeshRoleOption {
  role: MeshRole
  /** `undefined`: this device does not know it. */
  checked: boolean | undefined
  /** Why it cannot be changed here. */
  locked?: string
}

/**
 * What a device does in a personal mesh: a box for each role, side by side. The
 * last role it has cannot be taken away.
 */
export function MeshRoleOptions(props: {
  /** Heading above the boxes; without it the surrounding section names them. */
  label?: string
  options: MeshRoleOption[]
  /** The role the device has besides the ones offered here, when that is known. */
  hasOther?: boolean
  busy?: boolean
  onChange: (role: MeshRole, checked: boolean) => void
}) {
  const { t } = useTranslation()
  const held = props.options.filter((option) => option.checked === true).length + (props.hasOther ? 1 : 0)
  const boxes = (
    <TooltipProvider delayDuration={200}>
      <div
        role="group"
        aria-label={props.label ?? t('settings.remote.mesh.roles.title')}
        data-mesh-roles=""
        className={cn('grid gap-2', props.options.length > 1 && 'grid-cols-2')}
      >
        {props.options.map((option) => {
          const last = option.checked === true && held === 1
          return (
            <RoleBox
              key={option.role}
              option={option}
              disabled={props.busy || option.locked !== undefined || option.checked === undefined || last}
              hint={option.locked ?? (last ? t('settings.remote.mesh.roles.last') : undefined)}
              onChange={(checked) => props.onChange(option.role, checked)}
            />
          )
        })}
      </div>
    </TooltipProvider>
  )
  if (!props.label) return boxes
  return (
    <div className="space-y-1.5">
      <span className="text-xs font-medium text-foreground">{props.label}</span>
      {boxes}
    </div>
  )
}

/** A role that cannot be changed carries a lock; the reason is its tooltip. */
function RoleBox(props: { option: MeshRoleOption; disabled?: boolean; hint?: string; onChange: (checked: boolean) => void }) {
  const { t } = useTranslation()
  const id = useId()
  const { option, disabled, hint } = props
  // Without this a click, the natural thing to try on a locked box, would close the tooltip.
  const keepOpen = hint ? (event: { preventDefault: () => void }) => event.preventDefault() : undefined
  const box = (
    <label
      htmlFor={id}
      tabIndex={hint ? 0 : undefined}
      onPointerDown={keepOpen}
      onClick={keepOpen}
      className={cn(
        'flex min-w-0 items-start gap-2.5 rounded-lg border border-border/50 bg-muted/20 px-3 py-2.5 outline-none focus-visible:ring-2 focus-visible:ring-ring',
        disabled ? 'cursor-default' : 'cursor-pointer hover:bg-muted/40',
      )}
    >
      <Checkbox
        id={id}
        aria-describedby={`${id}-description`}
        checked={option.checked === true}
        disabled={disabled}
        onCheckedChange={(checked) => props.onChange(checked === true)}
      />
      <span className="min-w-0 flex-1">
        <span className="flex items-center justify-between gap-2 text-xs font-medium text-foreground">
          {t(`settings.remote.mesh.roles.${option.role}`)}
          {hint && <Lock className="size-3 shrink-0 text-muted-foreground/70" aria-hidden />}
        </span>
        <span id={`${id}-description`} className="block break-words text-[11px] text-muted-foreground">
          {t(`settings.remote.mesh.roles.${option.role}Description`)}
        </span>
      </span>
    </label>
  )
  if (!hint) return box
  return (
    <Tooltip>
      <TooltipTrigger asChild>{box}</TooltipTrigger>
      <TooltipContent onPointerDownOutside={keepOpen}>{hint}</TooltipContent>
    </Tooltip>
  )
}

import type { ReactNode } from 'react'
import { Puzzle } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { modCommandRowInstance, type ModChild } from '@superone/shared/mod-ui'
import { MOD_PALETTE_STYLE } from './cells'
import { countEngineRefs, treePlainText } from './ModTree'
import { ModSite, useModSite } from './react'
import { isDrawableModTree } from './validate'

const NO_PROPS: Record<string, unknown> = {}

function isPainted(node: ModChild): boolean {
  if (typeof node === 'string' || node.type === 'engine') return false
  const props = 'props' in node ? (node.props as Record<string, unknown> | undefined) : undefined
  if (props && (props.backgroundColor !== undefined || props.inverse === true)) return true
  return 'children' in node && !!node.children?.some(isPainted)
}

/**
 * Whether a slash command's row shows the command's name after a plugin's
 * label (CLI rule): unless the label spells the name, a leading slash aside,
 * with no background or inverse. A label holding the engine's own node already
 * holds the name.
 */
export function commandRowShowsName(tree: ModChild, name: string): boolean {
  if (countEngineRefs(tree) > 0) return false
  return treePlainText(tree, () => '').replace(/^\//, '') !== name || isPainted(tree)
}

/**
 * One slash command's name in the menu, as a `CommandRow` hook labels it.
 * `children` is SuperOne's own drawing of the name; it stands until a plugin
 * answers, after the label when the label does not spell it, and wherever the
 * label holds the engine's node. A drawn row carries a mark naming its plugins.
 */
export function ModCommandRow({ name, children }: { name: string; children: ReactNode }) {
  const { t } = useTranslation()
  const instanceId = modCommandRowInstance(name)
  const snapshot = useModSite('CommandRow', instanceId, NO_PROPS)
  const result = snapshot.status === 'ready' ? snapshot.result : null
  if (!result || result.tree.type === 'engine' || !isDrawableModTree(result.tree)) return <>{children}</>
  const drawnBy = t('chat.mods.drawnBy', { plugins: result.drawnBy?.join(', ') ?? '' })
  return (
    <span className="flex min-w-0 items-center gap-1.5" data-mod-site="CommandRow" style={MOD_PALETTE_STYLE}>
      <span className="min-w-0 truncate whitespace-nowrap [&_div]:inline-flex">
        <ModSite component="CommandRow" instanceId={instanceId} props={NO_PROPS}>{() => children}</ModSite>
      </span>
      {commandRowShowsName(result.tree, name) ? <span className="shrink-0 text-muted-foreground">{children}</span> : null}
      <span title={drawnBy} aria-label={drawnBy} className="inline-flex shrink-0 text-muted-foreground">
        <Puzzle aria-hidden="true" className="size-3" />
      </span>
    </span>
  )
}

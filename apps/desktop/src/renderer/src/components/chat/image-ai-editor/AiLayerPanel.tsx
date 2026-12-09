import { useTranslation } from 'react-i18next'
import { Eye, EyeOff, SquareDashedMousePointer } from 'lucide-react'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { cn } from '@superone/ui/lib/utils'
import type { SvgLayer } from './svg-layers'

export interface AiLayerPanelProps {
  layers: SvgLayer[]
  hidden: ReadonlySet<number>
  onToggle: (index: number) => void
  /** Mark the layer's painted area as a target. */
  onMark: (layer: SvgLayer) => void
}

/** Layers of an SVG source, topmost first: hide them or turn one into a target. */
export function AiLayerPanel({ layers, hidden, onToggle, onMark }: AiLayerPanelProps) {
  const { t } = useTranslation()
  return (
    <div
      className="absolute right-3 top-16 z-20 flex max-h-[60%] w-56 flex-col rounded-xl border border-border/60 bg-background/95 p-1.5 shadow-lg backdrop-blur-md"
      onPointerDown={(event) => event.stopPropagation()}
      data-testid="ai-layer-panel"
    >
      <div className="px-1.5 pb-1 pt-0.5 text-xs font-medium text-muted-foreground">{t('chat.imageAiEditor.layers')}</div>
      <ul className="flex flex-col gap-0.5 overflow-y-auto">
        {[...layers].reverse().map((layer) => {
          const off = hidden.has(layer.index)
          return (
            <li key={layer.index} className="group flex items-center gap-1 rounded-md px-1 py-0.5 hover:bg-muted/60">
              <IconButton
                size="xs"
                variant="nested"
                tooltip={t(off ? 'chat.imageAiEditor.showLayer' : 'chat.imageAiEditor.hideLayer')}
                aria-label={t(off ? 'chat.imageAiEditor.showLayer' : 'chat.imageAiEditor.hideLayer')}
                aria-pressed={!off}
                onClick={() => onToggle(layer.index)}
                data-testid={`ai-layer-toggle-${layer.index}`}
              >
                {off ? <EyeOff /> : <Eye />}
              </IconButton>
              <span className={cn('min-w-0 flex-1 truncate text-xs', off && 'text-muted-foreground line-through')} title={layer.label}>{layer.label}</span>
              <IconButton
                size="xs"
                variant="nested"
                disabled={off}
                tooltip={t('chat.imageAiEditor.markLayer')}
                aria-label={t('chat.imageAiEditor.markLayer')}
                onClick={() => onMark(layer)}
                data-testid={`ai-layer-mark-${layer.index}`}
                className="opacity-0 focus-visible:opacity-100 group-hover:opacity-100"
              >
                <SquareDashedMousePointer />
              </IconButton>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

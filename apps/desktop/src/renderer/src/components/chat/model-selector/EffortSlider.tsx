import { Infinity as InfinityIcon } from 'lucide-react'
import { CODEX_ULTRA_COLORS, COMPOSER_MODE_SPARKLES } from '@superone/shared/composer-mode'
import { DropdownMenuItem } from '@superone/ui/components/ui/dropdown-menu'
import { cn } from '@superone/ui/lib/utils'

export interface SelectorEffortOption {
  value: string
  label: string
  description?: string
}

interface EffortSliderProps {
  effortOptions: SelectorEffortOption[]
  selectedEffort: string | null
  selectedEffortLabel?: string | null
  effortLabelClassName?: string
  onSelectEffort: (value: string) => void
  persistentEffort?: SelectorEffortOption
  codexUltraTrack?: boolean
  regularEffort?: SelectorEffortOption
  label?: string
}

const THUMB_PX = 28
const STOP_INSET_PX = THUMB_PX / 2
const PERSISTENT_FOCUS = 'ring-violet-400/75 [&:focus-visible:not(:hover)]:ring-2'
const SWITCH_MOTION = 'duration-300 ease-in-out motion-reduce:transition-none'
const TRACK_SPARKLES = COMPOSER_MODE_SPARKLES.filter((_, index) => index % 3 !== 2)

const ULTRA_TRACK_GRADIENT = `linear-gradient(90deg, ${[...CODEX_ULTRA_COLORS, CODEX_ULTRA_COLORS[0]!]
  .map((color) => `rgb(${color.join(' ')})`).join(', ')})`

function EffortTrackAnimation({ backgroundImage }: { backgroundImage?: string }) {
  return (
    <div className="effort-track-marquee pointer-events-none absolute inset-y-0 start-0 flex w-[200%] motion-reduce:hidden">
      {['first', 'second'].map((tile) => (
        <div className="effort-track-marquee__tile relative w-1/2 shrink-0" key={tile} style={{ backgroundImage }}>
          {TRACK_SPARKLES.map(({ size, period, delay }, index) => (
            <i
              key={index}
              className="composer-mode-border__sparkle"
              style={{
                left: `${(index + 0.5) * 100 / TRACK_SPARKLES.length}%`,
                top: `${22 + (index * 37) % 56}%`,
                width: size / 2,
                height: size / 2,
                animationDuration: `${period}s`,
                animationDelay: `${delay}s`,
              }}
            />
          ))}
        </div>
      ))}
    </div>
  )
}

export function EffortSlider({
  effortOptions,
  selectedEffort,
  selectedEffortLabel,
  effortLabelClassName,
  onSelectEffort,
  persistentEffort,
  codexUltraTrack,
  regularEffort,
  label = 'Effort',
}: EffortSliderProps) {
  const persistentSelected = Boolean(persistentEffort && selectedEffort === persistentEffort.value)
  const sliderEffort = persistentSelected ? regularEffort?.value : selectedEffort
  const selectedIndex = Math.max(0, effortOptions.findIndex((option) => option.value === sliderEffort))
  const selectedOption = persistentSelected ? persistentEffort : effortOptions[selectedIndex]
  const ultraSelected = codexUltraTrack && selectedOption?.value === 'ultra'
  const selectedLabel = selectedEffortLabel ?? selectedOption?.label ?? label
  const lastIndex = effortOptions.length - 1

  if (effortOptions.length === 0 && !persistentEffort) return null

  const stopAt = (index: number) =>
    lastIndex > 0 ? `calc(${index / lastIndex} * (100% - ${THUMB_PX}px) + ${STOP_INSET_PX}px)` : `${STOP_INSET_PX}px`
  const fillWidth = stopAt(selectedIndex)

  return (
    <div className="px-2 pb-2 pt-1.5">
      <div className="mb-2 space-y-1 text-xs">
        <div className="flex items-center justify-between">
          <span className="text-muted-foreground">{label}</span>
          <span className={cn('font-medium text-primary', effortLabelClassName, persistentSelected && 'codex-persistent-text')}>{selectedLabel}</span>
        </div>
        {selectedOption?.description && (
          <div className="leading-tight text-muted-foreground">{selectedOption.description}</div>
        )}
      </div>
      <div className={cn('relative flex items-center', persistentEffort ? 'h-7' : 'h-6', persistentSelected && regularEffort && 'group/persistent')}>
        <div className={cn(
          'relative flex h-6 min-w-0 flex-1 items-center transition-[margin]', SWITCH_MOTION,
          persistentEffort && (persistentSelected ? 'me-3.5' : 'me-9'),
        )}>
          {effortOptions.length > 0 && (
            <>
              <div aria-hidden className={cn('absolute inset-0 transition-opacity', SWITCH_MOTION, persistentSelected && 'opacity-0')}>
                <div className="absolute inset-0 overflow-hidden rounded-full bg-muted">
                  <div
                    className="absolute inset-y-0 start-0 overflow-hidden bg-primary"
                    style={{ width: fillWidth, backgroundImage: ultraSelected ? ULTRA_TRACK_GRADIENT : undefined }}
                  >
                    {ultraSelected && <EffortTrackAnimation backgroundImage={ULTRA_TRACK_GRADIENT} />}
                  </div>
                </div>
                {effortOptions.map((option, index) => (
                  <span
                    key={option.value}
                    className={cn(
                      'absolute top-1/2 size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full',
                      index < selectedIndex ? 'bg-primary-foreground/50' : 'bg-muted-foreground/40',
                    )}
                    style={{ insetInlineStart: stopAt(index) }}
                  />
                ))}
              </div>
              {lastIndex > 0 ? (
                <input
                  type="range"
                  min={0}
                  max={lastIndex}
                  step={1}
                  value={selectedIndex}
                  aria-label={label}
                  aria-valuetext={effortOptions[selectedIndex]?.label}
                  aria-hidden={persistentSelected || undefined}
                  disabled={persistentSelected}
                  className={cn(
                    "group/effort relative z-10 h-6 w-full cursor-pointer appearance-none bg-transparent [&::-moz-range-thumb]:size-7 [&::-moz-range-thumb]:appearance-none [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border [&::-moz-range-thumb]:border-black/10 [&::-moz-range-thumb]:bg-white [&::-moz-range-thumb]:shadow-md [&::-moz-range-thumb]:transition-[width,height] [&::-moz-range-track]:h-6 [&::-moz-range-track]:bg-transparent [&::-webkit-slider-runnable-track]:h-6 [&::-webkit-slider-runnable-track]:bg-transparent [&::-webkit-slider-thumb]:-mt-0.5 [&::-webkit-slider-thumb]:size-7 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border [&::-webkit-slider-thumb]:border-black/10 [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:shadow-md [&::-webkit-slider-thumb]:transition-[width,height,margin] hover:[&::-moz-range-thumb]:size-8 hover:[&::-webkit-slider-thumb]:-mt-1 hover:[&::-webkit-slider-thumb]:size-8",
                    'transition-opacity', SWITCH_MOTION, persistentSelected && 'pointer-events-none opacity-0',
                  )}
                  onChange={(event) => onSelectEffort(effortOptions[Number(event.currentTarget.value)]!.value)}
                />
              ) : (
                <span
                  aria-hidden
                  className={cn(
                    'pointer-events-none relative z-10 size-7 rounded-full border border-black/10 bg-white shadow-md transition-opacity',
                    SWITCH_MOTION, persistentSelected && 'opacity-0',
                  )}
                />
              )}
            </>
          )}
          {persistentEffort && (
            <div aria-hidden className={cn(
              'pointer-events-none absolute inset-0 overflow-hidden rounded-full bg-gradient-to-r from-violet-700 via-violet-600 to-fuchsia-700 transition-opacity',
              SWITCH_MOTION, !persistentSelected && 'opacity-0',
            )}>
              {persistentSelected && <EffortTrackAnimation />}
            </div>
          )}
          {persistentSelected && regularEffort && (
            <DropdownMenuItem
              aria-label={regularEffort.label}
              title={regularEffort.label}
              className={cn('absolute inset-0 z-10 cursor-pointer rounded-full p-0 focus:bg-transparent', PERSISTENT_FOCUS)}
              onSelect={(event) => {
                event.preventDefault()
                onSelectEffort(regularEffort.value)
              }}
            />
          )}
        </div>
        {persistentEffort && (
          <DropdownMenuItem
            role="menuitemcheckbox"
            aria-checked={persistentSelected}
            aria-label={persistentEffort.label}
            title={persistentEffort.label}
            disabled={persistentSelected && !regularEffort}
            className={cn(
              'absolute end-0 top-1/2 z-20 size-7 -translate-y-1/2 cursor-pointer justify-center rounded-full border border-black/10 bg-white p-0 shadow-md transition-[width,height,inset-inline-end] focus:bg-white motion-reduce:transition-none',
              (!persistentSelected || regularEffort) && 'hover:-end-0.5 hover:size-8',
              persistentSelected && regularEffort && 'group-hover/persistent:-end-0.5 group-hover/persistent:size-8',
              persistentSelected ? PERSISTENT_FOCUS : 'focus:ring-2 focus:ring-violet-400/75',
            )}
            onSelect={(event) => {
              event.preventDefault()
              const value = persistentSelected ? regularEffort?.value : persistentEffort.value
              if (value) onSelectEffort(value)
            }}
          >
            <InfinityIcon aria-hidden className={cn('size-4 transition-colors', SWITCH_MOTION, persistentSelected ? 'text-violet-800' : 'text-zinc-600')} />
          </DropdownMenuItem>
        )}
      </div>
    </div>
  )
}

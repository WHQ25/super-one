import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { BrowserUserAgentPreset } from '@superone/shared/agent-types'
import { Button } from '@superone/ui/components/ui/button'
import { Input } from '@superone/ui/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@superone/ui/components/ui/select'
import { cn } from '@superone/ui/lib/utils'
import { settingsSelectTriggerClassName } from '@/components/settings/select-trigger-class'

const INHERIT_VALUE = '__inherit__'
const PRESETS: BrowserUserAgentPreset[] = ['superone', 'chrome', 'safari', 'mobile', 'custom']

export function BrowserUserAgentControl({
  allowInherit = false,
  preset,
  customValue,
  disabled = false,
  triggerClassName,
  onPresetChange,
  onCustomSave,
}: {
  allowInherit?: boolean
  preset: BrowserUserAgentPreset | null | undefined
  customValue: string
  disabled?: boolean
  triggerClassName?: string
  onPresetChange: (preset: BrowserUserAgentPreset | null) => void | Promise<void>
  onCustomSave: (value: string) => void | Promise<void>
}) {
  const { t } = useTranslation()
  const [draft, setDraft] = useState(customValue)
  const [draftFor, setDraftFor] = useState(customValue)
  if (draftFor !== customValue) {
    setDraftFor(customValue)
    setDraft(customValue)
  }

  const selectValue = allowInherit && !preset ? INHERIT_VALUE : (preset ?? 'superone')
  const showCustomInput = selectValue === 'custom'
  const trimmedDraft = draft.trim()
  const dirty = trimmedDraft !== customValue.trim()

  return (
    <div className="flex flex-col gap-2">
      <Select
        value={selectValue}
        disabled={disabled}
        onValueChange={(value) => {
          if (value === INHERIT_VALUE) {
            void onPresetChange(null)
            return
          }
          void onPresetChange(value as BrowserUserAgentPreset)
        }}
      >
        <SelectTrigger className={cn(settingsSelectTriggerClassName, 'min-w-44 justify-between', triggerClassName)}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {allowInherit && (
            <SelectItem value={INHERIT_VALUE}>
              {t('settings.browser.userAgent.inheritGlobal', 'Use global setting')}
            </SelectItem>
          )}
          {PRESETS.map((item) => (
            <SelectItem key={item} value={item}>
              {t(`settings.browser.userAgent.presets.${item}`)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {showCustomInput && (
        <div className="flex items-center gap-2">
          <Input
            value={draft}
            disabled={disabled}
            placeholder={t('settings.browser.userAgent.customPlaceholder', 'Enter custom User-Agent string')}
            className="h-7 min-w-0 flex-1 font-mono text-xs"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && trimmedDraft && dirty && !disabled) {
                void onCustomSave(trimmedDraft)
              }
            }}
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 shrink-0"
            disabled={disabled || !trimmedDraft || !dirty}
            onClick={() => void onCustomSave(trimmedDraft)}
          >
            {t('settings.browser.userAgent.saveCustom', 'Apply')}
          </Button>
        </div>
      )}
    </div>
  )
}

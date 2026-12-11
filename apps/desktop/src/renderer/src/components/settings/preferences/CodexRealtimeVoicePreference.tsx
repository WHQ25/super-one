import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, LoaderCircle, Play, Square } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@superone/ui/components/ui/button'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import {
  Popover,
  PopoverContent,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from '@superone/ui/components/ui/popover'
import { cn } from '@superone/ui/lib/utils'
import type { CodexVoiceOption, CodexVoiceSettings } from '@superone/shared/agent-types'
import { SettingsRow } from '@/components/settings/SettingsSection'
import { settingsSelectTriggerClassName } from '@/components/settings/select-trigger-class'
import { useCodexVoicePreviews } from './useCodexVoicePreviews'

interface CodexRealtimeVoicePreferenceProps {
  projectPath: string | null
  /** The default Codex account; a change reloads its voice settings. */
  accountKey: string | null
  disabled?: boolean
}

const ACCENT_LABELS = {
  'American English': 'settings.preferences.realtimeVoice.groups.americanEnglish',
  'British English': 'settings.preferences.realtimeVoice.groups.britishEnglish',
  'Brazilian Portuguese': 'settings.preferences.realtimeVoice.groups.brazilianPortuguese',
  French: 'settings.preferences.realtimeVoice.groups.french',
  German: 'settings.preferences.realtimeVoice.groups.german',
  Hindi: 'settings.preferences.realtimeVoice.groups.hindi',
  Japanese: 'settings.preferences.realtimeVoice.groups.japanese',
  Korean: 'settings.preferences.realtimeVoice.groups.korean',
  'Mexican Spanish': 'settings.preferences.realtimeVoice.groups.mexicanSpanish',
} as const

/** Edits the ChatGPT account voice preference that Codex realtime sessions use. */
export function CodexRealtimeVoicePreference({
  projectPath,
  accountKey,
  disabled = false,
}: CodexRealtimeVoicePreferenceProps) {
  const { t, i18n } = useTranslation()
  const [open, setOpen] = useState(false)
  const [settings, setSettings] = useState<CodexVoiceSettings | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [retry, setRetry] = useState(0)
  const selectedVoiceButton = useRef<HTMLButtonElement>(null)
  const language = i18n.resolvedLanguage?.startsWith('zh') ? 'zh' : 'en'
  const context = `${language}\0${projectPath ?? ''}\0${accountKey ?? ''}`
  const selected = settings?.selected ?? ''
  const preview = useCodexVoicePreviews(`${context}\0${open}\0${disabled}\0${selected}`)
  const { stop: stopPreview } = preview

  // A new language, project or account closes the picker and reloads.
  const [loadFor, setLoadFor] = useState({ context, retry })
  if (loadFor.context !== context || loadFor.retry !== retry) {
    setLoadFor({ context, retry })
    setOpen(false)
    setSettings(null)
    setLoadError(false)
  }

  useEffect(() => {
    let mounted = true
    window.app.codexReadVoiceSettings(projectPath, language)
      .then((next) => { if (mounted) setSettings(next) })
      .catch(() => { if (mounted) setLoadError(true) })
    return () => { mounted = false }
  }, [projectPath, language, accountKey, retry])

  const voices = useMemo(() => settings?.voices ?? [], [settings])
  const grouped = voices.some((voice) => voice.accent)
  const groups = useMemo(() => {
    const result = new Map<string, CodexVoiceOption[]>()
    for (const voice of voices) {
      const accent = voice.accent ?? ''
      const entries = result.get(accent) ?? []
      entries.push(voice)
      result.set(accent, entries)
    }
    return [...result].sort(([a], [b]) => a === b ? 0 : a === '' ? 1 : b === '' ? -1 : a.localeCompare(b, 'en'))
  }, [voices])
  const selectedName = voices.find((voice) => voice.voice === selected)?.name ?? selected

  const selectVoice = useCallback(async (option: CodexVoiceOption) => {
    stopPreview()
    if (option.voice === selected) {
      setOpen(false)
      return
    }
    try {
      await window.app.codexWriteVoiceSettings(projectPath, option.voice)
      setSettings((current) => current && { ...current, selected: option.voice })
      setOpen(false)
      toast.success(t('settings.preferences.realtimeVoice.updated', { voice: option.name }))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
  }, [projectPath, selected, stopPreview, t])

  const loading = !settings && !loadError

  return (
    <SettingsRow
      label={t('settings.preferences.realtimeVoice.label')}
      description={t('settings.preferences.realtimeVoice.description')}
    >
      <div className="flex items-center gap-1">
        {loadError && (
          <Button size="sm" variant="ghost" onClick={() => setRetry((value) => value + 1)}>
            {t('settings.preferences.realtimeVoice.retry')}
          </Button>
        )}
        <Popover open={open && !!settings} onOpenChange={(nextOpen) => { if (!nextOpen) stopPreview(); setOpen(nextOpen) }}>
          <PopoverTrigger asChild>
            <button
              disabled={disabled || !settings}
              className={settingsSelectTriggerClassName}
            >
              <span className="max-w-[180px] truncate">
                {loadError
                  ? t('settings.preferences.realtimeVoice.loadFailed')
                  : loading
                    ? t('settings.preferences.realtimeVoice.loading')
                    : selectedName}
              </span>
              <ChevronDown className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform duration-200', open && 'rotate-180')} />
            </button>
          </PopoverTrigger>
          <PopoverContent
            align="end"
            side="bottom"
            className="w-72 p-2"
            onOpenAutoFocus={(event) => {
              if (!selectedVoiceButton.current) return
              event.preventDefault()
              selectedVoiceButton.current.focus({ preventScroll: true })
            }}
          >
            <PopoverHeader className="px-2 pb-2">
              <PopoverTitle>{t('settings.preferences.realtimeVoice.menuTitle')}</PopoverTitle>
            </PopoverHeader>
            <div className="flex max-h-72 flex-col gap-2 overflow-y-auto">
              {groups.map(([accent, options]) => {
                const key = Object.hasOwn(ACCENT_LABELS, accent) ? ACCENT_LABELS[accent as keyof typeof ACCENT_LABELS] : null
                const label = key ? t(key) : accent || t('settings.preferences.realtimeVoice.groups.other')
                return <section key={accent} role="group" aria-label={grouped ? label : undefined} className="space-y-1">
                  {grouped && <h3 className="px-2 pb-1 pt-2 text-xs font-medium text-muted-foreground">{label}</h3>}
                  {options.map((option) => {
                    const active = selected === option.voice
                    const playing = preview.playing === option.voice
                    const previewLabel = t(playing ? 'settings.preferences.realtimeVoice.stopPreview' : 'settings.preferences.realtimeVoice.preview', { voice: option.name })
                    return (
                      <div key={option.voice} className={cn('flex items-center gap-1 rounded-md pl-1 transition-colors', !disabled && 'hover:bg-accent hover:text-accent-foreground has-focus-visible:bg-accent has-focus-visible:text-accent-foreground', active && 'bg-secondary')}>
                        <IconButton
                          size="md"
                          variant="nested"
                          className="focus-visible:ring-0"
                          aria-label={previewLabel}
                          aria-pressed={playing}
                          tooltip={option.previewUrl ? previewLabel : t('settings.preferences.realtimeVoice.previewUnavailable')}
                          disabled={disabled || !option.previewUrl}
                          onClick={() => preview.toggle(option.voice, option.previewUrl)}
                        >
                          {playing && preview.buffering ? <LoaderCircle className="animate-spin" /> : playing ? <Square /> : <Play />}
                        </IconButton>
                        <Button
                          ref={active ? selectedVoiceButton : undefined}
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="min-w-0 flex-1 justify-start px-2.5 hover:bg-transparent dark:hover:bg-transparent focus-visible:ring-0"
                          disabled={disabled}
                          onClick={() => { void selectVoice(option) }}
                        >
                          <span className="truncate">{option.name}</span>
                          {active && <Check className="ml-auto text-primary" data-icon="inline-end" />}
                        </Button>
                      </div>
                    )
                  })}
                </section>
              })}
            </div>
            {!voices.some((voice) => voice.previewUrl) && <p className="px-2 pt-2 text-xs text-muted-foreground">{t('settings.preferences.realtimeVoice.previewUnavailable')}</p>}
            {preview.playError && <p role="alert" className="px-2 pt-2 text-xs text-destructive">{t('settings.preferences.realtimeVoice.previewFailed')}</p>}
          </PopoverContent>
        </Popover>
      </div>
    </SettingsRow>
  )
}

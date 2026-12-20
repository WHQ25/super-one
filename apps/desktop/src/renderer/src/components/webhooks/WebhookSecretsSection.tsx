import { useState } from 'react'
import { Check, Copy, Eye, EyeOff, KeyRound, Plus, RefreshCw, Trash2, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@superone/ui/components/ui/button'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { Popover, PopoverContent, PopoverTrigger } from '@superone/ui/components/ui/popover'

import { deleteWebhookSecretForConnection, setWebhookSecretForConnection } from '@/lib/webhook-client'

const SECRET_NAME_RE = /^[A-Z][A-Z0-9_]{0,63}$/

export function WebhookSecretsSection({
  connectionId = 'local',
  webhookId,
  secretNames,
  secrets,
  secretStatus,
  onChanged,
  onSecretNamesChange,
}: {
  connectionId?: string
  webhookId: string
  secretNames: string[]
  secrets: Record<string, string>
  secretStatus?: Record<string, 'configured' | 'missing'>
  onChanged?: () => void
  onSecretNamesChange?: (names: string[]) => Promise<void> | void
}) {
  const { t } = useTranslation()
  const [activeSecret, setActiveSecret] = useState<string | null>(null)
  const [revealed, setRevealed] = useState<Record<string, boolean>>({})
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [draftValue, setDraftValue] = useState('')
  const [ephemeralSecrets, setEphemeralSecrets] = useState<Record<string, string>>({})
  const [adding, setAdding] = useState(false)
  const [draftName, setDraftName] = useState('')
  const [error, setError] = useState<string | null>(null)

  const copyValue = (key: string, value: string) => {
    void navigator.clipboard.writeText(value).then(() => {
      setCopiedKey(key)
      setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev))
      }, 1500)
    })
  }

  const handleSaveSecret = async (name: string, value?: string, generate?: boolean) => {
    const cleanName = name.trim().toUpperCase()
    if (!SECRET_NAME_RE.test(cleanName)) {
      setError(t('resources.automation.webhookSecretInvalidName'))
      return
    }
    setError(null)
    setBusyKey(cleanName)
    try {
      const res = await setWebhookSecretForConnection(connectionId, webhookId, cleanName, value, generate)
      setDraftValue('')
      if (generate && res.value) {
        setEphemeralSecrets((prev) => ({ ...prev, [cleanName]: res.value! }))
      } else {
        setEphemeralSecrets((prev) => {
          if (!(cleanName in prev)) return prev
          const next = { ...prev }
          delete next[cleanName]
          return next
        })
      }
      setRevealed((prev) => ({ ...prev, [cleanName]: true }))
      onChanged?.()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('resources.automation.webhookSecretSaveFailed'))
    } finally {
      setBusyKey(null)
    }
  }

  const handleDeclare = async () => {
    if (!onSecretNamesChange) return
    const clean = draftName.trim().toUpperCase()
    if (!SECRET_NAME_RE.test(clean)) {
      setError(t('resources.automation.webhookSecretInvalidName'))
      return
    }
    if (secretNames.includes(clean)) {
      setDraftName('')
      setAdding(false)
      return
    }
    setError(null)
    setBusyKey(clean)
    try {
      await onSecretNamesChange([...secretNames, clean])
      setDraftName('')
      setAdding(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('resources.automation.webhookSecretSaveFailed'))
    } finally {
      setBusyKey(null)
    }
  }

  const handleRemoveName = async (name: string) => {
    if (!onSecretNamesChange) return
    setError(null)
    setBusyKey(name)
    try {
      await onSecretNamesChange(secretNames.filter((item) => item !== name))
      await deleteWebhookSecretForConnection(connectionId, webhookId, name).catch(() => false)
      setEphemeralSecrets((prev) => {
        if (!(name in prev)) return prev
        const next = { ...prev }
        delete next[name]
        return next
      })
      setActiveSecret((prev) => (prev === name ? null : prev))
      onChanged?.()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('resources.automation.webhookSecretSaveFailed'))
    } finally {
      setBusyKey(null)
    }
  }

  const handleDeleteSecret = async (name: string) => {
    setError(null)
    setBusyKey(name)
    try {
      await deleteWebhookSecretForConnection(connectionId, webhookId, name)
      setEphemeralSecrets((prev) => {
        if (!(name in prev)) return prev
        const next = { ...prev }
        delete next[name]
        return next
      })
      setActiveSecret((prev) => (prev === name ? null : prev))
      onChanged?.()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('resources.automation.webhookSecretSaveFailed'))
    } finally {
      setBusyKey(null)
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <div className="flex shrink-0 items-center gap-1.5 pr-1 text-xs font-medium text-muted-foreground">
        <KeyRound className="size-3.5 shrink-0" />
        <span>{t('resources.automation.webhookSecrets')}</span>
      </div>

      {secretNames.length === 0 ? (
        <span className="text-[11px] text-muted-foreground/70">
          {t('webhooks.noSecrets', { defaultValue: 'None' })}
        </span>
      ) : secretNames.map((name) => {
        const value = secrets[name] ?? ephemeralSecrets[name]
        const isConfigured = Boolean(value) || secretStatus?.[name] === 'configured'
        const isRevealed = Boolean(revealed[name])
        const isBusy = busyKey === name
        return (
          <Popover
            key={name}
            open={activeSecret === name}
            onOpenChange={(next) => {
              setActiveSecret(next ? name : null)
              setDraftValue('')
              if (next) {
                setError(null)
              } else {
                setEphemeralSecrets((prev) => {
                  if (!(name in prev)) return prev
                  const copy = { ...prev }
                  delete copy[name]
                  return copy
                })
              }
            }}
          >
            <div
              className="inline-flex max-w-full items-center gap-0.5 rounded-md border border-border/60 bg-background/60 transition-colors hover:border-ring/60 hover:bg-background"
            >
              <PopoverTrigger asChild>
                <button
                  type="button"
                  className="inline-flex cursor-pointer items-center gap-1 py-0.5 pl-2 pr-1.5 font-mono text-[11px] font-medium text-foreground"
                >
                  <span>{name}</span>
                  {!isConfigured ? (
                    <span className="size-1.5 rounded-full bg-amber-500" title={t('resources.automation.webhookSecretNotConfigured')} />
                  ) : null}
                </button>
              </PopoverTrigger>
              {onSecretNamesChange ? (
                <button
                  type="button"
                  disabled={isBusy}
                  aria-label={t('webhooks.removeSecretName', { defaultValue: 'Remove secret' })}
                  title={t('webhooks.removeSecretName', { defaultValue: 'Remove secret' })}
                  onClick={() => void handleRemoveName(name)}
                  className="mr-1 shrink-0 cursor-pointer rounded p-0.5 text-muted-foreground transition-colors hover:bg-muted hover:text-destructive disabled:opacity-50"
                >
                  <X className="size-3" />
                </button>
              ) : null}
            </div>
            <PopoverContent align="start" side="bottom" sideOffset={4} className="w-72 space-y-2 p-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate font-mono text-xs font-medium text-foreground">{name}</span>
                <div className="flex items-center gap-1">
                  {isConfigured ? (
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={isBusy}
                      onClick={() => void handleDeleteSecret(name)}
                    >
                      {t('webhooks.clearSecret', { defaultValue: 'Clear value' })}
                    </Button>
                  ) : null}
                  {onSecretNamesChange ? (
                    <IconButton
                      size="xs"
                      variant="nested"
                      disabled={isBusy}
                      aria-label={t('webhooks.removeSecretName', { defaultValue: 'Remove secret' })}
                      tooltip={t('webhooks.removeSecretName', { defaultValue: 'Remove secret' })}
                      onClick={() => void handleRemoveName(name)}
                    >
                      <Trash2 className="size-3" />
                    </IconButton>
                  ) : null}
                </div>
              </div>
              {value ? (
                <div className="flex items-center gap-1 rounded-md border border-border/60 bg-muted/20 px-2 py-1">
                  <code className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted-foreground">
                    {isRevealed ? value : '••••••••••••••••'}
                  </code>
                  <IconButton
                    size="xs"
                    variant="nested"
                    aria-label={isRevealed ? t('common.hide') : t('common.show')}
                    tooltip={isRevealed ? t('common.hide') : t('common.show')}
                    onClick={() => setRevealed((prev) => ({ ...prev, [name]: !prev[name] }))}
                  >
                    {isRevealed ? <EyeOff className="size-3" /> : <Eye className="size-3" />}
                  </IconButton>
                  <IconButton
                    size="xs"
                    variant="nested"
                    aria-label={t('common.copy')}
                    tooltip={copiedKey === name ? t('common.copied') : t('common.copy')}
                    onClick={() => copyValue(name, value)}
                  >
                    {copiedKey === name ? <Check className="size-3" /> : <Copy className="size-3" />}
                  </IconButton>
                </div>
              ) : (
                <div className="space-y-2">
                  <span className={isConfigured ? 'text-[11px] text-muted-foreground' : 'text-[11px] text-amber-600 dark:text-amber-400'}>
                    {isConfigured
                      ? t('webhooks.secretConfiguredRemote', { defaultValue: 'Configured on host' })
                      : t('resources.automation.webhookSecretNotConfigured')}
                  </span>
                  <input
                    type="password"
                    autoComplete="off"
                    value={draftValue}
                    onChange={(e) => setDraftValue(e.target.value)}
                    placeholder={t('resources.automation.webhookSecretValuePlaceholder')}
                    className="h-7 w-full rounded-md border border-border/60 bg-background/40 px-2 font-mono text-xs text-foreground placeholder:text-muted-foreground/60 focus:border-ring focus:outline-none"
                  />
                  <div className="flex items-center justify-end gap-1.5">
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={isBusy}
                      onClick={() => void handleSaveSecret(name, undefined, true)}
                    >
                      <RefreshCw className="size-3" />
                      {t('resources.automation.webhookGenerateSecret')}
                    </Button>
                    <Button
                      size="xs"
                      variant="default"
                      disabled={isBusy || !draftValue.trim()}
                      onClick={() => void handleSaveSecret(name, draftValue, false)}
                    >
                      {t('common.save')}
                    </Button>
                  </div>
                </div>
              )}
              {error ? <div className="text-[11px] text-destructive">{error}</div> : null}
            </PopoverContent>
          </Popover>
        )
      })}

      {onSecretNamesChange ? (
        <Popover
          open={adding}
          onOpenChange={(next) => {
            setAdding(next)
            if (next) {
              setDraftName('')
              setError(null)
            }
          }}
        >
          <PopoverTrigger asChild>
            <Button
              size="xs"
              variant="ghost"
              aria-label={t('webhooks.addSecret', { defaultValue: 'Add secret' })}
              className="ml-auto h-6 px-2 text-[11px]"
            >
              <Plus className="size-3" />
              {t('common.add')}
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" side="bottom" sideOffset={4} className="w-64 space-y-2 p-2.5">
            <input
              type="text"
              autoComplete="off"
              value={draftName}
              onChange={(event) => setDraftName(event.target.value.toUpperCase())}
              placeholder={t('resources.automation.webhookSecretNamePlaceholder')}
              className="h-7 w-full rounded-md border border-border/60 bg-background/40 px-2 font-mono text-xs text-foreground placeholder:text-muted-foreground/60 focus:border-ring focus:outline-none"
            />
            <div className="flex justify-end">
              <Button size="xs" disabled={busyKey !== null || !draftName.trim()} onClick={() => void handleDeclare()}>
                {t('common.add')}
              </Button>
            </div>
            {error ? <div className="text-[11px] text-destructive">{error}</div> : null}
          </PopoverContent>
        </Popover>
      ) : null}
      {error && activeSecret === null && !adding ? (
        <div role="alert" className="w-full text-[11px] text-destructive">
          {error}
        </div>
      ) : null}
    </div>
  )
}

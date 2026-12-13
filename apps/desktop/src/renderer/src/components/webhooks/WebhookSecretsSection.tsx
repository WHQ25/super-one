import { useState } from 'react'
import { Check, Copy, Eye, EyeOff, KeyRound, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@superone/ui/components/ui/button'
import { IconButton } from '@superone/ui/components/ui/icon-button'

const SECRET_NAME_RE = /^[A-Z][A-Z0-9_]{0,63}$/

export function WebhookSecretsSection({
  webhookId,
  secretNames,
  secrets,
  onChanged,
}: {
  webhookId: string
  secretNames: string[]
  secrets: Record<string, string>
  onChanged?: () => void
}) {
  const { t } = useTranslation()
  const [revealed, setRevealed] = useState<Record<string, boolean>>({})
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [newName, setNewName] = useState('')
  const [newValue, setNewValue] = useState('')
  const [busyKey, setBusyKey] = useState<string | null>(null)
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
    const setter = window.app?.setWebhookSecret
    if (!setter) return
    setError(null)
    setBusyKey(cleanName)
    try {
      await setter(webhookId, cleanName, value, generate)
      setRevealed((prev) => ({ ...prev, [cleanName]: true }))
      setNewName('')
      setNewValue('')
      onChanged?.()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('resources.automation.webhookSecretSaveFailed'))
    } finally {
      setBusyKey(null)
    }
  }

  const handleDeleteSecret = async (name: string) => {
    const deleter = window.app?.deleteWebhookSecret
    if (!deleter) return
    setError(null)
    setBusyKey(name)
    try {
      await deleter(webhookId, name)
      onChanged?.()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('resources.automation.webhookSecretSaveFailed'))
    } finally {
      setBusyKey(null)
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <KeyRound className="size-3.5 shrink-0" />
        <span>{t('resources.automation.webhookSecrets')}</span>
      </div>

      {secretNames.length === 0 ? (
        <div className="text-xs text-muted-foreground/70">
          {t('webhooks.noSecrets', { defaultValue: 'No secrets configured yet. Access configured secrets via ctx.secrets or ctx.crypto.' })}
        </div>
      ) : (
        <div className="space-y-1.5">
          {secretNames.map((name) => {
            const value = secrets[name]
            const isRevealed = Boolean(revealed[name])
            const isBusy = busyKey === name
            return (
              <div key={name} className="flex items-center gap-1.5 rounded-md border border-border/50 bg-muted/20 px-2 py-1">
                <span className="w-36 shrink-0 truncate font-mono text-[11px] font-medium text-foreground">{name}</span>
                {value ? (
                  <>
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
                  </>
                ) : (
                  <>
                    <span className="min-w-0 flex-1 text-[11px] text-amber-600 dark:text-amber-400">
                      {t('resources.automation.webhookSecretNotConfigured')}
                    </span>
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={isBusy}
                      onClick={() => void handleSaveSecret(name, undefined, true)}
                    >
                      <RefreshCw className="size-3" />
                      {t('resources.automation.webhookGenerateSecret')}
                    </Button>
                  </>
                )}
                <IconButton
                  size="xs"
                  variant="nested"
                  disabled={isBusy}
                  aria-label={t('common.delete')}
                  tooltip={t('common.delete')}
                  onClick={() => void handleDeleteSecret(name)}
                >
                  <Trash2 className="size-3" />
                </IconButton>
              </div>
            )
          })}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-1.5 pt-1">
        <input
          type="text"
          value={newName}
          onChange={(e) => setNewName(e.target.value.toUpperCase())}
          placeholder={t('resources.automation.webhookSecretNamePlaceholder')}
          className="h-7 w-36 rounded-md border border-border/60 bg-muted/20 px-2 font-mono text-xs text-foreground placeholder:text-muted-foreground/60 focus:border-ring focus:outline-none"
        />
        <input
          type="password"
          autoComplete="off"
          value={newValue}
          onChange={(e) => setNewValue(e.target.value)}
          placeholder={t('resources.automation.webhookSecretValuePlaceholder')}
          className="h-7 min-w-36 flex-1 rounded-md border border-border/60 bg-muted/20 px-2 font-mono text-xs text-foreground placeholder:text-muted-foreground/60 focus:border-ring focus:outline-none"
        />
        <Button
          size="xs"
          variant="outline"
          disabled={!newName.trim() || !newValue.trim() || busyKey !== null}
          onClick={() => void handleSaveSecret(newName, newValue, false)}
        >
          <Plus className="size-3" />
          {t('resources.automation.webhookAddSecret')}
        </Button>
        <Button
          size="xs"
          variant="ghost"
          disabled={!newName.trim() || busyKey !== null}
          onClick={() => void handleSaveSecret(newName, undefined, true)}
        >
          <RefreshCw className="size-3" />
          {t('resources.automation.webhookGenerateSecret')}
        </Button>
      </div>

      {error ? <div className="text-[11px] text-destructive">{error}</div> : null}
    </div>
  )
}

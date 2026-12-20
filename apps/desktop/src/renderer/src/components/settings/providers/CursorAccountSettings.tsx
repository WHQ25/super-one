import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Input } from '@superone/ui/components/ui/input'
import { Button } from '@superone/ui/components/ui/button'
import { cn } from '@superone/ui/lib/utils'
import { useActiveSession, useChatStore } from '@/stores/chat'
import { ProviderLabel } from '../../ProviderLabel'
import { SettingsCard, SettingsRow, settingsRowClassName } from '../SettingsSection'
import { ProviderAccountCard, ProviderAccountHeader } from './ProviderAccountHeader'
import { cursor } from '@/subscriptions/registry'

type UsageSnapshot = Awaited<ReturnType<typeof window.app.cursorGetUsage>>

export function CursorAccountSettings({ onAuthChanged }: { onAuthChanged?: () => void }) {
  const { t } = useTranslation()
  const [apiKey, setApiKey] = useState('')
  const [saving, setSaving] = useState(false)
  const { data, live, loading, error, refresh } = cursor.useAccounts()
  const authStatus = data ?? { configured: false, apiKeyName: null, userEmail: null }
  const revision = useRef(0)
  const [browserLoggingIn, setBrowserLoggingIn] = useState(false)
  const blocked = saving || browserLoggingIn || loading || !live
  const [usageAgentId, setUsageAgentId] = useState('')
  const [usage, setUsage] = useState<UsageSnapshot | null>(null)
  const [usageLoading, setUsageLoading] = useState(false)
  const initializeHarness = useChatStore((s) => s.initializeHarness)
  const providerSessionId = useActiveSession((s) => s._providerSessionId)

  async function refreshAuth() {
    revision.current++
    setUsage(null)
    setUsageAgentId('')
    setUsageLoading(false)
    try {
      await window.app.probeHarness?.('cursor')
    } catch {
      void 0
    }
    await initializeHarness('cursor', { force: true })
    await refresh()
    cursor.notify()
    onAuthChanged?.()
  }

  async function saveKey() {
    if (!apiKey.trim() || blocked) return
    setSaving(true)
    try {
      await cursor.actions.setKey(apiKey.trim())
      setApiKey('')
      toast.success(t('settings.harnesses.cursor.apiKeySaved'))
      await refreshAuth()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setSaving(false)
    }
  }

  async function browserLogin() {
    if (blocked) return
    setBrowserLoggingIn(true)
    try {
      const result = await cursor.actions.signIn()
      const email = result?.email ? ` (${result.email})` : ''
      toast.success(t('settings.harnesses.cursor.browserLoginDone', { email }))
      await refreshAuth()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setBrowserLoggingIn(false)
    }
  }

  async function browserLogout() {
    if (blocked) return
    setBrowserLoggingIn(true)
    try {
      await cursor.actions.signOut()
      toast.success(t('settings.harnesses.cursor.browserLogout'))
      await refreshAuth()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setBrowserLoggingIn(false)
    }
  }

  async function loadUsage() {
    const id = usageAgentId.trim() || providerSessionId || ''
    if (!id) {
      toast.error(t('settings.harnesses.cursor.usageEmpty'))
      return
    }
    const current = ++revision.current
    setUsageLoading(true)
    try {
      const result = await cursor.usage.read(id)
      if (revision.current !== current) return
      setUsage(result)
      setUsageAgentId(id)
    } catch (error) {
      if (revision.current !== current) return
      setUsage(null)
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      if (revision.current === current) setUsageLoading(false)
    }
  }

  const accountTitle = authStatus.userEmail
    || authStatus.apiKeyName
    || t('settings.harnesses.cursor.apiKeyConfiguredAnonymous')
  const accountDetail = authStatus.userEmail && authStatus.apiKeyName ? authStatus.apiKeyName : null

  return (
    <section className="flex w-full flex-col gap-3" aria-label={t('settings.harnesses.cursor.apiKeyTitle')}>
      <header className="flex items-start justify-between gap-3">
        <ProviderLabel brandKey="cursor" combine size={24} />
      </header>

      {error && <div role="alert" className="flex items-center gap-2 text-sm">
        <span>{error}</span>
        <Button size="sm" variant="ghost" onClick={() => void refresh()}>{t('common.retry')}</Button>
      </div>}

      {authStatus.configured && (
        <ul className="flex flex-col gap-2">
          <ProviderAccountCard>
            <ProviderAccountHeader email={accountTitle} detail={accountDetail} />
            <div className="flex flex-col gap-2">
              <p className="text-xs text-muted-foreground">{t('settings.harnesses.cursor.usageEmpty')}</p>
              <div className="flex flex-wrap gap-2">
                <Input
                  value={usageAgentId}
                  onChange={(e) => setUsageAgentId(e.target.value)}
                  placeholder={providerSessionId || 'agent-… / bc-…'}
                  className="h-7 min-w-0 flex-1 basis-40 bg-background font-mono text-xs"
                />
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7"
                  disabled={usageLoading || blocked}
                  onClick={() => void loadUsage()}
                >
                  {t('settings.harnesses.cursor.usageRefresh')}
                </Button>
              </div>
              {usage ? (
                <div className="flex flex-col gap-0.5 text-xs text-muted-foreground">
                  <p>
                    {t('settings.harnesses.cursor.usageTokens', {
                      input: usage.usage.inputTokens,
                      output: usage.usage.outputTokens,
                      total: usage.usage.totalTokens,
                    })}
                  </p>
                  {usage.cost ? (
                    <p>
                      {t('settings.harnesses.cursor.usageCost', {
                        charged: usage.cost.chargedCents.toFixed(2),
                        raw: usage.cost.rawCostCents.toFixed(2),
                      })}
                    </p>
                  ) : null}
                  <p className="font-mono text-[10px]">{usage.runs.length} run(s)</p>
                </div>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-7"
                disabled={blocked}
                onClick={() => void browserLogout()}
              >
                {t('settings.harnesses.cursor.browserLogout')}
              </Button>
            </div>
          </ProviderAccountCard>
        </ul>
      )}

      <SettingsCard>
        <SettingsRow
          label={t('settings.harnesses.cursor.apiKeyTitle')}
          description={<>
            {!authStatus.configured && (
              <span className="text-warning">{t('settings.harnesses.cursor.apiKeyMissing')}. </span>
            )}
            {t('settings.harnesses.cursor.apiKeyDescription')}{' '}
            <a
              className="underline underline-offset-2"
              href="https://cursor.com/dashboard/api"
              target="_blank"
              rel="noreferrer"
            >
              cursor.com/dashboard/api
            </a>
          </>}
          footer={(
            <div className="flex flex-wrap gap-2">
              <Input
                type="password"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder={authStatus.configured ? t('settings.harnesses.cursor.apiKeyReplacePlaceholder') : 'cursor_…'}
                className="h-7 min-w-0 flex-1 basis-40 bg-background font-mono text-xs"
                autoComplete="off"
              />
              <Button type="button" size="sm" className="h-7" disabled={!apiKey.trim() || blocked} onClick={() => void saveKey()}>
                {authStatus.configured
                  ? t('settings.harnesses.cursor.replaceKey')
                  : t('settings.harnesses.cursor.saveKey')}
              </Button>
            </div>
          )}
        />
        <div className={cn(settingsRowClassName, 'flex flex-wrap items-center justify-between gap-x-4 gap-y-2')}>
          <p className="min-w-0 flex-1 basis-56 text-xs text-muted-foreground">
            {t('settings.harnesses.cursor.browserLoginDescription')}
          </p>
          <div className="flex shrink-0 flex-wrap gap-2">
            {!authStatus.configured && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-7"
                disabled={blocked}
                onClick={() => void browserLogout()}
              >
                {t('settings.harnesses.cursor.browserLogout')}
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7"
              disabled={blocked}
              onClick={() => void browserLogin()}
            >
              {t('settings.harnesses.cursor.browserLogin')}
            </Button>
          </div>
        </div>
      </SettingsCard>
    </section>
  )
}

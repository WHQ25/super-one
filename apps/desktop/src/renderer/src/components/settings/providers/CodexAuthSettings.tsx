import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import type { CodexManagedLoginStart } from '@superone/shared/codex-accounts'
import { selectSettingsProjectPath, useAppStore } from '@/stores/app'
import { useSettingsStore } from '@/stores/settings'
import { codexProjectForScope } from '@/lib/provider-host'
import { codex, signedInCodex } from '@/subscriptions/registry'
import { CodexAccountsPanel } from './CodexAccountsPanel'
import { SettingsProjectSelector } from '../SettingsTargetMenu'
import { useProviderAccountMeters } from '../../usage/use-provider-account-meters'

export function CodexAuthSettings({ onAuthChanged }: { onAuthChanged?: () => void }) {
  const providerScope = useSettingsStore(s => s.providerScope)
  const projectPath = codexProjectForScope(useAppStore(selectSettingsProjectPath), providerScope)
  return <CodexAccountManager key={JSON.stringify([providerScope, projectPath])}
    providerScope={providerScope} projectPath={projectPath} onAuthChanged={onAuthChanged} />
}

function CodexAccountManager({ providerScope, projectPath, onAuthChanged }: {
  providerScope: string
  projectPath: string | null
  onAuthChanged?: () => void
}) {
  const { t } = useTranslation()
  const { data, loading, live, error: listError, refresh } = codex.useAccounts(providerScope, projectPath ?? '', !!projectPath)
  const ids = useMemo(() => live && projectPath ? (data ?? []).filter(signedInCodex).map(a => a.id) : [], [data, live, projectPath])
  const { meters, load: refreshUsage } = useProviderAccountMeters(codex.usage.limits, providerScope, projectPath ?? '', ids, { automatic: true, totals: codex.usage.totals })
  const [pending, setPending] = useState<CodexManagedLoginStart | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const generation = useRef(0)
  const onChanged = useRef(onAuthChanged)
  useLayoutEffect(() => {
    onChanged.current = onAuthChanged
  }, [onAuthChanged])
  const changed = useCallback(() => {
    codex.notify(providerScope)
    onChanged.current?.()
  }, [providerScope])

  useLayoutEffect(() => {
    const token = generation
    return () => { token.current++ }
  }, [projectPath, providerScope])

  useEffect(() => {
    if (!pending || !projectPath) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout>
    const deadline = Date.now() + 15 * 60_000
    const poll = async () => {
      try {
        const result = await refresh()
        if (cancelled) return
        if (!result) throw new Error(codex.current(providerScope).error ?? t('settings.harnesses.codexAccount.loginFailed'))
        const account = result.find((a) => a.id === pending.accountId)
        if (account?.signedIn && account.loginState !== 'pending') {
          setPending(null)
          changed()
          return
        }
        if (account?.loginState === 'failed' || Date.now() > deadline) {
          setPending(null)
          setError(t('settings.harnesses.codexAccount.loginFailed'))
          return
        }
      } catch (error) {
        if (cancelled) return
        if (Date.now() > deadline) { setPending(null); cancelled = true }
        setError(error instanceof Error ? error.message : String(error))
      }
      if (!cancelled) timer = setTimeout(poll, 1500)
    }
    timer = setTimeout(poll, 1500)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [pending, projectPath, providerScope, changed, refresh, t])

  const action = async (run: (path: string) => Promise<void>) => {
    if (!projectPath || busy) return
    const current = generation.current
    setBusy(true)
    setError(null)
    try { await run(projectPath) }
    catch (error) { if (current === generation.current) setError(error instanceof Error ? error.message : String(error)) }
    finally { if (current === generation.current) setBusy(false) }
  }

  const manage = (id: string, operation: (path: string, id: string) => Promise<unknown>) => {
    void action(async path => {
      await operation(path, id)
      await refresh()
      changed()
    })
  }
  const signIn = (id?: string) => {
    void action(async path => {
      const current = generation.current
      const result = await codex.actions.signIn(path, id)
      if (current !== generation.current) {
        await codex.actions.cancel(path, result.loginId)
        return
      }
      setPending(result)
      await refresh()
    })
  }
  const cancel = () => {
    void action(async path => {
      if (pending) await codex.actions.cancel(path, pending.loginId)
      setPending(null)
      await refresh()
    })
  }
  const loginUrl = pending?.authUrl ?? pending?.verificationUrl
  return <div className="flex flex-col gap-3">
    {!projectPath && <div className="flex justify-end"><SettingsProjectSelector /></div>}
    <CodexAccountsPanel
      accounts={data ?? []} meters={meters} loading={loading} busy={busy} pending={pending} verified={live && !loading}
      disabled={!projectPath} error={!projectPath ? t('settings.harnesses.codexAccount.noProject') : error ?? listError ?? null}
      onRefresh={() => { setError(null); void refresh() }}
      onRefreshUsage={(id) => { void refreshUsage(id, true) }}
      onSignIn={signIn} onCancel={cancel}
      onSignOut={id => manage(id, codex.actions.signOut)}
      onRemove={id => manage(id, codex.actions.remove)}
      onSetDefault={id => manage(id, codex.actions.setDefault)}
      onOpenLogin={() => { if (loginUrl) void window.app.openExternalLink(loginUrl) }}
      onCopyCode={() => {
        if (pending?.userCode) void navigator.clipboard.writeText(pending.userCode)
          .then(() => toast.success(t('settings.harnesses.codexAccount.codeCopied')))
          .catch(error => setError(String(error)))
      }}
    />
  </div>
}

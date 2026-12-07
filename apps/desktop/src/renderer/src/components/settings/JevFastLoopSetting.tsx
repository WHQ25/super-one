import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Switch } from '@superone/ui/components/ui/switch'
import { DefaultProviderRow } from './providers/DefaultProviderRow'
import { SettingsRow } from './SettingsSection'

/**
 * The fast inner loop toggle plus the provider whose decision model drives it,
 * rendered as rows of the General → Experimental card. The loop backs browser,
 * desktop and device runs alike, so it lives with the other app-wide
 * experiments rather than under Browser; each run tool checks its own runtime
 * prerequisites (CDP, computer use) when invoked.
 *
 * Keys and models live in Providers; this only picks among the keys that have
 * a decision model enabled. Unbound, the first such key is used, which is the
 * one the row shows.
 *
 * Self-contained like `SessionStorageSection`: reads its own setting, keeps
 * `AppSettingsPage` a layout file.
 */
export function JevFastLoopSetting() {
  const { t } = useTranslation()
  const [loading, setLoading] = useState(true)
  const [enabled, setEnabled] = useState(false)

  useEffect(() => {
    let mounted = true
    window.app.getAppSettings().then((settings) => {
      if (!mounted) return
      setEnabled(settings.jevFastLoopEnabled)
      setLoading(false)
    })
    return () => { mounted = false }
  }, [])

  async function handleToggle(next: boolean) {
    const result = await window.app.saveAppSettings({ jevFastLoopEnabled: next })
    setEnabled(result.jevFastLoopEnabled)
  }

  return (
    <>
      <SettingsRow
        label={t('settings.general.experimentalJev.label')}
        description={t('settings.general.experimentalJev.description')}
      >
        <Switch checked={enabled} onCheckedChange={(v) => void handleToggle(v)} disabled={loading} />
      </SettingsRow>
      {enabled && (
        <DefaultProviderRow
          consumer="decision"
          title={t('settings.general.experimentalJev.provider.label')}
          description={t('settings.general.experimentalJev.provider.description')}
          fallback={t('settings.general.experimentalJev.provider.auto')}
          allowClear={false}
        />
      )}
    </>
  )
}

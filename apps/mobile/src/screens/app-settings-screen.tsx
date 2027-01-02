import type { TransportLedger } from '@superone/relay-client'
import { NetworkLedgerPanel } from '../ui/network-ledger-panel'
import { networkLedger, networkMetricsEnabled } from '../network-ledger'
import { ScrollView } from 'react-native'
import type { Locale, ThemeMode } from '@superone/shared/agent-types'
import { Text } from '../ui/text'
import { Button } from '../ui/primitives'
import { SelectionField } from '../ui/selection-field'
import { SettingsRow, SettingsSection } from '../ui/settings-section'
import { useMobileTheme } from '../theme/context'
import { useMobileLocale } from '../i18n/context'
import { formatBuildLabel } from '../updates/update-format'
import { useCallback, useEffect, useState } from 'react'
import { useUpdateStatus } from '../updates/update-context'
import { EXPERIMENTAL_MESH_STORAGE_KEY, experimentalMeshFromStored, experimentalMeshStoredValue } from '../mesh-setting'

const THEME_MODES: readonly ThemeMode[] = ['system', 'light', 'dark']
const LOCALES: readonly Locale[] = ['en', 'zh']

export type AppSettingsUpdateProps = {
  version: string | null
  buildCode: number | null
  checking?: boolean
  onCheckForUpdates?: () => void
}

export function AppSettingsScreen({ update, ledger, meshEnabled = false, onMeshEnabledChange }: {
  update?: AppSettingsUpdateProps
  ledger?: TransportLedger
  meshEnabled?: boolean
  onMeshEnabledChange?: (enabled: boolean) => void
} = {}) {
  const { tokens: { spacing }, mode, setMode } = useMobileTheme()
  const { locale, setLocale, t } = useMobileLocale()
  return (
    <ScrollView contentContainerStyle={{ paddingHorizontal: spacing.md, paddingTop: spacing.lg, paddingBottom: spacing.xl, gap: 20 }}>
      <SettingsSection title={t('Appearance')}>
        <SettingsRow label={t('Theme')} description={t('Choose how SuperOne looks on this device.')}>
          <SelectionField
            label={t('Theme')}
            compact
            value={mode}
            options={THEME_MODES.map((value) => ({ value, label: t(value === 'system' ? 'System' : value === 'light' ? 'Light' : 'Dark') }))}
            onChange={(value) => setMode(value as ThemeMode)}
          />
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title={t('Language & Region')}>
        <SettingsRow label={t('Language')} description={t('Interface language for SuperOne. Takes effect immediately.')}>
          <SelectionField
            label={t('Language')}
            compact
            value={locale}
            options={LOCALES.map((value) => ({ value, label: t(value === 'en' ? 'English' : '中文') }))}
            onChange={(value) => setLocale(value as Locale)}
          />
        </SettingsRow>
      </SettingsSection>

      {onMeshEnabledChange ? (
        <SettingsSection title={t('Experimental')}>
          <SettingsRow label={t('Device Mesh')} description={t('Share sessions and tools across your devices.')}>
            <SelectionField
              label={t('Device Mesh')}
              compact
              value={meshEnabled ? 'on' : 'off'}
              options={[
                { value: 'off', label: t('Off') },
                { value: 'on', label: t('On') },
              ]}
              onChange={(value) => onMeshEnabledChange(value === 'on')}
            />
          </SettingsRow>
        </SettingsSection>
      ) : null}

      {update ? (
        <SettingsSection title={t('About')}>
          <SettingsRow label={t('Version')} description={
            <Text testID="settings-build">{formatBuildLabel(update.version, update.buildCode)}</Text>
          }>
            {update.onCheckForUpdates ? (
              <Button
                label={update.checking ? 'Checking…' : 'Check for updates'}
                variant="secondary"
                disabled={update.checking}
                onPress={update.onCheckForUpdates}
              />
            ) : null}
          </SettingsRow>
        </SettingsSection>
      ) : null}
      {ledger ? <NetworkLedgerPanel ledger={ledger} /> : null}
    </ScrollView>
  )
}

export function ConnectedAppSettingsScreen({
  meshEnabled: controlledMeshEnabled,
  onMeshEnabledChange,
}: {
  meshEnabled?: boolean
  onMeshEnabledChange?: (enabled: boolean) => void
} = {}) {
  const status = useUpdateStatus()
  const controlled = onMeshEnabledChange !== undefined
  const [storedMeshEnabled, setStoredMeshEnabled] = useState(false)
  useEffect(() => {
    if (controlled) return
    let live = true
    void import('../storage').then(async ({ mobileKv }) => {
      const value = await mobileKv.get(EXPERIMENTAL_MESH_STORAGE_KEY)
      if (live) setStoredMeshEnabled(experimentalMeshFromStored(value))
    }).catch(() => {})
    return () => { live = false }
  }, [controlled])
  const handleMeshChange = useCallback((next: boolean) => {
    if (onMeshEnabledChange) {
      onMeshEnabledChange(next)
      return
    }
    setStoredMeshEnabled(next)
    void import('../storage').then(async ({ mobileKv }) => {
      await mobileKv.set(EXPERIMENTAL_MESH_STORAGE_KEY, experimentalMeshStoredValue(next))
    }).catch(() => {})
  }, [onMeshEnabledChange])
  const meshEnabled = controlled ? Boolean(controlledMeshEnabled) : storedMeshEnabled
  if (!status) {
    return (
      <AppSettingsScreen
        meshEnabled={meshEnabled}
        onMeshEnabledChange={handleMeshChange}
        ledger={networkMetricsEnabled ? networkLedger : undefined}
      />
    )
  }
  return (
    <AppSettingsScreen
      meshEnabled={meshEnabled}
      onMeshEnabledChange={handleMeshChange}
      ledger={networkMetricsEnabled ? networkLedger : undefined}
      update={{
        version: status.state.currentVersion,
        buildCode: status.state.currentBuildCode,
        checking: status.state.checking,
        onCheckForUpdates: () => status.actions.check(true),
      }}
    />
  )
}

import { ShieldCheck } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import {
  WEBHOOK_VERIFIER_PRESETS,
  WEBHOOK_VERIFIER_PRESET_SECRET_DEFAULTS,
  getVerifierPresetScript,
  type WebhookSource,
  type WebhookVerifierConfig,
  type WebhookVerifierPreset,
} from '@superone/shared/agent-types'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@superone/ui/components/ui/select'
import { WebhookSecretsSection } from './WebhookSecretsSection'
import { WebhookSourceFileCard } from './WebhookSourceFileCard'

export function WebhookVerifierSection({
  connectionId = 'local',
  webhookId,
  verifier,
  verifierScript,
  deployedVerifierScript,
  dirty,
  source,
  secretNames,
  secrets,
  secretStatus,
  onPresetChange,
  onVerifierScriptChange,
  onSecretsChanged,
  onSecretNamesChange,
}: {
  connectionId?: string
  webhookId: string
  verifier: WebhookVerifierConfig
  verifierScript: string
  deployedVerifierScript?: string
  dirty?: boolean
  source?: WebhookSource
  secretNames: string[]
  secrets: Record<string, string>
  secretStatus?: Record<string, 'configured' | 'missing'>
  onPresetChange: (preset: WebhookVerifierPreset, nextSecretNames: string[], nextScript: string) => Promise<void> | void
  onVerifierScriptChange: (next: string) => void
  onSecretsChanged: () => void
  onSecretNamesChange: (names: string[]) => Promise<void> | void
}) {
  const { t } = useTranslation()

  const handlePresetChange = (nextPreset: WebhookVerifierPreset) => {
    if (nextPreset === 'none') {
      void onPresetChange('none', [], '')
      return
    }
    if (nextPreset === 'custom') {
      void onPresetChange('custom', secretNames, verifierScript || getVerifierPresetScript({ preset: 'custom' }))
      return
    }
    const defaultSecret = WEBHOOK_VERIFIER_PRESET_SECRET_DEFAULTS[nextPreset]
    const nextSecretNames = defaultSecret ? [defaultSecret] : []
    const nextScript = getVerifierPresetScript({ preset: nextPreset })
    void onPresetChange(nextPreset, nextSecretNames, nextScript)
  }

  return (
    <div className="space-y-3 rounded-lg border border-border/60 bg-muted/20 p-3" data-testid="webhook-verifier-section">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
          <ShieldCheck className="size-3.5 shrink-0" />
          <span>{t('webhooks.verificationTitle', { defaultValue: 'Request Verification' })}</span>
        </div>
        <Select value={verifier.preset} onValueChange={(value) => handlePresetChange(value as WebhookVerifierPreset)}>
          <SelectTrigger
            size="sm"
            aria-label={t('webhooks.verifierPresetLabel', { defaultValue: 'Verification preset' })}
            className="h-7 min-w-44 text-xs"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="end">
            {WEBHOOK_VERIFIER_PRESETS.map((preset) => (
              <SelectItem key={preset} value={preset} className="text-xs">
                {t(`webhooks.verifierPreset.${preset}`, { defaultValue: preset })}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {verifier.preset !== 'none' ? (
        <>
          <div className="border-t border-border/50 pt-3">
            <WebhookSecretsSection
              connectionId={connectionId}
              webhookId={webhookId}
              secretNames={secretNames}
              secrets={secrets}
              secretStatus={secretStatus}
              onChanged={onSecretsChanged}
              onSecretNamesChange={onSecretNamesChange}
            />
          </div>

          <div className="space-y-1.5">
            <WebhookSourceFileCard
              testId="webhook-verifier-row"
              filePath={source?.verifierFile}
              isLocal={connectionId === 'local'}
              fallbackName="verifier.mjs"
              script={verifierScript}
              deployedScript={deployedVerifierScript}
              dirty={dirty}
              onChange={onVerifierScriptChange}
              defaultOpen={false}
              secretNames={secretNames}
              emptyText={t('webhooks.verifierEmpty', { defaultValue: 'Save to generate verifier.mjs.' })}
            />
            <p className="text-[11px] text-muted-foreground">
              {t('webhooks.verifierFileHint', {
                defaultValue: 'Verifier runs before the handler with access to ctx.secrets and ctx.crypto. Return { ok: true } to allow or { ok: false } to reject.',
              })}
            </p>
          </div>
        </>
      ) : null}
    </div>
  )
}

import { useRef, useState } from 'react'
import { Activity, AlertTriangle, ArrowLeft, Check, Code2, Copy, FolderOpen, RefreshCw, Save, Terminal, Trash2, Wifi, WifiOff, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { getVerifierPresetScript, type Automation, type UpdateWebhookRequest, type WebhookDetail, type WebhookMethod, type WebhookTarget, type WebhookUrlStatus, type WebhookVerifierConfig, type WebhookVerifierPreset } from '@superone/shared/agent-types'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { ScrollArea } from '@superone/ui/components/ui/scroll-area'
import { Switch } from '@superone/ui/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@superone/ui/components/ui/tabs'
import { cn } from '@superone/ui/lib/utils'
import { deleteWebhookForConnection, updateWebhookForConnection } from '@/lib/webhook-client'
import { WebhookConfirmDialog } from './WebhookConfirmDialog'
import { WebhookDeliveriesSection } from './WebhookDeliveriesSection'
import { WebhookHandlerSection } from './WebhookHandlerSection'
import { WebhookTestPanel } from './WebhookTestPanel'
import { WebhookVerifierSection } from './WebhookVerifierSection'
import { WEBHOOK_METHODS } from './webhook-templates'

export function WebhookDetailEditor({
  connectionId = 'local',
  detail,
  automations,
  onUpdated,
  onDeleted,
  onClose,
}: {
  connectionId?: string
  detail: WebhookDetail
  automations: Automation[]
  onUpdated: () => void
  onDeleted: () => void
  onClose: () => void
}) {
  const isLocal = connectionId === 'local'
  const { t } = useTranslation()
  const wh = detail.webhook
  const [seenWebhookId, setSeenWebhookId] = useState(wh.id)
  const [name, setName] = useState(wh.name)
  const [description, setDescription] = useState(wh.description ?? '')
  const [methods, setMethods] = useState<WebhookMethod[]>(wh.methods)
  const [verifier, setVerifier] = useState<WebhookVerifierConfig>(wh.verifier ?? { preset: 'none' })
  const [draftSecretNames, setDraftSecretNames] = useState<string[]>(detail.secretNames)
  const defaultVerifierScript = (wh.verifier?.preset && wh.verifier.preset !== 'none')
    ? getVerifierPresetScript(wh.verifier)
    : ''
  const [draftScript, setDraftScript] = useState(wh.draftScript ?? wh.script)
  const [draftVerifierScript, setDraftVerifierScript] = useState(wh.draftVerifierScript ?? wh.verifierScript ?? defaultVerifierScript)
  const [targets, setTargets] = useState<WebhookTarget[]>(wh.targets)
  const [timeoutMs, setTimeoutMs] = useState(wh.timeoutMs)
  const [cooldownSeconds, setCooldownSeconds] = useState(wh.cooldownSeconds)
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false)
  const [confirmRotateOpen, setConfirmRotateOpen] = useState(false)
  const [rotating, setRotating] = useState(false)
  const [copiedUrl, setCopiedUrl] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [section, setSection] = useState('scripts')
  const scrollRef = useRef<HTMLDivElement>(null)

  if (seenWebhookId !== wh.id) {
    setSeenWebhookId(wh.id)
    setName(wh.name)
    setDescription(wh.description ?? '')
    setMethods(wh.methods)
    setVerifier(wh.verifier ?? { preset: 'none' })
    setDraftSecretNames(detail.secretNames)
    setDraftScript(wh.draftScript ?? wh.script)
    setDraftVerifierScript(wh.draftVerifierScript ?? wh.verifierScript ?? defaultVerifierScript)
    setTargets(wh.targets)
    setTimeoutMs(wh.timeoutMs)
    setCooldownSeconds(wh.cooldownSeconds)
    setSaveError(null)
  }

  const scriptDirty = draftScript !== wh.script
  const verifierScriptDirty = verifier.preset !== 'none' && draftVerifierScript !== (wh.verifierScript ?? defaultVerifierScript)

  const dirty =
    name.trim() !== wh.name
    || description.trim() !== (wh.description ?? '')
    || timeoutMs !== wh.timeoutMs
    || cooldownSeconds !== wh.cooldownSeconds
    || scriptDirty
    || verifierScriptDirty
    || JSON.stringify(methods) !== JSON.stringify(wh.methods)
    || JSON.stringify(verifier) !== JSON.stringify(wh.verifier ?? { preset: 'none' })
    || JSON.stringify(draftSecretNames) !== JSON.stringify(detail.secretNames)
    || JSON.stringify(targets) !== JSON.stringify(wh.targets)

  const persist = async (partial: UpdateWebhookRequest) => {
    setSaveError(null)
    try {
      await updateWebhookForConnection(connectionId, wh.id, partial)
      onUpdated()
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      setSaveError(message)
      throw err
    }
  }

  const handleSave = async () => {
    if (!name.trim()) return
    setSaving(true)
    setSaveError(null)
    try {
      await updateWebhookForConnection(connectionId, wh.id, {
        name: name.trim(),
        description: description.trim(),
        methods: methods.length > 0 ? methods : ['POST'],
        verifier,
        secretNames: draftSecretNames,
        script: draftScript,
        ...(verifier.preset !== 'none' ? { verifierScript: draftVerifierScript } : {}),
        targets,
        timeoutMs,
        cooldownSeconds,
      })
      onUpdated()
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  const handleToggleEnabled = async (next: boolean) => {
    try {
      await persist({ enabled: next })
    } catch {
      // persist already displays the error in the editor.
    }
  }

  const handlePresetChange = (
    nextPreset: WebhookVerifierPreset,
    nextSecretNames: string[],
    nextScript: string,
  ) => {
    setVerifier({ preset: nextPreset })
    setDraftSecretNames(nextSecretNames)
    setDraftVerifierScript(nextScript)
  }

  const handleRotateUrl = async () => {
    setRotating(true)
    try {
      await persist({ rotateHookId: true })
    } catch {
      // persist already displays the error in the editor.
    } finally {
      setRotating(false)
      setConfirmRotateOpen(false)
    }
  }

  const handleDelete = async () => {
    setDeleting(true)
    setSaveError(null)
    try {
      await deleteWebhookForConnection(connectionId, wh.id)
      setConfirmDeleteOpen(false)
      onDeleted()
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err))
    } finally {
      setDeleting(false)
    }
  }

  const toggleMethod = (method: WebhookMethod) => {
    setMethods((prev) => {
      if (prev.includes(method)) {
        return prev.length > 1 ? prev.filter((item) => item !== method) : prev
      }
      return [...prev, method]
    })
  }

  const copyUrl = () => {
    if (!detail.webhookUrl) return
    void navigator.clipboard.writeText(detail.webhookUrl).then(() => {
      setCopiedUrl(true)
      setTimeout(() => setCopiedUrl(false), 1500)
    })
  }

  const sourceMissing = wh.source?.status === 'missing'
  const url = detail.webhookUrl ?? wh.hookId
  const urlStatus: WebhookUrlStatus = detail.webhookUrl
    ? (detail.relayConnected ? 'ready' : 'relay_offline')
    : (detail.webhookUrlStatus && detail.webhookUrlStatus !== 'ready'
        ? detail.webhookUrlStatus
        : (detail.relayConnected ? 'mint_failed' : 'relay_offline'))
  const statusLabels: Record<WebhookUrlStatus, string> = {
    ready: t('resources.automation.relayConnected'),
    relay_offline: t('resources.automation.relayOffline'),
    remote_unconfigured: t('resources.automation.webhookRemoteUnconfigured'),
    relay_unconfigured: t('resources.automation.webhookRelayUnconfigured'),
    relay_unsupported: t('resources.automation.webhookRelayUnsupported'),
    mint_failed: t('resources.automation.webhookMintFailed'),
  }
  const isUrlReady = urlStatus === 'ready'
  const StatusIcon = isUrlReady ? Wifi : (urlStatus === 'relay_offline' ? WifiOff : AlertTriangle)

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden" data-testid="webhooks-detail-pane">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 px-4 py-2.5">
        <IconButton
          size="xs"
          variant="ghost"
          className="@3xl:hidden"
          aria-label={t('common.back', { defaultValue: 'Back' })}
          disabled={deleting}
          onClick={onClose}
        >
          <ArrowLeft className="size-3.5" />
        </IconButton>
        <input
          type="text"
          value={name}
          aria-label={t('webhooks.nameLabel', { defaultValue: 'Name' })}
          onChange={(event) => setName(event.target.value)}
          placeholder={t('webhooks.namePlaceholder', { defaultValue: 'Webhook name' })}
          className="min-w-0 flex-1 bg-transparent text-sm font-semibold text-foreground focus:outline-none"
        />
        <div className="flex shrink-0 items-center gap-2">
          {isLocal && wh.source?.directory ? (
            <IconButton
              size="xs"
              variant="ghost"
              aria-label={t('webhooks.openFolder', { defaultValue: 'Open folder' })}
              tooltip={t('webhooks.openFolder', { defaultValue: 'Open folder' })}
              onClick={() => void window.app?.showInFolder(wh.source!.directory, '')}
            >
              <FolderOpen className="size-3.5" />
            </IconButton>
          ) : null}
          <IconButton
            size="xs"
            variant="ghost"
            aria-label={t('common.save')}
            tooltip={t('common.save')}
            disabled={!dirty || saving || !name.trim()}
            onClick={() => void handleSave()}
          >
            <Save className="size-3.5" />
          </IconButton>
          <IconButton
            size="xs"
            variant="nested"
            aria-label={t('common.delete')}
            tooltip={t('common.delete')}
            disabled={deleting}
            onClick={() => setConfirmDeleteOpen(true)}
          >
            <Trash2 className="size-3.5 text-muted-foreground hover:text-destructive" />
          </IconButton>
          <IconButton
            size="xs"
            variant="ghost"
            className="hidden @3xl:inline-flex"
            aria-label={t('common.close')}
            disabled={deleting}
            onClick={onClose}
          >
            <X className="size-3.5" />
          </IconButton>
          <Switch
            checked={wh.enabled}
            onCheckedChange={(checked) => void handleToggleEnabled(checked)}
            aria-label={t('webhooks.toggleEnabled', { defaultValue: 'Enable webhook' })}
          />
        </div>
      </div>

      <WebhookConfirmDialog
        open={confirmDeleteOpen}
        title={t('webhooks.deleteConfirmTitle', {
          name: wh.name || t('webhooks.defaultName', { defaultValue: 'Webhook' }),
          defaultValue: `Unlink "${wh.name || 'Webhook'}"?`,
        })}
        description={t('webhooks.deleteConfirmDescription', {
          defaultValue: 'This revokes the endpoint URL and deletes its secrets. Project files stay where they are.',
        })}
        cancelLabel={t('common.cancel')}
        confirmLabel={t('common.delete')}
        confirming={deleting}
        onCancel={() => setConfirmDeleteOpen(false)}
        onConfirm={() => void handleDelete()}
      />

      <WebhookConfirmDialog
        open={confirmRotateOpen}
        title={t('webhooks.rotateUrlConfirmTitle', {
          name: wh.name || t('webhooks.defaultName', { defaultValue: 'Webhook' }),
          defaultValue: `Rotate URL for "${wh.name || 'Webhook'}"?`,
        })}
        description={t('webhooks.rotateUrlConfirmDescription', {
          defaultValue: 'This immediately revokes the current URL and generates a new one. Any external service calling this webhook must be reconfigured to use the new URL.',
        })}
        cancelLabel={t('common.cancel')}
        confirmLabel={t('webhooks.rotateUrl', { defaultValue: 'Rotate URL' })}
        confirming={rotating}
        onCancel={() => setConfirmRotateOpen(false)}
        onConfirm={() => void handleRotateUrl()}
      />

      <ScrollArea
        type="scroll"
        viewportRef={scrollRef}
        className="min-h-0 min-w-0 flex-1 [&_[data-slot=scroll-area-viewport]]:overscroll-contain [&_[data-slot=scroll-area-viewport]>div]:block!"
      >
        <div className="min-w-0 space-y-4 px-4 py-3">
        {saveError ? (
          <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {saveError}
          </div>
        ) : null}
        {sourceMissing ? (
          <div role="alert" className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
            {wh.source?.reason || t('webhooks.sourceMissing', { defaultValue: 'Source missing' })}
          </div>
        ) : null}

        <div className="space-y-3 rounded-lg border border-border/60 bg-muted/20 p-3">
          <input
            type="text"
            value={description}
            aria-label={t('webhooks.descriptionLabel', { defaultValue: 'Description' })}
            onChange={(event) => setDescription(event.target.value)}
            placeholder={t('webhooks.descriptionPlaceholder', { defaultValue: 'Optional description…' })}
            className="w-full bg-transparent text-xs text-foreground placeholder:text-muted-foreground/50 focus:outline-none"
          />
          <div className="space-y-2 border-t border-border/50 pt-3">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-medium text-muted-foreground">
              {t('resources.automation.webhookUrl')}
            </span>
            <span
              title={detail.webhookUrlError}
              className={cn(
                'inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px]',
                isUrlReady
                  ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                  : 'bg-amber-500/10 text-amber-600 dark:text-amber-400',
              )}
            >
              <StatusIcon className="size-3" />
              {statusLabels[urlStatus]}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <code className={cn(
              'min-w-0 flex-1 truncate rounded bg-muted/30 px-2 py-1 font-mono text-[11px]',
              detail.webhookUrl ? 'text-foreground' : 'text-muted-foreground',
            )}>
              {url ?? t('resources.automation.webhookUrlHint')}
            </code>
            <IconButton
              size="xs"
              variant="nested"
              disabled={!detail.webhookUrl}
              aria-label={t('resources.automation.copyWebhookUrl')}
              tooltip={copiedUrl ? t('chat.linkSafety.copied') : t('resources.automation.copyWebhookUrl')}
              onClick={copyUrl}
            >
              {copiedUrl ? <Check className="size-3" /> : <Copy className="size-3" />}
            </IconButton>
            <IconButton
              size="xs"
              variant="nested"
              disabled={rotating}
              aria-label={t('webhooks.rotateUrl', { defaultValue: 'Rotate URL' })}
              tooltip={t('webhooks.rotateUrlTooltip', { defaultValue: 'Rotate URL (revokes previous URL)' })}
              onClick={() => setConfirmRotateOpen(true)}
            >
              <RefreshCw className={cn('size-3', rotating && 'animate-spin')} />
            </IconButton>
          </div>
          {!detail.webhookUrl && (
            <p className="text-[11px] text-amber-600 dark:text-amber-400" data-testid="webhook-url-warning">
              {t('resources.automation.webhookLocalIdHint')}
              {detail.webhookUrlError ? ` (${detail.webhookUrlError})` : ''}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-3 pt-1 text-xs">
            <div className="flex items-center gap-1">
              <span className="text-[11px] text-muted-foreground">{t('resources.automation.webhookMethods')}:</span>
              {WEBHOOK_METHODS.map((method) => (
                <button
                  key={method}
                  type="button"
                  aria-pressed={methods.includes(method)}
                  onClick={() => toggleMethod(method)}
                  className={cn(
                    'cursor-pointer rounded px-1.5 py-0.5 font-mono text-[10px] transition-colors',
                    methods.includes(method)
                      ? 'bg-primary text-primary-foreground'
                      : 'bg-muted/30 text-muted-foreground hover:text-foreground',
                  )}
                >
                  {method}
                </button>
              ))}
            </div>
            <label className="flex items-center gap-1 text-[11px] text-muted-foreground">
              <span>{t('webhooks.timeoutMs', { defaultValue: 'Timeout (ms)' })}:</span>
              <input
                type="number"
                min={100}
                max={30000}
                step={500}
                value={timeoutMs}
                onChange={(event) => setTimeoutMs(Math.max(100, Math.min(30000, Number(event.target.value) || 10000)))}
                className="h-6 w-20 rounded border border-border/60 bg-muted/20 px-1.5 font-mono text-[11px] text-foreground focus:border-ring focus:outline-none"
              />
            </label>
            <label className="flex items-center gap-1 text-[11px] text-muted-foreground">
              <span>{t('resources.automation.webhookCooldownSeconds')}:</span>
              <input
                type="number"
                min={0}
                max={86400}
                value={cooldownSeconds}
                onChange={(event) => setCooldownSeconds(Math.max(0, Math.min(86400, Number(event.target.value) || 0)))}
                className="h-6 w-16 rounded border border-border/60 bg-muted/20 px-1.5 font-mono text-[11px] text-foreground focus:border-ring focus:outline-none"
              />
              <span>s</span>
            </label>
          </div>
          </div>
        </div>

        <Tabs value={section} onValueChange={setSection} className="w-full min-w-0 space-y-3">
          <TabsList className="h-9 w-full">
            <TabsTrigger value="scripts" className="gap-1.5 py-1.5">
              <Code2 className="size-3.5 shrink-0" />
              {t('webhooks.tabScripts', { defaultValue: 'Scripts' })}
            </TabsTrigger>
            <TabsTrigger value="tests" className="gap-1.5 py-1.5">
              <Terminal className="size-3.5 shrink-0" />
              {t('webhooks.tabTests', { defaultValue: 'Tests' })}
            </TabsTrigger>
            <TabsTrigger value="logs" className="gap-1.5 py-1.5">
              <Activity className="size-3.5 shrink-0" />
              {t('webhooks.tabLogs', { defaultValue: 'Logs' })}
            </TabsTrigger>
          </TabsList>

          <TabsContent value="scripts" className="w-full min-w-0 space-y-3">
            <WebhookVerifierSection
              connectionId={connectionId}
              webhookId={wh.id}
              verifier={verifier}
              verifierScript={draftVerifierScript}
              deployedVerifierScript={wh.verifierScript ?? defaultVerifierScript}
              dirty={verifierScriptDirty}
              source={wh.source}
              secretNames={draftSecretNames}
              secrets={detail.secrets ?? {}}
              secretStatus={detail.secretStatus}
              onPresetChange={handlePresetChange}
              onVerifierScriptChange={setDraftVerifierScript}
              onSecretsChanged={onUpdated}
              onSecretNamesChange={async (names) => {
                const prev = draftSecretNames
                setDraftSecretNames(names)
                try {
                  await persist({ secretNames: names })
                } catch (err) {
                  setDraftSecretNames(prev)
                  throw err
                }
              }}
            />
            <WebhookHandlerSection
              hostConnectionId={connectionId}
              script={draftScript}
              deployedScript={wh.script}
              dirty={scriptDirty}
              source={wh.source}
              targets={targets}
              automations={automations}
              onScriptChange={setDraftScript}
              onTargetsChange={setTargets}
            />
          </TabsContent>

          <TabsContent value="tests" className="w-full min-w-0">
            <WebhookTestPanel
              connectionId={connectionId}
              webhookId={wh.id}
              script={draftScript}
              verifier={verifier}
              verifierScript={draftVerifierScript}
              targets={targets}
              timeoutMs={timeoutMs}
            />
          </TabsContent>

          <TabsContent value="logs" className="w-full min-w-0">
            <WebhookDeliveriesSection
              connectionId={connectionId}
              webhookId={wh.id}
              deliveries={detail.recentDeliveries}
              scrollContainerRef={scrollRef}
            />
          </TabsContent>
        </Tabs>
        </div>
      </ScrollArea>
    </div>
  )
}

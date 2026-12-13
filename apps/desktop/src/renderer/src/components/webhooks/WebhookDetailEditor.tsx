import { useEffect, useState } from 'react'
import { Check, Copy, RefreshCw, Save, Trash2, Wifi, WifiOff } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type {
  Automation,
  WebhookDetail,
  WebhookMethod,
  WebhookTarget,
} from '@superone/shared/agent-types'
import { Button } from '@superone/ui/components/ui/button'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { Switch } from '@superone/ui/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@superone/ui/components/ui/tabs'
import { cn } from '@superone/ui/lib/utils'
import { WEBHOOK_METHODS, WEBHOOK_SCRIPT_TEMPLATES } from './webhook-templates'
import { WebhookDeliveriesSection } from './WebhookDeliveriesSection'
import { WebhookSecretsSection } from './WebhookSecretsSection'
import { WebhookTargetsSection } from './WebhookTargetsSection'
import { WebhookTestPanel } from './WebhookTestPanel'

export function WebhookDetailEditor({
  detail,
  automations,
  onUpdated,
  onDeleted,
  onOpenAutomation,
}: {
  detail: WebhookDetail
  automations: Automation[]
  onUpdated: () => void
  onDeleted: () => void
  onOpenAutomation: (automation: Automation) => void
}) {
  const { t } = useTranslation()
  const wh = detail.webhook

  const [name, setName] = useState(wh.name)
  const [description, setDescription] = useState(wh.description ?? '')
  const [methods, setMethods] = useState<WebhookMethod[]>(wh.methods)
  const [script, setScript] = useState(wh.script)
  const [targets, setTargets] = useState<WebhookTarget[]>(wh.targets)
  const [timeoutMs, setTimeoutMs] = useState(wh.timeoutMs)
  const [cooldownSeconds, setCooldownSeconds] = useState(wh.cooldownSeconds)
  const [saving, setSaving] = useState(false)
  const [rotating, setRotating] = useState(false)
  const [copiedUrl, setCopiedUrl] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)

  useEffect(() => {
    setName(wh.name)
    setDescription(wh.description ?? '')
    setMethods(wh.methods)
    setScript(wh.script)
    setTargets(wh.targets)
    setTimeoutMs(wh.timeoutMs)
    setCooldownSeconds(wh.cooldownSeconds)
    setSaveError(null)
  }, [wh.id, wh.updatedAt])

  const dirty =
    name.trim() !== wh.name
    || description.trim() !== (wh.description ?? '')
    || script !== wh.script
    || timeoutMs !== wh.timeoutMs
    || cooldownSeconds !== wh.cooldownSeconds
    || JSON.stringify(methods) !== JSON.stringify(wh.methods)
    || JSON.stringify(targets) !== JSON.stringify(wh.targets)

  const handleSave = async () => {
    if (!name.trim() || !script.trim() || !window.app?.updateWebhook) return
    setSaving(true)
    setSaveError(null)
    try {
      await window.app.updateWebhook(wh.id, {
        name: name.trim(),
        description: description.trim(),
        methods: methods.length > 0 ? methods : ['POST'],
        script,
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
    if (!window.app?.updateWebhook) return
    await window.app.updateWebhook(wh.id, { enabled: next })
    onUpdated()
  }

  const handleRotateUrl = async () => {
    if (!window.app?.updateWebhook) return
    setRotating(true)
    try {
      await window.app.updateWebhook(wh.id, { rotateHookId: true })
      onUpdated()
    } finally {
      setRotating(false)
    }
  }

  const handleDelete = async () => {
    if (!window.app?.deleteWebhook) return
    await window.app.deleteWebhook(wh.id)
    onDeleted()
  }

  const toggleMethod = (m: WebhookMethod) => {
    setMethods((prev) => {
      if (prev.includes(m)) {
        return prev.length > 1 ? prev.filter((item) => item !== m) : prev
      }
      return [...prev, m]
    })
  }

  const copyUrl = () => {
    const val = detail.webhookUrl ?? wh.hookId
    void navigator.clipboard.writeText(val).then(() => {
      setCopiedUrl(true)
      setTimeout(() => setCopiedUrl(false), 1500)
    })
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 px-4 py-2.5">
        <div className="min-w-0 flex-1 space-y-1">
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t('webhooks.namePlaceholder', { defaultValue: 'Webhook name' })}
            className="w-full bg-transparent text-sm font-semibold text-foreground focus:outline-none"
          />
          <input
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={t('webhooks.descriptionPlaceholder', { defaultValue: 'Optional description…' })}
            className="w-full bg-transparent text-xs text-muted-foreground placeholder:text-muted-foreground/50 focus:outline-none"
          />
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Switch
            checked={wh.enabled}
            onCheckedChange={(checked) => void handleToggleEnabled(checked)}
            aria-label={t('webhooks.toggleEnabled', { defaultValue: 'Enable webhook' })}
          />
          <Button
            size="xs"
            variant={dirty ? 'default' : 'outline'}
            disabled={!dirty || saving || !name.trim() || !script.trim()}
            onClick={() => void handleSave()}
          >
            <Save className="size-3" />
            {t('common.save')}
          </Button>
          <IconButton
            size="xs"
            variant="nested"
            aria-label={t('common.delete')}
            tooltip={t('common.delete')}
            onClick={() => void handleDelete()}
          >
            <Trash2 className="size-3.5 text-muted-foreground hover:text-destructive" />
          </IconButton>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 space-y-4">
        {saveError ? (
          <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {saveError}
          </div>
        ) : null}

        <div className="space-y-2 rounded-lg border border-border/60 bg-muted/20 p-3">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-medium text-muted-foreground">
              {t('resources.automation.webhookUrl')}
            </span>
            <span className={cn(
              'inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px]',
              detail.relayConnected
                ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                : 'bg-amber-500/10 text-amber-600 dark:text-amber-400',
            )}>
              {detail.relayConnected ? <Wifi className="size-3" /> : <WifiOff className="size-3" />}
              {detail.relayConnected ? t('resources.automation.relayConnected') : t('resources.automation.relayOffline')}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <code className="min-w-0 flex-1 truncate rounded bg-muted/30 px-2 py-1 font-mono text-[11px] text-foreground">
              {detail.webhookUrl ?? wh.hookId}
            </code>
            <IconButton
              size="xs"
              variant="nested"
              aria-label={t('common.copy')}
              tooltip={copiedUrl ? t('common.copied') : t('common.copy')}
              onClick={copyUrl}
            >
              {copiedUrl ? <Check className="size-3" /> : <Copy className="size-3" />}
            </IconButton>
            <IconButton
              size="xs"
              variant="nested"
              disabled={rotating}
              aria-label={t('webhooks.rotateUrl', { defaultValue: 'Rotate URL' })}
              tooltip={t('webhooks.rotateUrl', { defaultValue: 'Rotate URL (revokes previous URL)' })}
              onClick={() => void handleRotateUrl()}
            >
              <RefreshCw className={cn('size-3', rotating && 'animate-spin')} />
            </IconButton>
          </div>
          <div className="flex flex-wrap items-center gap-3 pt-1 text-xs">
            <div className="flex items-center gap-1">
              <span className="text-[11px] text-muted-foreground">{t('resources.automation.webhookMethods')}:</span>
              {WEBHOOK_METHODS.map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => toggleMethod(m)}
                  className={cn(
                    'cursor-pointer rounded px-1.5 py-0.5 font-mono text-[10px] transition-colors',
                    methods.includes(m)
                      ? 'bg-primary text-primary-foreground'
                      : 'bg-muted/30 text-muted-foreground hover:text-foreground',
                  )}
                >
                  {m}
                </button>
              ))}
            </div>
            <label className="flex items-center gap-1 text-[11px] text-muted-foreground">
              <span>Timeout (ms):</span>
              <input
                type="number"
                min={100}
                max={30000}
                step={500}
                value={timeoutMs}
                onChange={(e) => setTimeoutMs(Math.max(100, Math.min(30000, Number(e.target.value) || 10000)))}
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
                onChange={(e) => setCooldownSeconds(Math.max(0, Math.min(86400, Number(e.target.value) || 0)))}
                className="h-6 w-16 rounded border border-border/60 bg-muted/20 px-1.5 font-mono text-[11px] text-foreground focus:border-ring focus:outline-none"
              />
              <span>s</span>
            </label>
          </div>
        </div>

        <Tabs defaultValue="script" className="space-y-3">
          <TabsList className="h-8">
            <TabsTrigger value="script" className="text-xs">
              {t('webhooks.tabScript', { defaultValue: 'Handler Script' })}
            </TabsTrigger>
            <TabsTrigger value="targets" className="text-xs">
              {t('webhooks.tabTargets', { defaultValue: 'Targets' })} ({targets.length})
            </TabsTrigger>
            <TabsTrigger value="secrets" className="text-xs">
              {t('webhooks.tabSecrets', { defaultValue: 'Secrets' })} ({detail.secretNames.length})
            </TabsTrigger>
            <TabsTrigger value="test" className="text-xs">
              {t('webhooks.tabTest', { defaultValue: 'Test' })}
            </TabsTrigger>
            <TabsTrigger value="deliveries" className="text-xs">
              {t('webhooks.tabDeliveries', { defaultValue: 'Deliveries' })} ({detail.recentDeliveries.length})
            </TabsTrigger>
          </TabsList>

          <TabsContent value="script" className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] text-muted-foreground">
                {t('webhooks.scriptRuntimeHint', {
                  defaultValue: 'Runs in an isolated Node.js worker thread. Supports async/await, fetch, node:* modules, ctx.secrets, ctx.crypto, and ctx.trigger(key, ...).',
                })}
              </span>
              <div className="flex items-center gap-1">
                {WEBHOOK_SCRIPT_TEMPLATES.map((tpl) => (
                  <Button
                    key={tpl.id}
                    size="xs"
                    variant="ghost"
                    title={tpl.description}
                    onClick={() => setScript(tpl.script)}
                  >
                    {tpl.label}
                  </Button>
                ))}
              </div>
            </div>
            <textarea
              value={script}
              onChange={(e) => setScript(e.target.value)}
              rows={15}
              spellCheck={false}
              className="w-full rounded-lg border border-border/60 bg-muted/20 p-3 font-mono text-xs leading-relaxed text-foreground focus:border-ring focus:outline-none"
            />
          </TabsContent>

          <TabsContent value="targets">
            <WebhookTargetsSection
              targets={targets}
              automations={automations}
              onChange={setTargets}
              onOpenAutomation={onOpenAutomation}
            />
          </TabsContent>

          <TabsContent value="secrets">
            <WebhookSecretsSection
              webhookId={wh.id}
              secretNames={detail.secretNames}
              secrets={detail.secrets}
              onChanged={onUpdated}
            />
          </TabsContent>

          <TabsContent value="test">
            <WebhookTestPanel
              webhookId={wh.id}
              script={script}
              targets={targets}
              timeoutMs={timeoutMs}
            />
          </TabsContent>

          <TabsContent value="deliveries">
            <WebhookDeliveriesSection deliveries={detail.recentDeliveries} />
          </TabsContent>
        </Tabs>
      </div>
    </div>
  )
}

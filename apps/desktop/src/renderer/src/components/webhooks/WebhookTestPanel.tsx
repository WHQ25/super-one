import { useState } from 'react'
import { Loader2, Play, Terminal } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { WebhookMethod, WebhookTarget, WebhookTestResult, WebhookVerifierConfig } from '@superone/shared/agent-types'
import { Button } from '@superone/ui/components/ui/button'
import { testWebhookForConnection } from '@/lib/webhook-client'
import { WEBHOOK_METHODS } from './webhook-templates'

export function WebhookTestPanel({
  connectionId = 'local',
  webhookId,
  script,
  verifier,
  verifierScript,
  targets,
  timeoutMs,
}: {
  connectionId?: string
  webhookId?: string
  script: string
  verifier?: WebhookVerifierConfig
  verifierScript?: string
  targets: WebhookTarget[]
  timeoutMs: number
}) {
  const { t } = useTranslation()
  const [method, setMethod] = useState<WebhookMethod>('POST')
  const [path, setPath] = useState('/')
  const [headersJson, setHeadersJson] = useState('{\n  "content-type": "application/json"\n}')
  const [body, setBody] = useState('{\n  "event": "test"\n}')
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<WebhookTestResult | null>(null)
  const [parseError, setParseError] = useState<string | null>(null)

  const handleRun = async () => {
    const headers: Record<string, string> = {}
    if (headersJson.trim()) {
      try {
        const parsed = JSON.parse(headersJson) as unknown
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          setParseError(t('webhooks.headersMustBeObject', { defaultValue: 'Headers must be a JSON object' }))
          return
        }
        for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
          headers[k] = String(v)
        }
      } catch (err) {
        setParseError(err instanceof Error ? err.message : t('webhooks.invalidHeadersJson', { defaultValue: 'Invalid headers JSON' }))
        return
      }
    }
    setParseError(null)
    setRunning(true)
    try {
      const res = await testWebhookForConnection(connectionId, {
        webhookId,
        script,
        verifier,
        verifierScript,
        method,
        path,
        headers,
        body,
        targets,
        timeoutMs,
      })
      setResult(res)
    } catch (err) {
      setResult({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        httpReply: { status: 500 },
        triggeredTargets: [],
        logs: [],
        durationMs: 0,
      })
    } finally {
      setRunning(false)
    }
  }

  return (
    <div className="w-full min-w-0 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
          <Terminal className="size-3.5 shrink-0" />
          <span>{t('webhooks.dryRunTitle', { defaultValue: 'Dry-Run Test (simulated triggers)' })}</span>
        </div>
        <Button size="xs" variant="default" disabled={running} onClick={() => void handleRun()}>
          {running ? <Loader2 className="size-3 animate-spin" /> : <Play className="size-3" />}
          {t('webhooks.runTest', { defaultValue: 'Run Test' })}
        </Button>
      </div>

      <div className="flex items-center gap-1.5">
        <select
          value={method}
          onChange={(e) => setMethod(e.target.value as WebhookMethod)}
          className="h-7 rounded-md border border-border/60 bg-muted/20 px-2 font-mono text-xs text-foreground focus:border-ring focus:outline-none"
        >
          {WEBHOOK_METHODS.map((m) => (
            <option key={m} value={m}>{m}</option>
          ))}
        </select>
        <input
          type="text"
          value={path}
          onChange={(e) => setPath(e.target.value)}
          placeholder="/"
          className="h-7 flex-1 rounded-md border border-border/60 bg-muted/20 px-2 font-mono text-xs text-foreground focus:border-ring focus:outline-none"
        />
      </div>

      <div className="grid grid-cols-1 gap-2 @md:grid-cols-2">
        <div className="space-y-1">
          <label className="text-[11px] text-muted-foreground">{t('webhooks.headersJsonLabel', { defaultValue: 'Headers (JSON)' })}</label>
          <textarea
            value={headersJson}
            onChange={(e) => setHeadersJson(e.target.value)}
            rows={4}
            spellCheck={false}
            className="w-full rounded-md border border-border/60 bg-muted/20 p-2 font-mono text-[11px] text-foreground focus:border-ring focus:outline-none"
          />
        </div>
        <div className="space-y-1">
          <label className="text-[11px] text-muted-foreground">{t('webhooks.bodyLabel', { defaultValue: 'Body' })}</label>
          <textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            rows={4}
            spellCheck={false}
            className="w-full rounded-md border border-border/60 bg-muted/20 p-2 font-mono text-[11px] text-foreground focus:border-ring focus:outline-none"
          />
        </div>
      </div>

      {parseError ? <div className="text-xs text-destructive">{parseError}</div> : null}

      {result ? (
        <div className="space-y-2 rounded-md border border-border/60 bg-muted/20 p-2.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className={result.ok ? 'font-medium text-emerald-600 dark:text-emerald-400' : 'font-medium text-destructive'}>
              {result.ok
                ? `HTTP ${result.httpReply.status}`
                : t('webhooks.httpErrorStatus', { status: result.httpReply.status, defaultValue: `Error (HTTP ${result.httpReply.status})` })}
            </span>
            <span className="font-mono text-[11px] text-muted-foreground">{result.durationMs}ms</span>
          </div>
          {result.error ? (
            <pre className="overflow-auto whitespace-pre-wrap rounded bg-destructive/10 p-2 font-mono text-[11px] text-destructive">
              {result.error}
            </pre>
          ) : null}
          {result.httpReply.body ? (
            <div className="space-y-1">
              <div className="text-[11px] text-muted-foreground">{t('webhooks.responseBody', { defaultValue: 'Response Body' })}</div>
              <pre className="max-h-36 overflow-auto whitespace-pre-wrap break-all rounded bg-muted/60 p-2 font-mono text-[11px] text-foreground">
                {result.httpReply.body}
              </pre>
            </div>
          ) : null}
          {result.triggeredTargets.length > 0 ? (
            <div className="space-y-1">
              <div className="text-[11px] text-muted-foreground">
                {t('webhooks.simulatedTriggers', { count: result.triggeredTargets.length, defaultValue: `Simulated Triggers (${result.triggeredTargets.length})` })}
              </div>
              <div className="space-y-1">
                {result.triggeredTargets.map((item, idx) => (
                  <div key={idx} className="rounded bg-primary/5 px-2 py-1 font-mono text-[11px] text-foreground">
                    <span className="text-primary">{item.targetKey ?? item.sessionKey ?? item.sessionId ?? item.automationId}{item.environmentId ? ` @${item.environmentId}` : ''}</span>
                    {item.summary ? <span className="ml-2 text-muted-foreground">— {item.summary}</span> : null}
                  </div>
                ))}
              </div>
            </div>
          ) : null}
          {result.logs.length > 0 ? (
            <div className="space-y-1">
              <div className="text-[11px] text-muted-foreground">{t('webhooks.consoleLogs', { defaultValue: 'Console Logs' })}</div>
              <pre className="max-h-28 overflow-auto whitespace-pre-wrap rounded bg-muted/60 p-2 font-mono text-[11px] text-foreground">
                {result.logs.join('\n')}
              </pre>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

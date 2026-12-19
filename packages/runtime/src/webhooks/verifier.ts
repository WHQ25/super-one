import { getVerifierPresetScript, type WebhookVerifierConfig } from '@superone/shared/agent-types'
import type { WebhookScriptRunner } from './script-runner'
import type { WebhookIncomingRequest, WebhookScriptOptions } from './types'

export function executeWebhookVerifier(
  runner: WebhookScriptRunner,
  config: WebhookVerifierConfig,
  script: string | undefined,
  request: WebhookIncomingRequest,
  secrets: Record<string, string>,
  options: WebhookScriptOptions,
) {
  const source = script ?? (config.preset === 'custom' ? '' : getVerifierPresetScript(config))
  return runner.execute(source, request, secrets, { ...options, mode: 'verifier' })
}

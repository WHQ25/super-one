import type { PermissionRequest } from '@superone/shared/agent-types'
import { AutomationConfirmPromptContainer } from '../AutomationConfirmPrompt'
import { WebhookConfirmPromptContainer } from '../WebhookConfirmPrompt'
import { BotConfirmPromptContainer } from '../BotConfirmPrompt'
import { ComputerUseGrantPrompt } from '../ComputerUseGrantPrompt'
import { ConfigConfirmPromptContainer } from '../ConfigConfirmPromptContainer'
import { InputRequestPrompt } from '../InputRequestPrompt'
import { VideoConfirmComposer } from '../../composer/media-composer/VideoConfirmComposer'
import { SessionAgentsConfirmPromptContainer } from '../SessionAgentsConfirmPromptContainer'
import { SessionCleanupConfirmPromptContainer } from '../SessionCleanupConfirmPrompt'
import { WebMcpTrustPrompt } from '../WebMcpTrustPrompt'
import { usePermissionDecision } from '../use-decision-action'

export function isHostConfirmRequest(request: PermissionRequest | undefined): boolean {
  const kind = request?.requestKind
  return kind === 'input_request'
    || kind === 'video_gen_confirm'
    || kind === 'config_confirm'
    || kind === 'session_agents_confirm'
    || kind === 'computer_use_grant'
    || kind === 'webmcp_trust_confirm'
    || kind === 'session_cleanup_confirm'
    || kind === 'automation_confirm'
    || kind === 'webhook_confirm'
    || kind === 'bot_confirm'
}

export function SelfManagedConfirmPrompt({ request }: { request: PermissionRequest }) {
  const { requestId, requestKind } = request
  const { pending, respond } = usePermissionDecision(requestId)

  switch (requestKind) {
    case 'input_request':
      return <InputRequestPrompt request={request} />
    case 'video_gen_confirm':
      return request.videoGenConfirm
        ? <VideoConfirmComposer key={requestId} request={{ ...request, videoGenConfirm: request.videoGenConfirm }} />
        : null
    case 'config_confirm':
      return <ConfigConfirmPromptContainer request={request} />
    case 'session_agents_confirm':
      return <SessionAgentsConfirmPromptContainer request={request} />
    case 'session_cleanup_confirm':
      return <SessionCleanupConfirmPromptContainer request={request} />
    case 'automation_confirm':
      return <AutomationConfirmPromptContainer request={request} />
    case 'webhook_confirm':
      return <WebhookConfirmPromptContainer request={request} />
    case 'bot_confirm':
      return <BotConfirmPromptContainer request={request} />
    case 'webmcp_trust_confirm':
      return (
        <WebMcpTrustPrompt
          request={request}
          pending={pending}
          onTrust={(scope) => void respond(true, { alwaysAllow: scope === 'always', formAnswers: { scope }, action: scope })}
          onDeny={() => void respond(false)}
        />
      )
    case 'computer_use_grant':
      return (
        <ComputerUseGrantPrompt
          request={request}
          pending={pending}
          onSessionAllow={() => void respond(true, { alwaysAllow: false, action: 'session' })}
          onAlwaysAllow={() => void respond(true, { alwaysAllow: true, action: 'always' })}
          onDeny={() => void respond(false)}
        />
      )
    default:
      return null
  }
}

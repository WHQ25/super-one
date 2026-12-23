import type { HarnessId } from '@superone/shared/agent-types'
import { formatSessionMentionLine } from '@superone/shared/miniapp-prompt-tags'
import { plainMentionText, type MentionSegment, type MentionToken } from './mention-document'
import type { SessionComposerSnapshot } from './composer-session-drafts'

export interface ContinuationHarnessTarget {
  provider: HarnessId
  acpAgentId?: string | null
}

export function continuationComposer(
  from: { sessionId: string; title: string },
  prior: SessionComposerSnapshot,
): SessionComposerSnapshot {
  const mention: MentionToken = { kind: 'session', value: from.sessionId, displayName: from.title }
  const rest = prior.document.filter((segment) => !('mention' in segment
    && segment.mention.kind === 'session' && segment.mention.value === from.sessionId))
  const first = rest[0]
  const document: MentionSegment[] = [{ mention },
    first && 'text' in first ? { text: ` ${first.text.trimStart()}` } : { text: ' ' },
    ...(first && 'text' in first ? rest.slice(1) : rest)]
  return {
    text: plainMentionText(document),
    document,
    insertions: document.flatMap((segment) => 'mention' in segment
      ? [{ text: plainMentionText([segment]), mention: segment.mention }] : []),
    attachments: prior.attachments.slice(),
    ...(prior.quotes ? { quotes: prior.quotes } : {}),
  }
}

export function priorContinuationComposer(
  fromSessionId: string,
  prior: SessionComposerSnapshot,
): SessionComposerSnapshot {
  const document = prior.document.filter((segment) => !('mention' in segment
    && segment.mention.kind === 'session' && segment.mention.value === fromSessionId))
  return {
    text: plainMentionText(document),
    document,
    insertions: document.flatMap((segment) => 'mention' in segment
      ? [{ text: plainMentionText([segment]), mention: segment.mention }] : []),
    attachments: prior.attachments.slice(),
    ...(prior.quotes ? { quotes: prior.quotes } : {}),
  }
}

export function continuationReminderSuffix(input: {
  sessionId: string
  title?: string | null
  environmentId?: string | null
}): string {
  const lines = [
    'User @-mentioned SuperOne session(s). Use SuperOne sessionId (NOT provider/harness session ids).',
    '',
    'Archive (read-only):',
    '- session_read({ sessionId, environmentId?, view: "meta" | "user" | "assistant" | "text" | "tools" })',
    '- session_search / session_list when you need to locate messages first',
    'Prefer progressive views; do not dump entire transcripts into context.',
    '',
    'Live collaboration with an existing session (requires user approval):',
    '- session_collab_request({ launches: [{ mode: "link", sessionId, environmentId?, summary, task? }] })',
    '- You MUST pass sessionId from the list below; never invent ids.',
    '- After approval: session_collab_start → session_collab_send / session_collab_retrieve.',
    '- Do NOT use mode "spawn" or "handoff" for an already-existing session (both create a new session).',
    '',
    'Mentioned sessions:',
    formatSessionMentionLine({
      value: input.sessionId,
      displayName: input.title?.trim() || input.sessionId,
      ...(input.environmentId ? { environmentId: input.environmentId } : {}),
    }),
    '',
    `This session continues ${input.sessionId} in a fresh context. It took over that session's collaboration channels (spawned children and linked peers).`,
  ]
  return `\n\n<superone-session-reminder>\n${lines.join('\n')}\n</superone-session-reminder>`
}

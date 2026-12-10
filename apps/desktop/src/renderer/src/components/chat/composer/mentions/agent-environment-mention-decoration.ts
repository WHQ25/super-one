/**
 * Ghost argument-hint for `@agent <env> <name>`: `<env> <name>` until a
 * machine is typed. The hint knows no machine labels, so it does not follow
 * into the name step.
 */

import {
  AGENT_ENVIRONMENT_MENTION_KEYWORD,
  isAgentEnvironmentMentionQuery,
  remainingAgentEnvironmentArgumentHint,
} from '@superone/shared/agent-environment-mention'
import {
  createMentionArgumentHintExtension,
  type MentionArgumentHintStorage,
} from './mention-argument-hint-decoration'

export type AgentEnvironmentMentionDecorationStorage = MentionArgumentHintStorage<null>

declare module '@tiptap/core' {
  interface Storage {
    agentEnvironmentMentionDecoration: AgentEnvironmentMentionDecorationStorage
  }
}

export const AgentEnvironmentMentionDecoration = createMentionArgumentHintExtension<null>({
  name: 'agentEnvironmentMentionDecoration',
  keyword: AGENT_ENVIRONMENT_MENTION_KEYWORD,
  isQuery: (afterAt) => isAgentEnvironmentMentionQuery(afterAt),
  remainingHint: (afterAt) => remainingAgentEnvironmentArgumentHint(afterAt, []),
})

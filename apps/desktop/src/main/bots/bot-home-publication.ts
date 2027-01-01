import { botHomeIdFor, type BotHomePostInput, type BotHomePostResult } from '@superone/shared/bot-home'
import type { BotHomeService } from './bot-home-service'
import { prepareBotHomePost, type PreparedBotHomePost } from './bot-home-post-prep'

export interface PublicationInput {
  readyToSettle?: boolean
  botId: string
  environmentId: string
  sessionId?: string
  requestId?: string | null
  replyToEntryId?: string
  text?: string
  postKey?: string
  widget?: unknown
  widgets?: unknown
  appView?: unknown
  artifacts?: unknown
}

export type PreparePublication = (input: PublicationInput) => Promise<{
  prepared?: PreparedBotHomePost
  error?: string
  checkSource?: () => void
}>

type PublicationOptions = Pick<BotHomePostInput,
  'sourceRef' | 'taskId' | 'invocationId' | 'expectedSessionId' | 'expectedEnvironmentId'
> & { suppressPostedEvent?: boolean }

const pending = new Map<string, Promise<BotHomePostResult>>()

// The desktop host owns the Home database. Serialize from the first lookup
// through media persistence and entry commit, including remote tool calls.
export async function publishBotHomePost(
  home: BotHomeService,
  input: PublicationInput,
  prepare?: PreparePublication,
  options?: PublicationOptions,
  beforeCommit?: () => void,
): Promise<BotHomePostResult> {
  const { botId, requestId, text, replyToEntryId } = input
  const postKey = input.postKey?.trim() || undefined
  const homeId = botHomeIdFor(botId)
  const publish = async () => {
    const result: Awaited<ReturnType<PreparePublication>> = prepare
      ? await prepare(input)
      : await prepareBotHomePost(input, {
          ...input, homeId,
          lookupExistingByPostKey: (key) => home.lookupPostByKey(botId, key),
        })
    if (!result.prepared || result.error) {
      throw Object.assign(new Error(result.error ?? 'Invalid Home post payload.'), { code: 'invalid_argument' })
    }
    result.checkSource?.()
    beforeCommit?.()
    const { widget, appView, artifacts, payloadHash } = result.prepared
    return home.commitPost({
      botId, homeId, postKey, requestId, replyToEntryId, text, widget, appView, artifacts, payloadHash,
      readyToSettle: input.readyToSettle, ...options,
    })
  }
  if (!postKey) return publish()
  const key = JSON.stringify([homeId, postKey])
  const next = (pending.get(key) ?? Promise.resolve()).then(publish, publish)
  pending.set(key, next)
  try {
    return await next
  } finally {
    if (pending.get(key) === next) pending.delete(key)
  }
}

export function behaviorPostInput(botId: string, environmentId: string, payload: unknown): PublicationInput {
  const obj = typeof payload === 'string'
    ? { text: payload }
    : (payload && typeof payload === 'object' ? payload as Record<string, unknown> : {})
  return {
    botId, environmentId,
    postKey: typeof obj.postKey === 'string' ? obj.postKey.trim() || undefined : undefined,
    replyToEntryId: typeof obj.replyTo === 'string' ? obj.replyTo : typeof obj.replyToEntryId === 'string' ? obj.replyToEntryId : undefined,
    text: typeof obj.text === 'string' ? obj.text : '',
    widget: obj.widget, widgets: obj.widgets, appView: obj.appView, artifacts: obj.artifacts,
  }
}

import type {
  BotHomeAttachmentRef,
  BotHomeCancelInput,
  BotHomeCancelResult,
  BotHomeChangeEvent,
  BotHomeEntry,
  BotHomeInteraction,
  BotHomeOpenResult,
  BotHomeReadPage,
  BotHomeReplyInput,
  BotHomeReplyResult,
  BotHomeRequestSource,
  BotHomeSendResult,
  BotHomeStageAttachmentInput,
  BotHomeSubscribeResult,
  BotHomeSuggestionLaunchResult,
  BotHomeSuggestionRecord,
  BotTaskRecord,
} from '@superone/shared/bot-home'
import { newMessageId } from '@superone/shared/message-id'
import { environmentServes } from './environment-methods'
import type { ProjectRpcClient } from './project-rpc'

type RpcClient = Pick<ProjectRpcClient, 'rpc'>

export interface MobileBotHomeState {
  botId: string
  supported: boolean
  entries: BotHomeEntry[]
  tasks: BotTaskRecord[]
  pendingInteractions: BotHomeInteraction[]
  suggestions: BotHomeSuggestionRecord[]
  lastChangeSeq: number
  readPosition: number
  optimisticPending: Map<string, { clientMessageId: string; text: string; createdAt: string }>
}

export class MobileBotHomeClient {
  private readonly states = new Map<string, MobileBotHomeState>()

  constructor(private readonly client: RpcClient, private readonly environmentId = 'local') {}

  async supportsBotHome(): Promise<boolean> {
    return environmentServes(this.client, this.environmentId, 'bot.home.open')
  }

  stateFor(botId: string): MobileBotHomeState {
    let state = this.states.get(botId)
    if (!state) {
      state = {
        botId,
        supported: true,
        entries: [],
        tasks: [],
        pendingInteractions: [],
        suggestions: [],
        lastChangeSeq: 0,
        readPosition: 0,
        optimisticPending: new Map(),
      }
      this.states.set(botId, state)
    }
    return state
  }

  async openAndLoad(botId: string, limit = 50): Promise<{ supported: boolean; open?: BotHomeOpenResult; page?: BotHomeReadPage }> {
    const supported = await this.supportsBotHome()
    const state = this.stateFor(botId)
    state.supported = supported
    if (!supported) return { supported: false }
    const open = await this.client.rpc('bot.home.open', { botId }, { environmentId: this.environmentId }) as BotHomeOpenResult
    const page = await this.client.rpc('bot.home.read', { botId, limit }, { environmentId: this.environmentId }) as BotHomeReadPage
    state.entries = [...page.entries].sort((a, b) => a.position - b.position)
    state.tasks = [...page.tasks]
    state.pendingInteractions = [...page.pendingInteractions]
    state.suggestions = [...(page.suggestions ?? [])]
    state.lastChangeSeq = Math.max(open.latestChangeSeq, page.snapshotChangeSeq)
    state.readPosition = open.readPosition
    return { supported: true, open, page }
  }

  async stageAttachment(
    botId: string,
    input: Omit<BotHomeStageAttachmentInput, 'botId' | 'homeId'>,
  ): Promise<BotHomeAttachmentRef> {
    return this.client.rpc(
      'bot.home.stageAttachment',
      { botId, ...input },
      { environmentId: this.environmentId },
    ) as Promise<BotHomeAttachmentRef>
  }

  async send(
    botId: string,
    text: string,
    opts?: {
      clientMessageId?: string
      attachments?: BotHomeAttachmentRef[]
      replyToEntryId?: string
      quoteText?: string
      source?: BotHomeRequestSource
      newContext?: boolean
    },
  ): Promise<BotHomeSendResult> {
    const state = this.stateFor(botId)
    const clientMessageId = opts?.clientMessageId ?? newMessageId('remote')
    state.optimisticPending.set(clientMessageId, { clientMessageId, text, createdAt: new Date().toISOString() })
    try {
      const result = await this.client.rpc(
        'bot.home.send',
        {
          botId,
          clientMessageId,
          text,
          ...(opts?.attachments?.length ? { attachments: opts.attachments } : {}),
          ...(opts?.replyToEntryId ? { replyToEntryId: opts.replyToEntryId } : {}),
          ...(opts?.quoteText ? { quoteText: opts.quoteText } : {}),
          ...(opts?.source ? { source: opts.source } : {}),
          ...(opts?.newContext ? { newContext: true } : {}),
        },
        { environmentId: this.environmentId },
      ) as BotHomeSendResult
      state.optimisticPending.delete(clientMessageId)
      this.upsertEntry(state, result.entry)
      this.upsertTask(state, result.task)
      if (result.entry.changeSeq === state.lastChangeSeq + 1) {
        state.lastChangeSeq = result.entry.changeSeq
      }
      return result
    } catch (error) {
      state.optimisticPending.delete(clientMessageId)
      throw error
    }
  }

  async launchSuggestion(botId: string, suggestionId: string, clientMessageId?: string): Promise<BotHomeSuggestionLaunchResult> {
    const state = this.stateFor(botId)
    const res = await this.client.rpc(
      'bot.home.launchSuggestion',
      { botId, suggestionId, ...(clientMessageId ? { clientMessageId } : {}) },
      { environmentId: this.environmentId },
    ) as BotHomeSuggestionLaunchResult
    this.upsertSuggestion(state, res.suggestion)
    return res
  }

  async reply(botId: string, input: Omit<BotHomeReplyInput, 'botId'>): Promise<BotHomeReplyResult> {
    const state = this.stateFor(botId)
    const res = await this.client.rpc(
      'bot.home.reply',
      { botId, ...input },
      { environmentId: this.environmentId },
    ) as BotHomeReplyResult
    this.upsertInteraction(state, res.interaction)
    return res
  }

  async cancel(botId: string, input: Omit<BotHomeCancelInput, 'botId'> = {}): Promise<BotHomeCancelResult> {
    return this.client.rpc('bot.home.cancel', { botId, ...input }, { environmentId: this.environmentId }) as Promise<BotHomeCancelResult>
  }

  async markRead(botId: string, position: number): Promise<void> {
    const state = this.stateFor(botId)
    state.readPosition = Math.max(state.readPosition, position)
    await this.client.rpc(
      'bot.home.markRead',
      { botId, position: state.readPosition, changeSeq: state.lastChangeSeq },
      { environmentId: this.environmentId },
    )
  }

  async catchUp(botId: string, maxPages = 20): Promise<{ resynced: boolean; applied: number }> {
    const state = this.stateFor(botId)
    let totalApplied = 0
    for (let page = 0; page < maxPages; page++) {
      const beforeSeq = state.lastChangeSeq
      const sub = await this.client.rpc(
        'bot.home.subscribe',
        { botId, afterChangeSeq: beforeSeq },
        { environmentId: this.environmentId },
      ) as BotHomeSubscribeResult

      if (sub.resyncRequired) {
        await this.openAndLoad(botId)
        return { resynced: true, applied: state.entries.length }
      }

      if (sub.events.length === 0) {
        if (sub.latestChangeSeq >= beforeSeq) {
          state.lastChangeSeq = sub.latestChangeSeq
        }
        break
      }

      for (const event of sub.events) {
        this.applyEvent(state, event)
        totalApplied += 1
      }

      if (state.lastChangeSeq <= beforeSeq) break
      if (state.lastChangeSeq >= sub.latestChangeSeq && !sub.hasMore) break
    }
    return { resynced: false, applied: totalApplied }
  }

  private applyEvent(state: MobileBotHomeState, event: BotHomeChangeEvent): void {
    if (event.kind === 'entry_upsert' && event.entry) {
      this.upsertEntry(state, event.entry)
    } else if (event.kind === 'task_upsert' && event.task) {
      this.upsertTask(state, event.task)
    } else if (event.kind === 'interaction_upsert' && event.interaction) {
      this.upsertInteraction(state, event.interaction)
    } else if (event.kind === 'read_position' && event.readPosition) {
      state.readPosition = Math.max(state.readPosition, event.readPosition.lastPosition)
    } else if (event.kind === 'suggestion_upsert' && event.suggestion) {
      this.upsertSuggestion(state, event.suggestion)
    }
    state.lastChangeSeq = Math.max(state.lastChangeSeq, event.changeSeq)
  }

  private upsertEntry(state: MobileBotHomeState, entry: BotHomeEntry): void {
    const idx = state.entries.findIndex((e) => e.entryId === entry.entryId)
    if (idx >= 0) {
      if (entry.revision >= state.entries[idx]!.revision) {
        state.entries[idx] = entry
      }
    } else {
      state.entries.push(entry)
      state.entries.sort((a, b) => a.position - b.position)
    }
  }

  private upsertTask(state: MobileBotHomeState, task: BotTaskRecord): void {
    const idx = state.tasks.findIndex((t) => t.taskId === task.taskId)
    if (idx >= 0) state.tasks[idx] = task
    else state.tasks.unshift(task)
  }

  private upsertInteraction(state: MobileBotHomeState, interaction: BotHomeInteraction): void {
    const idx = state.pendingInteractions.findIndex((q) => q.questionId === interaction.questionId)
    if (interaction.state !== 'pending') {
      if (idx >= 0) state.pendingInteractions.splice(idx, 1)
      return
    }
    if (idx >= 0) state.pendingInteractions[idx] = interaction
    else state.pendingInteractions.push(interaction)
  }

  private upsertSuggestion(state: MobileBotHomeState, suggestion: BotHomeSuggestionRecord): void {
    const idx = state.suggestions.findIndex((s) => s.suggestionId === suggestion.suggestionId)
    if (idx >= 0) state.suggestions[idx] = suggestion
    else state.suggestions.unshift(suggestion)
  }
}

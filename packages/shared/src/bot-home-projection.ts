import type {
  AskUserQuestionRequest,
  ChatMessage,
  ContentBlock,
  PermissionRequest,
  PlanApprovalRequest,
  UserQuestion,
} from './agent-types'
import type {
  BotHomeAppViewRef,
  BotHomeArtifactRef,
  BotHomeEntry,
  BotHomeInteraction,
  BotHomeSuggestionRecord,
  BotHomeWidgetPayload,
} from './bot-home'
import {
  nativeTypeFromTemplateId,
  parseNativeWidgetResult,
  type NativeWidgetPayload,
  type TaskSuggestionSpec,
} from './generative-ui/native-widgets'
import type { ToolAppAttachment } from './mcp-apps'

export function markLiveRevealingEntries(
  previousEntryIds: ReadonlySet<string>,
  entries: readonly BotHomeEntry[],
  isInitialHydration: boolean,
): Set<string> {
  const revealing = new Set<string>()
  if (isInitialHydration) return revealing
  for (const entry of entries) {
    if (
      !previousEntryIds.has(entry.entryId)
      && entry.authorKind === 'bot'
      && entry.revision === 1
      && entry.status === 'completed'
      && entry.text.trim().length > 0
    ) {
      revealing.add(entry.entryId)
    }
  }
  return revealing
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function formatMarkdownDest(dest: string): string {
  return /[\s()]/.test(dest) ? `<${dest}>` : dest
}

function formatArtifactMarkdown(artifacts: readonly BotHomeArtifactRef[]): string {
  const lines: string[] = []
  for (const artifact of artifacts) {
    const label = artifact.label || artifact.artifactId
    const path = typeof artifact.path === 'string' && artifact.path.trim() ? artifact.path.trim() : undefined
    const url = typeof (artifact as { url?: unknown }).url === 'string' && String((artifact as { url?: unknown }).url).trim()
      ? String((artifact as { url?: unknown }).url).trim()
      : undefined
    const target = path ?? url
    if (target) {
      const prefix = artifact.kind === 'image' ? '!' : ''
      const summary = artifact.summary?.trim() ? ` — ${artifact.summary.trim()}` : ''
      lines.push(`${prefix}[${label}](${formatMarkdownDest(target)})${summary}`)
    } else {
      const summary = artifact.summary?.trim() ? `: ${artifact.summary.trim()}` : ''
      lines.push(`[Artifact unavailable: ${label}${summary}]`)
    }
  }
  return lines.join('\n')
}

function buildTaskSuggestionPayload(
  widget: BotHomeWidgetPayload,
  botId: string,
  suggestionsById?: ReadonlyMap<string, BotHomeSuggestionRecord>,
): NativeWidgetPayload | null {
  const data = asRecord(widget.data)
  if (!data) return null
  const suggestionId = (typeof widget.suggestionId === 'string' && widget.suggestionId.trim())
    || (typeof data.suggestionId === 'string' && data.suggestionId.trim())
    || widget.id
  const record = suggestionsById?.get(suggestionId)
  const title = record?.title || (typeof data.title === 'string' ? data.title.trim() : '') || (widget.title?.trim() ?? '')
  const tldr = record?.tldr || (typeof data.tldr === 'string' ? data.tldr.trim() : '')
  const prompt = record?.prompt || (typeof data.prompt === 'string' ? data.prompt.trim() : '')
  const cwd = record?.cwd || (typeof data.cwd === 'string' && data.cwd.trim() ? data.cwd.trim() : undefined)
  if (!title || !tldr || !prompt) return null
  const rawState = record?.state ?? (data.state === 'launched' || data.state === 'dismissed' || data.state === 'pending' ? data.state : 'pending')
  const spec: TaskSuggestionSpec = {
    suggestionId,
    botId: record?.botId || (typeof data.botId === 'string' && data.botId.trim() ? data.botId.trim() : botId),
    homeBound: true,
    title,
    tldr,
    prompt,
    ...(cwd ? { cwd } : {}),
    state: rawState,
    ...(record?.launchedRequestId ? { launchedRequestId: record.launchedRequestId } : {}),
  }
  return {
    kind: 'native',
    nativeType: 'task-suggestion',
    title: widget.title?.trim() || title,
    taskSuggestion: spec,
  }
}

function buildWidgetBlocks(
  widget: BotHomeWidgetPayload,
  botId: string,
  suggestionsById?: ReadonlyMap<string, BotHomeSuggestionRecord>,
): ContentBlock[] {
  const toolUseId = widget.id
  const title = widget.title?.trim() || 'Widget'
  const template = widget.template?.trim()

  if (template === '@native/ui/task-suggestion') {
    const payload = buildTaskSuggestionPayload(widget, botId, suggestionsById)
    if (!payload) return []
    const summary = JSON.stringify(payload)
    return [
      {
        type: 'tool_use',
        toolName: 'mcp__superone__widget_show',
        toolUseId,
        input: JSON.stringify({ template, title: payload.title, data: payload.taskSuggestion }),
        status: 'complete',
      },
      { type: 'tool_result', toolUseId, summary },
    ]
  }

  if (template) {
    const nativeType = nativeTypeFromTemplateId(template)
    const dataRecord = asRecord(widget.data)
    if (nativeType && dataRecord) {
      if (dataRecord.kind === 'native' && parseNativeWidgetResult(JSON.stringify(dataRecord))) {
        const summary = JSON.stringify(dataRecord)
        return [
          {
            type: 'tool_use',
            toolName: 'mcp__superone__widget_show',
            toolUseId,
            input: JSON.stringify({ template, title, data: dataRecord }),
            status: 'complete',
          },
          { type: 'tool_result', toolUseId, summary },
        ]
      }
      if (nativeType === 'view') {
        const viewPayload = dataRecord.view ?? dataRecord
        const candidate = JSON.stringify({ kind: 'native', nativeType: 'view', title, view: viewPayload })
        if (parseNativeWidgetResult(candidate)) {
          return [
            {
              type: 'tool_use',
              toolName: 'mcp__superone__widget_show',
              toolUseId,
              input: JSON.stringify({ template, title, data: viewPayload }),
              status: 'complete',
            },
            { type: 'tool_result', toolUseId, summary: candidate },
          ]
        }
      }
      if (nativeType === 'files-previewer' && Array.isArray(dataRecord.files)) {
        const root = typeof dataRecord.root === 'string' && dataRecord.root.trim() ? dataRecord.root.trim() : '/'
        const candidate = JSON.stringify({ kind: 'native', nativeType: 'files-previewer', title, root, files: dataRecord.files })
        if (parseNativeWidgetResult(candidate)) {
          return [
            {
              type: 'tool_use',
              toolName: 'mcp__superone__widget_show',
              toolUseId,
              input: JSON.stringify({ template, title, data: dataRecord }),
              status: 'complete',
            },
            { type: 'tool_result', toolUseId, summary: candidate },
          ]
        }
      }
      if (nativeType === 'media-gallery' && Array.isArray(dataRecord.media ?? dataRecord.items)) {
        const rawItems = (dataRecord.media ?? dataRecord.items) as Array<Record<string, unknown>>
        const media = rawItems
          .map((item, idx) => {
            const savedPath = typeof item?.savedPath === 'string' ? item.savedPath : typeof item?.path === 'string' ? item.path : ''
            if (!savedPath.trim()) return null
            const kind = item?.type === 'video_generation' || item?.kind === 'video'
              ? 'video_generation'
              : item?.type === 'audio_generation' || item?.kind === 'audio'
                ? 'audio_generation'
                : 'image_generation'
            return {
              id: typeof item.id === 'string' ? item.id : `${toolUseId}-${idx}`,
              type: kind,
              status: 'completed' as const,
              savedPath,
              ...(typeof item.previewPath === 'string' ? { previewPath: item.previewPath } : {}),
              ...(typeof item.note === 'string' ? { note: item.note } : {}),
            }
          })
          .filter(Boolean)
        const candidate = JSON.stringify({ kind: 'native', nativeType: 'media-gallery', title, media })
        if (parseNativeWidgetResult(candidate)) {
          return [
            {
              type: 'tool_use',
              toolName: 'mcp__superone__widget_show',
              toolUseId,
              input: JSON.stringify({ template, title, data: dataRecord }),
              status: 'complete',
            },
            { type: 'tool_result', toolUseId, summary: candidate },
          ]
        }
      }
      if (nativeType === 'before-after') {
        const spec = dataRecord.beforeAfter ?? dataRecord
        const candidate = JSON.stringify({ kind: 'native', nativeType: 'before-after', title, beforeAfter: spec })
        if (parseNativeWidgetResult(candidate)) {
          return [
            {
              type: 'tool_use',
              toolName: 'mcp__superone__widget_show',
              toolUseId,
              input: JSON.stringify({ template, title, data: spec }),
              status: 'complete',
            },
            { type: 'tool_result', toolUseId, summary: candidate },
          ]
        }
      }
    }
  }

  if (typeof widget.code === 'string' && widget.code.trim()) {
    const trimmed = widget.code.trim()
    const isSVG = /^<svg[\s>]/i.test(trimmed)
    const layout = widget.layout === 'fluid' || widget.layout === 'fixed' ? widget.layout : undefined
    const payload = {
      title,
      widget_code: widget.code,
      isSVG,
      height: 360,
      ...(layout ? { layout } : {}),
      ...(widget.allowedOrigins?.length ? { allowedOrigins: widget.allowedOrigins } : {}),
    }
    const serialized = JSON.stringify(payload)
    return [
      {
        type: 'tool_use',
        toolName: 'mcp__superone__widget_show',
        toolUseId,
        input: serialized,
        status: 'complete',
      },
      { type: 'tool_result', toolUseId, summary: serialized },
    ]
  }

  return [
    {
      type: 'text',
      text: `[Widget unavailable: ${title}${template ? ` (${template})` : ''}]`,
    },
  ]
}

function buildAppViewBlocks(_entry: BotHomeEntry, appView: BotHomeAppViewRef): ContentBlock[] {
  const label = appView.title?.trim() || appView.appId
  if (appView.state === 'unavailable' || !appView.sessionId?.trim()) {
    const reason = appView.unavailableReason?.trim()
      ? ` — ${appView.unavailableReason.trim()}`
      : (!appView.sessionId?.trim() ? ' — missing verified source session' : '')
    return [{ type: 'text', text: `[App View unavailable: ${label}${reason}]` }]
  }
  const toolUseId = `appview_${appView.viewId}`
  const attachment: ToolAppAttachment = {
    appInstanceId: appView.viewId,
    binding: {
      node: appView.environmentId,
      session: appView.sessionId,
      server: appView.appId,
      configGeneration: typeof appView.configGeneration === 'number' ? appView.configGeneration : 0,
      configFingerprint: typeof appView.configFingerprint === 'string' ? appView.configFingerprint : '',
    },
    resourceUri: appView.resourceUri,
    toolName: appView.toolName ?? 'app_view',
    presentation: {
      toolTitle: label,
      serverTitle: appView.appId,
    },
    ...(asRecord(appView.input) ? { toolInput: asRecord(appView.input)! } : {}),
    status: 'result',
  }
  return [
    {
      type: 'tool_use',
      toolName: `mcp__${appView.appId}__${appView.toolName ?? 'app_view'}`,
      toolUseId,
      input: JSON.stringify(appView.input ?? {}),
      toolSummary: label,
      status: 'complete',
      app: attachment,
    },
    {
      type: 'tool_result',
      toolUseId,
      summary: JSON.stringify({ viewId: appView.viewId, appId: appView.appId, resourceUri: appView.resourceUri }),
    },
  ]
}

export function projectBotHomeEntryToChatMessage(
  entry: BotHomeEntry,
  options: {
    providerId: string
    suggestionsById?: ReadonlyMap<string, BotHomeSuggestionRecord>
    liveReveal?: boolean
  },
): ChatMessage {
  const isUser = entry.authorKind === 'user'
  if (isUser) {
    const refs = entry.attachments ?? []
    const attachments = refs.filter((att) => att.status !== 'unavailable').map((att) => {
      const preview = /^data:(image\/(?:jpeg|png));base64,([a-zA-Z0-9+/=]+)$/.exec(att.previewUrl ?? '')
      return {
        id: att.id ?? att.refId ?? 'att',
        name: att.name ?? 'attachment',
        mimeType: preview?.[1] ?? att.mimeType ?? 'application/octet-stream',
        base64: preview?.[2] ?? '',
        preview: true as const,
      }
    })
    const content: ContentBlock[] = []
    if (entry.text) content.push({ type: 'text', text: entry.text })
    for (const att of refs) {
      const name = att.name ?? 'attachment'
      if (att.status === 'unavailable') {
        content.push({ type: 'text', text: `[Attachment unavailable: ${name}${att.unavailableReason ? ` — ${att.unavailableReason}` : ''}]` })
      } else {
        content.push({ type: att.mimeType?.startsWith('image/') || att.kind === 'image' ? 'image' : 'document', name, id: att.id ?? att.refId })
      }
    }
    return {
      id: entry.entryId,
      role: 'user',
      content,
      ...(attachments.length ? { attachments } : {}),
      ...(entry.replyToEntryId ? { replyToEntryId: entry.replyToEntryId } : {}),
      ...(entry.quoteText ? { quoteText: entry.quoteText, userSelections: [entry.quoteText] } : {}),
      createdAt: entry.createdAt,
      providerId: options.providerId,
      status: 'complete',
      metadata: {
        botHome: {
          entryId: entry.entryId,
        },
      },
    }
  }

  const content: ContentBlock[] = []
  const displayText = entry.status === 'streaming' && entry.progress && !entry.text
    ? entry.progress
    : entry.text
  if (displayText.trim().length > 0) {
    content.push({ type: 'text', text: displayText })
  }
  const primaryWidget = entry.widgets?.[0]
  if (primaryWidget) {
    content.push(...buildWidgetBlocks(primaryWidget, entry.botId, options.suggestionsById))
  }
  if (entry.appView) {
    content.push(...buildAppViewBlocks(entry, entry.appView))
  }
  if (entry.artifacts?.length) {
    const artifactMd = formatArtifactMarkdown(entry.artifacts)
    if (artifactMd) {
      content.push({ type: 'text', text: artifactMd })
    }
  }
  if (content.length === 0) {
    content.push({ type: 'text', text: '' })
  }

  return {
    id: entry.entryId,
    role: 'assistant',
    content,
    ...(entry.replyToEntryId ? { replyToEntryId: entry.replyToEntryId } : {}),
    ...(entry.quoteText ? { quoteText: entry.quoteText } : {}),
    createdAt: entry.createdAt,
    providerId: options.providerId,
    status: entry.status === 'streaming'
      ? 'streaming'
      : entry.status === 'failed'
        ? 'error'
        : entry.status === 'cancelled'
          ? 'interrupted'
          : 'complete',
    metadata: {
      botHome: {
        entryId: entry.entryId,
        ...(options.liveReveal ? { liveReveal: true } : {}),
        ...(entry.sourceRef?.environmentId ? { sourceEnvironmentId: entry.sourceRef.environmentId } : {}),
        ...(entry.sourceRef?.sessionId ? { sourceSessionId: entry.sourceRef.sessionId } : {}),
      },
    },
  }
}

export function projectBotHomeInteractions(
  pendingInteractions: readonly BotHomeInteraction[],
  defaultHeader = 'Question',
): {
  pendingPermissions: PermissionRequest[]
  pendingPlanApproval: PlanApprovalRequest | null
  pendingQuestion: AskUserQuestionRequest | null
} {
  const pendingPermissions: PermissionRequest[] = []
  let pendingPlanApproval: PlanApprovalRequest | null = null
  let pendingQuestion: AskUserQuestionRequest | null = null

  for (const item of pendingInteractions) {
    if (item.state !== 'pending') continue
    if (item.interactionKind === 'permission') {
      pendingPermissions.push({
        requestId: item.questionId,
        toolName: item.toolName ?? 'Bot Action',
        input: {},
        decisionReason: item.prompt,
        allowAlwaysAllow: item.options?.includes('allow_always') ?? false,
      })
    } else if (item.interactionKind === 'plan_approval' && !pendingPlanApproval) {
      pendingPlanApproval = {
        requestId: item.questionId,
        planContent: item.prompt,
        planFilePath: '',
        allowedPrompts: [],
      }
    } else if (!pendingQuestion) {
      const questions: UserQuestion[] = item.questions && item.questions.length > 0
        ? item.questions.map((q) => ({
            question: q.question,
            header: q.header ?? defaultHeader,
            options: (q.options ?? []).map((opt) => ({
              label: opt.label,
              description: opt.description ?? '',
            })),
            multiSelect: q.multiSelect === true,
          }))
        : [{
            question: item.prompt,
            header: defaultHeader,
            options: (item.options ?? []).map((label) => ({ label, description: '' })),
            multiSelect: false,
          }]
      pendingQuestion = { requestId: item.questionId, questions }
    }
  }

  return { pendingPermissions, pendingPlanApproval, pendingQuestion }
}

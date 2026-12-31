import type { AudioGenerationItem, ContentBlock, ImageGenerationItem, VideoGenerationItem } from '@superone/shared/agent-types'
import { parseNativeWidgetResult } from '@superone/shared/generative-ui/native-widgets'
import type { GroupContentResult } from './groupContent'
import { MCP_APP_MCP_TOOL_NAMES } from './McpAppToolsBlock'
import { isWidgetShowTool } from './media-generation'
import { parseMcpToolName } from './tool-display'
import { widgetTitleFromInput } from './WidgetToolRow'
import { splitMarkdownProseSegments, type MarkdownSegment } from './BotChatTranscript'

export type BotToolUseBlock = Extract<ContentBlock, { type: 'tool_use' }>

export interface BotMarkdownSegmentItem {
  kind: 'markdown'
  segmentId: string
  legacyMessageId?: string
  key: string
  segment: MarkdownSegment
  copyText: string
  quoteText: string
  forwardContent: string
  speakText?: string
  excerpt: string
}

export interface BotToolSegmentItem {
  kind: 'tool'
  segmentId: string
  legacyMessageId?: string
  key: string
  block: BotToolUseBlock
  copyText: string
  quoteText: string
  forwardContent: string
  speakText: undefined
  excerpt: string
}

export type BotSegmentItem = BotMarkdownSegmentItem | BotToolSegmentItem

export interface BotRoomSegmentItem {
  segmentId: string
  legacyMessageId?: string
  kind: 'prose' | 'standalone'
  text: string
  copyText: string
  quoteText: string
  forwardContent: string
  speakText?: string
  excerpt: string
}

export interface MiniAppToolResolution {
  appName?: string
  toolName?: string
}

export interface BuildBotDmSegmentsOptions {
  messageId: string
  content: readonly ContentBlock[]
  grouped: Pick<GroupContentResult, 'toolAppMap' | 'toolResultMap' | 'resultTitleMap'>
  resolveMarkdown?: (text: string) => string
  resolveMiniAppTool?: (mcpToolName: string, params: Record<string, unknown>) => MiniAppToolResolution | null
}

function parseInputObject(input: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(input)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    // not JSON: fall through to null
  }
  return null
}

function formatMarkdownDest(path: string): string {
  return /[\s()]/.test(path) ? `<${path}>` : path
}

function fileBasename(path: string): string {
  const parts = path.split(/[\\/]/)
  return parts[parts.length - 1] || path
}

function formatMediaItemLine(item: ImageGenerationItem | VideoGenerationItem | AudioGenerationItem): string | null {
  const savedPath = item.savedPath?.trim()
  if (!savedPath) return null
  const label = fileBasename(savedPath)
  const dest = formatMarkdownDest(savedPath)
  const note = item.note?.trim()
  const prefix = item.type === 'image_generation' ? `!` : ''
  return `${prefix}[${label}](${dest})${note ? ` - ${note}` : ''}`
}

export function isBotRichUiToolBlock(
  block: BotToolUseBlock,
  toolAppMap: ReadonlyMap<string, unknown>,
  toolResultMap: ReadonlyMap<string, string>,
  resolveMiniAppTool?: (mcpToolName: string, params: Record<string, unknown>) => MiniAppToolResolution | null,
): boolean {
  if (isWidgetShowTool(block.toolName)) {
    const result = block.toolUseId ? toolResultMap.get(block.toolUseId) : undefined
    const nativeWidget = parseNativeWidgetResult(result)
    if (!nativeWidget) return true
    return (
      nativeWidget.nativeType !== 'add-to-gallery' &&
      nativeWidget.nativeType !== 'image-gallery' &&
      nativeWidget.nativeType !== 'video-gallery'
    )
  }
  if (block.app || (block.toolUseId && toolAppMap.has(block.toolUseId))) return true
  const mcp = parseMcpToolName(block.toolName)
  if (mcp && MCP_APP_MCP_TOOL_NAMES.has(mcp.mcpToolName)) return true
  if (mcp && mcp.serverName === 'superone' && resolveMiniAppTool) {
    const params = parseInputObject(block.input)
    if (params && resolveMiniAppTool(mcp.mcpToolName, params)) return true
  }
  return false
}

export function summarizeBotToolSegment(
  block: BotToolUseBlock,
  grouped: Pick<GroupContentResult, 'toolAppMap' | 'toolResultMap' | 'resultTitleMap'>,
  resolveMiniAppTool?: (mcpToolName: string, params: Record<string, unknown>) => MiniAppToolResolution | null,
): string {
  const result = block.toolUseId ? grouped.toolResultMap.get(block.toolUseId) : undefined
  const resultTitle = block.toolUseId ? grouped.resultTitleMap.get(block.toolUseId) : undefined

  if (isWidgetShowTool(block.toolName)) {
    const nativeWidget = parseNativeWidgetResult(result)
    if (nativeWidget) {
      const title = nativeWidget.title?.trim()
      if (nativeWidget.nativeType === 'view') {
        return title ? `[Widget: ${title}]` : '[View]'
      }
      if (nativeWidget.nativeType === 'task-suggestion' && nativeWidget.taskSuggestion) {
        const { title: sugTitle, tldr } = nativeWidget.taskSuggestion
        return [sugTitle, tldr].filter(Boolean).join('\n') || '[Task Suggestion]'
      }
      if (nativeWidget.nativeType === 'files-previewer') {
        const fileLines = (nativeWidget.files ?? []).map((file) => {
          const note = file.note?.trim()
          return `[${file.path}](${formatMarkdownDest(file.absolutePath)})${note ? ` - ${note}` : ''}`
        })
        return [title, ...fileLines].filter(Boolean).join('\n') || '[Files]'
      }
      if (nativeWidget.nativeType === 'before-after' && nativeWidget.beforeAfter) {
        const { before, after, note } = nativeWidget.beforeAfter
        const beforeLine = `![${before.label || fileBasename(before.savedPath)}](${formatMarkdownDest(before.savedPath)})`
        const afterLine = `![${after.label || fileBasename(after.savedPath)}](${formatMarkdownDest(after.savedPath)})`
        return [title, beforeLine, afterLine, note?.trim()].filter(Boolean).join('\n') || '[Before/After]'
      }
      if (
        nativeWidget.nativeType === 'media-gallery' ||
        nativeWidget.nativeType === 'image-gallery' ||
        nativeWidget.nativeType === 'video-gallery'
      ) {
        const mediaItems = nativeWidget.media ?? [
          ...(nativeWidget.images ?? []),
          ...(nativeWidget.videos ?? []),
        ]
        const mediaLines = mediaItems
          .map(formatMediaItemLine)
          .filter((line): line is string => Boolean(line))
        return [title, ...mediaLines].filter(Boolean).join('\n') || '[Media Gallery]'
      }
    }
    const widgetTitle = resultTitle?.trim() || widgetTitleFromInput(block.input)?.trim() || 'Widget'
    return `[Widget: ${widgetTitle}]`
  }

  const app = block.app ?? (block.toolUseId ? grouped.toolAppMap.get(block.toolUseId) : undefined)
  if (app) {
    const appTitle =
      resultTitle?.trim() ||
      app.presentation?.toolTitle?.trim() ||
      app.toolDescriptor?.title?.trim() ||
      app.file?.name?.trim() ||
      block.toolSummary?.trim() ||
      app.toolName?.trim() ||
      'App'
    return `[App: ${appTitle}]`
  }

  const mcp = parseMcpToolName(block.toolName)
  if (mcp && MCP_APP_MCP_TOOL_NAMES.has(mcp.mcpToolName)) {
    const params = parseInputObject(block.input)
    const paramTitle =
      (typeof params?.toolName === 'string' && params.toolName.trim()) ||
      (typeof params?.serverName === 'string' && params.serverName.trim()) ||
      undefined
    const appTitle = resultTitle?.trim() || block.toolSummary?.trim() || paramTitle || mcp.mcpToolName
    return `[App: ${appTitle}]`
  }

  if (mcp && mcp.serverName === 'superone' && resolveMiniAppTool) {
    const params = parseInputObject(block.input)
    const resolved = params ? resolveMiniAppTool(mcp.mcpToolName, params) : null
    if (resolved) {
      const label = [resolved.appName, resolved.toolName].filter(Boolean).join(': ') || resultTitle?.trim() || block.toolSummary?.trim() || mcp.mcpToolName
      return `[App: ${label}]`
    }
  }

  return resultTitle?.trim() || block.toolSummary?.trim() || `[Tool: ${block.toolName}]`
}

function assignFallbackAndIds<T extends { kind: string; rawId: string }>(
  messageId: string,
  items: T[],
): Array<Omit<T, 'rawId'> & { segmentId: string; legacyMessageId?: string }> {
  const isSingle = items.length === 1
  let fallbackIndex = -1
  for (let i = items.length - 1; i >= 0; i--) {
    if (items[i]!.kind === 'prose') {
      fallbackIndex = i
      break
    }
  }
  if (fallbackIndex === -1 && items.length > 0) {
    fallbackIndex = items.length - 1
  }

  return items.map((item, index) => {
    const { rawId, ...rest } = item
    const segmentId = isSingle ? messageId : rawId
    const legacyMessageId = segmentId !== messageId && index === fallbackIndex ? messageId : undefined
    return {
      ...rest,
      segmentId,
      ...(legacyMessageId ? { legacyMessageId } : {}),
    }
  })
}

export function buildBotDmSegments(options: BuildBotDmSegmentsOptions): BotSegmentItem[] {
  const { messageId, content, grouped, resolveMarkdown, resolveMiniAppTool } = options
  type DraftItem =
    | {
        kind: 'markdown'
        proseKind: 'prose' | 'standalone'
        rawId: string
        key: string
        segment: MarkdownSegment
      }
    | {
        kind: 'tool'
        proseKind: 'tool'
        rawId: string
        key: string
        block: BotToolUseBlock
        summaryText: string
      }

  const drafts: DraftItem[] = []
  let pendingTexts: string[] = []
  let textRunIndex = 0
  let toolIndex = 0

  const flushTexts = () => {
    if (pendingTexts.length === 0) return
    const merged = pendingTexts.join('\n\n')
    pendingTexts = []
    const resolved = resolveMarkdown ? resolveMarkdown(merged) : merged
    const segments = splitMarkdownProseSegments(resolved)
    const runIndex = textRunIndex++
    segments.forEach((segment, segIndex) => {
      drafts.push({
        kind: 'markdown',
        proseKind: segment.kind,
        rawId: `${messageId}::seg:${runIndex}:${segIndex}`,
        key: `md-${runIndex}-${segIndex}`,
        segment,
      })
    })
  }

  content.forEach((block) => {
    if (block.type === 'text') {
      if (block.text.trim()) {
        pendingTexts.push(block.text)
      }
      return
    }
    if (
      block.type === 'tool_use' &&
      isBotRichUiToolBlock(block, grouped.toolAppMap, grouped.toolResultMap, resolveMiniAppTool)
    ) {
      flushTexts()
      const idx = toolIndex++
      const toolKey = block.toolUseId ?? `idx-${idx}`
      drafts.push({
        kind: 'tool',
        proseKind: 'tool',
        rawId: `${messageId}::tool:${toolKey}`,
        key: block.toolUseId ?? `tool-${idx}`,
        block,
        summaryText: summarizeBotToolSegment(block, grouped, resolveMiniAppTool),
      })
    }
  })

  flushTexts()

  const resolved = assignFallbackAndIds(
    messageId,
    drafts.map((d) => ({ ...d, kind: d.proseKind, itemKind: d.kind })),
  )

  return resolved.map((entry): BotSegmentItem => {
    if (entry.itemKind === 'markdown') {
      const md = entry as unknown as {
        segmentId: string
        legacyMessageId?: string
        key: string
        segment: MarkdownSegment
      }
      const isProse = md.segment.kind === 'prose'
      return {
        kind: 'markdown',
        segmentId: md.segmentId,
        ...(md.legacyMessageId ? { legacyMessageId: md.legacyMessageId } : {}),
        key: md.key,
        segment: md.segment,
        copyText: md.segment.text,
        quoteText: md.segment.text,
        forwardContent: md.segment.text,
        speakText: isProse ? md.segment.text : undefined,
        excerpt: md.segment.text,
      }
    }
    const tool = entry as unknown as {
      segmentId: string
      legacyMessageId?: string
      key: string
      block: BotToolUseBlock
      summaryText: string
    }
    return {
      kind: 'tool',
      segmentId: tool.segmentId,
      ...(tool.legacyMessageId ? { legacyMessageId: tool.legacyMessageId } : {}),
      key: tool.key,
      block: tool.block,
      copyText: tool.summaryText,
      quoteText: tool.summaryText,
      forwardContent: tool.summaryText,
      speakText: undefined,
      excerpt: tool.summaryText,
    }
  })
}

export function buildRoomBotSegments(
  messageId: string,
  shownMarkdown: string,
  rawMarkdown?: string,
): BotRoomSegmentItem[] {
  const segments = splitMarkdownProseSegments(shownMarkdown)
  if (segments.length === 0) return []
  const rawSegments = rawMarkdown !== undefined ? splitMarkdownProseSegments(rawMarkdown) : null
  const useRaw = rawSegments !== null && rawSegments.length === segments.length
  const resolved = assignFallbackAndIds(
    messageId,
    segments.map((segment, segIndex) => ({
      kind: segment.kind,
      rawId: `${messageId}::seg:0:${segIndex}`,
      text: segment.text,
      actionText: useRaw ? rawSegments[segIndex]!.text : segment.text,
    })),
  )
  return resolved.map((seg) => ({
    segmentId: seg.segmentId,
    ...(seg.legacyMessageId ? { legacyMessageId: seg.legacyMessageId } : {}),
    kind: seg.kind,
    text: seg.text,
    copyText: seg.actionText,
    quoteText: seg.actionText,
    forwardContent: seg.actionText,
    speakText: seg.kind === 'prose' ? seg.actionText : undefined,
    excerpt: seg.actionText,
  }))
}

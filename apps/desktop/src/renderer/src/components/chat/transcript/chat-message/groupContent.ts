import { useMemo, useRef } from 'react'
import type { ContentBlock } from '@superone/shared/agent-types'
import type { MiniAppEntry } from '@superone/shared/miniapp-types'
import { resolveMiniAppToolIdentity } from '@/lib/miniapp-tool-identity'
import { isHiddenToolBlock, parseMcpToolName } from '@superone/chat-view/presenters/tool-display'
import { isSubagentToolName } from '../../subagent/subagent-utils'
import { isWorkflowSmokeCheck } from '@superone/chat-view/presenters/workflow-utils'
import {
  groupContentPresenter,
  type GroupContentPorts,
  type GroupContentResult,
  type GroupedContent,
} from '@superone/chat-view/presenters/groupContent'

function createDesktopGroupContentPorts(apps: MiniAppEntry[]): GroupContentPorts {
  return {
    isHiddenToolBlock,
    isSubagentToolName,
    isWorkflowSmokeCheck,
    resolveAppTool(toolName, input) {
      const mcp = parseMcpToolName(toolName)
      if (!mcp || mcp.serverName !== 'superone') return null

      let params: Record<string, unknown> = {}
      try {
        const parsed = JSON.parse(input)
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) params = parsed
      } catch {
        // Streaming tool input can be incomplete; it is not groupable yet.
      }

      const resolved = resolveMiniAppToolIdentity(mcp.mcpToolName, params, apps)
      if (!resolved) return null
      return {
        appId: resolved.appId,
        groupable: resolved.toolDef?.groupable === true,
        standalone: resolved.toolDef?.standalone === true,
      }
    },
  }
}

const groupedContentCache = new WeakMap<ContentBlock[], { apps: MiniAppEntry[]; result: GroupContentResult }>()

export function groupContent(
  content: ContentBlock[],
  apps: MiniAppEntry[],
  previous?: GroupedContent,
): GroupContentResult {
  const cached = groupedContentCache.get(content)
  if (cached && cached.apps === apps) return cached.result
  const result = groupContentPresenter(content, createDesktopGroupContentPorts(apps), previous)
  groupedContentCache.set(content, { apps, result })
  return result
}

/** A turn's grouping, carried from one streamed delta to the next. */
export function useGroupedContent(content: ContentBlock[] | null, apps: MiniAppEntry[]): GroupContentResult | null {
  // Identity cache: the last grouping lets a delta swap one block instead of regrouping the turn.
  const last = useRef<GroupedContent & { apps: MiniAppEntry[] } | null>(null)
  return useMemo(() => {
    if (!content) return null
    /* eslint-disable react-hooks/refs -- memo-only cache; the grouping is a pure function of content and apps, the ref only preserves identities */
    const result = groupContent(content, apps, last.current?.apps === apps ? last.current : undefined)
    last.current = { content, apps, result }
    /* eslint-enable react-hooks/refs */
    return result
  }, [content, apps])
}

export type { GroupContentResult, RenderSegment } from '@superone/chat-view/presenters/groupContent'

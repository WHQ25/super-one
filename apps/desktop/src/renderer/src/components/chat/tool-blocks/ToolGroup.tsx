import type { ReactElement } from 'react'
import type { ContentBlock } from '@superone/shared/agent-types'
import { ToolBlock } from './ToolBlock'
import { getToolVerb } from '@superone/chat-view/presenters/tool-display'
import {
  ToolGroupPresenter,
  type ToolGroupToolUse,
} from '@superone/chat-view/presenters/ToolGroup'

export interface ToolGroupProps {
  blocks: ContentBlock[]
  sealed?: boolean
}

function renderDesktopTool(block: ToolGroupToolUse, index: number): ReactElement {
  return (
    <ToolBlock
      key={index}
      app={block.app}
      suggestedTask={block.suggestedTask}
      toolName={block.toolName}
      toolUseId={block.toolUseId}
      input={block.input}
      toolSummary={block.toolSummary}
      status={block.status}
      elapsedSeconds={block.elapsedSeconds}
      startedAt={block.startedAt}
      remoteDetail={block.remoteDetail}
    />
  )
}

/** Desktop adapter for the host-agnostic ToolGroup presenter. */
export function ToolGroup({ blocks, sealed = false }: ToolGroupProps) {
  return (
    <ToolGroupPresenter
      blocks={blocks}
      sealed={sealed}
      getToolVerb={getToolVerb}
      renderTool={(block, index) => renderDesktopTool({ ...block, app: blocks.findLast((value): value is Extract<ContentBlock, { type: 'tool_result' }> => value.type === 'tool_result' && value.toolUseId === block.toolUseId && !!value.app)?.app ?? block.app }, index)}
    />
  )
}

export { ToolGroupPresenter, generateToolGroupSummary } from '@superone/chat-view/presenters/ToolGroup'
export type { ToolGroupPresenterProps, ToolGroupToolUse } from '@superone/chat-view/presenters/ToolGroup'

import { useEffect, useMemo } from 'react'
import { useActiveSession, useChatStore } from '@/stores/chat'
import { getSubagentColorClasses } from '@superone/chat-view/presenters/subagent-colors'
import { type SubagentColorClasses } from '@superone/chat-view/presenters/SubagentBlock'

/**
 * The card's color from the session's subagent pool, drawn on first mount.
 * The image generator's fixed color overrides the draw.
 */
export function useSubagentColors(toolUseId: string, isImageGenerator = false): SubagentColorClasses {
  const colorIndex = useActiveSession((state) => state.subagentColors[toolUseId])
  useEffect(() => {
    useChatStore.getState().assignSubagentColor(toolUseId)
  }, [toolUseId])
  return useMemo(() => getSubagentColorClasses(colorIndex, isImageGenerator), [colorIndex, isImageGenerator])
}

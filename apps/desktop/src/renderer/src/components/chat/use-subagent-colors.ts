import { useEffect, useMemo } from 'react'
import { useActiveSession, useChatStore } from '@/stores/chat'
import { getSubagentColorClasses, type SubagentColorClasses } from './subagent-colors'

/** The card's color from the session's subagent pool, drawn on first mount. */
export function useSubagentColors(toolUseId: string): SubagentColorClasses {
  const colorIndex = useActiveSession((state) => state.subagentColors[toolUseId])
  useEffect(() => {
    useChatStore.getState().assignSubagentColor(toolUseId)
  }, [toolUseId])
  return useMemo(() => getSubagentColorClasses(colorIndex), [colorIndex])
}

import { useContext, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react'
import { boundedToolAppAttachment, type ToolAppAttachment } from '@superone/shared/mcp-apps'
import { useChatStore, useSessionScope } from '@/stores/chat'
import type { McpAppDesktopApi, McpAppRoute } from '@/lib/mcp-apps/desktop-executor'
import { useMcpAppLayout } from '@/stores/mcp-app-layout'
import { McpAppTranscriptRetention } from './transcript-retention'

/** Transcript attachment. The persistent host owns its document and bridge. */
export interface McpAppViewProps {
  app: ToolAppAttachment
  route?: McpAppRoute
  api?: McpAppDesktopApi
  title?: string
  toolName?: string
  details?: ReactNode
}
export default function McpAppView({ app: rawApp, route: explicitRoute, api: explicitApi, title, toolName, details }: McpAppViewProps) {
  const app = useMemo(() => boundedToolAppAttachment(rawApp, true), [rawApp])
  const scope = useSessionScope()
  const projectPath = useChatStore(state => Object.entries(state.projectSessions).find(([, project]) => !!project._sessions[app.binding.session])?.[0])
  const scopeSessionId = scope?.sessionId
  const scopeProjectPath = scope?.projectPath
  const session = app.binding.session
  const route = useMemo(() => explicitRoute ?? { projectPath: scopeSessionId === session && scopeProjectPath !== undefined ? scopeProjectPath : projectPath ?? '', sessionId: session }, [explicitRoute, scopeSessionId, scopeProjectPath, projectPath, session])
  const api = explicitApi ?? window.environment
  const row = useRef<HTMLDivElement>(null)
  const retention = useContext(McpAppTranscriptRetention)
  useLayoutEffect(() => useMcpAppLayout.getState().claim({ app, route, api, title, toolName, details, retention, row: row.current }), [app, route, api, title, toolName, details, retention])
  return <div ref={row} className="min-w-0" data-mcp-app-view={app.appInstanceId} />
}

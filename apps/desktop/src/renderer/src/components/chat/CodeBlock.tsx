import { lazy, useCallback, useMemo, type ReactNode } from 'react'
import { SlotChain } from '@superone/ui-slots/react'
import { PluginSlotErrorBoundary } from '@/lib/ui-slots'
import { projectSessionKey } from '@superone/shared/remote-resource-key'
import { useSessionScope } from '@/stores/chat-store/session-scope'
import { useActiveSession, useChatStore } from '@/stores/chat'
import { useTerminalStore } from '@/stores/terminal'
import { terminalCreateSessionId } from '@/hooks/useTerminalSync'
import { isBotDmSession, useBotForProject } from '@/components/bots/use-active-bot'
import type { CodeHighlighterPlugin } from '@streamdown/code'
import { tryCopy } from '@/lib/clipboard'
import { useIsDark } from '@/hooks/use-is-dark'
import { codePluginLight } from './code-plugins'
import { useCodeBlockProject } from './code-block-project-scope'
import { highlightRhai, isRhaiLanguage } from './rhai-highlight'
import {
  HighlightedCodeBlockPresenter,
  createStreamdownCodeComponentPresenter,
  type HighlightedCodeBlockPresenterPorts,
  type HighlightResult,
  type StreamdownCodePresenterPorts,
} from '@superone/chat-view/presenters/CodeBlock'

const MermaidBlock = lazy(() => import('./MermaidBlock').then((module) => ({ default: module.MermaidBlock })))

export { InlineCode } from '@superone/chat-view/presenters/CodeBlock'

export interface HighlightedCodeBlockProps {
  code: string
  language: string
  codePlugin: CodeHighlighterPlugin
  isComplete?: boolean
}

function runRhaiHighlighter(
  code: string,
  themes: readonly unknown[],
  callback: (result: HighlightResult) => void,
): HighlightResult | null {
  return highlightRhai(
    code,
    themes as [string | { name?: string }, string | { name?: string }],
    callback,
  )
}

export function HighlightedCodeBlock(props: HighlightedCodeBlockProps) {
  const isDark = useIsDark()
  const scope = useSessionScope()
  const markdownProject = useCodeBlockProject()
  const activeProject = useChatStore(s => s.activeProject)
  const activeSessionId = useActiveSession(s => s._activeSessionId)
  const projectPath = scope?.projectPath ?? markdownProject ?? activeProject
  const sessionId = scope?.sessionId ?? activeSessionId
  const activeBot = useBotForProject(projectPath)
  const isBotDm = isBotDmSession(activeBot, sessionId, scope)
  const runBash = useCallback(async (bashScript: string) => {
    if (!projectPath) return
    // Chat passes the session so the pty cwd is that session's workspace.
    // A block outside chat has no session and stays on its own project path.
    const chatSessionId = scope?.sessionId
    const owned = chatSessionId
      ? useChatStore.getState().projectSessions[projectPath]?._sessions[chatSessionId]?.hostSessionOwned === true
      : false
    const terminalSessionId = terminalCreateSessionId(projectPath, chatSessionId, owned)
    const item = await window.terminal.create({
      projectPath,
      title: 'Shell',
      bashScript,
      ...(terminalSessionId ? { sessionId: terminalSessionId } : {}),
      ...(isBotDm ? { cwd: '~' } : {}),
    })
    const terminal = useTerminalStore.getState()
    terminal.upsertTab(projectPath, item, true)
    terminal.setOpen(sessionId ? projectSessionKey(projectPath, sessionId) : null, true)
  }, [projectPath, scope?.sessionId, sessionId, isBotDm])
  const ports = useMemo<HighlightedCodeBlockPresenterPorts>(() => ({
    isDark,
    lightCodePlugin: codePluginLight,
    copyText: tryCopy,
    isRhaiLanguage,
    highlightRhai: runRhaiHighlighter,
  }), [isDark])

  return <HighlightedCodeBlockPresenter {...props} ports={ports} runBash={projectPath ? runBash : null} />
}

function CodeFenceSlotWrapper({
  kind,
  code,
  language,
  isComplete,
  fallback,
}: {
  kind: 'code' | 'mermaid'
  code: string
  language: string
  isComplete: boolean
  fallback: () => ReactNode
}) {
  return (
    <PluginSlotErrorBoundary resetKey={`${kind}:${language}:${code.length}`} fallback={fallback}>
      <SlotChain
        name="chat.markdown.fence"
        props={{ kind, code, language, isComplete }}
        fallback={fallback}
      />
    </PluginSlotErrorBoundary>
  )
}

const desktopStreamdownCodePorts: StreamdownCodePresenterPorts = {
  renderHighlightedCode: (props) => (
    <CodeFenceSlotWrapper
      kind="code"
      code={props.code}
      language={props.language}
      isComplete={props.isComplete ?? true}
      fallback={() => <HighlightedCodeBlock {...props} />}
    />
  ),
  renderMermaid: (props) => (
    <CodeFenceSlotWrapper
      kind="mermaid"
      code={props.code}
      language="mermaid"
      isComplete={props.isComplete}
      fallback={() => <MermaidBlock {...props} />}
    />
  ),
}

export function createStreamdownCodeComponent(codePlugin: CodeHighlighterPlugin) {
  return createStreamdownCodeComponentPresenter(codePlugin, desktopStreamdownCodePorts)
}

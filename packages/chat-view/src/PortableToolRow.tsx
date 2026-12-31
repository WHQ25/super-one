import { useContext, useMemo, useState, type ReactNode } from 'react'
import { FileIcon } from '@superone/ui/components/icons/file-icon'
import { requestNative, requestNativeAsync } from './bridge'
import { stripLegacyCommandEcho } from './codex-command-detail'
import { NativeWebLink, PortableMarkdown } from './PortableMarkdown'
import { PortableFilesPreviewer } from './PortableFilesPreviewer'
import { PortableGeneratedMediaGallery } from './PortableMediaGalleries'
import { PortableBeforeAfter } from './PortableBeforeAfter'
import { PortableNativeGallery } from './PortableNativeGallery'
import { PortableWidgetBlock } from './PortableWidgetBlock'
import { NativeViewBlock } from './native-view/NativeViewBlock'
import { isGalleryPayload, parsePortableNativeWidgetResult } from './portable-native-widget'
import { resolveWidgetCall } from '@superone/shared/generative-ui/widget-data'
import { PortableTurnContext } from './portable-turn-context'
import { isAskUserQuestionToolName, isSuperoneMcpServerName } from '@superone/shared/tool-ui'
import { parseMcpToolName, parseToolInput } from './presenters/tool-display'
import {
  AskUserQuestionBlockPresenter,
  isAskUserQuestionDismissed,
} from './presenters/AskUserQuestionResult'
import { resolveMcpServerIconFromMap } from '@superone/shared/mcp-server-icon'
import {
  GenericToolRowPresenter,
  type GenericToolRowPorts,
  type GenericToolRowProps,
} from './presenters/GenericToolRow'
import { AppToolBlockPresenter } from './presenters/AppToolBlock'
import { FileChipShell } from './presenters/FileChipShell'
import { AnsiText } from './presenters/ansi'
import { ToolIcon } from './presenters/ToolIcon'
import { WidgetToolRow, widgetTitleFromInput } from './presenters/WidgetToolRow'
import { BotTaskSuggestionCard } from './presenters/BotTaskSuggestionCard'
import { SuggestedTaskCard } from './presenters/SuggestedTaskCard'
import type { SuggestedTaskState } from '@superone/shared/suggested-task'
import { BashTerminalPresenter } from './presenters/BashTerminalPresenter'
import { bashToolDisplay } from './presenters/bash-tool-display'
import type { BashEditToolUse } from '@superone/shared/bash-edit-diff'
import { PortableFileDiff } from './PortableFileDiff'
import { tryPrettifyJson } from './presenters/tool-block-utils'
import { InputRequestToolRow } from './presenters/InputRequestToolRow'
import type { BashEditDiff, QuestionPreviewFormat } from '@superone/shared/agent-types'

/**
 * File name chip that hands the path to the native host instead of opening a desktop tab.
 * The chrome and the file-type icon are the desktop's, so a tool row reads the same on
 * both surfaces; only the tap target differs: the phone previews the file in place
 * (`previewFile`), the way the desktop opens it in a tab.
 */
export function PortableFileChip({ name, title, filePath, className }: { name: string; title: string; filePath: string; className?: string }) {
  return (
    <FileChipShell
      icon={<FileIcon name={filePath.split(/[/\\]/).pop() || name} size={12} />}
      name={name}
      title={title}
      className={className}
      onClick={(e) => { e.stopPropagation(); requestNative('previewFile', { path: filePath }) }}
    />
  )
}

function PortableJson({ text }: { text: string }) {
  const pretty = useMemo(() => tryPrettifyJson(text) ?? text, [text])
  return (
    <pre className="max-h-60 overflow-auto rounded bg-background/70 px-2 py-1.5 font-mono text-xs leading-relaxed text-muted-foreground whitespace-pre-wrap break-all">
      {pretty}
    </pre>
  )
}

function noRemoteOutputFile(): Promise<string> {
  // Bash output files live on the desktop's disk; the phone only ever has the
  // truncated tail the transport already delivered.
  return Promise.resolve('')
}

/**
 * The desktop's terminal row, fed from the transport instead of the live output store.
 * `bash_result` carries only the truncated output; the presenter renders the command separately.
 * This is what
 * the presenter falls back to when there is no streaming snapshot.
 */
function PortableBashTool({
  toolUseId,
  startedAt,
  input,
  toolSummary,
  result,
  status,
  isError,
  bashEditDiff,
  allowExpand,
  onExpandedChange,
  detailStatus,
  onDetailRetry,
}: {
  toolUseId?: string
  startedAt?: number
  input: string
  toolSummary?: string
  result?: string
  status?: 'streaming' | 'complete'
  isError?: boolean
  bashEditDiff?: BashEditDiff
  allowExpand: boolean
  onExpandedChange?: (expanded: boolean) => void
  detailStatus?: string
  onDetailRetry?: () => void
}) {
  const { pendingPermission } = useContext(PortableTurnContext)
  const params = useMemo(() => {
    try {
      const parsed = JSON.parse(input) as Record<string, unknown>
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
    } catch { return {} as Record<string, unknown> }
  }, [input])
  const bash = bashToolDisplay(params, toolSummary)
  const { command } = bash
  const output = result === undefined ? result : stripLegacyCommandEcho(command, result)
  const isDenied = Boolean(output?.startsWith('[denied] '))
  const isPendingPermission = Boolean(pendingPermission
    && (pendingPermission.toolUseId ? pendingPermission.toolUseId === toolUseId : pendingPermission.toolName === 'Bash'))
  return (
    <BashTerminalPresenter
      toolUseId={toolUseId ?? ''}
      startedAt={startedAt}
      {...bash}
      fallbackResult={isDenied ? undefined : output}
      bashOutput={status === 'streaming' && !isDenied && !isPendingPermission
        ? { content: output ?? '', finished: false }
        : undefined}
      isStreaming={status === 'streaming'}
      isDenied={isDenied}
      isError={isError}
      allowExpand={allowExpand}
      isPendingPermission={isPendingPermission}
      onExpandedChange={onExpandedChange}
      detailStatus={detailStatus}
      onDetailRetry={onDetailRetry}
      readOutputFile={noRemoteOutputFile}
      readOutputMore={noRemoteOutputFile}
      renderAnsiText={(text) => <AnsiText text={text} />}
      bashEditDiff={bashEditDiff}
      renderFileTool={renderPortableBashEditTool}
    />
  )
}

/**
 * A file the Bash command changed, as the Edit / Write / Delete row a direct edit
 * gets. The phone's diff body reads `toolDiff`, not the params, so it is derived
 * here from the synthesized input (unified hunks, or `+` rows for a new file).
 */
function renderPortableBashEditTool(row: BashEditToolUse): ReactNode {
  let toolDiff: string | undefined
  try {
    const params = JSON.parse(row.input) as Record<string, unknown>
    toolDiff = row.toolName === 'Write'
      ? String(params.content ?? '').replace(/\n$/, '').split('\n').map((line) => `+${line}`).join('\n') || undefined
      : typeof params.diff === 'string' ? params.diff : undefined
  } catch {
    toolDiff = undefined
  }
  return <PortableToolRow toolName={row.toolName} toolUseId={row.toolUseId} input={row.input} status="complete" toolDiff={toolDiff} />
}

/**
 * Mini-app tool card for the phone. The app's own WebView renderers are desktop-only —
 * they need the mini-app host process — so this always draws the shared header card, and
 * names the app by its id because manifests never leave the desktop.
 */
function parseMiniAppIdentity(input: string): { appId: string; tool: string } | null {
  try {
    const parsed = JSON.parse(input) as Record<string, unknown>
    const appId = typeof parsed?.appId === 'string' ? parsed.appId : ''
    const tool = typeof parsed?.tool === 'string' ? parsed.tool : ''
    return appId && tool ? { appId, tool } : null
  } catch { return null }
}

function PortableMiniAppTool({
  identity,
  result,
  status,
  allowExpand,
}: {
  identity: { appId: string; tool: string }
  result?: string
  status?: 'streaming' | 'complete'
  allowExpand: boolean
}) {
  const isStreaming = status === 'streaming'
  return (
    <AppToolBlockPresenter
      icon={<ToolIcon icon="plug" className="size-3 shrink-0 text-muted-foreground" />}
      appName={identity.appId}
      toolText={identity.tool.replace(/_/g, ' ')}
      summary=""
      isStreaming={isStreaming}
      expandable={allowExpand && Boolean(result) && !isStreaming}
      result={result}
      renderJson={(text) => <PortableJson text={text} />}
    />
  )
}

/**
 * The desktop's light "paper" for an option's HTML (`.ask-html-preview`): the
 * model writes these fragments for a white page, so they stay readable in a
 * dark theme.
 */
const QUESTION_HTML_PAPER = 'html{background:#f1f5f9;color:#1a202c;color-scheme:light}'
  // The desktop's fragment inherits the form's `text-xs`; a frame starts from 16px.
  + 'body{margin:0;padding:20px;display:flex;justify-content:center;align-items:flex-start;font:12px/16px system-ui,-apple-system,sans-serif}'
  + ':is(img,video,canvas,svg,table){max-width:100%;height:auto}table{border-collapse:collapse}a{color:#2563eb;text-decoration:underline}'

/**
 * An option's HTML in a frame that runs no script. Same-origin only so the
 * host can read its height: with no script inside, the frame can do nothing
 * with it. The form's container caps and scrolls it, as on the desktop.
 */
function QuestionHtmlFrame({ content }: { content: string }) {
  const [height, setHeight] = useState(160)
  return (
    <iframe
      title="Preview"
      sandbox="allow-same-origin"
      srcDoc={`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>${QUESTION_HTML_PAPER}</style>${content}`}
      onLoad={(event) => {
        // The body, not the root: a root is never shorter than the frame it fills.
        const body = event.currentTarget.contentDocument?.body
        if (body) setHeight(Math.ceil(body.getBoundingClientRect().height))
      }}
      style={{ height }}
      className="block w-full border-0"
    />
  )
}

/** An option's preview: Markdown in the transcript's renderer, HTML on paper in a frame. */
export function PortableQuestionPreview({ content, format, scheme: own }: { content: string; format: QuestionPreviewFormat; scheme?: 'light' | 'dark' }) {
  const turn = useContext(PortableTurnContext)
  const scheme = own ?? turn.scheme
  if (format === 'html') return <QuestionHtmlFrame key={content} content={content} />
  return <PortableMarkdown text={content} isStreaming={false} scheme={scheme} />
}

function PortableArtifactLink({ url, label }: { url: string; label: string }) {
  const { scheme } = useContext(PortableTurnContext)
  return <NativeWebLink href={url} scheme={scheme}>{label}</NativeWebLink>
}

/**
 * WebView half of the shared tool row. Everything platform-bound is answered here; the
 * row itself — icon, label, summary, deltas, expansion — is the same code the desktop runs.
 */
const PORTABLE_TOOL_ROW_PORTS: GenericToolRowPorts = {
  // The phone has no project checkout, so paths shorten against `$HOME` only.
  cwd: '',
  homedir: '',
  stallLevel: 'normal',
  preferSentSummary: true,
  renderFileChip: (props) => <PortableFileChip {...props} />,
  renderFileDiff: (props) => <PortableFileDiff {...props} />,
  renderArtifactLink: (props) => <PortableArtifactLink {...props} />,
  renderCount: (value) => <>{value}</>,
  renderJson: (text) => <PortableJson text={text} />,
  // Option previews arrive as markdown or as an HTML fragment the WebView will not eval.
  renderQuestionPreview: (preview) => <PortableQuestionPreview {...preview} />,
}

export type PortableToolRowProps = Omit<GenericToolRowProps, 'ports' | 'allowExpand' | 'autoExpandFileDiffs'>
  & {
    /** When the call opened (`tool_use.startedAt`); anchors a running row's timer. */
    startedAt?: number
    allowExpand?: boolean
    /** A row inside a subagent's card, which stays a summary: a widget call keeps its tool row. */
    inSubagent?: boolean
    suggestedTask?: SuggestedTaskState
  }

/** The brand icon of the MCP server behind a tool, when the host knows one. */
export function useMcpToolIconSrc(toolName: string): string | undefined {
  const { mcpIcons } = useContext(PortableTurnContext)
  return useMemo(() => {
    const info = parseMcpToolName(toolName)
    return info ? resolveMcpServerIconFromMap(info.serverName, mcpIcons) : undefined
  }, [mcpIcons, toolName])
}

export function PortableToolRow({ allowExpand = true, inSubagent = false, ...props }: PortableToolRowProps) {
  const mcpInfo = parseMcpToolName(props.toolName)
  const superoneToolName = mcpInfo && isSuperoneMcpServerName(mcpInfo.serverName) ? mcpInfo.mcpToolName : null
  const miniApp = useMemo(
    () => (superoneToolName === 'miniapp_call' ? parseMiniAppIdentity(props.input) : null),
    [superoneToolName, props.input],
  )
  const isWidgetTool = superoneToolName === 'widget_show'
  const nativeWidget = useMemo(
    () => (isWidgetTool ? parsePortableNativeWidgetResult(props.result) : null),
    [isWidgetTool, props.result],
  )
  // The phone resolves a code widget as the desktop does: `shouldKeepRemoteToolInput`
  // keeps the whole input, which is what a short result leaves to draw from. It shows
  // nothing until the call settles, so a partial input never becomes a preview here.
  const settled = props.status !== 'streaming'
  const codeWidget = useMemo(
    () => (isWidgetTool && !nativeWidget && settled ? resolveWidgetCall(props.input, props.result, true) : null),
    [isWidgetTool, nativeWidget, settled, props.input, props.result],
  )
  const mcpIconSrc = useMcpToolIconSrc(props.toolName)
  const ports = useMemo<GenericToolRowPorts>(
    () => ({ ...PORTABLE_TOOL_ROW_PORTS, mcpIconSrc }),
    [mcpIconSrc],
  )
  if (superoneToolName === 'composer_request') {
    let title: string | undefined
    try { const parsed = JSON.parse(props.input); title = typeof parsed?.title === 'string' ? parsed.title : undefined } catch { /* projected or partial input */ }
    return <InputRequestToolRow title={title} result={props.result} streaming={props.status === 'streaming'} isError={props.isError} />
  }
  const isDenied = Boolean(props.result?.startsWith('[denied] '))
  if (isAskUserQuestionToolName(props.toolName)) {
    const cleanResult = isDenied && props.result ? props.result.slice('[denied] '.length) : props.result
    const isQuestionDismissed = isAskUserQuestionDismissed(cleanResult, isDenied)
    const isStreaming = props.status === 'streaming'
    if (isStreaming || (!props.isError && !isDenied) || isQuestionDismissed) {
      return (
        <AskUserQuestionBlockPresenter
          params={parseToolInput(props.input, 'AskUserQuestion')}
          result={cleanResult}
          toolUseId={props.toolUseId}
          isStreaming={isStreaming}
          isDenied={isDenied}
          elapsedSeconds={props.elapsedSeconds}
          allowExpand={allowExpand && !inSubagent}
          renderPreview={ports.renderQuestionPreview}
        />
      )
    }
  }
  // Like the desktop's subagent card, the phone's never mounts a widget. Denied and failed
  // calls keep the ordinary row: it is the only one that says why.
  if (isWidgetTool && inSubagent && !props.isError && !isDenied) {
    return <WidgetToolRow title={widgetTitleFromInput(props.input)} streaming={props.status === 'streaming'} />
  }
  // Dispatch on the native type, never on "it parsed": the gallery draws images or videos and
  // would show a previewer payload as an empty video strip. An unknown native type keeps the
  // ordinary tool row, which is the only one that can still say what the call was.
  if (nativeWidget && props.status !== 'streaming' && !props.isError) {
    if (isGalleryPayload(nativeWidget)) return <PortableNativeGallery payload={nativeWidget} toolUseId={props.toolUseId} />
    if (nativeWidget.nativeType === 'files-previewer') return <PortableFilesPreviewer payload={nativeWidget} toolUseId={props.toolUseId} />
    if (nativeWidget.nativeType === 'media-gallery' && nativeWidget.media) {
      return (
        <div className="my-2" data-native-widget="media-gallery" data-tool-use-id={props.toolUseId}>
          <PortableGeneratedMediaGallery items={nativeWidget.media} title={nativeWidget.title || undefined} hideHeader />
        </div>
      )
    }
    if (nativeWidget.nativeType === 'before-after' && nativeWidget.beforeAfter) {
      return (
        <PortableBeforeAfter
          spec={nativeWidget.beforeAfter}
          title={nativeWidget.title || undefined}
          toolUseId={props.toolUseId}
        />
      )
    }
    if (nativeWidget.nativeType === 'view' && nativeWidget.view) {
      return (
        <NativeViewBlock
          title={nativeWidget.title || 'view'}
          view={nativeWidget.view}
          toolUseId={props.toolUseId}
          onSendPrompt={(text) => requestNative('setDraft', { text })}
          onOpenLink={(url) => requestNative('openLink', { url })}
        />
      )
    }
    if (nativeWidget.nativeType === 'task-suggestion' && nativeWidget.taskSuggestion) {
      if (nativeWidget.taskSuggestion.homeBound && nativeWidget.taskSuggestion.botId) {
        return <PortableBotTaskSuggestionCard spec={nativeWidget.taskSuggestion} />
      }
      const spec = nativeWidget.taskSuggestion
      const taskId = spec.taskId ?? spec.suggestionId
      return (
        <PortableOrdinaryTaskSuggestionCard
          spec={spec}
          taskId={taskId}
          toolSummary={props.toolSummary}
          state={props.suggestedTask}
          isStreaming={false}
          isError={props.isError}
          isDenied={isDenied}
        />
      )
    }
  }
  if (codeWidget && !props.isError && !isDenied) return <PortableWidgetBlock data={codeWidget} toolUseId={props.toolUseId} />
  // The phone never receives the streamed input (`tool_input_delta` stays on the desktop),
  // so it holds this row until the call settles instead of drawing a partial widget.
  if (isWidgetTool && props.status === 'streaming') return <WidgetToolRow streaming />
  // A projection that lost the appId cannot name the call, so it falls through to the
  // shared row rather than rendering a card with no identity.
  if (superoneToolName === 'miniapp_call' && miniApp) {
    return (
      <PortableMiniAppTool
        identity={miniApp}
        result={props.result}
        status={props.status}
        allowExpand={allowExpand}
      />
    )
  }

  if (props.toolName === 'Bash') {
    return (
      <PortableBashTool
        toolUseId={props.toolUseId}
        startedAt={props.startedAt}
        input={props.input}
        toolSummary={props.toolSummary}
        result={props.result}
        status={props.status}
        isError={props.isError}
        bashEditDiff={props.bashEditDiff}
        allowExpand={allowExpand}
        onExpandedChange={props.onExpandedChange}
        detailStatus={props.detailStatus}
        onDetailRetry={props.onDetailRetry}
      />
    )
  }
  return (
    <GenericToolRowPresenter
      {...props}
      allowExpand={allowExpand}
      autoExpandFileDiffs={false}
      ports={ports}
    />
  )
}

function PortableBotTaskSuggestionCard({ spec }: { spec: import('@superone/shared/generative-ui/native-widgets').TaskSuggestionSpec }) {
  const { scheme } = useContext(PortableTurnContext)
  return (
    <BotTaskSuggestionCard
      spec={spec}
      onLaunch={spec.homeBound && spec.botId ? async (item) => {
        await requestNativeAsync('launchBotHomeSuggestion', {
          suggestionId: item.suggestionId,
          botId: item.botId,
        })
      } : undefined}
      renderMarkdown={(content) => <PortableMarkdown text={content} isStreaming={false} scheme={scheme} />}
    />
  )
}

function PortableOrdinaryTaskSuggestionCard({
  spec,
  taskId,
  toolSummary,
  state,
  isStreaming,
  isError,
  isDenied,
}: {
  spec: import('@superone/shared/generative-ui/native-widgets').TaskSuggestionSpec
  taskId: string
  toolSummary?: string
  state?: SuggestedTaskState
  isStreaming?: boolean
  isError?: boolean
  isDenied?: boolean
}) {
  const { scheme } = useContext(PortableTurnContext)
  return (
    <SuggestedTaskCard
      params={{
        title: spec.title,
        tldr: spec.tldr,
        prompt: spec.prompt,
        ...(spec.cwd ? { cwd: spec.cwd } : {}),
      }}
      toolSummary={toolSummary}
      state={state}
      isStreaming={isStreaming}
      isError={isError}
      isDenied={isDenied}
      actions={taskId ? { launch: async () => { await requestNativeAsync('launchSuggestedTask', { taskId }) } } : undefined}
      renderMarkdown={(content) => <PortableMarkdown text={content} isStreaming={false} scheme={scheme} />}
    />
  )
}

export { stripLegacyCommandEcho }

import { useTranscriptState } from '@superone/ui/lib/chat/transcript-state'
import type { McpAppPresentation } from '@superone/shared/mcp-apps'
import { mcpAppPresentationIcon } from '@superone/shared/mcp-apps-metadata'
import { useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Ban, ChevronRight, TriangleAlert } from 'lucide-react'
import { cn } from '@superone/ui/lib/utils'
import { AskUserQuestionResultPresenter } from './AskUserQuestionResult'
import { parseArtifactList, resolveArtifactLink } from './artifact-link'
import { ArtifactListResult, SINGLE_LINE_LINK_CLASS, type RenderArtifactLink } from './ArtifactListResult'
import { ResourceLinksResult } from './ResourceLinksResult'
import { getStallColor, type StallLevel } from './stall-color'
import { ToolBrandIcon } from './ToolIcon'
import { ToolErrorText, ToolName } from './ToolRow'
import {
  coordinationToolBody,
  formatReadMeta,
  getToolDisplay,
  getToolLabel,
  getToolVerb,
  parseMcpToolName,
  parseToolInput,
} from './tool-display'
import {
  computeLineDelta,
  computeStreamingEditDelta,
  extractToolError,
  unwrapMcpResultText,
} from './tool-block-utils'
import { grokAutoClassifierDenyText } from './grok-auto-deny'
import { isWorkflowSmokeCheck } from './workflow-utils'
import type { RemoteDiffTokens } from './remote-diff'
import type { BashEditDiff, McpResourceLink, QuestionPreviewFormat } from '@superone/shared/agent-types'
import { normalizeTranscriptTool } from '@superone/shared/tool-ui'
import { isPatchToolCall, isPatchToolName, patchFileToolUse, type PatchToolFile } from '@superone/shared/patch-tool'
import { CodeExecutionToolRow, PatchToolRow } from './NativeCodeToolRow'

const DIFF_TOOLS = new Set(['Edit', 'Write', 'FileChange'])
const FILE_PATH_TOOLS = new Set(['Read', 'Edit', 'Write', 'NotebookEdit', 'FileChange', 'Delete'])
const RESULT_PREVIEW_LINES = 10
const SCROLLABLE_RESULT_MAX_H = 'max-h-60'

export interface FileChipPortProps {
  name: string
  title: string
  filePath: string
  className?: string
}

export interface FileDiffPresenterProps {
  toolName: 'Edit' | 'Write' | 'FileChange'
  params: Record<string, unknown>
  isStreaming: boolean
  useCanvasEdit: boolean
  /**
   * Prefixed diff precomputed by the host for surfaces that never receive the edited bodies,
   * including a desktop viewing a remote session.
   */
  toolDiff?: string
  toolDiffTokens?: RemoteDiffTokens
}

/**
 * Host-supplied pieces of the shared row. Everything here is either platform-bound
 * (opening a file, a syntax-highlighted diff, sanitized HTML) or optional chrome the
 * WebView deliberately renders plainer than the desktop does.
 */
export interface GenericToolRowPorts {
  cwd: string
  homedir: string
  streamingInputPreview?: Record<string, unknown>
  mcpIconSrc?: string
  stallLevel: StallLevel
  /**
   * Prefer the summary the sender computed over the one derived from the input.
   * A remote surface has no checkout, so `shortenPath` cannot shorten anything and the
   * derived summary would print an absolute path where the desktop prints a relative one —
   * but the desktop already sent the shortened string as `toolSummary`.
   */
  preferSentSummary?: boolean
  renderFileChip: (props: FileChipPortProps) => ReactNode
  renderFileDiff: (props: FileDiffPresenterProps) => ReactNode
  /** The web link an Artifact row names, drawn as the host's chat markdown link (favicon, preview). */
  renderArtifactLink: RenderArtifactLink
  /** Line-delta counter; the desktop animates it, the phone prints it. */
  renderCount: (value: number) => ReactNode
  renderJson: (text: string) => ReactNode
  renderQuestionPreview: (props: { content: string; format: QuestionPreviewFormat }) => ReactNode
}

export interface GenericToolRowProps {
  presentation?: McpAppPresentation
  hasDeferredDetails?: boolean
  /**
   * The call's own state and its one action (an MCP App that is loading or waits for
   * Activate, say), at the row's right edge before the elapsed time. Taps on it never
   * toggle the row.
   */
  trailing?: ReactNode
  /** Opens with its details shown, as when the user asked for them from elsewhere. */
  defaultExpanded?: boolean
  onDetailRetry?: () => void
  detailStatus?: string
  onExpandedChange?: (expanded: boolean) => void
  toolName: string
  toolUseId?: string
  /**
   * File this tool touched, when the caller already knows it. A remote surface
   * receives tools with `input` stripped, so the path cannot be parsed back out
   * of the params — the sender forwards it here instead, the same bargain as
   * `preferSentSummary` and `toolDiff`.
   */
  filePath?: string
  input: string
  toolSummary?: string
  status?: 'streaming' | 'complete'
  elapsedSeconds?: number
  result?: string
  isError?: boolean
  /** Precomputed edit metadata — the only diff source a remote surface has. */
  toolDiff?: string
  toolDiffTokens?: RemoteDiffTokens
  toolLineDelta?: { added: number; removed: number }
  /** Artifact only: the title of the page the result names. */
  resultTitle?: string
  /** Files an MCP result returned by reference, listed under the header. */
  resourceLinks?: McpResourceLink[]
  /** Bash only: the working-tree diff the command produced (see BashTerminalPresenter). */
  bashEditDiff?: BashEditDiff
  autoExpand?: boolean
  allowExpand: boolean
  defaultAutoExpand?: boolean
  autoExpandFileDiffs: boolean
  ports: GenericToolRowPorts
}

/** Full output in a fixed-height scroll area (no nested expand). */
function ScrollableToolResult({ text }: { text: string }) {
  return (
    <div
      className={cn(
        'overflow-auto rounded bg-background/70 px-2 py-1.5 font-mono text-xs leading-relaxed text-muted-foreground whitespace-pre-wrap',
        SCROLLABLE_RESULT_MAX_H,
      )}
    >
      {text}
    </div>
  )
}

/** Truncated tool output with secondary expand for long results. */
function ToolResult({ text, cacheKey }: { text: string; cacheKey: string }) {
  const { t } = useTranslation()
  const lines = text.split('\n')
  const isLong = lines.length > RESULT_PREVIEW_LINES
  const [showAll, setShowAll] = useTranscriptState(`tool-result-${cacheKey}`, false)
  const hiddenCount = lines.length - RESULT_PREVIEW_LINES

  const visibleText = showAll || !isLong ? text : lines.slice(0, RESULT_PREVIEW_LINES).join('\n')

  return (
    <div>
      <div className="overflow-x-auto rounded bg-background/70 px-2 py-1.5 font-mono text-xs leading-relaxed text-muted-foreground whitespace-pre-wrap">
        {visibleText}
      </div>
      {isLong && (
        <button
          onClick={(e) => { e.stopPropagation(); setShowAll((s) => !s) }}
          className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
        >
          <ChevronRight className={cn('size-3 shrink-0 transition-transform duration-200', showAll && 'rotate-90')} />
          {showAll ? t('chat.toolBlock.collapse') : t('chat.toolBlock.moreLines', { count: hiddenCount })}
        </button>
      )}
    </div>
  )
}

/**
 * The tool row every surface falls back to once the specialized families have had their
 * turn: icon, name, summary, file chip, line delta, elapsed, and the expandable body.
 *
 * It reads only the block fields the phone already receives, so the WebView renders the
 * same row the desktop does — the differences live entirely in `ports`.
 */
export function GenericToolRowPresenter(props: GenericToolRowProps) {
  if (props.status === 'streaming' && props.ports.streamingInputPreview) {
    props = { ...props, input: JSON.stringify(props.ports.streamingInputPreview) }
  }
  if (isPatchToolName(props.toolName)) return renderPatchRow(props)
  if (props.toolName === 'CodeExecution') return <CodeExecutionToolRow {...props} />
  // Old turns retain wire names. Require their input shape so a Grok `execute`
  // shell alias or an unrelated Edit call cannot turn into a Code Mode/patch row.
  if (props.toolName === 'execute' || props.toolName === 'Edit') {
    const params = parseToolInput(props.input, props.toolName)
    if (props.toolName === 'execute' && (typeof params.code === 'string' || params.language === 'JavaScript')) return <CodeExecutionToolRow {...props} />
    if (isPatchToolCall(props.toolName, params)) return renderPatchRow(props)
  }
  return <GenericToolRow {...props} />
}

function renderPatchRow(props: GenericToolRowProps) {
  return <PatchToolRow {...props} renderFileTool={(file, index) => <PatchFileRow file={file} index={index} parent={props} />} />
}

/** The native per-file row used by Bash, with patch source rather than a working-tree snapshot. */
function PatchFileRow({ file, index, parent }: { file: PatchToolFile; index: number; parent: GenericToolRowProps }) {
  const row = useMemo(() => patchFileToolUse(parent.toolUseId ?? '', index, file), [parent.toolUseId, index, file])
  const ports = useMemo(() => ({
    ...parent.ports,
    streamingInputPreview: undefined,
    renderFileChip: file.movePath ? (props: FileChipPortProps) => <>
      {parent.ports.renderFileChip({ name: file.path.split('/').pop() ?? file.path, title: file.path, filePath: file.path })}
      <span className="text-muted-foreground">→</span>
      {parent.ports.renderFileChip(props)}
    </> : parent.ports.renderFileChip,
  }), [parent.ports, file.movePath, file.path])
  return <GenericToolRow
    toolName={row.toolName} toolUseId={row.toolUseId} input={row.input} filePath={row.filePath}
    toolDiff={file.diff} toolLineDelta={{ added: file.added, removed: file.removed }}
    status={parent.status ?? 'complete'} allowExpand={parent.allowExpand}
    autoExpandFileDiffs={parent.autoExpandFileDiffs} ports={ports}
  />
}

function GenericToolRow({
  presentation,
  hasDeferredDetails,
  trailing,
  defaultExpanded,
  detailStatus,
  onDetailRetry,
  onExpandedChange,
  toolName: rawToolName,
  toolUseId,
  filePath,
  input,
  toolSummary,
  status,
  elapsedSeconds,
  result,
  isError,
  toolDiff,
  toolDiffTokens,
  toolLineDelta,
  resultTitle,
  resourceLinks,
  autoExpand,
  allowExpand,
  defaultAutoExpand,
  autoExpandFileDiffs,
  ports,
}: GenericToolRowProps) {
  const { t } = useTranslation()
  // Saved OpenCode Skill calls predate live name normalization. Do not apply
  // all Grok aliases here: OpenCode's `execute` is code mode, not a Bash call.
  const toolName = rawToolName === 'skill' ? 'Skill' : rawToolName
  const shouldAutoExpandDiff = allowExpand && (autoExpand ?? defaultAutoExpand ?? autoExpandFileDiffs)
  const parsedParams = useMemo(() => parseToolInput(input, toolName), [input, toolName])
  const isStreaming = status === 'streaming'
  const params = useMemo(() => isStreaming && ports.streamingInputPreview
    ? normalizeTranscriptTool(toolName, ports.streamingInputPreview).input
    : parsedParams, [isStreaming, ports.streamingInputPreview, toolName, parsedParams])
  const display = useMemo(() => getToolDisplay(toolName, params, ports.cwd, ports.homedir), [toolName, params, ports.cwd, ports.homedir])
  const mcpInfo = parseMcpToolName(toolName)
  const isMcp = mcpInfo !== null
  const fileToolPath = FILE_PATH_TOOLS.has(toolName)
    ? String(params.file_path ?? params.notebook_path ?? filePath ?? '')
    : ''
  const fileToolName = fileToolPath ? fileToolPath.split('/').pop() || '' : ''

  const autoDeny = isError ? grokAutoClassifierDenyText(result) : null
  const prefixedDenied = !!result && result.startsWith('[denied] ')
  const isDenied = prefixedDenied || autoDeny != null
  const rawResult = prefixedDenied ? result.slice('[denied] '.length) : result
  const cleanResult = useMemo(
    () => (isMcp && rawResult ? unwrapMcpResultText(rawResult) : rawResult),
    [isMcp, rawResult],
  )
  const artifactLink = useMemo(
    () => (toolName === 'Artifact' ? resolveArtifactLink(params, isDenied ? null : cleanResult, resultTitle) : null),
    [toolName, params, isDenied, cleanResult, resultTitle],
  )
  const artifactList = useMemo(
    () => (toolName === 'Artifact' && params.action === 'list' && !isDenied && !isError && cleanResult ? parseArtifactList(cleanResult) : null),
    [toolName, params.action, isDenied, isError, cleanResult],
  )
  const deniedFeedback = autoDeny
    ?? (isDenied && cleanResult && cleanResult !== 'User denied permission' ? cleanResult : '')

  const lineDelta = useMemo(() => {
    if (isDenied || isError) return null
    if (isStreaming && toolName === 'Edit' && 'new_string' in params) {
      return computeStreamingEditDelta(String(params.old_string ?? ''), String(params.new_string ?? ''))
    }
    return computeLineDelta(toolName, params) ?? toolLineDelta ?? null
  }, [toolName, params, isDenied, isError, isStreaming, toolLineDelta])
  const hasStreamingDiffContent = DIFF_TOOLS.has(toolName) && isStreaming && (
    toolName === 'Edit'
      ? String(params.new_string ?? '').length > 0 || String(params.old_string ?? '').length > 0
      : toolName === 'Write'
        ? String(params.content ?? '').length > 0
        : String(params.diff ?? '').length > 0
  )
  const hasCompleteDiff = DIFF_TOOLS.has(toolName) && !isStreaming && !isDenied && !isError && (
    Boolean(toolDiff)
      || (toolName === 'FileChange'
        ? String(params.diff ?? '').length > 0
        // A Bash edit row the CLI listed without hunks carries only the path.
        : Object.keys(params).some((key) => key !== 'file_path'))
  )
  const hasDiff = hasCompleteDiff || hasStreamingDiffContent
  const [expanded, setExpanded, restored] = useTranscriptState(`tool-${toolUseId ?? toolName}`, defaultExpanded ?? false)
  useEffect(() => { onExpandedChange?.(expanded) }, [expanded, onExpandedChange])
  const gridRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    if (!restored && DIFF_TOOLS.has(toolName) && hasDiff && shouldAutoExpandDiff) {
      setExpanded(true)
      const grid = gridRef.current
      if (grid && !isStreaming) {
        grid.style.transition = 'none'
        requestAnimationFrame(() => { grid.style.transition = '' })
      }
    }
  }, [isStreaming, hasDiff, toolName, shouldAutoExpandDiff, restored, setExpanded])

  const previousError = useRef(isError)
  useLayoutEffect(() => {
    if (isError && (!restored || !previousError.current)) setExpanded(false)
    previousError.current = isError
  }, [isError, restored, setExpanded])

  // A dismissed question arrives as a permission deny (`[denied] …` + is_error), but it is an
  // ordinary outcome, not a refusal: the whole row keeps the default chrome and only the badge says so.
  const isQuestionDismissed = toolName === 'AskUserQuestion' && !!result && (isDenied || result.includes('dismissed'))
  const showDenied = isDenied && !isQuestionDismissed
  const showError = !!isError && !showDenied && !isQuestionDismissed
  // The reason a call was denied sits at the bottom of the expanded row, as a failure's does.
  const showDeniedFeedback = showDenied && !!deniedFeedback
  // These rows never draw their result, so a deferred detail has nothing to open either.
  const drawsResult = toolName !== 'Read' && toolName !== 'Skill' && toolName !== 'AskUserQuestion'
  const resultText = useMemo(() => coordinationToolBody(toolName, params, cleanResult) ?? cleanResult, [toolName, params, cleanResult])
  const hasResult = !!resultText && drawsResult && (hasDeferredDetails || (!isStreaming && !isDenied))
  const hasQA = toolName === 'AskUserQuestion' && !!cleanResult && !isStreaming && !isQuestionDismissed
  const expandable = allowExpand && ((hasDeferredDetails && drawsResult) || hasDiff || hasResult || hasQA || showDeniedFeedback || (showError && !!cleanResult))

  // Prefer parsed input summary; fall back to ACP/main toolSummary (Grok title / raw_output).
  // Remote surfaces invert that — see `preferSentSummary`.
  const sentSummary = toolSummary?.trim() ?? ''
  const summary = (ports.preferSentSummary
    ? (sentSummary || display.summary)
    : (display.summary || sentSummary))
    || (!isMcp && toolName !== 'Skill' && display.icon === 'wrench' && input.length > 0
      ? (input.length > 80 ? input.slice(0, 80) + '…' : input)
      : '')

  // One identity per header. A titled publish would print its title twice.
  // AskUserQuestion's name is already "Asked N question(s)"; the chip would
  // repeat that count, or on the phone (preferSentSummary) the harness title
  // ("Ask: …") beside the question the row body already shows.
  const headerSummary = toolName === 'AskUserQuestion' || (artifactLink && summary === artifactLink.label)
    ? ''
    : summary

  const displayName = mcpInfo
    ? <>{presentation?.serverTitle ?? mcpInfo.serverName}<span className="text-muted-foreground"> · </span>{presentation?.toolTitle ?? mcpInfo.mcpToolName.replace(/_/g, ' ')}</>
    : toolName === 'Workflow' && isWorkflowSmokeCheck(params)
      ? 'Smoke check'
      : getToolLabel(toolName)

  return (
    <div
      // The row's identity in the DOM. Both hosts key screenshots, e2e locators
      // and event-trace lookups off it, so it has to survive here rather than be
      // re-added by each caller.
      data-tool-use-id={toolUseId}
      className={cn(
        'tool-node my-0.5 min-w-0 rounded transition-colors',
        showDenied ? 'denied bg-error/10' : showError ? 'errored bg-warning/10' : 'bg-muted/20',
        expandable && 'cursor-pointer',
        expandable && (showDenied ? 'hover:bg-error/20' : showError ? 'hover:bg-warning/20' : 'hover:bg-muted/40')
      )}
    >
      <div
        // The row's clickable surface. It stays a div rather than a button
        // because it contains the file chip, and a button inside a button is
        // invalid — so the class is what gives it a stable handle.
        className="tool-node-header flex min-w-0 items-center gap-1.5 px-2 py-1.5 text-xs"
        onClick={expandable ? () => setExpanded((e) => !e) : undefined}
      >
        {showDenied ? (
          <Ban className="size-3 shrink-0 text-error" />
        ) : showError ? (
          <TriangleAlert className="size-3 shrink-0 text-warning" />
        ) : (
          // A tool with a glyph of its own (widgets, devices) keeps it rather than the server's brand.
          <ToolBrandIcon src={isMcp && display.icon === 'mcp' ? mcpAppPresentationIcon(presentation) ?? ports.mcpIconSrc : undefined} alt={mcpInfo?.serverName ?? ''} icon={display.icon} />
        )}
        <ToolName
          streaming={isStreaming}
          tone={showDenied ? 'denied' : showError ? 'error' : 'default'}
          // The state's action must stay tappable on a narrow row; the name gives way.
          className={trailing ? 'min-w-0 shrink truncate' : undefined}
        >
          {isStreaming
            ? toolName === 'Bash' ? t('chat.toolBlock.running') : <>{getToolVerb(toolName)}…</>
            : toolName === 'AskUserQuestion' ? `Asked${display.summary ? ` ${display.summary}` : ''}` : displayName}
        </ToolName>
        {isQuestionDismissed ? (
          <span className="shrink-0 rounded bg-muted px-1 py-px text-xs text-muted-foreground">{t('chat.toolBlock.dismissed')}</span>
        ) : isDenied ? (
          <>
            {fileToolName ? (
              ports.renderFileChip({ name: fileToolName, title: display.summary, filePath: fileToolPath })
            ) : summary ? (
              <span className="min-w-0 truncate text-muted-foreground">{summary}</span>
            ) : null}
            <span className="shrink-0 rounded bg-error/20 px-1 py-px text-xs text-error">{t('chat.toolBlock.denied')}</span>
          </>
        ) : isError ? (
          <>
            {fileToolName ? (
              ports.renderFileChip({ name: fileToolName, title: display.summary, filePath: fileToolPath })
            ) : summary ? (
              <span className="min-w-0 truncate text-muted-foreground">{summary}</span>
            ) : null}
            <span className="shrink-0 rounded bg-warning/20 px-1 py-px text-xs text-warning">{t('chat.toolBlock.error')}</span>
          </>
        ) : fileToolName ? (
          <>
            {ports.renderFileChip({ name: fileToolName, title: display.summary, filePath: fileToolPath })}
            {toolName === 'Read' && formatReadMeta(params) && (
              <span className="shrink-0 whitespace-nowrap text-muted-foreground">{formatReadMeta(params)}</span>
            )}
          </>
        ) : headerSummary ? (
          <span className="min-w-0 truncate text-muted-foreground">{headerSummary}</span>
        ) : null}
        {!isDenied && !isError && artifactLink && (
          // The link stays on one line (its favicon body otherwise wraps), and a click
          // on it — or inside its portalled preview card — opens it without toggling the row.
          <span className={SINGLE_LINE_LINK_CLASS} onClick={(e) => e.stopPropagation()}>
            {ports.renderArtifactLink(artifactLink)}
          </span>
        )}
        {lineDelta && (lineDelta.added > 0 || lineDelta.removed > 0) && (
          <span className="shrink-0 text-xs tabular-nums">
            {lineDelta.added > 0 && (
              <span className="inline-flex items-baseline text-success">
                +{ports.renderCount(lineDelta.added)}
              </span>
            )}
            {lineDelta.added > 0 && lineDelta.removed > 0 && <span className="text-muted-foreground/50"> </span>}
            {lineDelta.removed > 0 && (
              <span className="inline-flex items-baseline text-error">
                -{ports.renderCount(lineDelta.removed)}
              </span>
            )}
          </span>
        )}
        {trailing && (
          // Capped so a long state truncates before the tool's name does.
          <span className="ml-auto flex max-w-[60%] items-center gap-1.5 text-muted-foreground" onClick={(event) => event.stopPropagation()}>
            {trailing}
          </span>
        )}
        {isStreaming && elapsedSeconds != null && elapsedSeconds >= 1 && (
          <span className={cn(!trailing && 'ml-auto', 'shrink-0 transition-colors duration-500', getStallColor(ports.stallLevel))}>{Math.round(elapsedSeconds)}s</span>
        )}
        {expandable && (
          <ChevronRight
            className={cn(!trailing && 'ml-auto', 'size-3 shrink-0 text-muted-foreground transition-transform duration-200', expanded && 'rotate-90')}
          />
        )}
      </div>

      {!isDenied && !isError && resourceLinks?.length ? (
        <ResourceLinksResult links={resourceLinks} renderFileChip={ports.renderFileChip} renderLink={ports.renderArtifactLink} />
      ) : null}

      {expandable && (
        <div
          ref={gridRef}
          className="grid transition-[grid-template-rows] duration-200 ease-out"
          style={{ gridTemplateRows: expanded ? '1fr' : '0fr' }}
        >
          <div className="overflow-hidden">
            <div className="px-2 pb-1.5">
              {expanded && (
                <>
                  {detailStatus && <div role="status" className="text-xs text-muted-foreground">{detailStatus}{onDetailRetry && <button type="button" className="ml-2 underline" onClick={onDetailRetry}>{t('common.retry')}</button>}</div>}
                  {/* Header already names the call; dumping the same args as JSON repeats it. */}
                  {hasDeferredDetails && input !== '{}' && !DIFF_TOOLS.has(toolName) && toolName !== 'NotebookEdit' && !summary && (
                    <div className="mb-2">{ports.renderJson(input)}</div>
                  )}
                  {DIFF_TOOLS.has(toolName) && ports.renderFileDiff({
                    toolName: toolName as FileDiffPresenterProps['toolName'],
                    params,
                    isStreaming,
                    useCanvasEdit: toolName === 'Edit'
                      && isStreaming
                      && (String(params.old_string ?? '') || String(params.new_string ?? '')) !== '',
                    toolDiff,
                    toolDiffTokens,
                  })}
                  {showError && cleanResult && (
                    <div className="text-xs text-warning/90">{extractToolError(cleanResult)}</div>
                  )}
                  {showDeniedFeedback && <ToolErrorText className="text-error/70">{deniedFeedback}</ToolErrorText>}
                  {hasResult && !isError && (!hasDiff || toolName === 'FileChange') && (
                    <div onClick={(e) => e.stopPropagation()}>
                      {artifactList ? (
                        <ArtifactListResult lines={artifactList} renderLink={ports.renderArtifactLink} />
                      ) : isMcp ? (
                        ports.renderJson(cleanResult!)
                      ) : toolName === 'LS' || toolName === 'ToolSearch' || toolName === 'SearchTools' ? (
                        <ScrollableToolResult text={cleanResult!} />
                      ) : (
                        <ToolResult text={resultText!} cacheKey={toolUseId ?? toolName} />
                      )}
                    </div>
                  )}
                  {hasQA && (
                    <div onClick={(e) => e.stopPropagation()}>
                      <AskUserQuestionResultPresenter
                        text={cleanResult!}
                        params={params}
                        renderPreview={ports.renderQuestionPreview}
                      />
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

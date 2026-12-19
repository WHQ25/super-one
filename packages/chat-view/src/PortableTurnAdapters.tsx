import { PortableSessionArchive } from './PortableSessionArchive'
import { PortableSessionLinkScope } from './portable-session-links'
import { PortableCodexCommand } from './PortableCodexCommand'
import { ModMessageScope } from './mod-ui/react'
import { DeferredInteractiveTool, isPortableInteractiveTool } from './DeferredInteractiveTool'
import { DeferredTool, DeferredDetailStatus, useDeferredToolDetail } from './DeferredTool'
import { useContext, useMemo, useState, type ReactNode } from 'react'
import type { ChatMessage, ContentBlock, ProcessFold } from '@superone/shared/agent-types'
import { applyDescriptionPersonaLabel, isSuperoneMcpServerName, parseMcpToolName } from '@superone/shared/tool-ui'
import { SUGGEST_TASK_TOOL_NAME, suggestedTaskIdFromResult } from '@superone/shared/suggested-task'
import { resolveMcpServerIconFromMap } from '@superone/shared/mcp-server-icon'
import { isRemoteToolHeader } from '@superone/shared/remote-tool-header'
import { mcpAppToolFailed } from '@superone/shared/mcp-apps'
import { isHiddenToolBlock } from './presenters/tool-display'
import { resolveMarkdownFileLinks } from './presenters/markdown-file-links'
import { FileText, ImageIcon } from 'lucide-react'
import { requestNative, requestNativeAsync } from './bridge'
import {
  PortableTurnContext,
  TurnMessageIdContext,
  type PendingPermission,
  type PortableTurnContextValue,
} from './portable-turn-context'
import { PortableMcpAppView } from './PortableMcpAppView'
import { PortablePlanActions } from './PortablePlanActions'
import { PortableMarkdown, PortableInsight, PlainCode } from './PortableMarkdown'
import { PortableToolRow } from './PortableToolRow'
import { TranscriptFoldPresenter, type TurnFoldPresenterProps } from './presenters/TranscriptFold'
import {
  TurnBodyPresenter,
  type TurnAppToolGroupPresenterProps,
  type TurnSubagentPresenterProps,
  type TurnToolGroupPresenterProps,
  type TurnToolPresenterProps,
  type TurnPlanApproval,
  type TurnPlanPresenterProps,
  type TurnBodyPresenterParts,
  type TurnBodyPresenterRuntime,
  type TurnTextPresenterProps,
  type TurnWorkflowPresenterProps,
} from './presenters/TurnBody'
import { buildCompactTurn, turnDisplayContent } from './presenters/turn-content'
import { parsedCommandFromBashInput } from '@superone/shared/codex-command-actions'
import { isPortablePinnedSegment, portableToolBlocks, PORTABLE_GROUP_PORTS } from '@superone/chat-core/turn-process/portable'
import { groupContentPresenter } from './presenters/groupContent'
import { DeferredReasoning } from './DeferredReasoning'
import { CodexPlanBlockPresenter } from './presenters/CodexPlanBlock'
import { EnterPlanModeBlock, ExitPlanModeBlockPresenter } from './presenters/PlanModeBlocks'
import { ImageGenToolBlockPresenter } from './presenters/ImageGenToolBlock'
import { VideoGenToolBlockPresenter } from './presenters/VideoGenToolBlock'
import { ListAgentsToolBlockPresenter } from './presenters/ListAgentsToolBlock'
import { AdvisorToolBlockPresenter } from './presenters/AdvisorToolBlock'
import { ADVISOR_TOOL_NAME } from '@superone/shared/claude-advisor'
import { renderAntigravityBuiltinToolBlock } from './presenters/AntigravityBuiltinToolBlocks'
import { ReportFindingsToolBlockPresenter } from './presenters/ReportFindingsToolBlock'
import {
  AutomationToolBlockPresenter,
  isAutomationToolName,
} from './presenters/AutomationToolBlock'
import {
  WebhookToolBlockPresenter,
  isWebhookToolName,
} from './presenters/WebhookToolBlock'
import { BotToolBlockPresenter, isBotToolName } from './presenters/BotToolBlock'
import { ConfigApplyBlockPresenter } from './presenters/ConfigApplyBlock'
import { MediaProvidersBlockPresenter } from './presenters/MediaProvidersBlock'
import {
  type SessionArchiveToolBlockPresenterProps,
  isSessionArchiveToolName,
} from './presenters/SessionArchiveToolBlock'
import {
  COLLAB_TOOLS,
  SessionCollabToolBlockPresenter,
} from './presenters/SessionCollabToolBlock'
import { SuggestedTaskCard } from './presenters/SuggestedTaskCard'
import {
  PortableBrowserTool,
  PortableComputerTool,
  PortableDeviceTool,
  PortableTerminalTool,
  portableBrowserOp,
  portableComputerOp,
  portableDeviceOp,
  portableTerminalOp,
} from './PortableInteractiveTools'
import {
  SubagentBlockPresenter,
  SubagentScrollArea,
  type SubagentMarkdownProps,
} from './presenters/SubagentBlock'
import { getSubagentColorClasses, portableSubagentColorIndex } from './presenters/subagent-colors'
import { subagentRecordedSeconds, subagentRunState } from './presenters/subagent-run-state'
import { summarizeClaudeProcess } from './presenters/turn-process-stats'
import { SetupMiniAppDevBlockPresenter } from './presenters/SetupMiniAppDevBlock'
import { SuperoneCompactToolRowPresenter } from './presenters/SuperoneCompactToolRow'
import { superoneToolDescriptor } from './presenters/superone-tool-display'
import { LAYOUT_CONTROL_TOOL_NAMES, LayoutControlToolRow } from './presenters/LayoutControlToolRow'
import { MCP_APP_MCP_TOOL_NAMES, McpAppToolsBlock } from './presenters/McpAppToolsBlock'
import { ToolGroupPresenter } from './presenters/ToolGroup'
import { WorkflowBlockPresenter } from './presenters/WorkflowBlock'
import { parseWorkflowLaunch, stripWorkflowNamePrefix, workflowToolTargetLabel } from './presenters/workflow-utils'
import { TurnDetailSection } from './TurnDetailSection'

/** Same pool and draw as the desktop store, keyed the way each card keys it there. */
function usePortableSubagentColors(key: string, isImageGenerator = false) {
  return useMemo(
    () => getSubagentColorClasses(key ? portableSubagentColorIndex(key) : undefined, isImageGenerator),
    [key, isImageGenerator],
  )
}

function parseRecord(value: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {}
  } catch {
    return {}
  }
}

function formatTokens(tokens: number): string {
  if (tokens < 1_000) return String(tokens)
  if (tokens < 1_000_000) return `${(tokens / 1_000).toFixed(tokens < 10_000 ? 1 : 0)}k`
  return `${(tokens / 1_000_000).toFixed(1)}m`
}



function toolResultMap(blocks: ContentBlock[]): Map<string, { result: string; isError: boolean }> {
  const results = new Map<string, { result: string; isError: boolean }>()
  for (const block of blocks) {
    if (block.type === 'tool_result') {
      results.set(block.toolUseId, { result: block.summary, isError: Boolean(block.isError) })
    } else if (block.type === 'bash_result' || block.type === 'todo_result') {
      results.set(block.toolUseId, { result: block.summary, isError: false })
    }
  }
  return results
}

function isPermissionPending(permission: PendingPermission, toolUseId?: string, toolName?: string): boolean {
  if (!permission) return false
  return permission.toolUseId ? permission.toolUseId === toolUseId : permission.toolName === toolName
}

function PortableText({ text, isStreaming, afterThinking, anchorId }: TurnTextPresenterProps) {
  const { scheme, projectPath } = useContext(PortableTurnContext)
  // Same pre-parse rewrite the desktop does. Without it a project-relative
  // citation never survives `rehype-harden` to reach the file chip.
  const resolved = useMemo(
    () => (projectPath ? resolveMarkdownFileLinks(text, projectPath) : text),
    [text, projectPath],
  )
  // An opened segment is a navigation target, addressed like the turn rows.
  return (
    <div data-turn-id={anchorId} className={afterThinking ? 'mt-1 after-thinking' : undefined}>
      <PortableMarkdown text={resolved} isStreaming={isStreaming} scheme={scheme} />
    </div>
  )
}

function PortableAdvisor(props: TurnToolPresenterProps) {
  const colors = usePortableSubagentColors(props.toolUseId ?? '')
  return (
    <AdvisorToolBlockPresenter
      toolUseId={props.toolUseId}
      input={props.input}
      result={props.result}
      isError={props.isError}
      status={props.status}
      startedAt={props.startedAt}
      elapsedSeconds={props.elapsedSeconds}
      colors={colors}
      formatTokens={formatTokens}
      Markdown={PortableCardMarkdown}
    />
  )
}

/** A subagent-style card's output (subagents, the Claude advisor). */
function PortableCardMarkdown({ text }: SubagentMarkdownProps) {
  return <PortableText text={text} isStreaming={false} />
}

function PortableInsightBlock({ title, content, isStreaming }: {
  title: string
  content: string
  isStreaming: boolean
}) {
  const { scheme } = useContext(PortableTurnContext)
  return <PortableInsight title={title} content={content} isStreaming={isStreaming} scheme={scheme} />
}

function PortableDocument({ name }: { name: string }) {
  return <FileText className="size-3 shrink-0" aria-label={name} />
}

/** A call whose server attached an MCP App shows its View in place of the row; a failed call keeps the row. */
function PortableClaudeTool(props: TurnToolPresenterProps) {
  const messageId = useContext(TurnMessageIdContext)
  const { toolName, toolUseId, input, result, liveOutput, exitCode, isError, status, remoteDetail } = props
  // A command with parsed actions (Codex) draws its read/search/list operations.
  const command = useMemo(() => toolName === 'Bash'
    ? parsedCommandFromBashInput(toolUseId ?? '', input, { output: result ?? liveOutput, exitCode, isError, running: status === 'streaming' })
    : null, [toolName, toolUseId, input, result, liveOutput, exitCode, isError, status])
  if (command) return <PortableCodexCommand item={remoteDetail ? { ...command, remoteDetail } : command} isStreaming={status === 'streaming'} />
  if (!props.app || !messageId || mcpAppToolFailed(props.app)) return <PortableClaudeToolRow {...props} />
  return (
    <PortableMcpAppView
      app={props.app}
      messageId={messageId}
      toolName={props.toolName}
      details={<PortableClaudeToolRow {...props} defaultExpanded />}
    />
  )
}

function PortableClaudeToolRow(props: TurnToolPresenterProps & { trailing?: ReactNode; defaultExpanded?: boolean }) {
  const { pendingPermission, mcpIcons } = useContext(PortableTurnContext)
  const brandIconSrc = resolveMcpServerIconFromMap('superone', mcpIcons)
  if (isPortableInteractiveTool(props.toolName, props.input)) return <DeferredInteractiveTool {...props} />
  if (props.remoteDetail) {
    // Dedicated presenters own their chrome — same contract as DeferredInteractiveTool
    // and PortableSubagent. Nesting them in DeferredTool painted a generic
    // `superone · session list` shell around the real row (Grok/Cursor/Claude on the phone).
    if (renderDedicatedTool(props, brandIconSrc) !== null) {
      return <DeferredDedicatedClaudeTool {...props} brandIconSrc={brandIconSrc} />
    }
    return <DeferredTool {...props} remoteDetail={props.remoteDetail} />
  }
  const dedicated = renderDedicatedTool(props, brandIconSrc)
  if (dedicated) return dedicated
  const awaitingPermission = isPermissionPending(pendingPermission, props.toolUseId, props.toolName)
  const row = <PortableToolRow {...props} result={props.result ?? props.liveOutput} presentation={props.app?.presentation} />
  // The desktop surfaces a pending approval as its own prompt block; the phone marks the row.
  return awaitingPermission
    ? <div data-permission-pending="true" className="rounded ring-1 ring-inset ring-primary/30">{row}</div>
    : row
}

/**
 * A dedicated presenter draws a projected header immediately and loads the
 * detail when opened. Tools whose visible UI needs the full result load it on
 * mount, painting the call's own status until it lands.
 */
function DeferredDedicatedClaudeTool({
  brandIconSrc,
  ...props
}: TurnToolPresenterProps & { brandIconSrc?: string }) {
  const complete = props.status !== 'streaming'
  const [expanded, setExpanded] = useState(false)
  const hasHeader = props.remoteHeader || isRemoteToolHeader(props.result)
  const { detail, text, error, status, retry } = useDeferredToolDetail(props.remoteDetail, !hasHeader || expanded, complete, props.toolUseId)
  const merged: TurnToolPresenterProps = { ...props, ...detail, remoteDetail: undefined }
  const pendingDetails = complete && !text ? <DeferredDetailStatus status={status} onRetry={retry} /> : undefined
  return (
    <>
      {renderDedicatedTool(merged, brandIconSrc, hasHeader ? { onExpandedChange: setExpanded, detailStatus: status, onDetailRetry: retry, pendingDetails } : undefined)}
      {!hasHeader && <DeferredDetailStatus status={error ? status : undefined} onRetry={retry} />}
    </>
  )
}

/**
 * Presenters that replace the generic tool row for a given tool. Returns `null` when the tool has
 * none and must render as `PortableToolRow`. The deferred path uses that answer to choose
 * `DeferredDedicatedClaudeTool` (own chrome) vs `DeferredTool` (generic row, result in-place).
 */
function renderDedicatedTool(props: TurnToolPresenterProps, brandIconSrc?: string, deferred?: SessionArchiveToolBlockPresenterProps['deferred']): ReactNode | null {
  const browserOp = portableBrowserOp(props.toolName, props.input)
  const computerOp = portableComputerOp(props.toolName)
  const deviceOp = portableDeviceOp(props.toolName)
  const terminalOp = portableTerminalOp(props.toolName)
  const mcpInfo = parseMcpToolName(props.toolName)
  const collabToolName = mcpInfo && isSuperoneMcpServerName(mcpInfo.serverName) ? mcpInfo.mcpToolName : null
  if (props.toolName === 'EnterPlanMode') return <EnterPlanModeBlock />
  if (props.toolName === 'ExitPlanMode') return <ExitPlanModeBlockPresenter result={props.result} />
  if (props.toolName === ADVISOR_TOOL_NAME) return <PortableAdvisor {...props} />
  if (props.toolName === 'ListAgents') {
    const isDenied = Boolean(props.result?.startsWith('[denied] '))
    return (
      <ListAgentsToolBlockPresenter
        result={isDenied ? undefined : props.result}
        isStreaming={props.status === 'streaming'}
        isError={props.isError}
        isDenied={isDenied}
      />
    )
  }
  const isDeniedCall = Boolean(props.result?.startsWith('[denied] '))
  const antigravityBuiltin = renderAntigravityBuiltinToolBlock({
    toolName: props.toolName,
    params: parseRecord(props.input),
    result: isDeniedCall ? props.result?.slice('[denied] '.length) : props.result,
    isStreaming: props.status === 'streaming',
    isError: props.isError,
    isDenied: isDeniedCall,
  })
  if (antigravityBuiltin) return antigravityBuiltin
  if (props.toolName === 'ReportFindings') {
    const isDenied = Boolean(props.result?.startsWith('[denied] '))
    return (
      <ReportFindingsToolBlockPresenter
        params={parseRecord(props.input)}
        isStreaming={props.status === 'streaming'}
        isError={props.isError}
        isDenied={isDenied}
        elapsedSeconds={props.elapsedSeconds}
        renderFile={(finding) => (
          <button
            type="button"
            className="max-w-56 truncate rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-primary"
            title={finding.line != null ? `${finding.file}:${finding.line}` : finding.file}
            onClick={() => requestNative('previewFile', { path: finding.file, ...(finding.line != null ? { line: finding.line } : {}) })}
            aria-label={`Open ${finding.file}`}
          >
            {finding.file.split('/').pop() || finding.file}
          </button>
        )}
      />
    )
  }
  if (collabToolName === SUGGEST_TASK_TOOL_NAME) {
    const isDenied = Boolean(props.result?.startsWith('[denied] '))
    const taskId = suggestedTaskIdFromResult(props.result)
    return (
      <SuggestedTaskCard
        params={parseRecord(props.input)}
        toolSummary={props.toolSummary}
        state={props.suggestedTask}
        isStreaming={props.status === 'streaming'}
        isError={props.isError}
        isDenied={isDenied}
        actions={taskId ? { launch: async () => { await requestNativeAsync('launchSuggestedTask', { taskId }) } } : undefined}
        renderMarkdown={(content) => <PortableText text={content} isStreaming={false} />}
      />
    )
  }
  if (collabToolName && COLLAB_TOOLS.has(collabToolName)) {
    const isDenied = Boolean(props.result?.startsWith('[denied] '))
    return (
      <SessionCollabToolBlockPresenter
        toolName={collabToolName}
        params={parseRecord(props.input)}
        result={isDenied ? props.result?.slice('[denied] '.length) : props.result}
        isStreaming={props.status === 'streaming'}
        isError={props.isError}
        isDenied={isDenied}
        renderMarkdown={(content) => <PortableText text={content} isStreaming={false} />}
        onExpandedChange={deferred?.onExpandedChange}
        pendingDetails={deferred?.pendingDetails}
      />
    )
  }
  if (collabToolName === 'media_list_providers') {
    const isDenied = Boolean(props.result?.startsWith('[denied] '))
    return (
      <MediaProvidersBlockPresenter
        result={isDenied ? null : props.result ?? null}
        isStreaming={props.status === 'streaming'}
        isError={props.isError}
        isDenied={isDenied}
      />
    )
  }
  if (collabToolName === 'config_apply') {
    const isDenied = Boolean(props.result?.startsWith('[denied] '))
    return (
      <ConfigApplyBlockPresenter
        params={parseRecord(props.input)}
        result={isDenied ? props.result?.slice('[denied] '.length) ?? null : props.result ?? null}
        isStreaming={props.status === 'streaming'}
        isError={Boolean(props.isError)}
        isDenied={isDenied}
        allowExpand
      />
    )
  }
  if (collabToolName && isSessionArchiveToolName(collabToolName)) {
    const isDenied = Boolean(props.result?.startsWith('[denied] '))
    return (
      <PortableSessionArchive
        deferred={deferred}
        toolName={collabToolName}
        params={parseRecord(props.input)}
        result={isDenied ? props.result?.slice('[denied] '.length) : props.result}
        isStreaming={props.status === 'streaming'}
        isError={props.isError}
        isDenied={isDenied}
      />
    )
  }
  if (collabToolName && isAutomationToolName(collabToolName)) {
    const isDenied = Boolean(props.result?.startsWith('[denied] '))
    return (
      <AutomationToolBlockPresenter
        toolName={collabToolName}
        params={parseRecord(props.input)}
        result={isDenied ? props.result?.slice('[denied] '.length) : props.result}
        isStreaming={props.status === 'streaming'}
        isError={props.isError}
        isDenied={isDenied}
      />
    )
  }
  if (collabToolName && isWebhookToolName(collabToolName)) {
    const isDenied = Boolean(props.result?.startsWith('[denied] '))
    return (
      <WebhookToolBlockPresenter
        toolName={collabToolName}
        params={parseRecord(props.input)}
        result={isDenied ? props.result?.slice('[denied] '.length) : props.result}
        isStreaming={props.status === 'streaming'}
        isError={props.isError}
        isDenied={isDenied}
      />
    )
  }
  if (collabToolName && isBotToolName(collabToolName)) {
    const isDenied = Boolean(props.result?.startsWith('[denied] '))
    return (
      <BotToolBlockPresenter
        toolName={collabToolName}
        params={parseRecord(props.input)}
        result={isDenied ? props.result?.slice('[denied] '.length) : props.result}
        isStreaming={props.status === 'streaming'}
        isError={props.isError}
        isDenied={isDenied}
      />
    )
  }
  if (collabToolName === 'miniapp_dev_setup') {
    const isDenied = Boolean(props.result?.startsWith('[denied] '))
    const params = parseRecord(props.input)
    return (
      <SetupMiniAppDevBlockPresenter
        appName={typeof params.name === 'string' ? params.name : ''}
        params={params}
        // The phone's tool_result is truncated at 200 chars, so a longer setup payload
        // parses to nothing and the card simply shows the fields the input already carries.
        result={props.status === 'streaming' || isDenied || !props.result ? null : parseRecord(props.result)}
        isStreaming={props.status === 'streaming'}
        isError={props.isError}
        isDenied={isDenied}
        allowExpand
      />
    )
  }
  if (collabToolName && LAYOUT_CONTROL_TOOL_NAMES.has(collabToolName)) {
    // The desktop's own layout; the phone only reports what changed there.
    const isDenied = Boolean(props.result?.startsWith('[denied] '))
    return (
      <LayoutControlToolRow
        mcpToolName={collabToolName}
        params={parseRecord(props.input)}
        result={props.result ?? null}
        isStreaming={props.status === 'streaming'}
        isError={props.isError}
        isDenied={isDenied}
      />
    )
  }
  if (collabToolName && MCP_APP_MCP_TOOL_NAMES.has(collabToolName)) {
    const isDenied = Boolean(props.result?.startsWith('[denied] '))
    const clean = isDenied ? props.result?.slice('[denied] '.length) : props.result
    return (
      <McpAppToolsBlock
        mcpToolName={collabToolName}
        params={parseRecord(props.input)}
        result={clean ?? null}
        toolSummary={props.toolSummary}
        isStreaming={props.status === 'streaming'}
        isError={props.isError}
        isDenied={isDenied}
        elapsedSeconds={props.elapsedSeconds}
      />
    )
  }
  // Every SuperOne tool whose UI is a verb and a subject. Placed after the richer
  // blocks above so a tool that has both keeps the richer one, and before the
  // browser/device families so it never shadows an op-driven row.
  if (collabToolName && superoneToolDescriptor(collabToolName)) {
    const isDenied = Boolean(props.result?.startsWith('[denied] '))
    return (
      <SuperoneCompactToolRowPresenter
        mcpToolName={collabToolName}
        params={parseRecord(props.input)}
        result={props.result ?? null}
        isStreaming={props.status === 'streaming'}
        isError={props.isError}
        isDenied={isDenied}
        brandIconSrc={brandIconSrc}
      />
    )
  }
  if (browserOp) {
    return (
      <PortableBrowserTool
        op={browserOp}
        input={props.input}
        result={props.result}
        toolSummary={props.toolSummary}
        isStreaming={props.status === 'streaming'}
        isError={props.isError}
      />
    )
  }
  if (computerOp) {
    return (
      <PortableComputerTool
        op={computerOp}
        input={props.input}
        result={props.result}
        toolSummary={props.toolSummary}
        isStreaming={props.status === 'streaming'}
        isError={props.isError}
      />
    )
  }
  if (deviceOp) {
    return (
      <PortableDeviceTool
        op={deviceOp}
        input={props.input}
        result={props.result}
        toolSummary={props.toolSummary}
        isStreaming={props.status === 'streaming'}
        isError={props.isError}
      />
    )
  }
  if (terminalOp) {
    return (
      <PortableTerminalTool
        op={terminalOp}
        input={props.input}
        result={props.result}
        toolSummary={props.toolSummary}
        isStreaming={props.status === 'streaming'}
        isError={props.isError}
      />
    )
  }
  if (isImageGenerationTool(props.toolName)) {
    return (
      <PortableImageGenTool
        input={props.input}
        result={props.result}
        isStreaming={props.status === 'streaming'}
        isError={props.isError}
      />
    )
  }
  if (isVideoGenerationTool(props.toolName) && !props.result?.startsWith('[denied] ')) {
    return (
      <PortableVideoGenTool
        input={props.input}
        result={props.result}
        isStreaming={props.status === 'streaming'}
        isError={props.isError}
      />
    )
  }
  return null
}

function isImageGenerationTool(toolName: string): boolean {
  const mcp = parseMcpToolName(toolName)
  return Boolean(mcp && isSuperoneMcpServerName(mcp.serverName) && mcp.mcpToolName === 'media_generate_image')
    || ['ImageGen', 'ImageEdit', 'image_gen', 'image_edit'].includes(toolName)
}

function isVideoGenerationTool(toolName: string): boolean {
  const mcp = parseMcpToolName(toolName)
  return Boolean(mcp && isSuperoneMcpServerName(mcp.serverName) && mcp.mcpToolName === 'media_generate_video')
    || ['ImageToVideo', 'ReferenceToVideo', 'image_to_video', 'reference_to_video'].includes(toolName)
}

function PortableImageGenTool({
  input,
  result,
  isStreaming,
  isError,
}: {
  input: string
  result?: string
  isStreaming: boolean
  isError?: boolean
}) {
  return (
    <ImageGenToolBlockPresenter
      params={parseRecord(input)}
      result={result}
      isStreaming={isStreaming}
      isError={isError}
      isDenied={Boolean(result?.startsWith('[denied] '))}
      renderReferenceImage={(path, label) => (
        <button
          key={path}
          type="button"
          className="flex w-16 flex-none flex-col items-center gap-1"
          onClick={() => requestNative('previewFile', { path })}
          aria-label={`Preview ${label}`}
        >
          <span className="flex size-16 items-center justify-center rounded-md border border-border bg-muted/30">
            <ImageIcon className="size-4 text-muted-foreground" />
          </span>
          <span className="max-w-16 truncate text-xs text-muted-foreground">{label}</span>
        </button>
      )}
    />
  )
}

function PortableVideoGenTool({
  input,
  result,
  isStreaming,
  isError,
}: {
  input: string
  result?: string
  isStreaming: boolean
  isError?: boolean
}) {
  const preview = (path: string, label: string) => (
    <button
      key={path}
      type="button"
      className="flex items-center gap-1.5 text-xs text-primary"
      onClick={() => requestNative('previewFile', { path })}
      aria-label={`Preview ${label}`}
    >
      <ImageIcon className="size-3.5" />
      <span className="max-w-48 truncate">{path.split('/').pop() || label}</span>
    </button>
  )
  return (
    <VideoGenToolBlockPresenter
      params={parseRecord(input)}
      result={result}
      isStreaming={isStreaming}
      isError={isError}
      renderImageRef={preview}
      renderFileRef={(path, label) => preview(path, label)}
    />
  )
}

function toolVerb(toolName: string): string {
  if (toolName === 'Read') return 'Reading'
  if (toolName === 'Glob' || toolName === 'Grep' || toolName === 'WebSearch') return 'Searching'
  if (toolName === 'WebFetch') return 'Fetching'
  return 'Running'
}

function PortableToolGroup({ blocks, sealed }: TurnToolGroupPresenterProps) {
  const results = useMemo(() => toolResultMap(blocks), [blocks])
  return (
    <ToolGroupPresenter
      blocks={blocks}
      sealed={sealed}
      getToolVerb={toolVerb}
      renderTool={(block, index) => {
        const result = results.get(block.toolUseId)
        return (
          <PortableClaudeTool
            key={`${block.toolUseId}-${index}`}
            remoteDetail={block.remoteDetail}
            toolName={block.toolName}
            toolUseId={block.toolUseId}
            input={block.input}
            toolSummary={block.toolSummary}
            status={block.status}
            elapsedSeconds={block.elapsedSeconds}
            startedAt={block.startedAt}
            result={result?.result}
            isError={result?.isError}
            toolDiff={block.toolDiff}
            toolDiffTokens={block.toolDiffTokens}
            toolLineDelta={block.toolLineDelta}
          />
        )
      }}
    />
  )
}

function PortableAppToolGroup({ blocks, sealed }: TurnAppToolGroupPresenterProps) {
  return <PortableToolGroup blocks={blocks} sealed={sealed} />
}

function portableTaskInput(input: string, toolSummary?: string) {
  const params = parseRecord(input)
  // A progressive projection keeps the header fields but drops `prompt` once the
  // input passes the size cap; older shells blanked it all and left only the
  // agent-written description as `toolSummary`, so keep that fallback.
  const labeled = applyDescriptionPersonaLabel(
    String(params.description ?? '') || toolSummary || '',
    String(params.subagent_type ?? params.subagentType ?? ''),
  )
  return {
    name: String(params.name ?? params.agent_name ?? ''),
    teamName: String(params.team_name ?? params.teamName ?? ''),
    description: labeled.description,
    subagentType: labeled.subagentType,
    prompt: String(params.prompt ?? ''),
    model: typeof params.model === 'string' ? params.model : undefined,
    isSwarmWorker: params.isSwarmWorker === true,
    isImageGenerator: params.isImageGenerator === true,
  }
}

/**
 * Subagent card for the phone. Under progressive loading the transcript carries only
 * the collapsed shell (`remoteDetail`); the prompt, child tool rows and result are
 * fetched when the card itself is expanded, so the card stays the single chrome —
 * the desktop never wraps a subagent in a generic tool row and neither does this.
 */
function PortableSubagent({
  taskBlock,
  childBlocks: shellChildBlocks,
  resultBlock: shellResultBlock,
  isStreaming,
}: TurnSubagentPresenterProps) {
  const [expanded, setExpanded] = useState(false)
  const isAsync = taskBlock.runInBackground === true || parseRecord(taskBlock.input).run_in_background === true
  // The phone has no `taskProgress`; the task facts patched onto the block stand
  // in for it. A background run's `tool_result` is only its launch receipt.
  const runFacts = {
    tracked: isAsync || !!taskBlock.taskStatus,
    finished: !!taskBlock.taskStatus || !!taskBlock.taskResultText,
    isStreaming,
  }
  const shellRun = subagentRunState({ ...runFacts, hasResult: !!shellResultBlock })
  const { detail, status: detailStatus, retry } = useDeferredToolDetail(taskBlock.remoteDetail, expanded, !shellRun.isRunning, taskBlock.toolUseId)
  const input = detail.input ?? taskBlock.input
  const taskInput = portableTaskInput(input, taskBlock.toolSummary)
  const colors = usePortableSubagentColors(taskBlock.toolUseId, taskInput.isImageGenerator)
  const childBlocks = detail.childBlocks ?? shellChildBlocks
  const resultBlock: ContentBlock | undefined = detail.result
    ? { type: 'tool_result', toolUseId: taskBlock.toolUseId, summary: detail.result }
    : shellResultBlock
  const result = resultBlock?.type === 'tool_result' ? resultBlock : undefined
  const { isRunning, isComplete } = subagentRunState({ ...runFacts, hasResult: !!resultBlock })
  const failed = isComplete && (taskBlock.taskStatus === 'failed' || Boolean(result?.isError))
  const stopped = isComplete && taskBlock.taskStatus === 'stopped'
  const children = useMemo(() => {
    const results = toolResultMap(childBlocks)
    return childBlocks.flatMap((block, index): ReactNode[] => {
      if (block.type !== 'tool_use') return []
      const childResult = results.get(block.toolUseId)
      // An agent's App call shows its View, as the desktop card does.
      if (block.app) return [<PortableClaudeTool key={`${block.toolUseId}-${index}`} toolName={block.toolName}
        toolUseId={block.toolUseId} input={block.input} status={block.status} app={block.app} remoteDetail={block.remoteDetail}
        result={childResult?.result} isError={childResult?.isError} />]
      if (block.remoteDetail) return [<DeferredTool key={`${block.toolUseId}-${index}`} remoteDetail={block.remoteDetail}
        toolName={block.toolName} toolUseId={block.toolUseId} input={block.input} status={block.status}
        toolSummary={block.toolSummary} filePath={block.toolFilePath} toolLineDelta={block.toolLineDelta} inSubagent />]
      return [(
        <PortableToolRow
          key={`${block.toolUseId}-${index}`}
          toolName={block.toolName}
          toolUseId={block.toolUseId}
          input={block.input}
          toolSummary={block.toolSummary}
          status={block.status}
          result={childResult?.result}
          isError={childResult?.isError}
          toolDiff={block.toolDiff}
          toolDiffTokens={block.toolDiffTokens}
          toolLineDelta={block.toolLineDelta}
          inSubagent
        />
      )]
    })
  }, [childBlocks])
  return (
    <SubagentBlockPresenter
      toolUseId={taskBlock.toolUseId}
      taskInput={taskInput}
      colors={colors}
      isAsync={isAsync}
      isRunning={isRunning}
      isComplete={isComplete}
      isFailed={failed}
      isStopped={stopped}
      expanded={expanded}
      onExpandedChange={setExpanded}
      canOpenFullView={false}
      onOpenFullView={() => undefined}
      startedAt={taskBlock.startedAt}
      recordedElapsed={subagentRecordedSeconds(taskBlock, childBlocks)}
      stats={{
        // Collapsed, the shell has no children: the badge reads the task's own usage, like the desktop.
        toolCalls: children.length > 0 ? children.length : taskBlock.taskUsage?.toolUses ?? 0,
        totalTokens: taskBlock.taskUsage?.totalTokens,
      }}
      activityContent={<DeferredDetailStatus status={detailStatus} onRetry={retry} />}
      childContent={children.length > 0 ? (
        <SubagentScrollArea maxHeightClass="max-h-60" className="space-y-0.5 px-2 py-1">
          {children}
        </SubagentScrollArea>
      ) : undefined}
      diagnostic={result?.isError ? result.summary : undefined}
      // A background launch's result is its receipt; the run's output lands on the block.
      resultText={failed ? undefined : isAsync
        ? taskBlock.taskResultText ?? detail.taskResultText
        : result?.summary ?? taskBlock.taskResultText}
      formatTokens={formatTokens}
      Markdown={PortableCardMarkdown}
    />
  )
}

/**
 * Workflow card for the phone. Same presenter as the desktop card, fed from the
 * tool block alone: the desktop reads `taskProgress` and the run directory on
 * disk, neither of which exists here, so every fact it derives from those must
 * already have been patched onto the block (`taskStatus`, `workflowAgents`, …).
 *
 * A workflow runs in the background, so its `tool_result` is a launch receipt
 * (run id, script path) that lands seconds after the call — it proves the run
 * started, never that it finished. Completion is `taskStatus`; the receipt is
 * only shown when the launch itself failed.
 */
function PortableWorkflow({ toolBlock, resultBlock: shellResultBlock, isStreaming }: TurnWorkflowPresenterProps) {
  const [expanded, setExpanded] = useState(false)
  const colors = usePortableSubagentColors(toolBlock.toolUseId)
  const finished = !!toolBlock.taskStatus
  const { detail } = useDeferredToolDetail(toolBlock.remoteDetail, expanded, finished)
  const input = detail.input ?? toolBlock.input
  const resultBlock: ContentBlock | undefined = detail.result
    ? { type: 'tool_result', toolUseId: toolBlock.toolUseId, summary: detail.result }
    : shellResultBlock
  const result = resultBlock?.type === 'tool_result' ? resultBlock : undefined
  const launch = parseWorkflowLaunch(result?.summary)
  const launchFailed = !!result?.isError
  const launched = !launchFailed && (!!(launch.runId ?? launch.taskId) || !!toolBlock.taskSummary || !!toolBlock.taskUsage)
  const isComplete = finished || launchFailed
  const isRunning = !isComplete && (launched || isStreaming)
  const name = toolBlock.workflowName || launch.name || workflowToolTargetLabel(input) || undefined
  const description = stripWorkflowNamePrefix(toolBlock.workflowDescription || toolBlock.taskDescription, name)
  const agents = (toolBlock.workflowAgents ?? []).map((agent, index) => ({
    agentId: agent.agentId ?? `agent-${index}`,
    label: agent.label,
    toolCount: agent.toolCount,
    tokens: agent.tokens,
    state: agent.state,
    phase: agent.phase,
  }))
  const agentsTokens = agents.reduce((sum, agent) => sum + (agent.tokens ?? 0), 0)
  const summary = stripWorkflowNamePrefix(toolBlock.taskSummary, name)
  return (
    <WorkflowBlockPresenter
      colors={colors}
      name={name}
      description={description}
      isSpawning={!launched && !isComplete && !name}
      isRunning={isRunning}
      isComplete={isComplete}
      terminalStatus={toolBlock.taskStatus ?? (launchFailed ? 'failed' : undefined)}
      activePhase={isRunning ? toolBlock.workflowCurrentPhase : undefined}
      phases={toolBlock.workflowPhases ?? []}
      agents={agents}
      totalTokens={toolBlock.taskUsage?.totalTokens || agentsTokens}
      elapsed={toolBlock.taskUsage?.durationMs ? Math.round(toolBlock.taskUsage.durationMs / 1000) : 0}
      expanded={expanded}
      onExpandedChange={setExpanded}
      canOpenFullView={false}
      onOpenFullView={() => undefined}
      logs={[]}
      resultText={launchFailed ? result?.summary : (toolBlock.taskResultText ?? detail.taskResultText)}
      terminalSummary={summary}
      formatTokens={formatTokens}
      StructuredOutput={({ data }) => <PlainCode>{data}</PlainCode>}
    />
  )
}


const TURN_PARTS: TurnBodyPresenterParts = {
  Text: PortableText,
  Insight: PortableInsightBlock,
  Document: PortableDocument,
  Tool: PortableClaudeTool,
  Reasoning: DeferredReasoning,
  Subagent: PortableSubagent,
  Workflow: PortableWorkflow,
  Plan: PortablePlanBlock,
  ToolGroup: PortableToolGroup,
  AppToolGroup: PortableAppToolGroup,
  TurnDetail: TurnDetailSection,
  Fold: PortableFold,
}

function loadPortableFold(fold: ProcessFold): Promise<void> {
  return requestNativeAsync('loadTranscriptFold', { messageId: fold.messageId, fold: fold.key }).then(() => undefined)
}

function PortableFold({ fold }: TurnFoldPresenterProps) {
  return <TranscriptFoldPresenter fold={fold} load={loadPortableFold} />
}

const TURN_RUNTIME: TurnBodyPresenterRuntime = {
  isBackgroundTool(block) {
    if (block.toolName === 'Monitor') return true
    const params = parseRecord(block.input)
    return block.toolName === 'Bash' && (params.run_in_background === true || params.background === true)
  },
  isPinnedSegment: isPortablePinnedSegment,
  isHiddenTool: isHiddenToolBlock,
  summarizeProcess: summarizeClaudeProcess,
}

export { portableToolBlocks }

/** Tool result text by tool-use id, the shape the gallery collectors expect. */
export function portableToolResultText(content: ContentBlock[]): Map<string, string> {
  const map = new Map<string, string>()
  for (const block of content) {
    if (block.type === 'tool_result' && block.summary) map.set(block.toolUseId, block.summary)
  }
  return map
}

export function PortableTurn({
  message,
  isStreaming,
  isLastAssistant,
  anchors,
  sourceMessage = message,
  followingMessage,
  segmentId = message.id,
}: {
  message: ChatMessage
  isStreaming: boolean
  isLastAssistant: boolean
  anchors?: ReadonlyMap<ContentBlock, string>
  sourceMessage?: ChatMessage
  followingMessage?: ChatMessage
  segmentId?: string
}) {
  const { content: messageContent, status: messageStatus } = message
  const portableContent = useMemo(
    () => portableToolBlocks(turnDisplayContent({ content: messageContent, status: messageStatus })),
    [messageContent, messageStatus],
  )
  const grouped = useMemo(() => groupContentPresenter(portableContent, PORTABLE_GROUP_PORTS), [portableContent])
  const compactTurn = useMemo(() => buildCompactTurn(
    { source: sourceMessage, following: followingMessage, id: segmentId },
    content => groupContentPresenter(portableToolBlocks(content), PORTABLE_GROUP_PORTS),
  ), [sourceMessage, followingMessage, segmentId])
  const state = message.metadata?.codex?.planApproval
  const canRespond = !isStreaming && isLastAssistant
  // The latest plan answers through the native approval sheet.
  const planApproval = useMemo((): TurnPlanApproval => {
    const respond = (status: 'approved' | 'rejected', feedback?: string) =>
      requestNativeAsync('codexPlanApproval', { messageId: message.id, status, ...(feedback ? { feedback } : {}) })
    return { state, canRespond, onApprove: () => respond('approved'), onReject: feedback => respond('rejected', feedback) }
  }, [message.id, state, canRespond])
  return (
    <TurnMessageIdContext.Provider value={message.id}><ModMessageScope messageId={message.id}><TurnBodyPresenter
      grouped={grouped}
      isStreaming={isStreaming}
      detailChatMode={false}
      // Desktop resolves project-relative media through this; the WebView has no
      // transport for host files, so markdown srcs stay as written. File LINKS
      // still resolve — through `projectPath` on PortableTurnContext.
      projectPath={null}
      parts={TURN_PARTS}
      runtime={TURN_RUNTIME}
      planApproval={planApproval}
      anchors={anchors}
      compactTurn={compactTurn}
    /></ModMessageScope></TurnMessageIdContext.Provider>
  )
}

/** A proposed plan on the phone; the latest one answers through the native sheet. */
function PortablePlanBlock({ id, text, isStreaming, hasFollowingBlock, approval }: TurnPlanPresenterProps) {
  const respond = approval?.canRespond && !approval.state
  return (
    <CodexPlanBlockPresenter
      item={{ id, type: 'plan', text }}
      isStreaming={isStreaming}
      hasFollowingItem={hasFollowingBlock}
      planApproval={approval?.state}
      onApprovePlan={respond ? approval.onApprove : undefined}
      onRejectPlan={respond ? approval.onReject : undefined}
      renderApprovalActions={(actions) => <PortablePlanActions {...actions} />}
      Markdown={PortableText}
    />
  )
}

export function PortableTurnProvider({
  scheme,
  pendingPermission,
  projectPath,
  sourceEnvironmentId,
  mcpIcons = {},
  children,
}: Omit<PortableTurnContextValue, 'mcpIcons'> & { mcpIcons?: Record<string, string>; children: ReactNode }) {
  const value = useMemo(
    () => ({ scheme, pendingPermission, projectPath, sourceEnvironmentId, mcpIcons }),
    [scheme, pendingPermission, projectPath, sourceEnvironmentId, mcpIcons],
  )
  return (
    <PortableTurnContext.Provider value={value}>
      <PortableSessionLinkScope sourceEnvironmentId={sourceEnvironmentId}>{children}</PortableSessionLinkScope>
    </PortableTurnContext.Provider>
  )
}

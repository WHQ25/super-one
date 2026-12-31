import type { ToolAppAttachment } from '@superone/shared/mcp-apps'
import { SUGGEST_TASK_TOOL_NAME, type SuggestedTaskState } from '@superone/shared/suggested-task'
import { memo, useCallback, useMemo, useSyncExternalStore, type ReactNode } from 'react'
import type { SlotMap, SlotPropsOf } from '@superone/ui-slots'
import { PluginSlotErrorBoundary, useSlotChain, useSlotRegistry, useSlotScope } from '@superone/ui-slots/react'
import { useTranslation } from 'react-i18next'
import { ResultRewrittenBadge } from '@superone/chat-view/presenters/ResultRewrittenBadge'
import { resolveWidgetCall } from '@superone/shared/generative-ui/widget-data'
import { parseNativeWidgetResult } from '@superone/shared/generative-ui/native-widgets'
import { parsePartialNativeViewInput } from '@superone/shared/generative-ui/native-view'
import { NativeViewBlock } from '@superone/chat-view/NativeViewBlock'
import { isAskUserQuestionToolName, isSuperoneMcpServerName } from '@superone/shared/tool-ui'
import {
  AskUserQuestionBlockPresenter,
  isAskUserQuestionDismissed,
} from '@superone/chat-view/presenters/AskUserQuestionResult'
import { AutomationToolBlockPresenter as AutomationToolBlock, isAutomationToolName } from '@superone/chat-view/presenters/AutomationToolBlock'
import { WebhookToolBlockPresenter as WebhookToolBlock, isWebhookToolName } from '@superone/chat-view/presenters/WebhookToolBlock'
import { BotToolBlockPresenter as BotToolBlock, isBotToolName } from '@superone/chat-view/presenters/BotToolBlock'
import { BrowserToolBlock } from '../BrowserToolBlock'
import { ComputerUseToolBlock } from '../ComputerUseToolBlock'
import { DeviceToolBlock } from '../DeviceToolBlock'
import { TerminalToolBlock } from '../TerminalToolBlock'
import { getBrowserOp } from '@superone/chat-view/presenters/browser-tool-display'
import { getComputerOp } from '@superone/chat-view/presenters/computer-tool-display'
import { getDeviceOp } from '@superone/chat-view/presenters/device-tool-display'
import { getTerminalOp } from '@superone/chat-view/presenters/terminal-tool-display'
import { ImageGenToolBlock } from '../ImageGenToolBlock'
import { ListAgentsToolBlockPresenter as ListAgentsToolBlock } from '@superone/chat-view/presenters/ListAgentsToolBlock'
import { AdvisorToolBlock } from '../AdvisorToolBlock'
import { ADVISOR_TOOL_NAME } from '@superone/shared/claude-advisor'
import { isOrchestratorDispatchToolName, isOrchestratorReportToolName } from '@superone/shared/orchestrator-tools'
import { renderAntigravityBuiltinToolBlock } from '@superone/chat-view/presenters/AntigravityBuiltinToolBlocks'
import { MediaProvidersBlockPresenter as MediaProvidersBlock } from '@superone/chat-view/presenters/MediaProvidersBlock'
import { isMediaToolErrorResult } from '@superone/chat-view/presenters/media-generation'
import { ReportFindingsToolBlock } from '../ReportFindingsToolBlock'
import { SessionArchiveToolBlock, isSessionArchiveToolName } from '../SessionArchiveToolBlock'
import {
  getToolVerb,
  isHiddenToolBlock,
  parseMcpToolName,
  parseToolInput,
} from '@superone/chat-view/presenters/tool-display'
import {
  tryPrettifyJson,
  unwrapMcpResultText,
} from '@superone/chat-view/presenters/tool-block-utils'
import {
  CompactLabeledToolRow,
  ToolName,
  toolOutcomeLabel,
  withStreamingEllipsis,
  type ToolRowTone,
} from '@superone/chat-view/presenters/ToolRow'
import { ToolIcon } from '@superone/chat-view/presenters/ToolIcon'
import {
  GenericToolRowPresenter,
  type GenericToolRowPorts,
  type GenericToolRowProps,
} from '@superone/chat-view/presenters/GenericToolRow'
import { VideoGenToolBlock } from '../VideoGenToolBlock'
import { SuggestedTaskToolBlock } from '../SuggestedTaskToolBlock'
import { BotTaskSuggestionToolBlock } from '../BotTaskSuggestionToolBlock'
import { WidgetBlock } from '../WidgetBlock'
import type { ComposerViewPorts } from '@superone/shared/composer-view-bridge'
import { FilesPreviewer } from '../../files-previewer/FilesPreviewer'
import { GeneratedMediaGalleryBlock } from '../../transcript/GeneratedMediaGalleryBlock'
import { BeforeAfterBlock } from '../BeforeAfterBlock'
import type { RunContinuation } from '@superone/chat-view/presenters/run-display'
import type { BashEditDiff, McpResourceLink } from '@superone/shared/agent-types'
import { EnterPlanModeBlock } from '@superone/chat-view/presenters/PlanModeBlocks'
import {
  COLLAB_TOOLS,
  SessionCollabToolBlock,
} from './SessionCollabToolBlock'
import { ConfigApplyBlockPresenter as ConfigApplyBlock } from '@superone/chat-view/presenters/ConfigApplyBlock'
import { SetupMiniAppDevBlockPresenter as SetupMiniAppDevBlock } from '@superone/chat-view/presenters/SetupMiniAppDevBlock'
import { SuperoneCompactToolRowPresenter } from '@superone/chat-view/presenters/SuperoneCompactToolRow'
import { InputRequestToolRow } from '@superone/chat-view/presenters/InputRequestToolRow'
import { bashToolDisplay } from '@superone/chat-view/presenters/bash-tool-display'
import { WidgetToolRow } from '@superone/chat-view/presenters/WidgetToolRow'
import { superoneToolDescriptor } from '@superone/chat-view/presenters/superone-tool-display'
import { LAYOUT_CONTROL_TOOL_NAMES, LayoutControlToolRow } from '@superone/chat-view/presenters/LayoutControlToolRow'
import { MCP_APP_MCP_TOOL_NAMES, McpAppToolsBlock } from '@superone/chat-view/presenters/McpAppToolsBlock'

function isCompleteJson(s: string): boolean {
  try { JSON.parse(s); return true } catch { return false }
}

function toolRowTone(isDenied?: boolean, isError?: boolean): ToolRowTone {
  if (isDenied) return 'denied'
  if (isError) return 'error'
  return 'default'
}

/** Dev-only raw input/output view for selected tool names. */
const DEBUG_TOOL_NAMES: string[] = import.meta.env.DEV
  ? (import.meta.env.RENDERER_VITE_DEBUG_TOOL_NAMES ?? '')
      .split(',')
      .map((name: string) => name.trim().toLowerCase())
      .filter(Boolean)
  : []


export interface ToolBlockProps extends Pick<GenericToolRowProps, 'filePath' | 'toolLineDelta' | 'toolDiff' | 'toolDiffTokens'> {
  trailing?: ReactNode
  app?: ToolAppAttachment
  toolName: string
  toolUseId?: string
  input: string
  /** Precomputed summary from ACP/main (e.g. Grok title / raw_output query). */
  toolSummary?: string
  status?: 'streaming' | 'complete'
  elapsedSeconds?: number
  /** When the call opened (`tool_use.startedAt`); anchors a running row's timer. */
  startedAt?: number
  result?: string
  isTimedOut?: boolean
  isError?: boolean
  /** A plugin rewrote the result before the model read it. */
  isRewritten?: boolean
  resultOutputPath?: string
  /** Bash only: the working-tree diff the command produced (see BashTerminalPresenter). */
  bashEditDiff?: BashEditDiff
  runInBackground?: boolean
  autoExpand?: boolean
  backgroundActivity?: boolean
  grouped?: boolean
  trailingAction?: ReactNode
  /** `*_run` only: the resume calls folded into this block (see groupContent). */
  runContinuations?: RunContinuation[]
  /** A summarized row (`remoteDetail`): its body loads when the row opens. */
  remoteDetail?: string
  /** The result is the collapsed header of a summarized call (`ContentBlock.remoteHeader`). */
  remoteHeader?: true
  /** Set by the deferred row: the expand signal and the load's status. */
  deferred?: DeferredRowControls
  /** `session_suggest_task` only: the card's outcome, patched onto its row by the host. */
  suggestedTask?: SuggestedTaskState
  /** A running command's output so far; the result replaces it. */
  liveOutput?: string
  /** A command's process exit code. */
  exitCode?: number
  /** Artifact only: the title of the page the result names. */
  resultTitle?: string
  /** Files an MCP result returned by reference. */
  resourceLinks?: McpResourceLink[]
  /** An MCP call rejected until the user signs in to its server. */
  authRequired?: boolean
}

/** How a row whose body loads on open reports opening and shows the load. */
export interface DeferredRowControls {
  onExpandedChange: (expanded: boolean) => void
  detailStatus?: string
  onDetailRetry?: () => void
  /** The opened body until the detail lands; absent once it has. */
  pendingDetails?: ReactNode
}

/**
 * Tools drawn by their own block rather than the generic row. A summarized
 * one loads its body when shown, since its collapsed chrome reads it; Bash
 * and generic rows load when opened.
 */
export function hasDedicatedToolRow(toolName: string): boolean {
  if (
    toolName === 'EnterPlanMode' ||
    toolName === 'ExitPlanMode' ||
    isOrchestratorDispatchToolName(toolName) ||
    isOrchestratorReportToolName(toolName) ||
    toolName === 'ReportFindings' ||
    toolName === 'ListAgents' ||
    toolName === ADVISOR_TOOL_NAME ||
    toolName === 'ManageTask' ||
    toolName === 'manage_task' ||
    toolName === 'ManageSubagents' ||
    toolName === 'manage_subagents' ||
    toolName === 'ReadBoard' ||
    toolName === 'read_board' ||
    toolName === 'PostMessage' ||
    toolName === 'post_message' ||
    toolName === 'SwarmWait' ||
    toolName === 'swarm_wait' ||
    isAskUserQuestionToolName(toolName)
  ) return true
  const serverName = parseMcpToolName(toolName)?.serverName
  return Boolean(serverName && isSuperoneMcpServerName(serverName))
}

export interface BashToolPresenterProps {
  toolUseId: string
  startedAt?: number
  command: string
  description?: string
  fallbackResult?: string
  isStreaming: boolean
  isDenied?: boolean
  isError?: boolean
  timeoutMs?: number
  isTimedOut?: boolean
  resultOutputPath?: string
  bashEditDiff?: BashEditDiff
  runInBackground?: boolean
  autoExpand?: boolean
  allowExpand?: boolean
  backgroundActivity?: boolean
  trailingAction?: ReactNode
  onExpandedChange?: (expanded: boolean) => void
  detailStatus?: string
  onDetailRetry?: () => void
}

export interface MiniAppToolPresenterProps {
  mcpToolName: string
  params: Record<string, unknown>
  result?: string
  isStreaming: boolean
  isDenied: boolean
  isError: boolean
  allowExpand: boolean
  grouped: boolean
  toolUseId?: string
}

export interface ToolFamilyRenderResult {
  handled: boolean
  node: ReactNode
}

export interface ToolBlockPresenterPorts extends GenericToolRowPorts {
  onWidgetInputComplete?: (data: { title?: string; inputLength: number }) => void
  onWidgetRequestInput?: (spec: unknown) => Promise<void>
  onWidgetSendPrompt?: (text: string) => void
  onWidgetOpenLink?: (url: string) => void
  onOpenAutomation?: (automation: Record<string, unknown>) => void
  onOpenWebhook?: (webhook: Record<string, unknown>) => void
  widgetComposerPorts?: ComposerViewPorts
  renderBash: (props: BashToolPresenterProps) => ReactNode
  renderExitPlanMode: (result?: string) => ReactNode
  renderSessionLinkScope: (children: ReactNode) => ReactNode
  renderMiniAppTool: (props: MiniAppToolPresenterProps) => ToolFamilyRenderResult
}

export interface ToolBlockPresenterProps extends ToolBlockProps {
  allowExpand: boolean
  defaultAutoExpand?: boolean
  autoExpandFileDiffs: boolean
  ports: ToolBlockPresenterPorts
}




function ToolBlockChainSlot({
  slotProps,
  renderBuiltin,
}: {
  slotProps: SlotPropsOf<SlotMap, 'chat.toolBlock'>
  renderBuiltin: () => ReactNode
}) {
  return useSlotChain('chat.toolBlock', slotProps, renderBuiltin)
}

export const ToolBlockPresenter = memo(function ToolBlockPresenter({
  app,
  trailing,
  toolName,
  toolUseId,
  input,
  toolSummary,
  filePath,
  toolLineDelta,
  toolDiff,
  toolDiffTokens,
  status,
  elapsedSeconds,
  startedAt,
  result,
  isTimedOut,
  isError,
  isRewritten,
  resultOutputPath,
  bashEditDiff,
  resultTitle,
  resourceLinks,
  runInBackground,
  autoExpand,
  backgroundActivity = false,
  grouped = false,
  trailingAction,
  runContinuations,
  deferred,
  suggestedTask,
  liveOutput,
  allowExpand,
  defaultAutoExpand,
  autoExpandFileDiffs,
  ports,
}: ToolBlockPresenterProps) {
  const { t } = useTranslation()
  // Bash and other non-diff tools keep the historical default of auto-expand.
  // File diffs (Edit/Write/FileChange) honor the user setting (default: off).
  const effectiveAutoExpand = allowExpand && (autoExpand ?? defaultAutoExpand ?? true)
  const shouldAutoExpandDiff = allowExpand && (autoExpand ?? defaultAutoExpand ?? autoExpandFileDiffs)
  const parsedParams = useMemo(() => parseToolInput(input, toolName), [input, toolName])
  const isStreaming = status === 'streaming'
  const params = isStreaming && ports.streamingInputPreview ? ports.streamingInputPreview : parsedParams
  const mcpInfo = parseMcpToolName(toolName)
  const isMcp = mcpInfo !== null
  const stallLevel = ports.stallLevel

  const isDenied = !!result && result.startsWith('[denied] ')
  const rawResult = isDenied ? result.slice('[denied] '.length) : result
  // MCP tools report their outcome as a serialized reply envelope; native tools report plain text.
  // Unwrap here so every downstream block parses one shape.
  const cleanResult = useMemo(
    () => (isMcp && rawResult ? unwrapMcpResultText(rawResult) : rawResult),
    [isMcp, rawResult],
  )
  const slotRegistry = useSlotRegistry()
  const { active: slotActive } = useSlotScope()
  const hasToolBlockPlugins = useSyncExternalStore(
    useCallback(
      (listener) => (slotRegistry && slotActive ? slotRegistry.subscribeSlot('chat.toolBlock', listener) : () => {}),
      [slotRegistry, slotActive],
    ),
    useCallback(
      () => (slotRegistry && slotActive ? slotRegistry.getChain('chat.toolBlock').length > 0 : false),
      [slotRegistry, slotActive],
    ),
    () => false,
  )
  // Debug mode (dev only): highest priority — show raw input/output for matching tools
  // Set RENDERER_VITE_DEBUG_TOOL_NAMES=TodoWrite,TaskCreate to enable
  const isDebug = DEBUG_TOOL_NAMES.length > 0 &&
    DEBUG_TOOL_NAMES.some((n) => toolName.toLowerCase().includes(n))
  if (isDebug) {
    return <DebugToolBlock toolName={toolName} input={input} result={result} status={status} elapsedSeconds={elapsedSeconds} />
  }

  if (isHiddenToolBlock(toolName, result)) return null
  const markedTrailingAction = isRewritten ? <><ResultRewrittenBadge />{trailingAction}</> : trailingAction

  const renderBuiltin = (): ReactNode => {
    if (toolName === 'Bash') {
    const bashDisplay = bashToolDisplay(params, toolSummary)
    return ports.renderBash({
      toolUseId: toolUseId ?? '',
      startedAt,
      ...bashDisplay,
      runInBackground: bashDisplay.runInBackground || runInBackground,
      fallbackResult: isDenied ? undefined : (result ?? liveOutput ?? undefined),
      isStreaming,
      isDenied,
      isError,
      isTimedOut,
      resultOutputPath,
      bashEditDiff,
      // A command that edited files is a file diff: it opens on the same setting.
      autoExpand: bashEditDiff ? shouldAutoExpandDiff : effectiveAutoExpand,
      allowExpand,
      backgroundActivity,
      trailingAction: markedTrailingAction,
      ...deferred,
    })
  }

  if (toolName === 'EnterPlanMode') {
    return <EnterPlanModeBlock />
  }
  if (toolName === 'ExitPlanMode') {
    return ports.renderExitPlanMode(result)
  }
  if (isAskUserQuestionToolName(toolName)) {
    const isQuestionDismissed = isAskUserQuestionDismissed(cleanResult, isDenied)
    if (isStreaming || (!isError && !isDenied) || isQuestionDismissed) {
      return (
        <AskUserQuestionBlockPresenter
          params={params}
          result={cleanResult}
          toolUseId={toolUseId}
          isStreaming={isStreaming}
          isDenied={isDenied}
          elapsedSeconds={elapsedSeconds}
          stallLevel={stallLevel}
          allowExpand={allowExpand}
          renderPreview={ports.renderQuestionPreview}
        />
      )
    }
  }
  // The review's findings live entirely in the input — the result is a bare ack — so
  // this dispatches on the params and never waits for a result to render.
  if (toolName === 'ReportFindings') {
    return (
      <ReportFindingsToolBlock
        params={params}
        isStreaming={isStreaming}
        isError={isError}
        isDenied={isDenied}
        elapsedSeconds={elapsedSeconds}
        stallLevel={stallLevel}
        allowExpand={allowExpand}
      />
    )
  }
  if (toolName === ADVISOR_TOOL_NAME) {
    return (
      <AdvisorToolBlock
        toolUseId={toolUseId}
        input={input}
        result={result}
        isError={isError}
        status={status}
        startedAt={startedAt}
        elapsedSeconds={elapsedSeconds}
      />
    )
  }
  // The roster lives entirely in the result — the input is `{}` — so this dispatches on
  // the output and shows a header-only row while the call is still in flight.
  if (toolName === 'ListAgents') {
    return (
      <ListAgentsToolBlock
        // A denial carries no roster, only the refusal sentence the badge already says.
        result={isDenied ? undefined : cleanResult}
        isStreaming={isStreaming}
        isError={isError}
        isDenied={isDenied}
        allowExpand={allowExpand}
      />
    )
  }
  const antigravityBuiltinBlock = renderAntigravityBuiltinToolBlock({
    toolName,
    params,
    result: cleanResult,
    isStreaming,
    isError,
    isDenied,
    allowExpand,
  })
  if (antigravityBuiltinBlock) return antigravityBuiltinBlock
  if (mcpInfo && isSuperoneMcpServerName(mcpInfo.serverName)) {
    if (mcpInfo.mcpToolName === 'composer_request') {
      return <InputRequestToolRow title={typeof params.title === 'string' ? params.title : undefined}
        result={cleanResult} streaming={isStreaming} isError={isError} isDenied={isDenied} />
    }
    const browserOp = getBrowserOp(mcpInfo.mcpToolName, params)
    if (browserOp) {
      return (
        <BrowserToolBlock
          op={browserOp}
          params={params}
          result={cleanResult}
          toolSummary={toolSummary}
          isStreaming={isStreaming}
          isError={isError}
          isDenied={isDenied}
          elapsedSeconds={elapsedSeconds}
          stallLevel={stallLevel}
          allowExpand={allowExpand}
          onExpandedChange={deferred?.onExpandedChange}
          pendingDetails={deferred?.pendingDetails}
          runContinuations={runContinuations}
          runExpanded={autoExpand === true}
        />
      )
    }
    const computerOp = getComputerOp(mcpInfo.mcpToolName)
    if (computerOp) {
      return (
        <ComputerUseToolBlock
          op={computerOp}
          params={params}
          result={cleanResult}
          isStreaming={isStreaming}
          isError={isError}
          isDenied={isDenied}
          elapsedSeconds={elapsedSeconds}
          stallLevel={stallLevel}
          allowExpand={allowExpand}
          onExpandedChange={deferred?.onExpandedChange}
          pendingDetails={deferred?.pendingDetails}
          runContinuations={runContinuations}
          runExpanded={autoExpand === true}
        />
      )
    }
    const deviceOp = getDeviceOp(mcpInfo.mcpToolName)
    if (deviceOp) {
      return (
        <DeviceToolBlock
          op={deviceOp}
          params={params}
          result={cleanResult}
          toolSummary={toolSummary}
          isStreaming={isStreaming}
          isError={isError}
          isDenied={isDenied}
          elapsedSeconds={elapsedSeconds}
          stallLevel={stallLevel}
          allowExpand={allowExpand}
          onExpandedChange={deferred?.onExpandedChange}
          pendingDetails={deferred?.pendingDetails}
          runContinuations={runContinuations}
          runExpanded={autoExpand === true}
        />
      )
    }
    const terminalOp = getTerminalOp(mcpInfo.mcpToolName)
    if (terminalOp) {
      return (
        <TerminalToolBlock
          op={terminalOp}
          params={params}
          result={cleanResult}
          toolSummary={toolSummary}
          isStreaming={isStreaming}
          isError={isError}
          isDenied={isDenied}
          allowExpand={allowExpand}
          onExpandedChange={deferred?.onExpandedChange}
          pendingDetails={deferred?.pendingDetails}
        />
      )
    }
    if (mcpInfo.mcpToolName === 'config_apply') {
      return (
        <ConfigApplyBlock
          params={params}
          result={!isStreaming ? (result ?? null) : null}
          isStreaming={isStreaming}
          isError={!!isError}
          isDenied={isDenied}
          allowExpand={allowExpand}
        />
      )
    }
    if (mcpInfo.mcpToolName === 'media_generate_image') {
      return (
        <ImageGenToolBlock
          params={params}
          result={cleanResult}
          isStreaming={isStreaming}
          isError={isError}
          isDenied={isDenied}
          allowExpand={allowExpand}
        />
      )
    }
    if (mcpInfo.mcpToolName === 'media_list_providers') {
      return (
        <MediaProvidersBlock
          result={!isStreaming ? cleanResult ?? null : null}
          isStreaming={isStreaming}
          isError={isError}
          isDenied={isDenied}
          allowExpand={allowExpand}
        />
      )
    }
    if (mcpInfo.mcpToolName === 'media_generate_video') {
      const videoFailed = !isDenied && isMediaToolErrorResult(cleanResult, isError)
      if (!allowExpand || isDenied) {
        const prompt = typeof params.prompt === 'string' ? params.prompt.replace(/\s+/g, ' ').trim() : ''
        return (
          <CompactLabeledToolRow
            icon={<ToolIcon icon="image" className="size-3 shrink-0 text-muted-foreground" />}
            label={withStreamingEllipsis(
              toolOutcomeLabel({
                streaming: isStreaming,
                interrupted: isDenied || videoFailed,
                streamingLabel: t('chat.toolBlock.generatingVideo'),
                actionLabel: t('chat.toolBlock.generateVideo'),
                doneLabel: t('chat.toolBlock.generatedVideo'),
              }),
              isStreaming,
            )}
            streaming={isStreaming}
            tone={toolRowTone(isDenied, videoFailed)}
            summary={prompt || undefined}
          />
        )
      }
      return (
        <VideoGenToolBlock
          params={params}
          result={cleanResult}
          isStreaming={isStreaming}
          isError={!!isError || videoFailed}
        />
      )
    }
    if (mcpInfo.mcpToolName === SUGGEST_TASK_TOOL_NAME) {
      return ports.renderSessionLinkScope(
        <SuggestedTaskToolBlock
          params={params}
          toolSummary={toolSummary}
          result={cleanResult}
          state={suggestedTask}
          isStreaming={isStreaming}
          isError={isError}
          isDenied={isDenied}
          allowExpand={allowExpand}
        />,
      )
    }
    if (COLLAB_TOOLS.has(mcpInfo.mcpToolName)) {
      return ports.renderSessionLinkScope(
        <SessionCollabToolBlock
          toolName={mcpInfo.mcpToolName}
          params={params}
          result={cleanResult}
          isStreaming={isStreaming}
          isError={isError}
          isDenied={isDenied}
          allowExpand={allowExpand}
          onExpandedChange={deferred?.onExpandedChange}
          pendingDetails={deferred?.pendingDetails}
        />,
      )
    }
    if (isSessionArchiveToolName(mcpInfo.mcpToolName)) {
      return (
        <SessionArchiveToolBlock
          deferred={deferred}
          toolName={mcpInfo.mcpToolName}
          params={params}
          result={cleanResult}
          isStreaming={isStreaming}
          isError={isError}
          isDenied={isDenied}
          allowExpand={allowExpand}
        />
      )
    }
    if (isAutomationToolName(mcpInfo.mcpToolName)) {
      return (
        <AutomationToolBlock
          toolName={mcpInfo.mcpToolName}
          params={params}
          result={cleanResult}
          isStreaming={isStreaming}
          isError={isError}
          isDenied={isDenied}
          allowExpand={allowExpand}
          onOpenAutomation={ports.onOpenAutomation}
        />
      )
    }
    if (isWebhookToolName(mcpInfo.mcpToolName)) {
      return (
        <WebhookToolBlock
          toolName={mcpInfo.mcpToolName}
          params={params}
          result={cleanResult}
          isStreaming={isStreaming}
          isError={isError}
          isDenied={isDenied}
          allowExpand={allowExpand}
          onOpenWebhook={ports.onOpenWebhook}
        />
      )
    }
    if (isBotToolName(mcpInfo.mcpToolName)) {
      return (
        <BotToolBlock
          toolName={mcpInfo.mcpToolName}
          params={params}
          result={cleanResult}
          isStreaming={isStreaming}
          isError={isError}
          isDenied={isDenied}
          allowExpand={allowExpand}
        />
      )
    }
    if (mcpInfo.mcpToolName === 'miniapp_dev_setup') {
      const appName = String(params.name ?? '')
      let parsedResult: Record<string, unknown> | null = null
      if (!isStreaming && result) {
        try { parsedResult = JSON.parse(result) as Record<string, unknown> } catch { /* non-JSON result: render without parsed fields */ }
      }
      return (
        <SetupMiniAppDevBlock
          appName={appName}
          isStreaming={isStreaming}
          params={params}
          result={parsedResult}
          isDenied={isDenied}
          isError={!!isError}
          allowExpand={allowExpand}
        />
      )
    }
    if (LAYOUT_CONTROL_TOOL_NAMES.has(mcpInfo.mcpToolName)) {
      return (
        <LayoutControlToolRow
          mcpToolName={mcpInfo.mcpToolName}
          params={params}
          result={cleanResult ?? null}
          isStreaming={isStreaming}
          isError={!!isError}
          isDenied={isDenied}
        />
      )
    }
    if (MCP_APP_MCP_TOOL_NAMES.has(mcpInfo.mcpToolName)) {
      return (
        <McpAppToolsBlock
          mcpToolName={mcpInfo.mcpToolName}
          params={params}
          result={cleanResult ?? null}
          toolSummary={toolSummary}
          isStreaming={isStreaming}
          isError={!!isError}
          isDenied={isDenied}
          elapsedSeconds={elapsedSeconds}
          allowExpand={allowExpand}
          renderJson={ports.renderJson}
        />
      )
    }
    const compactRow = (
      <SuperoneCompactToolRowPresenter
        mcpToolName={mcpInfo.mcpToolName}
        params={params}
        result={result ?? null}
        isStreaming={isStreaming}
        isError={!!isError}
        isDenied={isDenied}
        brandIconSrc={ports.mcpIconSrc}
      />
    )
    if (superoneToolDescriptor(mcpInfo.mcpToolName)) return compactRow

    const miniAppTool = ports.renderMiniAppTool({
      mcpToolName: mcpInfo.mcpToolName,
      params,
      result,
      isStreaming,
      isDenied,
      isError: !!isError,
      allowExpand,
      grouped,
      toolUseId,
    })
    if (miniAppTool.handled) return miniAppTool.node
  }

  // Result-as-UI only holds while there is a result to *be* the UI. A failed or denied call has
  // none, so it falls through to the default row, which is the only branch that surfaces the reason
  // — native templates made this reachable, since a bad path or data shape is an ordinary,
  // agent-fixable outcome rather than an internal error.
  if (mcpInfo?.mcpToolName === 'widget_show' && !isError && !isDenied) {
    // A files-previewer result renders in place, unlike the gallery types that the turn-end
    // gallery collects (and `isHiddenToolBlock` hides) — it is the one native template whose
    // row *is* the block. Streaming and the subagent stub fall through to the compact row.
    const nativeWidget = result && !isStreaming && allowExpand ? parseNativeWidgetResult(result) : null
    if (nativeWidget?.nativeType === 'files-previewer') {
      return <FilesPreviewer payload={nativeWidget} />
    }
    if (nativeWidget?.nativeType === 'media-gallery' && nativeWidget.media) {
      return <GeneratedMediaGalleryBlock items={nativeWidget.media} title={nativeWidget.title || undefined} hideHeader />
    }
    if (nativeWidget?.nativeType === 'before-after' && nativeWidget.beforeAfter) {
      return <BeforeAfterBlock spec={nativeWidget.beforeAfter} title={nativeWidget.title || undefined} toolUseId={toolUseId} />
    }
    if (nativeWidget?.nativeType === 'view' && nativeWidget.view) {
      return (
        <NativeViewBlock
          title={nativeWidget.title || 'view'}
          view={nativeWidget.view}
          toolUseId={toolUseId}
          onSendPrompt={ports.onWidgetSendPrompt}
          onOpenLink={ports.onWidgetOpenLink}
        />
      )
    }
    if (nativeWidget?.nativeType === 'task-suggestion' && nativeWidget.taskSuggestion) {
      if (nativeWidget.taskSuggestion.homeBound && nativeWidget.taskSuggestion.botId) {
        return <BotTaskSuggestionToolBlock spec={nativeWidget.taskSuggestion} />
      }
      const taskId = nativeWidget.taskSuggestion.taskId ?? nativeWidget.taskSuggestion.suggestionId
      return ports.renderSessionLinkScope(
        <SuggestedTaskToolBlock
          params={{
            title: nativeWidget.taskSuggestion.title,
            tldr: nativeWidget.taskSuggestion.tldr,
            prompt: nativeWidget.taskSuggestion.prompt,
            ...(nativeWidget.taskSuggestion.cwd ? { cwd: nativeWidget.taskSuggestion.cwd } : {}),
          }}
          toolSummary={toolSummary}
          result={JSON.stringify({ taskId })}
          state={suggestedTask}
          isStreaming={isStreaming}
          isError={isError}
          isDenied={isDenied}
          allowExpand={allowExpand}
        />,
      )
    }
    if (isStreaming && allowExpand) {
      const partialView = parsePartialNativeViewInput(input)
      if (partialView) {
        return (
          <NativeViewBlock
            title={partialView.title}
            view={partialView.view}
            toolUseId={toolUseId}
            streaming
            onSendPrompt={ports.onWidgetSendPrompt}
            onOpenLink={ports.onWidgetOpenLink}
          />
        )
      }
    }
    const widgetData = resolveWidgetCall(input, result, !isStreaming)
    // Interrupted while its input streamed, a call drew no widget and keeps the default row.
    if (isStreaming || result || widgetData) {
      const jsonComplete = isCompleteJson(input)
      const inputComplete = !isStreaming || jsonComplete
      if (isStreaming && jsonComplete && widgetData) {
        ports.onWidgetInputComplete?.({ title: widgetData.title, inputLength: input.length })
      }
      // Subagent card: never mount the full widget UI — header-only stub.
      if (!allowExpand) return <WidgetToolRow title={widgetData?.title} streaming={isStreaming} />
      if (widgetData) return <WidgetBlock data={widgetData} toolUseId={toolUseId} streaming={!inputComplete} onRequestInput={ports.onWidgetRequestInput} composerPorts={ports.widgetComposerPorts} />
      return <WidgetToolRow streaming={isStreaming} />
    }
  }

  return (
    <GenericToolRowPresenter
      presentation={app?.presentation}
      trailing={trailing ?? markedTrailingAction}
      toolName={toolName}
      toolUseId={toolUseId}
      input={input}
      toolSummary={toolSummary}
      filePath={filePath}
      toolLineDelta={toolLineDelta}
      toolDiff={toolDiff}
      toolDiffTokens={toolDiffTokens}
      status={status}
      elapsedSeconds={elapsedSeconds}
      result={result}
      resultTitle={resultTitle}
      resourceLinks={resourceLinks}
      isError={isError}
      autoExpand={autoExpand}
      allowExpand={allowExpand}
      defaultAutoExpand={defaultAutoExpand}
      autoExpandFileDiffs={autoExpandFileDiffs}
      hasDeferredDetails={deferred !== undefined}
      detailStatus={deferred?.detailStatus}
      onDetailRetry={deferred?.onDetailRetry}
      onExpandedChange={deferred?.onExpandedChange}
      ports={ports}
    />
  )
  }

  if (!hasToolBlockPlugins) return renderBuiltin()

  const slotProps: SlotPropsOf<SlotMap, 'chat.toolBlock'> = {
    toolName,
    toolUseId,
    input,
    params,
    toolSummary,
    filePath,
    status,
    isStreaming,
    elapsedSeconds,
    result,
    cleanResult,
    isError,
    isDenied,
    isTimedOut,
    allowExpand,
    grouped,
  }

  return (
    <PluginSlotErrorBoundary resetKey={`${toolUseId ?? toolName}:${status ?? ''}`} fallback={renderBuiltin}>
      <ToolBlockChainSlot slotProps={slotProps} renderBuiltin={renderBuiltin} />
    </PluginSlotErrorBoundary>
  )
})

/** Debug view showing raw input and output for a tool call. */
export function DebugToolBlock({
  toolName,
  input,
  result,
  status,
  elapsedSeconds,
}: {
  toolName: string
  input: string
  result?: string
  status?: 'streaming' | 'complete'
  elapsedSeconds?: number
}) {
  const isStreaming = status === 'streaming'
  const prettyInput = tryPrettifyJson(input) ?? input

  return (
    <div className="my-0.5 rounded border border-amber-500/30 bg-muted/20">
      <div className="flex items-center gap-1.5 px-2 py-1.5 text-xs">
        <span className="size-3 shrink-0 text-center text-warning">&#9881;</span>
        <ToolName streaming={isStreaming} className="text-warning">
          {isStreaming ? <>{getToolVerb(toolName)}…</> : toolName}
        </ToolName>
        <span className="rounded bg-warning/20 px-1 py-px text-xs text-warning">debug</span>
        {isStreaming && elapsedSeconds != null && elapsedSeconds >= 1 && (
          <span className="ml-auto shrink-0 text-muted-foreground">{Math.round(elapsedSeconds)}s</span>
        )}
      </div>
      <div className="px-2 pb-1.5 space-y-1.5">
        <div>
          <div className="mb-0.5 text-xs font-medium uppercase text-muted-foreground">Input</div>
          <div className="max-h-48 overflow-auto rounded bg-background/70 px-2 py-1.5 font-mono text-xs leading-relaxed text-foreground whitespace-pre-wrap break-all">
            {prettyInput || <span className="text-muted-foreground italic">empty</span>}
          </div>
        </div>
        {result && !isStreaming && (
          <div>
            <div className="mb-0.5 text-xs font-medium uppercase text-muted-foreground">Output</div>
            <div className="max-h-48 overflow-auto rounded bg-background/70 px-2 py-1.5 font-mono text-xs leading-relaxed text-muted-foreground whitespace-pre-wrap break-all">
              {result}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

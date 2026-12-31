import { buildSessionLink } from '@superone/shared/session-link'
import type { RefObject } from 'react'
import { parseModUiPayload, type ModUiPayload } from './mod-ui'
import type { WebView } from 'react-native-webview'
import type { HostInbound, HostOutbound, QueuedMessageAction, StartCommentPayload } from '@superone/chat-view'
import { isPreviewableMermaid } from '@superone/chat-view/mermaid-preview'
import type { ComposerOpenResult, McpAppDeviceRequest, QuestionAnnotations, SaveWidgetTemplateRequest } from '@superone/shared/agent-types'
import { parseWidgetLayout } from '@superone/shared/generative-ui/types'
import { isPreviewableImageSource, parseImageGenerationInfo, type ImagePreviewTarget } from './image-preview-state'
import { parseMcpAppDownloads, parseMcpAppRequest, parseMcpAppToolsRespond, parseMcpAppToolsSync } from './mcp-apps'
import { admitInputRequestOutput, admitInputRequestSpec, type InputRequestSpec } from '@superone/shared/input-request'
import type { ComposerViewRequest } from '@superone/shared/composer-view-bridge'
import type { McpAppLocalDownload } from '@superone/shared/mcp-app-download'
import type { TextFileResult } from './text-files'
import type { VideoPosterResult } from './video-posters'

type NativeRequest = Extract<HostOutbound, { type: 'requestNative' }>
type NativeResult = Extract<HostInbound, { type: 'nativeActionResult' }>

/** Impact strengths the transcript may ask for; mirrors expo-haptics' impact styles. */
export type HapticStyle = 'light' | 'medium' | 'heavy'
const HAPTIC_STYLES: ReadonlySet<string> = new Set<HapticStyle>(['light', 'medium', 'heavy'])

export interface NativeActionPorts {
  /** Open native configuration; the user's final Launch runs from that surface. */
  launchSuggestedTask?(taskId: string): Promise<void>
  launchBotHomeSuggestion?(input: { botId?: string; suggestionId: string }): Promise<void>
  sessionInboxAction?(inboxId: string, action: 'cancel' | 'steer' | 'queue'): Promise<void>
  reconnectAgent?(): Promise<void>
  composerOpen?(request: ComposerViewRequest & { messageId: string }): Promise<ComposerOpenResult>
  composerRelease?(viewId: string): Promise<void> | void
  requestInput?(messageId: string, spec: InputRequestSpec): Promise<void>
  subscribeDetail?(detailRef: string, subscriptionId: string): Promise<Record<string, unknown>>
  unsubscribeDetail?(subscriptionId: string): Promise<void>
  loadNavigationIndex?(): Promise<import('@superone/shared/session-history-index').SessionHistoryIndex>
  loadHistoryWindow?(anchorId: string, direction: 'around' | 'before' | 'after'): Promise<Record<string, unknown>>
  loadEarlier?(): Promise<Record<string, unknown>>
  /** Transcript windows: extend toward older or newer content, or return to the live tail. */
  loadWindowPage?(placement: 'older' | 'newer' | 'latest'): Promise<Record<string, unknown>>
  /** The whole message behind a partial row, for copy. */
  loadFullMessage?(messageId: string): Promise<Record<string, unknown>>
  /** The next page behind a fold; the row repaints with it. */
  loadTranscriptFold?(messageId: string, fold: string): Promise<void>
  openLink(url: string): Promise<void>
  /** Reveal the file's folder in the native browser — the chip's secondary action. */
  openFile(path: string): Promise<void>
  /**
   * Show the file itself: small text in the preview page, anything else through
   * the receive/share sheet. `line` is the cited line a chip was tapped on.
   */
  previewFile(path: string, line?: number, root?: string): Promise<void>
  /**
   * Fetch an image for the transcript to show inline. Resolves to the data URI,
   * or to `confirmRequired` when the relay would have to stage the file on R2
   * first; `confirmed` is that approval on the second request. Small relay
   * files skip confirmation and come back as a data URI in one trip.
   */
  loadImage(path: string, confirmed: boolean, root?: string): Promise<Record<string, unknown>>
  /**
   * The first frame of a video on the host, for the transcript's video tile.
   * Cut on the host and always in-band, so there is no confirmation step;
   * `null` when the host cannot decode the clip and the tile stays a chip.
   */
  loadVideoPoster(path: string, root?: string): Promise<VideoPosterResult | null>
  /**
   * A small text file, in-band, for the files previewer to render in place.
   * `tooLarge` when the host will not put it on the RPC; the card then shows
   * a chip that opens the preview page instead.
   */
  loadTextFile(path: string, root?: string): Promise<TextFileResult>
  /**
   * The original picture behind a thumbnail the transcript carries for an
   * attachment (`ImageAttachment.preview`), as a data URI for the viewer.
   */
  loadAttachment(messageId: string, ref: { attachmentId?: string; name: string }): Promise<string>
  /**
   * Open an attachment that is not a picture (a PDF) on the preview page, from
   * its original bytes: the transcript carries only its name.
   */
  previewAttachment(messageId: string, ref: { attachmentId?: string; name: string }): Promise<void>
  /**
   * The favicon the desktop's own chat shows in front of `url`, as a data URL.
   * `null` when it has none (or the host is too old to answer): the link keeps
   * its globe.
   */
  resolveFavicon(url: string, isDark: boolean): Promise<string | null>
  /**
   * Show a picture the transcript is already displaying on the fullscreen
   * viewer. `src` is the data URI or public URL the `<img>` was painted from,
   * so no second transfer happens; `path` is the desktop path when there is one;
   * `generation` is what the info panel shows for a generated image.
   */
  previewImage(target: ImagePreviewTarget): Promise<void>
  /**
   * Show a mermaid diagram the transcript already rendered, on a page of its
   * own. `svg` is the markup mermaid.render produced in the chat WebView.
   */
  previewMermaid(svg: string): Promise<void>
  copyText(text: string): Promise<void>
  /** The selection menu's Add to Chat: a quote chip for the next turn. */
  addSelectionToChat?(text: string, messageId?: string): Promise<void>
  /** The selection menu's Add Comment: open the note for a new comment on `quote`. */
  startComment?(payload: StartCommentPayload): Promise<void>
  /** A tap on a comment's highlight or pin: open its note. */
  openComment?(id: string): Promise<void>
  /**
   * Play a Taptic impact. The WebView cannot reach the haptic engine, so a
   * gesture it recognises (a long press on a bubble) asks the shell to confirm it.
   */
  haptic(style: HapticStyle): Promise<void>
  /**
   * Write text into the composer without sending it. This is a widget's
   * `sendPrompt(...)`, which on the desktop fills the draft rather than
   * submitting — the user still gets to edit or discard it.
   */
  setDraft(text: string): Promise<void>
  /**
   * Persist a widget as a reusable template. The store is the desktop's disk, so this
   * crosses the relay rather than writing anything on the phone.
   */
  saveWidgetTemplate(input: SaveWidgetTemplateRequest): Promise<void>
  /** The pending AskUserQuestion's answers, from the form the document draws. */
  answerQuestion(requestId: string, answers: Record<string, string>, annotations?: QuestionAnnotations): Promise<void>
  dismissQuestion(requestId: string): Promise<void>
  /** Close the command output the document shows above the composer. */
  dismissSlashOutput(): Promise<void>
  /** A field in the chat document took (or gave up) the keyboard. */
  documentInputFocus(focused: boolean): Promise<void>
  codexAsyncQuestionAnswer(messageId: string, itemId: string, answers: string[]): Promise<void>
  codexPlanApproval(messageId: string, status: 'approved' | 'rejected', feedback?: string): Promise<void>
  /**
   * Leave for another session the transcript links to (the launch task's
   * parent). Only the id is known here; the shell resolves its project.
   */
  openSession(sessionId: string): Promise<void>
  openSessionLink?(ref: import('@superone/shared/environment/refs').SessionRef): Promise<void>
  sessionLinkMetadata?(refs: import('@superone/shared/environment/refs').SessionRef[]): Promise<import('@superone/shared/session-link').SessionLinkMetadataResult[]>
  sessionLinkError?(message: string): void
  /**
   * A server-bound call from an MCP App View, relayed to the host. Resolves to the host's
   * result as is, including its refusals; see `requestMcpApp`.
   */
  mcpApp?(request: McpAppDeviceRequest): Promise<unknown>
  /** One op on the session's mod surface (Claude Code mods), relayed to the desktop. */
  modUi?(payload: ModUiPayload): Promise<unknown>
  /**
   * An MCP App View went fullscreen (`title` names it in the native header) or back (`null`);
   * native back and the edge swipe close it while open.
   */
  mcpAppFullscreen?(view: { title: string } | null): Promise<void>
  /**
   * A View's `ui/download-file`: put the files on the phone and show them in the
   * preview, whose menu saves or shares them.
   */
  mcpAppDownload?(items: McpAppLocalDownload[]): Promise<void>
  mcpAppToolsSync?(payload: { viewId: string; messageId?: string; tools: unknown }): Promise<void>
  mcpAppToolsRespond?(response: import('@superone/shared/mcp-app-tools').McpAppToolSurfaceResponse): Promise<void>
  /** Resend a user message the host never took, exactly as it went out. */
  resendFailedMessage(messageId: string): Promise<void>
  /** Pull a user message the host never took back into the composer. */
  editFailedMessage(messageId: string): Promise<void>
  /** A tap on one of a queued message's actions under its bubble. */
  queuedMessageAction(messageId: string, action: QueuedMessageAction): Promise<void>
}

/** A form's answers: question text → answer, every value a string. */
function parseQuestionAnswers(message: NativeRequest): Record<string, string> {
  const value = (message.payload as Record<string, unknown> | undefined)?.answers
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid answerQuestion answers')
  const entries = Object.entries(value)
  if (!entries.length || entries.some(([, answer]) => typeof answer !== 'string' || !answer.trim())) throw new Error('invalid answerQuestion answers')
  return Object.fromEntries(entries) as Record<string, string>
}

/** Only the notes a form adds; the host folds in the selected option's preview itself. */
function parseQuestionNotes(message: NativeRequest): QuestionAnnotations | undefined {
  const value = (message.payload as Record<string, unknown> | undefined)?.annotations
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const notes: QuestionAnnotations = {}
  for (const [question, annotation] of Object.entries(value)) {
    const text = (annotation as { notes?: unknown } | null)?.notes
    if (typeof text === 'string' && text.trim()) notes[question] = { notes: text }
  }
  return Object.keys(notes).length ? notes : undefined
}

/** Which of a message's attachments a request names: by id when it has one, by name for older messages. */
function attachmentRef(message: NativeRequest): { attachmentId?: string; name: string } {
  const attachmentId = (message.payload as Record<string, unknown> | undefined)?.attachmentId
  return { ...(typeof attachmentId === 'string' ? { attachmentId } : {}), name: payloadString(message, 'name') }
}

function payloadString(message: NativeRequest, key: string): string {
  const value = (message.payload as Record<string, unknown> | undefined)?.[key]
  if (typeof value !== 'string' || !value) throw new Error(`invalid ${message.action} payload`)
  return value
}

function startCommentPayload(message: NativeRequest): StartCommentPayload {
  const quote = payloadString(message, 'quote')
  const anchor = (message.payload as Record<string, unknown>).anchor as Record<string, unknown> | null | undefined
  if (anchor == null) return { quote, anchor: null }
  if (typeof anchor.anchorText !== 'string' || (anchor.messageId !== null && typeof anchor.messageId !== 'string')) throw new Error('invalid startComment payload')
  return { quote, anchor: { messageId: anchor.messageId as string | null, anchorText: anchor.anchorText } }
}

/**
 * The session root a file command names, when the card knows it. Absent from a
 * surface that only ever shows local paths, so it stays optional rather than
 * required (inline-files-previewer.md §6.1).
 */
function payloadRoot(message: NativeRequest): string | undefined {
  const value = (message.payload as Record<string, unknown> | undefined)?.root
  return typeof value === 'string' && value ? value : undefined
}

/**
 * The template store rejects an unknown scope and a blank id, so both are checked here
 * rather than sent across the relay to fail on the far side, where the phone would see
 * a generic host error instead of the field it got wrong.
 */
function parseSaveWidgetTemplate(message: NativeRequest): SaveWidgetTemplateRequest {
  const payload = (message.payload ?? {}) as Record<string, unknown>
  const scope = payload.scope
  if (scope !== 'project' && scope !== 'user') throw new Error('invalid saveWidgetTemplate scope')
  const layout = parseWidgetLayout(payload.layout)
  return {
    id: payloadString(message, 'id'),
    title: payloadString(message, 'title'),
    code: payloadString(message, 'code'),
    scope,
    ...(typeof payload.description === 'string' && payload.description ? { description: payload.description } : {}),
    ...(payload.inputSchema && typeof payload.inputSchema === 'object' && !Array.isArray(payload.inputSchema)
      ? { inputSchema: payload.inputSchema as Record<string, unknown> }
      : {}),
    ...(layout ? { layout } : {}),
  }
}

export function injectHostMessage(ref: RefObject<WebView | null>, message: unknown): void {
  ref.current?.injectJavaScript(`globalThis.__applyHost(${JSON.stringify(message)});true;`)
}

/** `mcpAppFullscreen`'s payload: the View's name while it is open, `null` once it closes. */
export function parseMcpAppFullscreen(payload: unknown): { title: string } | null {
  const value = payload as Record<string, unknown> | undefined
  return value?.active === true ? { title: typeof value.title === 'string' ? value.title : '' } : null
}

export async function resolveNativeRequest(
  message: NativeRequest,
  ports: NativeActionPorts,
): Promise<NativeResult> {
  try {
    // Most actions only acknowledge; the few that answer merge their fields in.
    let result: Record<string, unknown> = {}
    if (message.action === 'launchSuggestedTask') {
      if (!ports.launchSuggestedTask) throw new Error('Suggested tasks are unavailable')
      await ports.launchSuggestedTask(payloadString(message, 'taskId'))
    } else if (message.action === 'launchBotHomeSuggestion') {
      if (!ports.launchBotHomeSuggestion) throw new Error('Bot Home suggestions are unavailable')
      const rawBotId = message.payload && typeof message.payload === 'object' ? (message.payload as Record<string, unknown>).botId : undefined
      const botId = typeof rawBotId === 'string' && rawBotId.trim() ? rawBotId.trim() : undefined
      await ports.launchBotHomeSuggestion({ suggestionId: payloadString(message, 'suggestionId'), ...(botId ? { botId } : {}) })
    } else if (message.action === 'subscribeDetail') {
      if (!ports.subscribeDetail) throw new Error('Details unavailable')
      result = await ports.subscribeDetail(payloadString(message, 'detailRef'), payloadString(message, 'subscriptionId'))
    } else if (message.action === 'unsubscribeDetail') {
      await ports.unsubscribeDetail?.(payloadString(message, 'subscriptionId'))
    } else if (message.action === 'loadNavigationIndex') {
      if (!ports.loadNavigationIndex) throw new Error('Navigation unavailable')
      result = { ...await ports.loadNavigationIndex() }
    } else if (message.action === 'loadHistoryWindow') {
      if (!ports.loadHistoryWindow) throw new Error('History unavailable')
      const direction = payloadString(message, 'direction')
      if (direction !== 'around' && direction !== 'before' && direction !== 'after') throw new Error('Invalid history direction')
      result = await ports.loadHistoryWindow(payloadString(message, 'anchorId'), direction)
    } else if (message.action === 'loadEarlier') {
      if (!ports.loadEarlier) throw new Error('History is unavailable')
      result = await ports.loadEarlier()
    } else if (message.action === 'loadWindowPage') {
      if (!ports.loadWindowPage) throw new Error('History is unavailable')
      const placement = payloadString(message, 'placement')
      if (placement !== 'older' && placement !== 'newer' && placement !== 'latest') throw new Error('Invalid window placement')
      result = await ports.loadWindowPage(placement)
    } else if (message.action === 'loadTranscriptFold') {
      if (!ports.loadTranscriptFold) throw new Error('History is unavailable')
      await ports.loadTranscriptFold(payloadString(message, 'messageId'), payloadString(message, 'fold'))
      result = { ok: true }
    } else if (message.action === 'loadFullMessage') {
      if (!ports.loadFullMessage) throw new Error('Message unavailable')
      result = await ports.loadFullMessage(payloadString(message, 'messageId'))
    } else if (message.action === 'openLink') {
      const url = payloadString(message, 'url')
      if (!/^https?:\/\//i.test(url)) throw new Error('unsupported link')
      await ports.openLink(url)
    } else if (message.action === 'openFile' || message.action === 'showInFolder') {
      await ports.openFile(payloadString(message, 'path'))
    } else if (message.action === 'previewFile') {
      const line = (message.payload as Record<string, unknown> | undefined)?.line
      // A malformed line is dropped, not fatal: the file still opens, just unanchored.
      await ports.previewFile(
        payloadString(message, 'path'),
        typeof line === 'number' && Number.isInteger(line) && line > 0 ? line : undefined,
        payloadRoot(message),
      )
    } else if (message.action === 'loadImage') {
      const confirmed = (message.payload as Record<string, unknown> | undefined)?.confirmed === true
      result = await ports.loadImage(payloadString(message, 'path'), confirmed, payloadRoot(message))
    } else if (message.action === 'loadVideoPoster') {
      result = { poster: await ports.loadVideoPoster(payloadString(message, 'path'), payloadRoot(message)) }
    } else if (message.action === 'loadTextFile') {
      result = await ports.loadTextFile(payloadString(message, 'path'), payloadRoot(message))
    } else if (message.action === 'loadAttachment') {
      result = { dataUri: await ports.loadAttachment(payloadString(message, 'messageId'), attachmentRef(message)) }
    } else if (message.action === 'previewAttachment') {
      await ports.previewAttachment(payloadString(message, 'messageId'), attachmentRef(message))
    } else if (message.action === 'resolveFavicon') {
      const url = payloadString(message, 'url')
      if (!/^https?:\/\//i.test(url)) throw new Error('unsupported link')
      const isDark = (message.payload as Record<string, unknown> | undefined)?.isDark === true
      result = { dataUrl: await ports.resolveFavicon(url, isDark) }
    } else if (message.action === 'previewImage') {
      const src = payloadString(message, 'src')
      if (!isPreviewableImageSource(src)) throw new Error('unsupported image source')
      const payload = (message.payload ?? {}) as Record<string, unknown>
      const generation = parseImageGenerationInfo(payload.generation)
      await ports.previewImage({
        src,
        ...(typeof payload.label === 'string' && payload.label ? { label: payload.label } : {}),
        ...(typeof payload.path === 'string' && payload.path ? { path: payload.path } : {}),
        ...(generation ? { generation } : {}),
      })
    } else if (message.action === 'previewMermaid') {
      const svg = payloadString(message, 'svg')
      if (!isPreviewableMermaid(svg)) throw new Error('unsupported mermaid diagram')
      await ports.previewMermaid(svg)
    } else if (message.action === 'copyText') {
      await ports.copyText(payloadString(message, 'text'))
    } else if (message.action === 'addSelectionToChat') {
      if (!ports.addSelectionToChat) throw new Error('Quotes unavailable')
      const rawMessageId = message.payload && typeof message.payload === 'object' ? (message.payload as Record<string, unknown>).messageId : undefined
      const messageId = typeof rawMessageId === 'string' && rawMessageId.trim() ? rawMessageId.trim() : undefined
      if (messageId) await ports.addSelectionToChat(payloadString(message, 'text'), messageId)
      else await ports.addSelectionToChat(payloadString(message, 'text'))
    } else if (message.action === 'startComment') {
      if (!ports.startComment) throw new Error('Comments unavailable')
      await ports.startComment(startCommentPayload(message))
    } else if (message.action === 'openComment') {
      if (!ports.openComment) throw new Error('Comments unavailable')
      await ports.openComment(payloadString(message, 'id'))
    } else if (message.action === 'openSessionLink' || message.action === 'sessionLinkMetadata') {
      const payload = message.payload as { ref?: import('@superone/shared/environment/refs').SessionRef; refs?: import('@superone/shared/environment/refs').SessionRef[] }
      const refs = message.action === 'openSessionLink' ? [payload?.ref] : payload?.refs
      if (!Array.isArray(refs) || refs.length > 50 || refs.some(ref => !ref || typeof ref.environmentId !== 'string' || typeof ref.sessionId !== 'string')) throw new Error('Invalid session references')
      for (const ref of refs) buildSessionLink(ref!)
      if (message.action === 'openSessionLink') {
        if (!ports.openSessionLink) throw new Error('Session links unavailable')
        await ports.openSessionLink(refs[0]!)
      } else {
        if (!ports.sessionLinkMetadata) throw new Error('Session metadata unavailable')
        result = { metadata: await ports.sessionLinkMetadata(refs as import('@superone/shared/environment/refs').SessionRef[]) }
      }
    } else if (message.action === 'sessionLinkError') {
      ports.sessionLinkError?.(payloadString(message, 'message'))
    } else if (message.action === 'openSession') {
      await ports.openSession(payloadString(message, 'sessionId'))
    } else if (message.action === 'resendFailedMessage') {
      await ports.resendFailedMessage(payloadString(message, 'messageId'))
    } else if (message.action === 'editFailedMessage') {
      await ports.editFailedMessage(payloadString(message, 'messageId'))
    } else if (message.action === 'reconnectAgent') {
      if (!ports.reconnectAgent) throw new Error('Agent reconnection is unavailable')
      await ports.reconnectAgent()
    } else if (message.action === 'sessionInboxAction') {
      const action = payloadString(message, 'action')
      if (action !== 'cancel' && action !== 'steer' && action !== 'queue') throw new Error('invalid pending input action')
      if (!ports.sessionInboxAction) throw new Error('Pending input controls are unavailable')
      await ports.sessionInboxAction(payloadString(message, 'inboxId'), action)
    } else if (message.action === 'queuedMessageAction') {
      const action = payloadString(message, 'action')
      if (action !== 'edit' && action !== 'steer') throw new Error('invalid queued message action')
      await ports.queuedMessageAction(payloadString(message, 'messageId'), action)
    } else if (message.action === 'mcpApp') {
      if (!ports.mcpApp) throw new Error('MCP Apps are unavailable')
      // Nested: the acknowledgement's `ok` below must not overwrite the host's.
      result = { response: await ports.mcpApp(parseMcpAppRequest(message.payload)) }
    } else if (message.action === 'modUi') {
      if (!ports.modUi) throw new Error('Mods are unavailable')
      result = { response: await ports.modUi(parseModUiPayload(message.payload)) }
    } else if (message.action === 'mcpAppDownload') {
      if (!ports.mcpAppDownload) throw new Error('Downloads are unavailable')
      await ports.mcpAppDownload(parseMcpAppDownloads(message.payload))
    } else if (message.action === 'mcpAppFullscreen') {
      await ports.mcpAppFullscreen?.(parseMcpAppFullscreen(message.payload))
    } else if (message.action === 'mcpAppToolsSync') {
      await ports.mcpAppToolsSync?.(parseMcpAppToolsSync(message.payload))
    } else if (message.action === 'mcpAppToolsRespond') {
      await ports.mcpAppToolsRespond?.(parseMcpAppToolsRespond(message.payload))
    } else if (message.action === 'haptic') {
      const style = (message.payload as Record<string, unknown> | undefined)?.style
      // An unknown strength still ticks: feedback is better than a silent gesture.
      await ports.haptic(typeof style === 'string' && HAPTIC_STYLES.has(style) ? style as HapticStyle : 'medium')
    } else if (message.action === 'setDraft') {
      await ports.setDraft(payloadString(message, 'text'))
    } else if (message.action === 'requestInput') {
      if (!ports.requestInput) throw new Error('Input requests are unavailable')
      const spec = admitInputRequestSpec((message.payload as Record<string, unknown> | undefined)?.spec, { userResources: true })
      if (!spec.ok) throw new Error(spec.error)
      await ports.requestInput(payloadString(message, 'messageId'), spec.spec)
    } else if (message.action === 'composerOpen') {
      if (!ports.composerOpen) throw new Error('Input requests are unavailable')
      const payload = message.payload as Record<string, unknown> | undefined
      const spec = admitInputRequestSpec(payload?.spec, { userResources: true })
      if (!spec.ok) throw new Error(spec.error)
      const output = admitInputRequestOutput(payload?.output)
      if (!output) throw new Error('"output" must be "caller" or "agent"')
      const viewId = payloadString(message, 'viewId'), localId = payloadString(message, 'localId')
      if (viewId.length > 128 || localId.length > 128) throw new Error('Invalid composer identity')
      result = { ...await ports.composerOpen({ messageId: payloadString(message, 'messageId'), viewId, localId, spec: spec.spec, output }) }
    } else if (message.action === 'composerRelease') {
      const viewId = payloadString(message, 'viewId')
      if (viewId.length > 128) throw new Error('Invalid composer identity')
      await ports.composerRelease?.(viewId)
    } else if (message.action === 'saveWidgetTemplate') {
      await ports.saveWidgetTemplate(parseSaveWidgetTemplate(message))
    } else if (message.action === 'answerQuestion') {
      await ports.answerQuestion(payloadString(message, 'requestId'), parseQuestionAnswers(message), parseQuestionNotes(message))
    } else if (message.action === 'dismissQuestion') {
      await ports.dismissQuestion(payloadString(message, 'requestId'))
    } else if (message.action === 'dismissSlashOutput') {
      await ports.dismissSlashOutput()
    } else if (message.action === 'documentInputFocus') {
      await ports.documentInputFocus((message.payload as Record<string, unknown> | undefined)?.focused === true)
    } else if (message.action === 'codexAsyncQuestionAnswer') {
      const answers = (message.payload as Record<string, unknown> | undefined)?.answers
      if (!Array.isArray(answers) || !answers.length || answers.some(answer => typeof answer !== 'string' || !answer.trim())) {
        throw new Error('invalid codexAsyncQuestionAnswer answers')
      }
      await ports.codexAsyncQuestionAnswer(payloadString(message, 'messageId'), payloadString(message, 'itemId'), answers)
    } else if (message.action === 'codexPlanApproval') {
      const status = payloadString(message, 'status')
      if (status !== 'approved' && status !== 'rejected') throw new Error('invalid codexPlanApproval status')
      const feedbackValue = (message.payload as Record<string, unknown> | undefined)?.feedback
      if (feedbackValue !== undefined && typeof feedbackValue !== 'string') {
        throw new Error('invalid codexPlanApproval feedback')
      }
      await ports.codexPlanApproval(
        payloadString(message, 'messageId'),
        status,
        feedbackValue,
      )
    } else {
      throw new Error(`${message.action} is not available on mobile`)
    }
    return { type: 'nativeActionResult', requestId: message.requestId, result: { ok: true, ...result } }
  } catch (error) {
    return {
      type: 'nativeActionResult',
      requestId: message.requestId,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

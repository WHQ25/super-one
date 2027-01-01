import { useRuntimeSlashCommands } from '@/harness-ui/use-runtime-slash-commands'
import { ComposerBox } from './ComposerBox'
import { RoomChatInput, type RoomComposerProps } from './RoomChatInput'
import { SlotList } from '@superone/ui-slots/react'
import '@/lib/ui-slots'
import { commitPerSession } from '@/stores/chat-store/helpers/store-helpers'
import { validateTurnAttachments } from '@superone/shared/attachment-validation'
import { useRef, useState, useCallback, useMemo, useEffect, useLayoutEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { cn } from '@superone/ui/lib/utils'
import { CODEX_REJECT_PLAN_PLACEHOLDER, getLatestCodexThreadId, runClaudeInterceptedCommand, selectActiveCodexSkills, selectActiveCursorSlashItems, selectCodexPrompts, selectOpenCodeCommands, useChatStore, useActiveSession, useIsRemoteLocked, useSessionScope } from '@/stores/chat'
import { useAppStore } from '@/stores/app'
import { ArrowUp, Loader2, X } from 'lucide-react'
import type { ImageEditDraft, MentionKind, SessionWriteTarget } from '@/stores/chat'
import type { ChatInputImage, ImageEditPart } from './chat-input-api'
import { ContextUsage } from './ContextUsage'
import { MentionPopup, type MentionPopupHandle } from './mentions/MentionPopup'
import { useShallow } from 'zustand/react/shallow'
import { useEditor, EditorContent, type JSONContent } from '@tiptap/react'
import { useComposerDraftSync } from './chat-input/useComposerDraftSync'
import { COMPOSER_EDITOR_ATTRIBUTES, createComposerBaseExtensions } from './chat-input/composerEditorConfig'
import { computeSingleLineWidth, hasBotComposerTopContent, measureInlineContentWidth, resolveBotEditorMultiline } from './chat-input/bot-composer-layout'
import { resolveComposerMentionAttrs } from './chat-input/resolveComposerMention'
import { serializeComposerDocument } from './chat-input/serializeComposerDocument'
import { ComposerActionsButton } from './media-composer/ComposerActionsButton'
import { MentionNode } from './mentions/mention-node'
import { findMiniAppMentionMarkers } from '@superone/shared/miniapp-mention-marker'
import { useMiniAppStore } from '@/stores/miniapp'
import { PasteChipNode } from './paste-chip-node'
import { isComposerPasteChip } from '@superone/shared/user-message-parts'
import { DesktopUserBubblePorts } from '../transcript/user-bubble-ports'
import { SlashDecoration } from './slash/slash-decoration'
import { EnvironmentMentionDecoration } from './mentions/environment-mention-decoration'
import { AgentEnvironmentMentionDecoration } from './mentions/agent-environment-mention-decoration'
import { SessionMentionDecoration, syncPortalMentionDismissed } from './mentions/session-mention-decoration'
import { GitMentionDecoration } from './mentions/git-mention-decoration'
import { useMentionContext } from './mentions/use-mention-context'
import { enabledGitMentionPortals } from '@superone/shared/git-mention-query'
import { useGitMentionCapabilities } from './mentions/use-git-mention-capabilities'
import { buildGitHubLinkPasteContent, resolvePastedGitHubChipTitles } from './mentions/github-link-paste'
import { useMcpAppFileRoute } from '@/components/mcp-apps/file-apps'
import { PromptKeywordDecoration, syncPromptKeywords } from './prompt-keyword-decoration'
import { WebLinkDecoration } from './web-link-decoration'
import { ComposerLinkPreview } from '../link-preview/ComposerLinkPreview'
import { ComposerModeBorder } from './ComposerModeBorder'
import { composerMode } from '@superone/shared/composer-mode'
import { currentCodexReasoningEffort } from '@/stores/chat-store/helpers/codex-helpers'
import { PromptSuggestion } from './prompt-suggestion'
import { ModPromptDecoration, applyModPromptEdit, caretTextOffset, setModPromptDecorations } from './chat-input/mod-prompt-decoration'
import { registerModComposer } from '@/lib/mod-ui/composer-bridge'
import { ModSessionMode } from '../mod/ModStatusSites'
import { relaysPromptEdits, sendPromptEdit } from '@/lib/mod-ui/registry'
import { ModCommandOutputSite, PromptEditRelay, clientKeyEvent, promptHintProps, promptHintText, useModSite, useModUi, type ClientKeyEvent } from '@superone/chat-view/mod-ui'
import { MOD_PROMPT_HINT_INSTANCE } from '@superone/shared/mod-ui'
import { PromptSuggestionChips } from './PromptSuggestionChips'
import { PluginStatusLines } from '../transcript/PluginNotice'
import { ModAbovePrompt, ModBesidePrompt } from '../mod/ModSurfaces'
import { addBrowserImageToChat, extractDraggedImageUrl } from '../../browser/browser-image'
import type { MentionNodeAttrs } from './mentions/mention-node'
import type { SlashCommandInfo, ImageAttachment } from '@superone/shared/agent-types'
import { goalComposerAction } from '@superone/shared/session-goal'
import { resolveGoalCapability } from '@superone/shared/harness/harness-capabilities'
import { acpAgentDisplayName, isAcpProtocolHarness, isGrokAcpAgent } from '@superone/shared/acp-brand'
import { toMentionPath } from '../chat-input-utils'
import { internalDragSource, isTreeOrFileDrag, isWithinFolder, readTreeEntries, toAbsolutePath } from '@/components/sidebar/drag-drop-utils'
import { fetchDroppedRows } from '@/components/sidebar/remote-drag-out'
import { AttachmentNode } from './attachment-node'
import { ChipSelection } from './chip-selection'
import { BrowserAnnotationChips } from '../../browser/BrowserAnnotationChips'
import { ImageEditNode } from './image-edit-node'
import { ReplyCommentChips } from './ReplyCommentChips'
import { requestReplyCommentEdit } from '../transcript/reply-comment-target'
import { buildChatImage, buildChatImageFromBase64, stageRemoteFile, uploadPending, useOriginalUploads, watchOriginals } from './attachment-originals'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import { formatBytes } from '@superone/shared/format-bytes'
import { ChatInputDirsHint } from './ChatInputDirsHint'
import { ContextBar } from './ContextBar'
import { McpAppContextAttachments } from './McpAppContextAttachments'
import { ModelSelector } from './ModelSelector'
import { AddDirPopup, type AddDirPopupHandle } from './AddDirPopup'
import { HARNESS_CAPABILITIES, resolveHarnessCapabilities } from '@superone/shared/harness/harness-capabilities'
import { HARNESS_STRATEGIES, inPlanMode } from '@/harness-ui/strategies'
import { MAX_PROJECT_EXTRA_DIRS } from '@superone/shared/project-extra-dirs'
import { markStartup } from '@superone/shared/startup-marks'
import { WorkflowSlashPopup, type WorkflowSlashPopupHandle, type WorkflowApplyPayload } from './slash/WorkflowSlashPopup'
import { parseWorkflowSlashLine } from './slash/workflow-slash-suggest'
// import { ProviderSlashPopup } from './slash/ProviderSlashPopup' // /provider popup retired — kept for reference
import { McpSlashPopup } from './slash/McpSlashPopup'
import { WorkflowsSlashPopup } from './slash/WorkflowsSlashPopup'
import { ReviewPanel } from './ReviewPanel'
import { SlashCommandContent } from './slash/SlashCommandContent'
import { StopButton } from './StopButton'
import { ScheduledSendButton } from './ScheduledSendButton'

/**
 * Beat at which an armed schedule re-reads the composer. Long enough that a
 * burst of typing is one write, short enough that the queued text is never
 * meaningfully behind what is on screen.
 */
const SCHEDULED_SEND_SYNC_MS = 400
/** A file this large is confirmed before it is copied and uploaded to a remote node. */
const REMOTE_FILE_CONFIRM_BYTES = 100 * 1024 * 1024
import { useScheduledSend, type ScheduledDraft } from '@/hooks/useScheduledSend'
import { SlashCommandSuggestions } from './slash/SlashCommandSuggestions'
import { computeMatchingSlashCommands } from './chat-input/computeMatchingSlashCommands'
import { plainTextToTiptapDoc, plainTextToTiptapParagraphContent } from '@/lib/composer/plain-text-to-tiptap-doc'
import { draftInlineContent, type DraftPart } from '@/lib/composer/message-draft'
import { segmentsText } from './chat-input/segments-text'
import { pastePartsFromHtml, type PastePart } from '@/lib/clipboard'
import { resolveSlashCommandsForProvider } from './chat-input/resolveSlashCommandsForProvider'
import { requestSideChat, useCanOpenSideChat } from '@/lib/side-chat-actions'
import { resolveChatInputPlaceholder } from './chat-input/resolveChatInputPlaceholder'
import { isBotHomeId } from '@superone/shared/bot-home'
import { isBotDmSession, useBotForProject } from '@/components/bots/use-active-bot'
import { executeBotSlashCommand, isLocalBotSlashCommand, parseLocalBotSlashCommand, useBotSlashCommands } from '@/components/bots/bot-slash-commands'
import { botMentionAllowsSpaces, useBotMentionSpaceLabels } from '@/components/bots/bot-mentions'
import { BotMentionDecoration } from '@/components/bots/bot-mention-decoration'
import { ComposerVoiceEntry } from './ComposerVoiceEntry'
import { useCodexRealtimeViewStore } from '@/stores/codex-realtime-view'
import { GoalIndicator } from './GoalIndicator'
import { ComposerToolbarCompactProvider, useToolbarChipCompact } from './composer-toolbar-compact'
import { resolveProvider } from '@/stores/chat-store/helpers/provider-routing'
import { cachedEnvironmentMentionLabels, loadEnvironmentMentionCandidates } from '@/lib/environment-mention-catalog'
import { mentionQueryAllowsSpaces, sessionProjectsOnHost } from './mentions/session-mention-query'
import { chatInputAPI, type MentionExtra } from './chat-input-api'
import { useEnvironmentItems } from '@/hooks/use-environment-label'
import { rasterizeSvg } from '@/lib/svg-source'
import { patchExtensionStorage } from './chat-input/extension-storage'
import { isUnsentSession } from '@/stores/chat-store/helpers/session-liveness'
import { prepareComposerSession } from '@/lib/prepare-composer-session'
import { useEnvironmentServes } from '@/hooks/use-environment-serves'
import { useCanSteerQueue, useDoubleEnterSteer } from './queued-steer'
import { useQueuedSteeringStore } from '@/stores/queued-steering'
import { newMessageId } from '@superone/shared/message-id'
import { callSession } from '@/lib/session-client'
import { useResolvedProviderId } from '../model-selector/useSelectorProviders'

export { chatInputAPI } from './chat-input-api'


/**
 * The plain text a composer last put on the clipboard. Pasting it back goes
 * through ProseMirror's own paste, which rebuilds its chips from the copied
 * HTML, instead of wrapping it all in one paste chip.
 */
/** The composer's own last copy or cut, so pasting it back keeps the plain text. */
const composerClipboard: { lastCopy: string | null } = { lastCopy: null }

/** Cheap identity for a mirrored attachment list; an attachment's bytes never change under its id. */
function attachmentsKey(attachments: readonly ImageAttachment[]): string {
  return attachments.map((a) => `${a.id ?? a.name}:${a.base64.length}:${a.originalPath ?? ''}`).join('|')
}

export function ChatInput({
  autoFocusOnMount = true,
  onMounted,
  room,
}: { autoFocusOnMount?: boolean; onMounted?: () => void; room?: RoomComposerProps } = {}) {
  if (room) {
    return <RoomChatInput {...room} autoFocusOnMount={autoFocusOnMount} onMounted={onMounted} />
  }
  return <SessionChatInput autoFocusOnMount={autoFocusOnMount} onMounted={onMounted} />
}

function SessionChatInput({
  autoFocusOnMount = true,
  onMounted,
}: { autoFocusOnMount?: boolean; onMounted?: () => void }) {
    const initialAutoFocusOnMount = useRef(autoFocusOnMount)
    const { t } = useTranslation()
    const activeProject = useChatStore((s) => s.activeProject)
    const { projectPath: mentionProject, fileRoot } = useMentionContext()
    const recentFolders = useAppStore((s) => s.recentFolders)
    const sessionProjectOptions = useMemo(
      () => sessionProjectsOnHost(recentFolders, mentionProject),
      [recentFolders, mentionProject],
    )
    // Which of `@git` / `@gh` this root can serve; a portal that is off types as plain text.
    const { caps: gitCaps } = useGitMentionCapabilities(fileRoot)
    const gitPortals = useMemo(() => enabledGitMentionPortals(gitCaps), [gitCaps])
    // Read from the editor's update handler, which is created once.
    const mentionProjectRef = useRef(mentionProject)
    const fileRootRef = useRef(fileRoot)
    const gitCapsRef = useRef(gitCaps)
    const gitPortalsRef = useRef(gitPortals)
    // Names such as "Mac mini" need their space. Load before the first `@`.
    useEffect(() => { void loadEnvironmentMentionCandidates(mentionProject) }, [mentionProject])
    const storeActions = useChatStore(useShallow((s) => ({
      setDraftText: s.setDraftText,
      setDraftJson: s.setDraftJson,
      sendMessage: s.sendMessage,
      steerQueuedMessage: s.steerQueuedMessage,
      editQueuedMessage: s.editQueuedMessage,
      interrupt: s.interrupt,
      addAttachment: s.addAttachment,
      removeAttachment: s.removeAttachment,
      removeAttachmentById: s.removeAttachmentById,
      clearAttachments: s.clearAttachments,
      removeBrowserAnnotation: s.removeBrowserAnnotation,
      clearBrowserAnnotations: s.clearBrowserAnnotations,
      addImageEdit: s.addImageEdit,
      addMention: s.addMention,
      removeMention: s.removeMention,
      dismissCommandPopup: s.dismissSlashCommandOutput,
      setShowReviewPanel: s.setShowReviewPanel,
      toggleMiniAppContext: s.toggleMiniAppContext,
      clearMiniAppContext: s.clearMiniAppContext,
      removeUserSelectionAt: s.removeUserSelectionAt,
      clearUserSelections: s.clearUserSelections,
      removeReplyComment: s.removeReplyComment,
      clearReplyComments: s.clearReplyComments,
      addDir: s.addDir,
      removeDir: s.removeDir,
    })))
    const { sendMessage, steerQueuedMessage, setShowReviewPanel } = storeActions
    const modUi = useModUi()
    const [modArgMatches, setModArgMatches] = useState<ReturnType<typeof computeMatchingSlashCommands>>([])
    const sessionScope = useSessionScope()
    const mcpRoute = useMcpAppFileRoute(sessionScope)
    const { text, draftJson, status, interruptPending, attachments, browserAnnotations, imageEdits, mentions, permissionMode, openCodeAgentId, hasPendingInteraction, queuedMessages, miniAppContexts, userSelections, replyComments, projectExtraDirs, additionalDirs, additionalDirsDirty } =
      useActiveSession(useShallow((s) => ({
        text: s.draftText,
        draftJson: s.draftJson,
        status: s.status,
        interruptPending: s.interruptPending,
        attachments: s.attachments,
        browserAnnotations: s.browserAnnotations,
        imageEdits: s.imageEdits,
        mentions: s.mentions,
        permissionMode: s.permissionMode,
        openCodeAgentId: s.openCodeAgentId,
        hasPendingInteraction: s.hasPendingInteraction,
        queuedMessages: s.queuedMessages,
        miniAppContexts: s.miniAppContexts,
        userSelections: s.userSelections,
        replyComments: s.replyComments,
        projectExtraDirs: s.projectExtraDirs,
        additionalDirs: s.additionalDirs,
        additionalDirsDirty: s.additionalDirsDirty,
      })))
    const {
      slashCommands, preferredProvider, sessionProvider, agents,
      selectedCodexCollaborationMode, codexPlanRejectHintActive, chatInputFocusNonce, chatInputRestoreFocusNonce,
      promptSuggestion, promptSuggestions, showReviewPanel,
      displayedSessionId, runtimeCapabilities,
    } = useActiveSession(useShallow((s) => ({
      slashCommands: s.slashCommands,
      preferredProvider: s.preferredProvider,
      sessionProvider: s.sessionProvider,
      agents: s.agents,
      selectedCodexCollaborationMode: s.selectedCodexCollaborationMode,
      codexPlanRejectHintActive: s.codexPlanRejectHintActive,
      chatInputFocusNonce: s.chatInputFocusNonce,
      chatInputRestoreFocusNonce: s.chatInputRestoreFocusNonce,
      promptSuggestion: s.promptSuggestion,
      promptSuggestions: s.promptSuggestions ?? [],
      showReviewPanel: s.showReviewPanel,
      displayedSessionId: sessionScope?.sessionId ?? s._activeSessionId,
      runtimeCapabilities: s.runtimeCapabilities,
    })))
    const focusMountSessionRef = useRef(displayedSessionId)
    const previousRestoreFocusNonceRef = useRef(chatInputRestoreFocusNonce)
    const realtimeVoiceEngaged = useCodexRealtimeViewStore((state) => {
      if (!displayedSessionId) return false
      const realtime = state.sessions[displayedSessionId]
      return Boolean(realtime?.starting || realtime?.realtimeSessionId)
    })
    const commandPopup = useActiveSession((s) => s.slashCommandOutput)
    const ultracode = useActiveSession((s) => s.ultracode)
    const reminderTurn = useActiveSession((s) => (s.status === 'streaming' || s.awaitingAssistantReply ? s.composerBorderTurn : null))
    const reminderArmed = useActiveSession((s) => s.composerBorderArmed)
    const codexReasoningEffort = useActiveSession((s) => currentCodexReasoningEffort(s.codexModels.find((m) => m.id === s.selectedCodexModel), s.selectedCodexReasoningEffort))
    // Every per-session write is routed to this pane's session, not the project's
    // active one — otherwise a non-active pane's write (e.g. the editor's draft
    // re-sync on remount) lands on whichever session happens to be active.
    const {
      setText, setDraftJson, editQueuedMessage, addAttachment, removeAttachment, removeAttachmentById, clearAttachments,
      removeBrowserAnnotation,
      clearBrowserAnnotations,
      addImageEdit,
      addMention, removeMention, dismissCommandPopup, toggleMiniAppContext,
      clearMiniAppContext, removeUserSelectionAt, clearUserSelections, removeReplyComment, clearReplyComments, addDir, removeDir,
      scopedInterrupt,
    } = useMemo(() => {
      const target = sessionScope ?? undefined
      return {
        // Every `setText` below is the composer echoing its own editor (each is
        // paired with an editor command whose `onUpdate` writes the matching
        // doc snapshot), so the snapshot must survive the text write.
        setText: (value: string) => storeActions.setDraftText(value, target, { keepDoc: true }),
        setDraftJson: (json: object | null) => storeActions.setDraftJson(json, target),
        editQueuedMessage: (id: string) => storeActions.editQueuedMessage(id, target),
        addAttachment: (a: Parameters<typeof storeActions.addAttachment>[0]) => storeActions.addAttachment(a, target),
        removeAttachment: (i: number) => storeActions.removeAttachment(i, target),
        removeAttachmentById: (id: string) => storeActions.removeAttachmentById(id, target),
        clearAttachments: () => storeActions.clearAttachments(target),
        removeBrowserAnnotation: (id: string) => storeActions.removeBrowserAnnotation(id, target),
        clearBrowserAnnotations: () => storeActions.clearBrowserAnnotations(target),
        addImageEdit: (edit: ImageEditDraft) => storeActions.addImageEdit(edit, target),
        addMention: (m: Parameters<typeof storeActions.addMention>[0]) => storeActions.addMention(m, target),
        removeMention: (v: string) => storeActions.removeMention(v, target),
        dismissCommandPopup: () => storeActions.dismissCommandPopup(target),
        toggleMiniAppContext: (id: string) => storeActions.toggleMiniAppContext(id, target),
        clearMiniAppContext: (id: string) => storeActions.clearMiniAppContext(id, target),
        removeUserSelectionAt: (i: number) => storeActions.removeUserSelectionAt(i, target),
        clearUserSelections: () => storeActions.clearUserSelections(target),
        removeReplyComment: (id: string) => storeActions.removeReplyComment(id, target),
        clearReplyComments: () => storeActions.clearReplyComments(target),
        addDir: (p: string, scope: 'session' | 'project') => storeActions.addDir(p, scope, target),
        removeDir: (p: string, scope: 'session' | 'project') => storeActions.removeDir(p, scope, target),
        // Stop must interrupt the pane it is rendered in, not whichever session
        // happens to be the project's active one.
        scopedInterrupt: () => storeActions.interrupt(target),
      }
    }, [storeActions, sessionScope])
    const fileInputRef = useRef<HTMLInputElement>(null)

    const [slashIndex, setSlashIndex] = useState(-1)
    const [slashDismissed, setSlashDismissed] = useState(false)
    // Slash rows register their buttons here so the selection can scroll into view.
    const [slashItemElements] = useState(() => new Map<number, HTMLButtonElement>())

    const [isDragging, setIsDragging] = useState(false)
    const dragCounterRef = useRef(0)

    const [mentionActive, setMentionActive] = useState(false)
    const mentionRef = useRef<MentionPopupHandle>(null)
    const [hasPasteChips, setHasPasteChips] = useState(false)
    // Read from the editor, so a restored draft still waits on the files it names.
    const [mentionUploads, setMentionUploads] = useState<string[]>([])
    const setMentionUploadsIfChanged = useCallback((uploads: string[]) => {
      setMentionUploads((prev) => (prev.length === uploads.length && prev.every((p, i) => p === uploads[i]) ? prev : uploads))
    }, [])

    const [addDirIndex, setAddDirIndex] = useState(0)
    const addDirRef = useRef<AddDirPopupHandle>(null)
    const [workflowSlashIndex, setWorkflowSlashIndex] = useState(0)
    const workflowSlashRef = useRef<WorkflowSlashPopupHandle>(null)

    // The open mention: the ref serves the editor's callbacks, the query state the popup.
    const mentionInfoRef = useRef<{ atPos: number; query: string } | null>(null)
    const [mentionQuery, setMentionQuery] = useState<string | null>(null)
    const setMentionInfo = useCallback((info: { atPos: number; query: string } | null) => {
      mentionInfoRef.current = info
      setMentionQuery(info?.query ?? null)
    }, [])
    const mentionEmptyByAtRef = useRef<Map<number, string>>(new Map())
    /** @ token positions the user dismissed with Escape — treat as plain text until that `@` is gone. */
    const mentionDismissedAtRef = useRef<Set<number>>(new Set())
    const mentionActiveRef = useRef(mentionActive)
    const placeholderTextRef = useRef('')
    const slashCommandsRef = useRef(slashCommands)
    const mentionsRef = useRef(mentions)
    const attachmentsRef = useRef(attachments)
    const removeAttachmentByIdRef = useRef(removeAttachmentById)
    const setDraftJsonRef = useRef(setDraftJson)
    const removeMentionRef = useRef(removeMention)
    const addMentionRef = useRef(addMention)
    const processSelectedFilesRef = useRef<(files: FileList | File[]) => void>(() => {})
    const pastePartsRef = useRef<(parts: PastePart[]) => Promise<void>>(async () => {})
    const setTextRef = useRef(setText)
    const matchingCommandsRef = useRef<typeof matchingCommands>([])
    const slashDismissedRef = useRef(false)
    const handleKeyDownRef = useRef<(e: KeyboardEvent) => boolean>(() => false)
    // `prompt.edit` relay: the key behind the next edit, and who made it.
    const promptRelayRef = useRef<{ sessionId: string; relay: PromptEditRelay } | null>(null)
    const lastKeyRef = useRef<ClientKeyEvent | null>(null)
    const modEditByRef = useRef<'app' | 'plugin' | null>(null)
    const promptSuggestionRef = useRef(promptSuggestion)

    useEffect(() => {
      if (slashIndex >= 0) {
        slashItemElements.get(slashIndex)?.scrollIntoView({ block: 'nearest' })
      }
    }, [slashIndex, slashItemElements])

    const isRemoteLocked = useIsRemoteLocked()
    const isRemoteLockedRef = useRef(isRemoteLocked)
    // Latest props and state for the editor's callbacks, which are created once.
    useLayoutEffect(() => {
      mentionProjectRef.current = mentionProject
      fileRootRef.current = fileRoot
      gitCapsRef.current = gitCaps
      mentionActiveRef.current = mentionActive
      slashCommandsRef.current = slashCommands
      mentionsRef.current = mentions
      attachmentsRef.current = attachments
      removeAttachmentByIdRef.current = removeAttachmentById
      setDraftJsonRef.current = setDraftJson
      removeMentionRef.current = removeMention
      addMentionRef.current = addMention
      setTextRef.current = setText
      promptSuggestionRef.current = promptSuggestion
      isRemoteLockedRef.current = isRemoteLocked
    })
    const isStreaming = status === 'streaming'
    const activeProviderForResources = resolveProvider({ sessionProvider, preferredProvider })
    const resolvedCodexProviderId = useResolvedProviderId('codex')
    // One folder set for every harness now — nothing swaps with the provider.
    const slashPolicy = HARNESS_STRATEGIES[activeProviderForResources].slash
    // A node can turn compact and extra roots off for a one-shot Cursor session.
    // Desktop local sessions have no runtime override, so the static flags stay on.
    const harnessCapabilities = resolveHarnessCapabilities(activeProviderForResources, runtimeCapabilities)
    const supportsAdditionalDirs = harnessCapabilities.supportsAdditionalDirs
    const supportsCompact = harnessCapabilities.supportsCompact
    const promptKeywords = HARNESS_CAPABILITIES[activeProviderForResources].promptKeywords
    const borderMode = useMemo(
      () => composerMode({
        text, promptKeywords, ultracode,
        codexReasoningEffort: activeProviderForResources === 'codex' ? codexReasoningEffort : null,
        reminderTurn,
        reminderArmed,
      }),
      [text, promptKeywords, ultracode, activeProviderForResources, codexReasoningEffort, reminderTurn, reminderArmed],
    )
    const canOpenSideChat = useCanOpenSideChat()
    const isCodexPlanMode = activeProviderForResources === 'codex' && selectedCodexCollaborationMode === 'plan'
    const planMode = inPlanMode(activeProviderForResources, { permissionMode, selectedCodexCollaborationMode, openCodeAgentId })
    const hasContent = text.trim().length > 0 || attachments.length > 0 || browserAnnotations.length > 0 || replyComments.length > 0 || mentions.length > 0 || hasPasteChips
    const codexDirsPendingNextTurn = activeProviderForResources === 'codex' && isStreaming && additionalDirsDirty
    const sessionProject = sessionScope?.projectPath ?? activeProject
    const scheduleServed = useEnvironmentServes(sessionProject, 'session.scheduledSend.set')
    // The default message ("Continue") only makes sense against a conversation
    // that exists. In a session nobody has sent in, an empty composer has
    // nothing to schedule — and arming it would create a session holding a
    // message the user never wrote.
    const sessionIsUnsent = useActiveSession(isUnsentSession)
    const canArmSchedule = hasContent || !sessionIsUnsent
    const {
      scheduled, loading: scheduledLoading, deliveredNonce, schedule: scheduleSend,
      setDraft: setScheduledDraft, setArmed: setArmedScheduled, setSendAt, clear: clearScheduled,
    } = useScheduledSend(displayedSessionId, sessionProject)
    // Any queued send blocks an immediate one, answered or not. Under a usage
    // limit an immediate send only bounces off the same wall, and under an armed
    // schedule it would empty the composer that schedule mirrors, sending the
    // same text twice. The ways out of an offer are dismissing it, switching
    // provider — a different quota retires it — or the reset itself, which
    // retires it in main; not sending past it.
    //
    // `scheduledLoading` counts too: until the read for this session lands, a
    // null schedule means "not known yet", and sending into that window would go
    // out immediately *and* again when the armed row arrives and comes due.
    // A full-size original still uploading to a remote node holds the send: the message names it.
    // So does a file staged for a remote session's agent, named by a mention chip.
    const originalStatuses = useOriginalUploads((s) => s.statuses)
    const uploadPaths = useMemo(
      () => [...attachments.flatMap((a) => (a.originalPath ? [a.originalPath] : [])), ...mentionUploads, ...imageEdits.flatMap((e) => e.uploadPaths ?? [])],
      [attachments, mentionUploads, imageEdits],
    )
    const originalsHeld = uploadPaths.some((path) => uploadPending(path, originalStatuses))
    // A failed one waits on the user instead, through its chip.
    const originalsUploading = uploadPaths.some((path) => originalStatuses[path]?.state !== 'failed' && uploadPending(path, originalStatuses))
    useEffect(() => {
      watchOriginals(uploadPaths)
    }, [uploadPaths])
    const canSend = hasContent && !interruptPending && !isRemoteLocked && !codexDirsPendingNextTurn
      && !scheduledLoading && !scheduled && !originalsHeld
    const isBotHomeThread = isBotHomeId(displayedSessionId ?? '')
    const canSteerQueue = useCanSteerQueue(sessionProject, activeProviderForResources, runtimeCapabilities, status) && !isBotHomeThread
    const doubleEnterSteer = useDoubleEnterSteer(canSteerQueue)
    useEffect(() => {
      doubleEnterSteer.disarm()
    }, [displayedSessionId, doubleEnterSteer])
    const showAgentMentions = activeProviderForResources === 'claude'



    const codexPrompts = useChatStore(selectCodexPrompts)
    const codexSkills = useChatStore(selectActiveCodexSkills)
    const openCodeSlashCommands = useRuntimeSlashCommands('opencode', selectOpenCodeCommands)
    const cursorFsSlashItems = useChatStore(selectActiveCursorSlashItems)
    const codexThreadId = useActiveSession((s) => getLatestCodexThreadId(s.messages))
    /**
     * Goal mode: the composer's next send is the objective, not a prompt.
     * Local like the review panel — it is a composer posture, not session state
     * — and dropped on a session switch so a half-typed goal cannot land on a
     * sibling session.
     */
    const [goalComposing, setGoalComposing] = useState(false)
    const [goalComposingFor, setGoalComposingFor] = useState(displayedSessionId)
    if (goalComposingFor !== displayedSessionId) {
      setGoalComposingFor(displayedSessionId)
      setGoalComposing(false)
    }

    /**
     * Codex is the one harness whose goal does not arrive unprompted: the app
     * server only reports it when asked. The read primes the store rather than
     * local state — `CodexGoalController` emits `session_goal` off the same
     * fetch, so everything downstream stays on the shared field.
     */
    useEffect(() => {
      if (activeProviderForResources !== 'codex' || !sessionProject || !displayedSessionId || !codexThreadId) return
      void callSession(sessionProject, displayedSessionId, 'session.getGoal', {}).catch(() => {})
      // A thread opened already finished never emits turn/completed here. Sample
      // that turn once the composer is idle. The server dedupes the same turn.
      if (status === 'idle') {
        void callSession(sessionProject, displayedSessionId, 'session.catchUpPrompt', {}).catch(() => {})
      }
    }, [activeProviderForResources, sessionProject, displayedSessionId, codexThreadId, status])

    /**
     * dsh mounts no command surface of its own: `dsh-commands` and every
     * `command-*` row stay out because SuperOne owns slash. `/compact` is the
     * one command, and the backend implements it directly over
     * `ctx.compaction.compactNow()`. The session's user-invocable skills follow;
     * a picked `/name` is sent as text and `dsh-tool-skill` injects the skill.
     */
    const deepseekSkills = useActiveSession((s) => s.sessionSlashCommands)
    const deepseekSlashCommands = useMemo<SlashCommandInfo[]>(() => ([
      // Shared wording, not a shared surface — dsh has no Codex thread.
      { name: 'compact', description: t('chat.codexCommands.compactDesc'), argumentHint: '', isSkill: false },
      ...(deepseekSkills ?? []).filter((skill) => skill.name !== 'compact'),
    ]), [t, deepseekSkills])

    const codexSlashCommands = useMemo<SlashCommandInfo[]>(() => ([
      { name: 'reset', description: t('chat.codexCommands.resetDesc'), argumentHint: '', isSkill: false },
      ...(resolvedCodexProviderId === null
        ? [
            { name: 'login', description: t('chat.codexCommands.loginDesc'), argumentHint: '', isSkill: false },
            { name: 'logout', description: t('chat.codexCommands.logoutDesc'), argumentHint: '', isSkill: false },
          ]
        : []),
      { name: 'review', description: t('chat.codexCommands.reviewDesc'), argumentHint: 'branch <name> | commit <sha>', isSkill: false },
      { name: 'compact', description: t('chat.codexCommands.compactDesc'), argumentHint: '', isSkill: false },
      { name: 'plan', description: t('chat.codexCommands.planDesc'), argumentHint: '', isSkill: false },
      // /provider command retired — provider selection moved into the model selector (kept for reference)
      // { name: 'provider', description: t('chat.codexCommands.providerDesc'), argumentHint: '', isSkill: false },
      { name: 'mcp', description: t('chat.codexCommands.mcpDesc'), argumentHint: '', isSkill: false },
      ...codexPrompts,
      ...codexSkills.map((s): SlashCommandInfo => ({ name: s.name, description: s.description, argumentHint: s.argumentHint ?? '', isSkill: true })),
    ]), [t, resolvedCodexProviderId, codexPrompts, codexSkills])

    const acpSlashCommandsFromAgent = useActiveSession((s) => s.acpSlashCommands)
    const acpSlashCommandsStatus = useActiveSession((s) => s.acpSlashCommandsStatus)
    const acpAgentId = useActiveSession((s) => s.acpAgentId)
    const sessionGoal = useActiveSession((s) => s.sessionGoal)
    const pluginStatus = useActiveSession((s) => s.pluginStatus)
    const grokAgents = useChatStore((s) => s.harnessResources?.['acp-grok']?.agents)
    const antiAgents = useChatStore((s) => s.harnessResources?.['acp-antigravity']?.agents)
    const ensureAcpSlashCommands = useChatStore((s) => s.ensureAcpSlashCommands)
    // Catalog may be empty in a fresh mini-window; fall back to id-derived brand name.
    const acpAgentName = [...(grokAgents ?? []), ...(antiAgents ?? [])].find((a) => a.id === acpAgentId)?.name
      ?? (acpAgentId ? acpAgentDisplayName(acpAgentId) : null)

    // `null` here is the single gate for the whole goal surface: command row,
    // composer interception, goal mode and indicator all hang off it.
    const goalCapability = resolveGoalCapability(activeProviderForResources, acpAgentId)
    // ACP is a container, so the brand a goal belongs to is the agent's.
    const goalHarnessName = isAcpProtocolHarness(activeProviderForResources)
      ? acpAgentName ?? HARNESS_CAPABILITIES[activeProviderForResources].displayName
      : HARNESS_CAPABILITIES[activeProviderForResources].displayName
    const acpSlashCommands = useMemo<SlashCommandInfo[]>(() => {
      const local: SlashCommandInfo[] = [
        { name: 'clear', description: t('chat.acpCommands.clearDesc'), argumentHint: '', isSkill: false },
        {
          name: 'mcp',
          description: t('chat.acpCommands.mcpDesc'),
          argumentHint: '',
          isSkill: false,
        },
      ]
      if (acpAgentId !== 'antigravity') {
        local.push({
          name: 'workflows',
          description: t('chat.acpCommands.workflowsDesc'),
          argumentHint: '',
          isSkill: false,
        })
      }
      if (isGrokAcpAgent(acpAgentId)) {
        local.push({
          name: 'recap',
          description: t('chat.acpCommands.recapDesc'),
          argumentHint: '',
          isSkill: false,
        })
      }
      const seen = new Set(local.map((c) => c.name))
      const rawAgentCmds = Array.isArray(acpSlashCommandsFromAgent) ? acpSlashCommandsFromAgent : []
      const agentCmds: SlashCommandInfo[] =
        rawAgentCmds.length > 0 || acpAgentId !== 'antigravity'
          ? rawAgentCmds
          : [
              {
                name: 'plan',
                description:
                  'Plan carefully before executing a task (generates an implementation plan artifact and awaits user approval).',
                argumentHint: '',
                isSkill: false,
              },
              {
                name: 'compact',
                description: 'Compact or summarize conversation context to free up the context window.',
                argumentHint: '',
                isSkill: false,
              },
              {
                name: 'goal',
                description: 'Run a thorough long-running task until the goal is fully achieved.',
                argumentHint: '',
                isSkill: false,
              },
              {
                name: 'schedule',
                description: 'Run an instruction on a recurring schedule or set a one-time timer.',
                argumentHint: '',
                isSkill: false,
              },
              {
                name: 'browser',
                description: 'Browse the web or interact with web applications.',
                argumentHint: '',
                isSkill: false,
              },
              {
                name: 'grill-me',
                description: 'Align on a plan through an interactive interview to resolve design decisions.',
                argumentHint: '',
                isSkill: false,
              },
              {
                name: 'teamwork',
                description: 'Coordinate a team of autonomous agents working together.',
                argumentHint: '',
                isSkill: false,
              },
              {
                name: 'learn',
                description: 'Persist a learned correction or setup for future tasks.',
                argumentHint: '',
                isSkill: false,
              },
              {
                name: 'boost',
                description: 'Deep thinking, strategic planning, and rigorous verification for complex tasks.',
                argumentHint: '',
                isSkill: false,
              },
              {
                name: 'usage',
                description: 'Display model quota usage and reset times.',
                argumentHint: '',
                isSkill: false,
              },
              {
                name: 'logout',
                description: 'Sign out of Antigravity and clear stored credentials.',
                argumentHint: '',
                isSkill: false,
              },
            ]
      const fromAgent = agentCmds.filter((c) => {
        const name = c.name.replace(/^\//, '').trim()
        if (!name || seen.has(name)) return false
        seen.add(name)
        return true
      }).map((c) => ({
        ...c,
        name: c.name.replace(/^\//, '').trim(),
        isSkill: Boolean(c.isSkill),
      }))
      return [...fromAgent, ...local]
    }, [t, acpSlashCommandsFromAgent, acpAgentId])

    const cursorSlashCommands = useMemo<SlashCommandInfo[]>(() => {
      const host: SlashCommandInfo[] = [
        { name: 'clear', description: t('chat.acpCommands.clearDesc'), argumentHint: '', isSkill: false },
        { name: 'mcp', description: t('chat.codexCommands.mcpDesc'), argumentHint: '', isSkill: false },
        ...(supportsCompact
          ? [{ name: 'compact', description: t('chat.codexCommands.compactDesc'), argumentHint: '', isSkill: false }]
          : []),
      ]
      const hostNames = new Set(host.map((cmd) => cmd.name))
      const seenFs = new Set<string>()
      const fromFs = cursorFsSlashItems.flatMap((item) => {
        const name = item.name.replace(/^\//, '').trim()
        if (!name || hostNames.has(name)) return []
        const key = `${item.isSkill ? 'skill' : 'command'}:${name}`
        if (seenFs.has(key)) return []
        seenFs.add(key)
        return [{ ...item, name }]
      })
      return [...host, ...fromFs]
    }, [t, cursorFsSlashItems, supportsCompact])

    // Each harness owns an explicit catalog and can never inherit Claude entries.
    // `/add-dir` is the one exception: it is a host command over a harness-neutral
    // folder set, so it is offered from a single gate rather than copied into
    const activeBot = useBotForProject(sessionProject)
    const isBotDm = isBotDmSession(activeBot, displayedSessionId, sessionScope)
    const botVoiceId = isBotDm
      && activeBot?.spec?.computer?.kind === 'host'
      && !activeBot.pausedAt
      && !activeBot.harnessDisabled
      ? activeBot.id
      : undefined
    const botComposerTopRef = useRef<HTMLDivElement>(null)
    const botComposerRowRef = useRef<HTMLDivElement>(null)
    const botActionsWrapRef = useRef<HTMLDivElement>(null)
    const botTrailingWrapRef = useRef<HTMLDivElement>(null)
    const botEditorWrapRef = useRef<HTMLDivElement>(null)
    const prevBotComposerExpandedRef = useRef<boolean | null>(null)
    const prevBotComposerHeightRef = useRef<number | null>(null)
    const botComposerAnimatingRef = useRef(false)
    const [botComposerTopContent, setBotComposerTopContent] = useState(false)
    const [botEditorMultiline, setBotEditorMultiline] = useState(false)
    const botEditorMultilineRef = useRef(false)
    useLayoutEffect(() => {
      if (!isBotDm) return
      const el = botComposerTopRef.current
      if (!el) return
      const sync = () => {
        const next = hasBotComposerTopContent(el)
        setBotComposerTopContent((prev) => (prev === next ? prev : next))
      }
      sync()
      if (typeof MutationObserver === 'undefined') return
      const observer = new MutationObserver(sync)
      observer.observe(el, { childList: true })
      return () => observer.disconnect()
    }, [isBotDm])
    useLayoutEffect(() => {
      botEditorMultilineRef.current = botEditorMultiline
    }, [botEditorMultiline])
    useEffect(() => {
      if (!isBotDm) return
      const el = botEditorWrapRef.current
      if (!el) return
      const measure = () => {
        const row = botComposerRowRef.current
        const syncIdleHeight = () => {
          if (row && !botComposerAnimatingRef.current) {
            prevBotComposerHeightRef.current = row.getBoundingClientRect().height
          }
        }
        const commitMultiline = (next: boolean) => {
          if (next !== botEditorMultilineRef.current) {
            botEditorMultilineRef.current = next
            setBotEditorMultiline(next)
            return
          }
          syncIdleHeight()
        }
        if (!text) {
          commitMultiline(false)
          return
        }
        const pm = el.querySelector('.ProseMirror') as HTMLElement | null
        if (!pm) {
          commitMultiline(text.includes('\n'))
          return
        }
        const firstP = pm.querySelector('p') as HTMLElement | null
        const lineHeight = firstP ? parseFloat(getComputedStyle(firstP).lineHeight) || 24 : 24
        const contentHeight = firstP ? firstP.getBoundingClientRect().height : pm.scrollHeight
        const inlineContentWidth = firstP ? measureInlineContentWidth(firstP) : null
        const singleLineWidth = row
          ? computeSingleLineWidth({
              containerWidth: row.clientWidth,
              leadingWidth: botActionsWrapRef.current?.getBoundingClientRect().width ?? 0,
              trailingWidth: botTrailingWrapRef.current?.getBoundingClientRect().width ?? 0,
              columnGap: parseFloat(getComputedStyle(row).columnGap) || 6,
            })
          : null
        commitMultiline(resolveBotEditorMultiline({
          prev: botEditorMultilineRef.current,
          text,
          hasMultipleBlocks: pm.children.length > 1,
          contentHeight,
          lineHeight,
          inlineContentWidth,
          singleLineWidth,
        }))
      }
      measure()
      if (typeof ResizeObserver === 'undefined') return
      const ro = new ResizeObserver(measure)
      ro.observe(el)
      if (botComposerRowRef.current) ro.observe(botComposerRowRef.current)
      if (botActionsWrapRef.current) ro.observe(botActionsWrapRef.current)
      if (botTrailingWrapRef.current) ro.observe(botTrailingWrapRef.current)
      return () => ro.disconnect()
    }, [isBotDm, text])
    const botComposerExpanded = isBotDm && (botComposerTopContent || botEditorMultiline || text.includes('\n'))
    useLayoutEffect(() => {
      if (!isBotDm) {
        prevBotComposerExpandedRef.current = null
        prevBotComposerHeightRef.current = null
        botComposerAnimatingRef.current = false
        return
      }
      const row = botComposerRowRef.current
      if (!row) return
      const prevExpanded = prevBotComposerExpandedRef.current
      prevBotComposerExpandedRef.current = botComposerExpanded
      if (prevExpanded === null || prevExpanded === botComposerExpanded) {
        if (!botComposerAnimatingRef.current) {
          prevBotComposerHeightRef.current = row.getBoundingClientRect().height
        }
        return
      }
      if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
        prevBotComposerHeightRef.current = row.getBoundingClientRect().height
        return
      }
      const from = prevBotComposerHeightRef.current ?? row.getBoundingClientRect().height
      row.style.transition = 'none'
      row.style.height = ''
      const to = row.scrollHeight
      prevBotComposerHeightRef.current = to
      if (Math.abs(to - from) < 1) {
        botComposerAnimatingRef.current = false
        row.style.overflow = ''
        row.style.transition = ''
        return
      }
      const clear = (capture = true) => {
        botComposerAnimatingRef.current = false
        row.style.height = ''
        row.style.overflow = ''
        row.style.transition = ''
        if (capture) prevBotComposerHeightRef.current = row.getBoundingClientRect().height
      }
      botComposerAnimatingRef.current = true
      row.style.overflow = 'hidden'
      row.style.height = `${from}px`
      void row.offsetHeight
      row.style.transition = 'height 200ms ease-out'
      row.style.height = `${to}px`
      const onEnd = (event: TransitionEvent) => {
        if (event.target !== row || event.propertyName !== 'height') return
        row.removeEventListener('transitionend', onEnd)
        window.clearTimeout(timer)
        clear()
      }
      row.addEventListener('transitionend', onEnd)
      const timer = window.setTimeout(() => {
        row.removeEventListener('transitionend', onEnd)
        clear()
      }, 260)
      return () => {
        row.removeEventListener('transitionend', onEnd)
        window.clearTimeout(timer)
        prevBotComposerHeightRef.current = row.getBoundingClientRect().height
        clear(false)
      }
    }, [isBotDm, botComposerExpanded])
    const botMentionSpaceLabels = useBotMentionSpaceLabels(activeBot)
    const activeBotRef = useRef(activeBot)
    const botMentionSpaceLabelsRef = useRef(botMentionSpaceLabels)
    useLayoutEffect(() => {
      activeBotRef.current = activeBot
      botMentionSpaceLabelsRef.current = botMentionSpaceLabels
    })
    const effectiveGitPortals = useMemo(() => (activeBot ? [] : gitPortals), [activeBot, gitPortals])
    const botSlashCommands = useBotSlashCommands(activeBot)
    const activeSlashCommands = useMemo(
      () => {
        if (activeBot) return botSlashCommands
        const base = resolveSlashCommandsForProvider(activeProviderForResources, {
          claude: slashCommands,
          codex: codexSlashCommands,
          'acp-grok': acpSlashCommands,
          'acp-antigravity': acpSlashCommands,
          opencode: openCodeSlashCommands,
          cursor: cursorSlashCommands,
          dsh: deepseekSlashCommands,
        })
        const withDirs = !supportsAdditionalDirs || base.some((c) => c.name === 'add-dir')
          ? base
          : [...base, {
            name: 'add-dir',
            description: t('chat.codexCommands.addDirDesc'),
            argumentHint: '[project|session] [dir]',
            isSkill: false,
          }]
        // `/side` follows the same single-gate rule as `/add-dir`: a host command
        // over a harness-neutral capability, offered wherever that capability is
        // real rather than copied into each catalog.
        const withSide = !canOpenSideChat || withDirs.some((c) => c.name === 'side')
          ? withDirs
          : [...withDirs, {
            name: 'side',
            description: t('sideChat.commandDesc'),
            argumentHint: '',
            isSkill: false,
          }]
        // `/goal` follows the same single-gate rule. Claude already reports its
        // own `goal` command, so dedupe rather than offering the row twice.
        const withMedia = withSide
        if (!goalCapability || withMedia.some((c) => c.name === 'goal')) return withMedia
        return [...withMedia, {
          name: 'goal',
          description: t('chat.goal.commandDesc'),
          argumentHint: t(`chat.goal.${goalCapability.semantics}.argumentHint`),
          isSkill: false,
        }]
      },
      [t, activeBot, botSlashCommands, supportsAdditionalDirs, canOpenSideChat, goalCapability, activeProviderForResources, slashCommands, codexSlashCommands, acpSlashCommands, openCodeSlashCommands, cursorSlashCommands, deepseekSlashCommands],
    )

    const commandMatches = useMemo(
      () => computeMatchingSlashCommands(text, activeSlashCommands, activeProviderForResources),
      [activeProviderForResources, text, activeSlashCommands],
    )

    // Text that no mod can complete drops the last completions during render.
    const modArgsKey = [modUi?.client, text, slashDismissed, commandMatches.length]
    const [modArgsFor, setModArgsFor] = useState<unknown[] | null>(null)
    if (!modArgsFor || modArgsKey.some((input, i) => input !== modArgsFor[i])) {
      setModArgsFor(modArgsKey)
      const client = modUi?.client
      if (!client?.isAvailable || !/^\/([^\s\n]+)\s+([^\n]*)$/.test(text) || slashDismissed || commandMatches.length > 0) {
        setModArgMatches([])
      }
    }

    useEffect(() => {
      const client = modUi?.client
      const match = /^\/([^\s\n]+)\s+([^\n]*)$/.exec(text)
      if (!client?.isAvailable || !match || slashDismissed || commandMatches.length > 0) return
      const cmdName = match[1]
      let cancelled = false
      const timer = setTimeout(() => {
        void client.act('promptAutocomplete', {
          text,
          cursor: text.length,
          surface: 'desktop',
          clientId: client.clientId,
        }).then((res) => {
          if (cancelled || !res || typeof res !== 'object') return
          const rawList = Array.isArray(res.items)
            ? res.items
            : Array.isArray(res.suggestions)
              ? res.suggestions
              : Array.isArray(res.completions)
                ? res.completions
                : []
          const mapped = rawList.flatMap((entry) => {
            if (typeof entry === 'string') {
              const trimmed = entry.trim()
              if (!trimmed) return []
              const name = trimmed.startsWith('/') ? trimmed.slice(1) : `${cmdName} ${trimmed}`
              return [{ name, description: '', argumentHint: '', isSkill: false, matchIndices: [] as number[], score: 0, matched: true }]
            }
            if (!entry || typeof entry !== 'object') return []
            const rec = entry as Record<string, unknown>
            const insert = typeof rec.insertText === 'string'
              ? rec.insertText
              : typeof rec.text === 'string'
                ? rec.text
                : typeof rec.value === 'string'
                  ? rec.value
                  : typeof rec.label === 'string'
                    ? rec.label
                    : ''
            const trimmed = insert.trim()
            if (!trimmed) return []
            const name = trimmed.startsWith('/')
              ? trimmed.slice(1)
              : trimmed.startsWith(`${cmdName} `)
                ? trimmed
                : `${cmdName} ${trimmed}`
            const description = typeof rec.description === 'string' ? rec.description : ''
            const argumentHint = typeof rec.argumentHint === 'string'
              ? rec.argumentHint
              : typeof rec.label === 'string' && rec.label !== trimmed
                ? rec.label
                : ''
            return [{ name, description, argumentHint, isSkill: false, matchIndices: [] as number[], score: 0, matched: true }]
          })
          setModArgMatches(mapped)
        })
      }, 60)
      return () => {
        cancelled = true
        clearTimeout(timer)
      }
    }, [modUi?.client, text, slashDismissed, commandMatches.length])

    const matchingCommands = commandMatches.length > 0 ? commandMatches : modArgMatches
    useLayoutEffect(() => {
      matchingCommandsRef.current = matchingCommands
      slashDismissedRef.current = slashDismissed
    })

    // Lazy-load ACP slash commands only when the user opens the / popup.
    const acpSlashPopupOpen =
      isAcpProtocolHarness(activeProviderForResources)
      && text.startsWith('/')
      && !slashDismissed
    useEffect(() => {
      if (!acpSlashPopupOpen) return
      ensureAcpSlashCommands()
    }, [acpSlashPopupOpen, ensureAcpSlashCommands, acpAgentId])

    const acpSlashInitialLoading =
      isAcpProtocolHarness(activeProviderForResources)
      && acpSlashCommandsStatus === 'loading'
      && acpSlashCommandsFromAgent.length === 0
    const showSlashPopup =
      !slashDismissed
      && text.startsWith('/')
      && (matchingCommands.length > 0 || acpSlashInitialLoading)

    const editorRef = useRef<ReturnType<typeof useEditor>>(null)

    const replaceEditorTextPreservingTrailingSpace = useCallback((value: string) => {
      const ed = editorRef.current
      if (!ed) return
      if (!value) {
        ed.commands.clearContent()
        return
      }
      ed.chain()
        .focus()
        .setContent(plainTextToTiptapDoc(value))
        .run()
      ed.commands.focus('end')
    }, [])

    // Multi-line input is a single paragraph split by hardBreak nodes. Slash
    // command edits must stay confined to the first line: from the paragraph
    // content start (doc pos 1) up to the first hardBreak (or end of paragraph).
    const firstLineBoundary = useCallback(() => {
      const ed = editorRef.current
      if (!ed) return null
      const paragraph = ed.state.doc.firstChild
      if (!paragraph) return null
      let lineEnd = paragraph.content.size
      let hasBreak = false
      paragraph.forEach((node, offset) => {
        if (!hasBreak && node.type.name === 'hardBreak') {
          lineEnd = offset
          hasBreak = true
        }
      })
      return { ed, from: 1, to: 1 + lineEnd, hasBreak }
    }, [])

    const replaceFirstLineWith = useCallback((prefix: string) => {
      const info = firstLineBoundary()
      if (!info) return
      if (!info.hasBreak) {
        replaceEditorTextPreservingTrailingSpace(prefix)
        setText(prefix)
        return
      }
      info.ed.chain().focus().insertContentAt(
        { from: info.from, to: info.to },
        plainTextToTiptapParagraphContent(prefix),
      ).run()
      setText(info.ed.getText())
    }, [firstLineBoundary, replaceEditorTextPreservingTrailingSpace, setText])

    const clearFirstLine = useCallback(() => {
      const info = firstLineBoundary()
      if (!info) return
      if (!info.hasBreak) {
        info.ed.commands.clearContent()
        setText('')
        return
      }
      // Also consume the trailing hardBreak so the next line becomes the first.
      info.ed.chain().focus().deleteRange({ from: info.from, to: info.to + 1 }).run()
      setText(info.ed.getText())
    }, [firstLineBoundary, setText])

    /**
     * Post `/goal …` as a turn without holding the composer on the whole
     * prompt. Grok's GoalSet/GoalResume replace the prompt and keep
     * sampling, so awaiting `sendMessage` would leave the editor open until
     * the goal finishes.
     */
    const dispatchGoalSlash = useCallback((line: string) => {
      void sendMessage(
        line,
        [{ text: line, isPaste: false }],
        [],
        [],
        sessionScope ?? undefined,
      ).catch((err) => {
        console.error('[ChatInput] goal slash failed:', err)
      })
    }, [sendMessage, sessionScope])

    /**
     * Goal transitions, routed by transport rather than by harness.
     *
     * `slash` harnesses own the goal themselves and only need the `/goal …`
     * line posted as a turn; Codex's goal lives in the app server, so each
     * transition is an explicit call whose result comes back as a
     * `session_goal` event.
     */
    const goalActions = useMemo(() => {
      if (!goalCapability) return null
      if (goalCapability.transport === 'slash') {
        const canClearViaSlash = goalCapability.lifecycleArgs.includes('clear')
        return {
          save: async (objective: string) => { dispatchGoalSlash(`/goal ${objective}`) },
          clear: canClearViaSlash
            ? async () => { dispatchGoalSlash('/goal clear') }
            : async () => {
                if (isStreaming) await scopedInterrupt()
                useChatStore.setState((state) => commitPerSession(state, sessionScope ?? undefined, () => ({ sessionGoal: null })))
              },
          // Grok treats session/cancel on an active goal as a user pause, so
          // Stop is enough while a turn is live — posting `/goal pause` after
          // that is a second prompt that just says the goal is already paused.
          pause: async () => {
            if (isStreaming) {
              await scopedInterrupt()
              return
            }
            dispatchGoalSlash('/goal pause')
          },
          resume: async () => { dispatchGoalSlash('/goal resume') },
        }
      }
      // Codex needs a session to address; its host resolves the thread, and
      // already holds the prewarmed one before any turn has run.
      if (!sessionProject || !displayedSessionId) return null
      const project = sessionProject
      const sid = displayedSessionId
      const setGoal = (objective: string | null, status?: 'paused' | 'active') =>
        callSession(project, sid, 'session.setGoal', { objective, ...(status ? { status } : {}) })
      return {
        save: async (objective: string) => { await setGoal(objective) },
        clear: async () => { await setGoal(null) },
        pause: async () => {
          if (sessionGoal) await setGoal(sessionGoal.objective, 'paused')
        },
        resume: async () => {
          if (sessionGoal) await setGoal(sessionGoal.objective, 'active')
        },
      }
    }, [goalCapability, dispatchGoalSlash, sessionProject, displayedSessionId, sessionGoal, isStreaming, scopedInterrupt, sessionScope])

    const toolbarChipVisible = Boolean(isCodexPlanMode || (goalCapability && goalActions && (sessionGoal || goalComposing)))
    const toolbarChipLabelKey = `${isCodexPlanMode ? 'plan' : ''}:${!goalComposing && sessionGoal?.status === 'complete' ? 'achieved' : 'label'}`
    const { toolbarRef, leftGroupRef, rightGroupRef, compact: toolbarChipCompact } = useToolbarChipCompact(toolbarChipVisible, toolbarChipLabelKey)

    /**
     * Enter goal mode, optionally seeding the composer (Edit on a live goal).
     * Refusing with a toast rather than entering a mode that cannot send keeps
     * the chip honest: it only ever appears when the next send will land.
     */
    const enterGoalCompose = useCallback((prefill?: string) => {
      if (!goalActions) {
        toast.error(t('chat.goal.noSession'))
        return
      }
      setGoalComposing(true)
      if (prefill) {
        replaceEditorTextPreservingTrailingSpace(prefill)
        setText(prefill)
      } else {
        editorRef.current?.commands.focus()
      }
    }, [goalActions, replaceEditorTextPreservingTrailingSpace, setText, setGoalComposing, t])

    const selectSlashCommand = useCallback(
      (cmd: SlashCommandInfo | string) => {
        const name = typeof cmd === 'string' ? cmd : cmd.name.replace(/^\//, '').trim()
        if (activeBot && isLocalBotSlashCommand(name)) {
          clearFirstLine()
          setSlashIndex(-1)
          void executeBotSlashCommand(name, activeBot, t)
          return
        }
        if (name === 'provider') {
          clearFirstLine()
          setSlashIndex(-1)
          useChatStore.getState().openProviderPopup()
          return
        }
        if (name === 'mcp') {
          clearFirstLine()
          setSlashIndex(-1)
          useChatStore.getState().openMcpPopup()
          return
        }
        // Host command on every forkable harness, so it is handled before the
        // harness's own host commands below.
        if (name === 'side') {
          clearFirstLine()
          setSlashIndex(-1)
          void requestSideChat()
          return
        }
        if (slashPolicy.hostCommands.includes(name) && !(name === 'workflows' && acpAgentId === 'antigravity')) {
          clearFirstLine()
          setSlashIndex(-1)
          void runClaudeInterceptedCommand(name)
          return
        }
        if (slashPolicy.expandsPromptBody) {
          const entry = typeof cmd === 'string'
            ? activeSlashCommands.find((item) => item.name === name && Boolean(item.promptBody))
              ?? activeSlashCommands.find((item) => item.name === name)
            : cmd
          if (entry?.promptBody) {
            replaceEditorTextPreservingTrailingSpace(entry.promptBody)
            setText(entry.promptBody)
            setSlashIndex(-1)
            return
          }
        }
        if (name === 'add-dir') {
          replaceFirstLineWith('/add-dir ')
          setSlashIndex(-1)
          return
        }
        if (name === 'plan' && slashPolicy.enterPlan) {
          clearFirstLine()
          setSlashIndex(-1)
          slashPolicy.enterPlan(useChatStore.getState(), sessionScope ?? undefined)
          return
        }
        // Same shape as Codex `/plan`: the row is a mode switch, not a prefix.
        if (name === 'goal' && goalCapability) {
          clearFirstLine()
          setSlashIndex(-1)
          enterGoalCompose()
          return
        }
        if (name === 'review' && slashPolicy.reviewCommand) {
          clearFirstLine()
          clearAttachments()
          for (const mention of mentions) {
            removeMention(mention.value)
          }
          setSlashIndex(-1)
          setShowReviewPanel(true)
          return
        }
        if (name.includes(' ')) {
          replaceFirstLineWith(`/${name}`)
          setSlashIndex(-1)
          setSlashDismissed(true)
          return
        }
        replaceFirstLineWith(`/${name} `)
        setSlashIndex(-1)
      },
      [activeBot, t, slashPolicy, acpAgentId, activeSlashCommands, clearAttachments, mentions, removeMention, setShowReviewPanel, clearFirstLine, replaceFirstLineWith, replaceEditorTextPreservingTrailingSpace, setText, sessionScope, goalCapability, enterGoalCompose]
    )

    const addDirParse = useMemo(() => {
      if (activeBot || !supportsAdditionalDirs) return { active: false, argsText: '' }
      const firstLine = text.split('\n', 1)[0]
      const m = firstLine.match(/^\/add-dir(?:\s(.*))?$/)
      if (!m) return { active: false, argsText: '' }
      return { active: true, argsText: m[1] ?? '' }
    }, [activeBot, text, supportsAdditionalDirs])
    const addDirActive = addDirParse.active
    const addDirArgsText = addDirParse.argsText

    const workflowSlashParse = useMemo(() => {
      if (!slashPolicy.hostCommands.includes('workflows') || acpAgentId === 'antigravity') {
        return { active: false, argsText: '' }
      }
      return parseWorkflowSlashLine(text)
    }, [text, slashPolicy, acpAgentId])
    const workflowSlashActive = workflowSlashParse.active
    const workflowSlashArgsText = workflowSlashParse.argsText

    const handleWorkflowSlashApply = useCallback((payload: string | WorkflowApplyPayload) => {
      const line = typeof payload === 'string' ? payload : payload.line
      const selectFrom = typeof payload === 'string' ? undefined : payload.selectFrom
      const selectTo = typeof payload === 'string' ? undefined : payload.selectTo
      const ed = editorRef.current
      if (ed && line) {
        const chain = ed.chain().focus().setContent({
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: line }] }],
        })
        if (
          selectFrom != null
          && selectTo != null
          && selectFrom >= 0
          && selectTo >= selectFrom
          && selectTo <= line.length
        ) {
          // ProseMirror text in a paragraph starts at position 1.
          chain.setTextSelection({ from: 1 + selectFrom, to: 1 + selectTo }).run()
        } else {
          chain.run()
          ed.commands.focus('end')
        }
      } else {
        replaceEditorTextPreservingTrailingSpace(line)
      }
      setText(line)
      setWorkflowSlashIndex(0)
    }, [setText, replaceEditorTextPreservingTrailingSpace])

    const handleAddDirScopeFill = useCallback((scope: 'project' | 'session') => {
      const next = `/add-dir ${scope} ../`
      replaceEditorTextPreservingTrailingSpace(next)
      setText(next)
      setAddDirIndex(0)
    }, [setText, replaceEditorTextPreservingTrailingSpace])

    const handleAddDirPathNavigate = useCallback((nextPathInput: string) => {
      const m = text.match(/^\/add-dir\s(project|session)\s/)
      if (!m) return
      const next = `/add-dir ${m[1]} ${nextPathInput}`
      replaceEditorTextPreservingTrailingSpace(next)
      setText(next)
      setAddDirIndex(0)
    }, [text, setText, replaceEditorTextPreservingTrailingSpace])

    const validateAndAddDir = useCallback(async (absolutePath: string, scope: 'project' | 'session'): Promise<boolean> => {
      if (!activeProject) return false
      const known = new Set([...projectExtraDirs, ...additionalDirs])
      if (known.has(absolutePath)) {
        toast.error(t('chat.addDir.errors.duplicate'))
        return false
      }
      // The catalog silently truncates past the cap, which would close the popup
      // as if the folder had been added.
      if (scope === 'project' && projectExtraDirs.length >= MAX_PROJECT_EXTRA_DIRS) {
        toast.error(t('chat.addDir.errors.tooMany', { count: MAX_PROJECT_EXTRA_DIRS }))
        return false
      }
      const res = await window.environment.validateAddDir(activeProject, absolutePath)
      if (!res.ok) {
        const messageMap: Record<string, string> = {
          'not-found': t('chat.addDir.errors.notFound'),
          'not-directory': t('chat.addDir.errors.notDirectory'),
          'same-as-project': t('chat.addDir.errors.sameAsProject'),
          'same-repo': t('chat.addDir.errors.sameRepo'),
        }
        toast.error(messageMap[res.reason] ?? res.reason)
        return false
      }
      addDir(absolutePath, scope)
      if (activeProviderForResources === 'codex' && isStreaming) {
        toast.info(t('chat.addDir.nextTurn'))
      }
      return true
    }, [activeProject, activeProviderForResources, addDir, additionalDirs, isStreaming, projectExtraDirs, t])

    const handleAddDirCommit = useCallback(async (absolutePath: string, scope: 'project' | 'session') => {
      const ok = await validateAndAddDir(absolutePath, scope)
      if (!ok) return
      clearFirstLine()
      setAddDirIndex(0)
    }, [validateAndAddDir, clearFirstLine])

    const handleAddDirPicker = useCallback(async (scope: 'project' | 'session') => {
      const folder = await window.app.selectFolder()
      if (!folder) return
      await validateAndAddDir(folder, scope)
    }, [validateAndAddDir])

    const handleAddDirRemove = useCallback((path: string, scope: 'project' | 'session') => {
      removeDir(path, scope)
    }, [removeDir])

    const handleMentionSelect = useCallback(
      (value: string, action: 'navigate' | 'select', kindHint?: MentionKind, displayNameHint?: string, extra?: { hostConnectionId?: string }) => {
        const info = mentionInfoRef.current
        const ed = editorRef.current
        if (!info || !ed) return

        if (action === 'navigate') {
          ed.chain()
            .focus()
            .deleteRange({ from: info.atPos + 1, to: info.atPos + 1 + info.query.length })
            .insertContentAt(info.atPos + 1, [{ type: 'text', text: value }])
            .run()
          setMentionInfo({ atPos: info.atPos, query: value })
          mentionRef.current?.resetSelection?.()
          return
        }

        const { kind, value: mentionValue, displayName } = resolveComposerMentionAttrs(
          value,
          kindHint,
          displayNameHint,
          (name) => showAgentMentions && agents.some((a) => a.name === name),
        )

        const host = kind === 'session' && extra?.hostConnectionId ? { hostConnectionId: extra.hostConnectionId } : {}
        addMention({ kind, value: mentionValue, displayName, ...host })

        ed.chain()
          .focus()
          .deleteRange({ from: info.atPos, to: info.atPos + 1 + info.query.length })
          .insertContentAt(info.atPos, [
            { type: 'mention', attrs: { kind, value: mentionValue, displayName, ...host } },
          ])
          .run()

        setMentionActive(false)
        setMentionInfo(null)
        mentionEmptyByAtRef.current.clear()
        mentionDismissedAtRef.current.clear()
        syncPortalMentionDismissed(editorRef.current, mentionDismissedAtRef.current)
      },
      [agents, addMention, showAgentMentions, setMentionInfo]
    )

    const handleMentionClose = useCallback(() => {
      const dismissedAt = mentionInfoRef.current?.atPos
      if (dismissedAt !== undefined) mentionDismissedAtRef.current.add(dismissedAt)
      syncPortalMentionDismissed(editorRef.current, mentionDismissedAtRef.current)
      setMentionActive(false)
      setMentionInfo(null)
    }, [setMentionInfo])

    const handleMentionResultState = useCallback((q: string, isEmpty: boolean) => {
      const info = mentionInfoRef.current
      if (!info || !q) return
      // Ignore stale reports from a previous keystroke (query already moved on).
      if (q !== info.query) return
      if (editorRef.current?.view.composing) return
      const map = mentionEmptyByAtRef.current
      const cur = map.get(info.atPos)
      if (isEmpty) {
        if (cur === undefined || q.length < cur.length) map.set(info.atPos, q)
      } else if (cur !== undefined) {
        map.delete(info.atPos)
      }
    }, [])

    /**
     * Read the composer without touching it.
     *
     * Split out from `serializeAndClear` because a scheduled send mirrors the
     * draft continuously — it has to be able to look without consuming.
     */
    const environmentItems = useEnvironmentItems()
    const serializeDraft = useCallback(() => {
      const ed = editorRef.current
      const environmentIdOf = (connectionId: string) => environmentItems.find((item) => item.connectionId === connectionId)?.environmentId
      return serializeComposerDocument(ed?.getJSON() ?? null, text, attachmentsRef.current, environmentIdOf)
    }, [text, environmentItems])

    /** Empty the composer and every popup state that hangs off its content. */
    const clearDraft = useCallback(() => {
      setText('')
      editorRef.current?.commands.clearContent()
      setSlashIndex(-1)
      setMentionActive(false)
      setMentionInfo(null)
      mentionEmptyByAtRef.current.clear()
    }, [setText, setMentionInfo])

    const serializeAndClear = useCallback(() => {
      const result = serializeDraft()
      clearDraft()
      return result
    }, [clearDraft, serializeDraft])

    /**
     * The composer as the scheduler would send it: plain text with mentions in
     * their structured form, and the attachments in document order.
     */
    const scheduledDraft = useCallback((): ScheduledDraft => {
      const { segments, attachments: draftAttachments } = serializeDraft()
      return { message: segmentsText(segments, draftAttachments).trim() || null, attachments: draftAttachments }
    }, [serializeDraft])

    /**
     * Queue what is in the composer — without taking it away.
     *
     * The composer first creates its host session with the same selections as a
     * first send. The resulting id is the one the schedule belongs to.
     */
    const handleArmScheduled = useCallback((sendAt: number) => {
      const draft = scheduledDraft()
      if (!sessionProject || !scheduleServed) return
      void prepareComposerSession(sessionProject, sessionScope ?? undefined)
        .then((sid) => { if (sid) scheduleSend(draft, sendAt, sid) })
        .catch((err: unknown) => toast.error(err instanceof Error ? err.message : String(err)))
    }, [scheduledDraft, scheduleSend, sessionProject, scheduleServed, sessionScope])

    /**
     * Cancel. Nothing to restore: the draft was never consumed, it stayed in the
     * composer the whole time the schedule mirrored it.
     */
    const handleDisarmScheduled = useCallback(() => {
      // A rate-limit row is an offer worth keeping on screen after a cancel; one
      // the user made by hand has nothing left to say, so it goes entirely.
      if (scheduled?.source === 'manual') clearScheduled()
      else setArmedScheduled(false)
    }, [clearScheduled, scheduled, setArmedScheduled])

    /**
     * Keep the queued text and attachments in step with the composer.
     *
     * The schedule mirrors the draft rather than snapshotting it: what goes out
     * at the due time is whatever the composer says then, so editing after
     * arming is never a trap.
     *
     * The mirror reads the editor on a beat instead of reacting to `text`. Two
     * reasons: `text` is only the plain string, so a change that leaves it equal
     * (swapping a mention, dropping an attachment chip) would not resync; and a
     * per-keystroke effect has to survive every re-render that clears its
     * pending timer, which makes "did it sync" depend on render scheduling. One
     * interval reading live refs is both cheaper and unconditionally correct —
     * it only runs while a schedule is actually armed, and only writes on a
     * real change.
     */
    const scheduledDraftRef = useRef(scheduledDraft)
    const queuedMessageRef = useRef(scheduled?.message ?? null)
    const queuedMessage = scheduled?.message ?? null
    useLayoutEffect(() => {
      scheduledDraftRef.current = scheduledDraft
      queuedMessageRef.current = queuedMessage
    })

    useEffect(() => {
      if (isRemoteLocked || !scheduled?.armed || scheduled.cancelOnly) return
      // The row never echoes its attachments back, so the composer arming or
      // remounting under a schedule is the last state known to be queued.
      let queuedAttachments = attachmentsKey(scheduledDraftRef.current().attachments)
      const id = setInterval(() => {
        const next = scheduledDraftRef.current()
        // An empty composer is not an instruction to blank the queue. The draft
        // is shared with ordinary sends, so clearing it — or just mounting a
        // pane with nothing in it — must not quietly reduce a queued prompt to
        // the default.
        if (next.message === null && next.attachments.length === 0) return
        const patch: Parameters<typeof setScheduledDraft>[0] = {}
        if (next.message !== queuedMessageRef.current) {
          queuedMessageRef.current = next.message
          patch.message = next.message
        }
        const key = attachmentsKey(next.attachments)
        if (key !== queuedAttachments) {
          queuedAttachments = key
          patch.attachments = next.attachments.length > 0 ? next.attachments : null
        }
        if (Object.keys(patch).length > 0) setScheduledDraft(patch)
      }, SCHEDULED_SEND_SYNC_MS)
      return () => clearInterval(id)
    }, [scheduled?.armed, scheduled?.cancelOnly, setScheduledDraft, isRemoteLocked])

    /**
     * Empty the composer once — and only once — the mirrored text has actually
     * been sent. Cancelling or a superseded offer must leave the draft alone.
     */
    const deliveredSeen = useRef(deliveredNonce)
    useEffect(() => {
      if (deliveredNonce === deliveredSeen.current) return
      deliveredSeen.current = deliveredNonce
      clearDraft()
      clearAttachments()
    }, [clearAttachments, clearDraft, deliveredNonce])

    const handleSend = useCallback((fromEnter = false) => {
      if (!canSend) {
        if (fromEnter) doubleEnterSteer.steer()
        return
      }
      try { validateTurnAttachments(attachmentsRef.current, text) }
      catch (error) { toast.error(error instanceof Error ? error.message : 'Invalid attachment'); return }
      const trimmed = text.trim()
      if (activeBot && trimmed.startsWith('/')) {
        const parsed = parseLocalBotSlashCommand(trimmed)
        if (parsed) {
          serializeAndClear()
          void executeBotSlashCommand(parsed.name, activeBot, t)
          return
        }
      }
      if (goalCapability) {
        // In goal mode the whole draft is the objective; outside it, a typed
        // `/goal …` line is routed the same way the slash row would be.
        const action = goalComposing
          ? { type: 'set' as const, objective: trimmed }
          : goalComposerAction(trimmed, goalCapability.lifecycleArgs)
        if (action?.type === 'compose') {
          serializeAndClear()
          enterGoalCompose()
          return
        }
        if (action?.type === 'set') {
          if (!goalActions) {
            toast.error(t('chat.goal.noSession'))
            return
          }
          serializeAndClear()
          setGoalComposing(false)
          goalActions.save(action.objective).catch((err) => {
            toast.error(err instanceof Error ? err.message : String(err))
          })
          return
        }
      }
      const { segments, mentions: editorMentions, attachments: sentAttachments } = serializeAndClear()
      const fullText = segmentsText(segments)
      // A typed turn never enters the voice timeline, so a composer shown under the
      // voice view (only possible between calls) follows its turn into the thread.
      if (displayedSessionId && activeProviderForResources === 'codex' && !realtimeVoiceEngaged) {
        const realtime = useCodexRealtimeViewStore.getState()
        if (realtime.sessions[displayedSessionId]?.view === 'realtime') realtime.setView(displayedSessionId, 'thread')
      }
      // Pass the mosaic tile (or mini-window) scope so the turn lands on this pane's
      // session even when project-active still points at a sibling tile mid-switch.
      // A send the host never took is kept on its bubble (Resend / Edit); this
      // catch only covers failures before the bubble exists.
      const target = sessionScope ?? (sessionProject && displayedSessionId ? { projectPath: sessionProject, sessionId: displayedSessionId } : undefined)
      const clientMessageId = canSteerQueue && fromEnter ? newMessageId('user') : undefined
      let sendPromise: Promise<void> | undefined
      doubleEnterSteer.submit(
        (steer) => {
          sendPromise = sendMessage(
            fullText,
            segments,
            editorMentions,
            sentAttachments,
            target,
            steer ? { steer } : clientMessageId ? { clientMessageId } : undefined,
          ).catch((err) => {
            console.error('[ChatInput] sendMessage failed:', err)
          })
        },
        () => {
          if (!clientMessageId || !sendPromise) return
          // The queued card shows the steer before the send it waits on returns.
          useQueuedSteeringStore.getState().mark(clientMessageId)
          void sendPromise.then(() => steerQueuedMessage(clientMessageId, target, { silent: true }))
        },
        fromEnter,
      )
    }, [activeBot, goalCapability, goalComposing, goalActions, enterGoalCompose, t, canSend, canSteerQueue, sendMessage, steerQueuedMessage, serializeAndClear, sessionScope, sessionProject, text, displayedSessionId, activeProviderForResources, realtimeVoiceEngaged, doubleEnterSteer])

    const handleKeyDownCore = useCallback(
      (e: KeyboardEvent | React.KeyboardEvent): boolean => {
        const isComposing = 'nativeEvent' in e ? e.nativeEvent.isComposing : e.isComposing
        if (isComposing) return false

        if (e.key === 'Escape' && showReviewPanel) {
          setShowReviewPanel(false)
          return true
        }
        // Leave goal mode; the draft stays so nothing typed is lost.
        if (e.key === 'Escape' && goalComposing) {
          setGoalComposing(false)
          return true
        }
        if (e.key === 'Escape' && addDirActive) {
          const ed = editorRef.current
          if (ed) ed.commands.clearContent()
          setText('')
          setAddDirIndex(0)
          return true
        }
        if (e.key === 'Escape' && workflowSlashActive) {
          const ed = editorRef.current
          if (ed) ed.commands.clearContent()
          setText('')
          setWorkflowSlashIndex(0)
          return true
        }
        if (e.key === 'Escape' && commandPopup) {
          dismissCommandPopup()
          return true
        }

        if (addDirActive) {
          const count = addDirRef.current?.getItemCount() ?? 0
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            setAddDirIndex((i) => (count > 0 ? (i + 1) % count : 0))
            return true
          }
          if (e.key === 'ArrowUp') {
            e.preventDefault()
            setAddDirIndex((i) => (count > 0 ? (i <= 0 ? count - 1 : i - 1) : 0))
            return true
          }
          if (e.key === 'Tab') {
            e.preventDefault()
            addDirRef.current?.confirmTab()
            return true
          }
          if (e.key === 'Enter' && !e.shiftKey && !e.altKey) {
            e.preventDefault()
            addDirRef.current?.confirmEnter()
            return true
          }
        }

        if (workflowSlashActive) {
          const count = workflowSlashRef.current?.getItemCount() ?? 0
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            setWorkflowSlashIndex((i) => (count > 0 ? (i + 1) % count : 0))
            return true
          }
          if (e.key === 'ArrowUp') {
            e.preventDefault()
            setWorkflowSlashIndex((i) => (count > 0 ? (i <= 0 ? count - 1 : i - 1) : 0))
            return true
          }
          // Always handle Tab in /workflow — args mode uses Tab for key=default / next key
          // even when the key list is empty (jump to next missing param).
          if (e.key === 'Tab') {
            e.preventDefault()
            workflowSlashRef.current?.confirmTab()
            return true
          }
          if (e.key === 'Enter' && !e.shiftKey && !e.altKey && count > 0) {
            e.preventDefault()
            workflowSlashRef.current?.confirmEnter()
            return true
          }
        }

        if (mentionInfoRef.current && mentionActive) {
          const count = mentionRef.current?.getItemCount() ?? 0
          if (count > 0) {
            if (e.key === 'ArrowDown') {
              e.preventDefault()
              mentionRef.current?.moveSelection?.(1)
              return true
            }
            if (e.key === 'ArrowUp') {
              e.preventDefault()
              mentionRef.current?.moveSelection?.(-1)
              return true
            }
            if (e.key === 'Tab') {
              e.preventDefault()
              mentionRef.current?.confirmTab()
              return true
            }
            if (e.key === 'Enter' && !e.shiftKey && !e.altKey) {
              e.preventDefault()
              mentionRef.current?.confirmEnter()
              return true
            }
          }
          if (e.key === 'Escape') {
            e.preventDefault()
            const dismissedAt = mentionInfoRef.current?.atPos
            if (dismissedAt !== undefined) {
              mentionDismissedAtRef.current.add(dismissedAt)
            }
            syncPortalMentionDismissed(editorRef.current, mentionDismissedAtRef.current)
            setMentionActive(false)
            setMentionInfo(null)
            // Keep empty-suppression map; only this @ is user-dismissed.
            return true
          }
        }

        if (matchingCommands.length > 0 && !slashDismissed) {
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            setSlashIndex((i) => (i + 1) % matchingCommands.length)
            return true
          }
          if (e.key === 'ArrowUp') {
            e.preventDefault()
            setSlashIndex((i) => (i <= 0 ? matchingCommands.length - 1 : i - 1))
            return true
          }
          if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !e.altKey)) {
            e.preventDefault()
            const idx = slashIndex >= 0 ? Math.min(slashIndex, matchingCommands.length - 1) : 0
            if (matchingCommands[idx]) {
              selectSlashCommand(matchingCommands[idx])
            }
            return true
          }
          if (e.key === 'Escape') {
            setSlashIndex(-1)
            setSlashDismissed(true)
            return true
          }
        }

        if (e.key === 'Tab' && !e.shiftKey) {
          const suggestion = promptSuggestionRef.current
          const ed = editorRef.current
          if (suggestion && ed && ed.isEmpty) {
            e.preventDefault()
            ed.commands.setContent(suggestion)
            ed.commands.focus('end')
            setTextRef.current(suggestion)
            return true
          }
        }

        if (e.key === 'Backspace') {
          const ed = editorRef.current
          if (ed && ed.isEmpty && attachments.length > 0) {
            e.preventDefault()
            removeAttachment(attachments.length - 1)
            return true
          }
        }

        if (!isBotHomeThread && e.key === 'ArrowUp' && editorRef.current?.isEmpty && queuedMessages.length > 0) {
          e.preventDefault()
          doubleEnterSteer.disarm()
          editQueuedMessage(queuedMessages[queuedMessages.length - 1].id)
          return true
        }

        if (e.key === 'Enter' && (e.shiftKey || e.altKey)) {
          e.preventDefault()
          editorRef.current?.chain().setHardBreak().scrollIntoView().run()
          return true
        }

        if (e.key === 'Enter') {
          e.preventDefault()
          if (!e.repeat) handleSend(true)
          return true
        }

        return false
      },
      [handleSend, doubleEnterSteer, isBotHomeThread, queuedMessages, editQueuedMessage, matchingCommands, slashIndex, selectSlashCommand, mentionActive, slashDismissed, attachments, removeAttachment, commandPopup, dismissCommandPopup, addDirActive, workflowSlashActive, setText, showReviewPanel, setShowReviewPanel, goalComposing, setGoalComposing, setMentionInfo]
    )

    useLayoutEffect(() => { handleKeyDownRef.current = handleKeyDownCore })

    const insertMention = useCallback(
      (kind: MentionKind, value: string, displayName: string, { upload, hostConnectionId }: MentionExtra = {}) => {
        const mention = { kind, value, displayName, ...(upload ? { uploadPath: upload.path } : {}), ...(hostConnectionId ? { hostConnectionId } : {}) }
        // Staging a file can give a remote draft its node session id; the mention follows it.
        if (upload?.owner) storeActions.addMention(mention, upload.owner)
        else addMention(mention)
        const ed = editorRef.current
        if (ed) {
          const cursor = ed.state.selection.from
          ed.chain()
            .focus()
            .insertContentAt(cursor, [
              { type: 'mention', attrs: mention },
            ])
            .run()
          return
        }
        // No editor at all — plain text is the whole draft, and any snapshot
        // left by a previous editor instance no longer describes it.
        storeActions.setDraftText(`${text}@${value}`, sessionScope ?? undefined)
      },
      [addMention, storeActions, sessionScope, text],
    )
    // Re-registered on every commit: the most recently rendered composer owns the API.
    useLayoutEffect(() => { chatInputAPI.insertMention = insertMention })

    const insertFileMention = useCallback(
      async (rawPath: string) => {
        // Drop / file-picker paths always arrived as kind:file even for folders
        // (getPathForFile works for directories on macOS). Stat first so folder
        // mentions keep kind:directory + trailing slash for display round-trip.
        const stat = await window.app.pathStat(rawPath)
        const isDir = stat?.isDirectory ?? false
        const absForMention = isDir && !rawPath.endsWith('/') ? `${rawPath}/` : rawPath
        let mentionValue = toMentionPath(absForMention, fileRoot)
        if (isDir && mentionValue !== '.' && !mentionValue.endsWith('/')) mentionValue += '/'
        const displayName = mentionValue.split('/').filter(Boolean).pop() || mentionValue
        insertMention(isDir ? 'directory' : 'file', mentionValue, displayName)
      },
      [fileRoot, insertMention]
    )

    // Store the attachment and insert an inline chip node at the cursor, so an
    // upload reads as a file reference sitting in the message where the caret is.
    const stageAttachment = useCallback(
      (att: ImageAttachment, owner?: SessionWriteTarget) => {
        const id = crypto.randomUUID()
        // Staging an original can give a remote draft its node session id; the attachment follows it.
        if (owner) storeActions.addAttachment({ ...att, id }, owner)
        else addAttachment({ ...att, id })
        return id
      },
      [addAttachment, storeActions]
    )
    const attachFile = useCallback(
      (att: ImageAttachment, owner?: SessionWriteTarget) => {
        const id = stageAttachment(att, owner)
        editorRef.current?.chain().focus().insertContent({ type: 'attachment', attrs: { id } }).run()
      },
      [stageAttachment]
    )
    const attachImage = useCallback(
      async (file: File, sourcePath?: string) => {
        const image = await buildChatImage(file, sessionScope ?? undefined, sourcePath)
        if (image) attachFile(image.attachment, image.target)
      },
      [attachFile, sessionScope]
    )

    // A copied chat message pastes back as it was sent: every image is read
    // first, then text, mentions, paste chips and attachments go in with one
    // insert at the caret.
    const pasteParts = useCallback(
      async (parts: PastePart[]) => {
        const images = await Promise.all(parts.map((part) => ('file' in part ? buildChatImage(part.file, sessionScope ?? undefined) : null)))
        const draft = parts.flatMap((part, index): DraftPart[] => {
          if ('mention' in part) addMention({ ...part.mention, kind: part.mention.kind as MentionKind })
          if (!('file' in part)) return [part]
          const image = images[index]
          return image ? [{ attachmentId: stageAttachment(image.attachment, image.target) }] : []
        })
        const content = draftInlineContent(draft)
        editorRef.current?.chain().focus().insertContent(content).run()
      },
      [addMention, sessionScope, stageAttachment]
    )
    useLayoutEffect(() => { pastePartsRef.current = pasteParts }, [pasteParts])

    // A remote agent cannot read this machine's paths: each file is copied into the session's sync
    // zone and named by its node path. A folder is refused; a large file is confirmed first.
    const attachRemoteFiles = useCallback(
      async (files: Array<{ name: string; size: number; path: string }>) => {
        const stats = await Promise.all(files.map((f) => window.app.pathStat(f.path)))
        const folders = files.filter((_, i) => stats[i]?.isDirectory)
        if (folders.length) toast.error(t('chat.remoteFile.folderUnsupported', { name: folders.map((f) => f.name).join(', ') }))
        let regular = files.filter((_, i) => stats[i] && !stats[i]!.isDirectory)
        const large = regular.filter((f) => f.size > REMOTE_FILE_CONFIRM_BYTES)
        if (large.length && !window.confirm(t('chat.remoteFile.confirmLarge', {
          name: large.map((f) => f.name).join(', '),
          size: formatBytes(large.reduce((sum, f) => sum + f.size, 0)),
        }))) regular = regular.filter((f) => !large.includes(f))
        // The first file can turn a draft into a node session; the rest follow its new id.
        let target = sessionScope ?? undefined
        for (const f of regular) {
          const staged = await stageRemoteFile(f.path, f.name, target)
          if (!staged) continue
          target = staged.target ?? target
          insertMention('file', staged.nodePath, f.name, { upload: { path: staged.uploadPath, owner: staged.target } })
        }
      },
      [insertMention, sessionScope, t],
    )

    const processSelectedFiles = useCallback(
      (files: FileList | File[]) => {
        const remote = !!sessionProject && !!parseRemoteProjectKey(sessionProject)
        const activeSid = sessionScope?.sessionId ?? null
        const isBotHome = Boolean(
          (activeSid && activeSid.startsWith('bot-home:'))
          || useAppStore.getState().viewingBotId,
        )
        const remoteFiles: Array<{ name: string; size: number; path: string }> = []
        for (const file of Array.from(files)) {
          if (file.type.startsWith('image/')) {
            void attachImage(file)
            continue
          }
          if (file.type === 'application/pdf') {
            const reader = new FileReader()
            reader.onload = () => {
              const result = reader.result as string
              const base64 = result.split(',')[1]
              if (base64) {
                attachFile({ mimeType: file.type, base64, name: file.name })
              }
            }
            reader.readAsDataURL(file)
            continue
          }

          const filePath = window.app.getPathForFile(file)
          if (isBotHome && !remote) {
            if (filePath) {
              attachFile({
                mimeType: file.type || 'application/octet-stream',
                base64: '',
                name: file.name,
                originalPath: filePath,
              })
              continue
            }
            const reader = new FileReader()
            reader.onload = () => {
              const result = reader.result as string
              const base64 = result.split(',')[1]
              if (base64) {
                attachFile({ mimeType: file.type || 'application/octet-stream', base64, name: file.name })
              }
            }
            reader.readAsDataURL(file)
            continue
          }
          if (!filePath) continue
          if (remote) remoteFiles.push({ name: file.name, size: file.size, path: filePath })
          else void insertFileMention(filePath)
        }
        if (remoteFiles.length) void attachRemoteFiles(remoteFiles)
      },
      [attachFile, attachImage, attachRemoteFiles, insertFileMention, sessionProject, sessionScope]
    )
    useLayoutEffect(() => { processSelectedFilesRef.current = processSelectedFiles }, [processSelectedFiles])

    // A picture as an attachment ready to stage, from bytes or from a file.
    const chatImage = useCallback(
      async (image: ChatInputImage) => {
        const scope = sessionScope ?? undefined
        if ('base64' in image) {
          const raw = image.base64.includes(',') ? image.base64.split(',').pop()! : image.base64
          const built = await buildChatImageFromBase64(raw, image.mimeType, image.name, scope)
          return built && image.note ? { ...built, attachment: { ...built.attachment, note: image.note } } : built
        }
        const res = await window.app.readFileAsDataUri(image.path)
        if (!res.ok) return null
        const [meta, b64] = res.dataUri.split(',')
        if (!b64) return null
        const mime = meta.match(/data:([^;]+)/)?.[1] ?? 'image/png'
        if (mime === 'image/svg+xml') {
          // A model reads pixels, not SVG source: attach a rendering and say where the file is.
          const fileName = (image.path.split(/[\\/]/).pop() || 'image.svg').replace(/\.svg$/i, '.png')
          const built = await buildChatImageFromBase64(await rasterizeSvg(res.dataUri), 'image/png', fileName, scope)
          return built && { ...built, attachment: { ...built.attachment, note: `rendering of ${image.path}` } }
        }
        const bin = atob(b64)
        const bytes = new Uint8Array(bin.length)
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
        const name = image.name ?? (image.path.split(/[\\/]/).pop() || 'image.png')
        return buildChatImage(new File([bytes], name, { type: mime }), scope, image.path)
      },
      [sessionScope],
    )
    const addImage = useCallback(
      async (image: ChatInputImage) => {
        const built = await chatImage(image)
        if (built) attachFile(built.attachment, built.target)
      },
      [chatImage, attachFile],
    )
    useLayoutEffect(() => {
      chatInputAPI.addImageFromPath = (path) => addImage({ path })
      chatInputAPI.addImageFromBase64 = (base64, mimeType, name, note) => addImage({ base64, mimeType, name, note })
    })

    // The AI image editor's hand-over goes in with one insert, its chips where its prompt had them.
    const insertImageEdit = useCallback(
      async (edit: ImageEditDraft, parts: ImageEditPart[], owner?: SessionWriteTarget) => {
        const images = await Promise.all(parts.map((part) => ('image' in part ? chatImage(part.image) : null)))
        let originalAttachmentId: string | undefined
        const content = parts.flatMap((part, index): JSONContent[] => {
          if ('text' in part) return plainTextToTiptapParagraphContent(part.text)
          if ('changeId' in part) {
            const change = edit.changes.find((item) => item.id === part.changeId)
            return change ? [{ type: ImageEditNode.name, attrs: { editId: edit.id, changeId: change.id, kind: change.kind, label: change.label, name: change.name } }] : []
          }
          if ('mention' in part) {
            if (owner) storeActions.addMention(part.mention, owner)
            else addMention(part.mention)
            return [{ type: 'mention', attrs: part.mention }]
          }
          const image = images[index]
          if (!image) return []
          const id = stageAttachment(image.attachment, image.target ?? owner)
          if (part.original) originalAttachmentId = id
          return [{ type: 'attachment', attrs: { id } }]
        })
        const stagedEdit = originalAttachmentId ? { ...edit, originalAttachmentId } : edit
        if (owner) storeActions.addImageEdit(stagedEdit, owner)
        else addImageEdit(stagedEdit)
        editorRef.current?.chain().focus().insertContent(content).run()
      },
      [chatImage, stageAttachment, addImageEdit, addMention, storeActions],
    )
    useLayoutEffect(() => { chatInputAPI.insertImageEdit = insertImageEdit })
    useLayoutEffect(() => { chatInputAPI.attachmentNames = () => attachmentsRef.current.map((a) => a.name) })

    const handleFileSelect = useCallback(
      (e: React.ChangeEvent<HTMLInputElement>) => {
        if (e.target.files) processSelectedFiles(e.target.files)
        e.target.value = ''
      },
      [processSelectedFiles]
    )

    const handleDragEnter = useCallback((e: React.DragEvent) => {
      e.preventDefault()
      e.stopPropagation()
      dragCounterRef.current++
      if (isTreeOrFileDrag(e.dataTransfer)) {
        setIsDragging(true)
      }
    }, [])

    const handleDragLeave = useCallback((e: React.DragEvent) => {
      e.preventDefault()
      e.stopPropagation()
      dragCounterRef.current--
      if (dragCounterRef.current === 0) {
        setIsDragging(false)
      }
    }, [])

    const handleDragOver = useCallback((e: React.DragEvent) => {
      e.preventDefault()
      e.stopPropagation()
    }, [])

    const handleDrop = useCallback(
      async (e: React.DragEvent) => {
        e.preventDefault()
        e.stopPropagation()
        dragCounterRef.current = 0
        setIsDragging(false)
        // Remote tree rows: mention them by path; their bytes stay on the node.
        const entries = readTreeEntries(e.dataTransfer)
        const mentionPath = (absPath: string, isDir: boolean) => {
          const mentionValue = toMentionPath(isDir ? absPath + '/' : absPath, fileRoot)
          const displayName = mentionValue.split('/').filter(Boolean).pop() || mentionValue
          insertMention(isDir ? 'directory' : 'file', mentionValue, displayName)
        }
        if (entries) {
          // Rows of this session's tree are mentioned in place, and rows of another
          // project on the session's own node by their path there: that agent
          // reads them where they are. Only rows it cannot reach are fetched.
          const sessionNode = sessionProject ? parseRemoteProjectKey(sessionProject)?.connectionId : undefined
          const elsewhere: typeof entries = []
          for (const entry of entries) {
            const abs = toAbsolutePath(entry.folder, entry.path)
            const onNode = parseRemoteProjectKey(abs)
            if (fileRoot && isWithinFolder(abs, fileRoot)) mentionPath(abs, entry.isDirectory)
            else if (onNode && onNode.connectionId === sessionNode) mentionPath(onNode.path, entry.isDirectory)
            else elsewhere.push(entry)
          }
          const copies = elsewhere.length ? await fetchDroppedRows(elsewhere) : null
          if (!copies) return
          // From here they are local files, routed as any other dropped file:
          // named in place for a local session, staged onto the node for a remote one.
          if (sessionProject && parseRemoteProjectKey(sessionProject)) void attachRemoteFiles(copies)
          else for (const copy of copies) mentionPath(copy.path, copy.isDirectory)
          return
        }
        const files = e.dataTransfer.files
        if (files.length === 0) {
          const imageUrl = extractDraggedImageUrl(e.dataTransfer)
          if (imageUrl) void addBrowserImageToChat(imageUrl, sessionScope ?? undefined)
          return
        }
        if (internalDragSource.active) {
          for (const file of Array.from(files)) {
            const absPath = window.app.getPathForFile(file)
            if (!absPath) continue
            const stat = await window.app.pathStat(absPath)
            mentionPath(absPath, stat?.isDirectory ?? false)
          }
          return
        }
        processSelectedFiles(files)
      },
      [processSelectedFiles, insertMention, fileRoot, sessionScope, sessionProject, attachRemoteFiles]
    )

    const shouldShowCodexRejectHint = isCodexPlanMode && codexPlanRejectHintActive && text.trim().length === 0
    const providerPlaceholder = resolveChatInputPlaceholder(t, {
      provider: activeProviderForResources,
      planMode,
      acpAgentName: acpAgentName || t('chat.suggestions.acpLabel'),
      botName: isBotDm ? activeBot?.name : undefined,
    })
    const placeholderText = goalComposing && goalCapability
      ? t(`chat.goal.${goalCapability.semantics}.composePlaceholder`, { harness: goalHarnessName })
      : mentions.length > 0
        ? t('chat.placeholder.addInstructions')
        : shouldShowCodexRejectHint
          ? CODEX_REJECT_PLAN_PLACEHOLDER
          : providerPlaceholder
    // A mod's `PromptHint` takes the placeholder; under a suggestion it becomes the ghost's second line.
    const isDraft = text.length > 0
    const hintProps = useMemo(() => promptHintProps(isDraft, isStreaming, placeholderText), [isDraft, isStreaming, placeholderText])
    const hintSite = useModSite('PromptHint', MOD_PROMPT_HINT_INSTANCE, hintProps)
    const modHint = hintSite.status === 'ready' && hintSite.result ? promptHintText(hintSite.result, hintSite.props) : null
    const shownPlaceholder = modHint ?? placeholderText
    useLayoutEffect(() => { placeholderTextRef.current = shownPlaceholder }, [shownPlaceholder])

    const editor = useEditor({
      extensions: [
        // eslint-disable-next-line react-hooks/refs -- the getter runs when ProseMirror draws the placeholder, never during render
        ...createComposerBaseExtensions(() => placeholderTextRef.current),
        MentionNode,
        AttachmentNode,
        ImageEditNode,
        PasteChipNode,
        ChipSelection,
        SlashDecoration.configure({ slashCommands: activeSlashCommands }),
        SessionMentionDecoration.configure({ context: sessionProjectOptions }),
        EnvironmentMentionDecoration.configure({ context: null }),
        AgentEnvironmentMentionDecoration.configure({ context: null }),
        GitMentionDecoration.configure({ context: effectiveGitPortals }),
        BotMentionDecoration.configure({ context: Boolean(activeBot) }),
        PromptKeywordDecoration.configure({ keywords: promptKeywords }),
        WebLinkDecoration,
        PromptSuggestion,
        ModPromptDecoration,
      ],
      content: '',
      editable: !isRemoteLocked,
      editorProps: {
        attributes: { ...COMPOSER_EDITOR_ATTRIBUTES },
        handleKeyDown: (_view, event) => {
          lastKeyRef.current = clientKeyEvent(event)
          return handleKeyDownRef.current(event)
        },
        handlePaste: (_view, event) => {
          lastKeyRef.current = null
          const plainText = event.clipboardData?.getData('text/plain')
          const items = event.clipboardData?.items
          const hasFiles = Array.from(items ?? []).some((item) => item.kind === 'file')
          // A copied chat message carries its images inside the HTML flavour:
          // paste its text and images back in their original order.
          const parts = hasFiles ? null : pastePartsFromHtml(event.clipboardData?.getData('text/html') ?? '')
          if (parts) {
            event.preventDefault()
            void pastePartsRef.current(parts)
            return true
          }
          if (plainText && plainText === composerClipboard.lastCopy) return false
          if (plainText) {
            const markers = findMiniAppMentionMarkers(plainText)
            if (markers.length > 0) {
              const installedAppIds = new Set(useMiniAppStore.getState().apps.map((a) => a.id))
              const content: { type: string; text?: string; attrs?: Record<string, unknown> }[] = []
              let cursor = 0
              const pushText = (slice: string) => {
                if (slice) content.push({ type: 'text', text: slice })
              }
              for (const m of markers) {
                if (m.start > cursor) pushText(plainText.slice(cursor, m.start))
                if (installedAppIds.has(m.appId)) {
                  content.push({ type: 'mention', attrs: { kind: 'miniapp', value: m.appId, displayName: m.appName } })
                  addMentionRef.current({ kind: 'miniapp', value: m.appId, displayName: m.appName })
                } else {
                  pushText(`@${m.appName}`)
                }
                cursor = m.end
              }
              if (cursor < plainText.length) pushText(plainText.slice(cursor))
              event.preventDefault()
              editorRef.current?.chain().focus().insertContent(content).run()
              return true
            }
          }
          // Files first: a copied file also carries its name as text.
          const attachableFiles: File[] = []
          for (const item of Array.from(items ?? [])) {
            if (item.type.startsWith('image/') || item.type === 'application/pdf') {
              const file = item.getAsFile()
              if (file) attachableFiles.push(file)
            }
          }
          if (attachableFiles.length > 0) {
            event.preventDefault()
            processSelectedFilesRef.current(attachableFiles)
            return true
          }
          // Multi-line pasted text lands as a chip, kept apart from what is typed.
          if (plainText?.trim() && isComposerPasteChip(plainText)) {
            event.preventDefault()
            editorRef.current?.chain().focus().insertContent({ type: 'pasteChip', attrs: { text: plainText } }).run()
            return true
          }
          if (plainText) {
            const ghPaste = buildGitHubLinkPasteContent(plainText, gitCapsRef.current?.githubRepo)
            if (ghPaste) {
              for (const mention of ghPaste.mentions) addMentionRef.current(mention)
              event.preventDefault()
              editorRef.current?.chain().focus().insertContent(ghPaste.content).run()
              resolvePastedGitHubChipTitles(ghPaste.items, fileRootRef.current, () => editorRef.current)
              return true
            }
            // Edge also supplies an HTML anchor whose label would replace the URL.
            event.preventDefault()
            editorRef.current?.chain().focus().insertContent(plainTextToTiptapParagraphContent(plainText)).run()
            return true
          }
          return false
        },
        handleDrop: () => true,
      },
      onUpdate: ({ editor: ed }) => {
        if (isRemoteLockedRef.current) {
          isProgrammaticSetRef.current = false
          let hasPasteChip = false
          const lockedUploads: string[] = []
          ed.state.doc.descendants((node) => {
            if (node.type.name === 'pasteChip') hasPasteChip = true
            else if (node.type.name === 'mention' && node.attrs.uploadPath) lockedUploads.push(node.attrs.uploadPath as string)
          })
          setHasPasteChips(hasPasteChip)
          setMentionUploadsIfChanged(lockedUploads)
          return
        }
        // Captured before the flag is consumed below: a programmatic content set
        // (session restore) must NOT prune attachments — the nodes are being
        // rebuilt from persisted session.attachments, not deleted by the user.
        const wasProgrammaticSet = isProgrammaticSetRef.current
        const plainText = ed.getText()
        const relayed = promptRelayRef.current
        if (relayed && relaysPromptEdits(relayed.sessionId) && !ed.view.composing && modEditByRef.current !== 'plugin') {
          const box = { text: plainText, cursor: caretTextOffset(ed) }
          if (wasProgrammaticSet || modEditByRef.current === 'app') relayed.relay.adopt(box)
          else relayed.relay.edit(box, lastKeyRef.current ?? undefined)
        }
        lastKeyRef.current = null
        editorEchoTextRef.current = plainText
        setTextRef.current(plainText)
        // Snapshot the full doc (text + chip nodes + positions) so a session
        // switch can restore it exactly, not just the plain text.
        setDraftJsonRef.current(ed.getJSON())
        setSlashIndex(-1)
        if (isProgrammaticSetRef.current) {
          isProgrammaticSetRef.current = false
          setSlashDismissed(true)
        } else {
          setSlashDismissed(false)
        }

        const editorMentions: MentionNodeAttrs[] = []
        const pasteChipNodes: unknown[] = []
        const editorAttachmentIds = new Set<string>()
        ed.state.doc.descendants((node) => {
          if (node.type.name === 'mention') {
            editorMentions.push(node.attrs as MentionNodeAttrs)
          } else if (node.type.name === 'pasteChip') {
            pasteChipNodes.push(node)
          } else if (node.type.name === 'attachment') {
            editorAttachmentIds.add((node.attrs as { id: string }).id)
          }
        })
        setHasPasteChips(pasteChipNodes.length > 0)
        setMentionUploadsIfChanged(editorMentions.flatMap((m) => (m.uploadPath ? [m.uploadPath] : [])))
        // Drop attachments whose chip node was deleted inline (backspace / cut).
        // Skip during a programmatic restore, where nodes are (re)built from the
        // persisted store rather than reflecting a user deletion.
        if (!wasProgrammaticSet) {
          for (const att of attachmentsRef.current) {
            if (att.id && !editorAttachmentIds.has(att.id)) {
              removeAttachmentByIdRef.current(att.id)
            }
          }
        }
        const editorValues = new Set(editorMentions.map((m) => m.value))
        for (const m of mentionsRef.current) {
          if (!editorValues.has(m.value)) {
            removeMentionRef.current(m.value)
          }
        }

        const { from } = ed.state.selection
        const $pos = ed.state.doc.resolve(from)
        const textInParent = $pos.parent.textBetween(0, $pos.parentOffset, undefined, '\0')
        const lastAt = textInParent.lastIndexOf('@')
        if (lastAt !== -1) {
          const afterAt = textInParent.slice(lastAt + 1)
          // Default: single-token @mentions (file/agent) close on space.
          // Session grammar needs spaces: @session [project|all] [title…]
          const spaceOk = mentionQueryAllowsSpaces(afterAt, {
            gitPortals: gitPortalsRef.current,
            environmentLabels: cachedEnvironmentMentionLabels(mentionProjectRef.current),
          }) || (Boolean(activeBotRef.current) && botMentionAllowsSpaces(afterAt, botMentionSpaceLabelsRef.current))
          if ((!afterAt.includes(' ') || spaceOk) && !afterAt.includes('\0')) {
            const atPos = $pos.start() + lastAt
            // Drop dismiss markers for @ tokens that no longer exist (deleted or replaced).
            let dismissChanged = false
            for (const pos of [...mentionDismissedAtRef.current]) {
              if (pos !== atPos) {
                mentionDismissedAtRef.current.delete(pos)
                dismissChanged = true
              }
            }
            // Escape dismissed this @ — keep treating it as plain text (popup + ghost).
            if (mentionDismissedAtRef.current.has(atPos)) {
              if (dismissChanged) {
                syncPortalMentionDismissed(ed, mentionDismissedAtRef.current)
              }
              setMentionActive(false)
              setMentionInfo(null)
            } else {
              if (dismissChanged) {
                syncPortalMentionDismissed(ed, mentionDismissedAtRef.current)
              }
              const isComposing = ed.view.composing
              // During IME composition keep the popup open and skip empty-query lockout.
              if (isComposing) {
                if (!mentionActiveRef.current) mentionRef.current?.resetSelection?.()
                setMentionActive(true)
                setMentionInfo({ atPos, query: afterAt })
              } else {
                const firstEmptyQuery = mentionEmptyByAtRef.current.get(atPos)
                if (firstEmptyQuery !== undefined && !afterAt.startsWith(firstEmptyQuery)) {
                  mentionEmptyByAtRef.current.delete(atPos)
                }
                const stillEmpty = mentionEmptyByAtRef.current.get(atPos)
                if (stillEmpty !== undefined && afterAt.startsWith(stillEmpty)) {
                  setMentionActive(false)
                  setMentionInfo(null)
                } else {
                  if (!mentionActiveRef.current) {
                    mentionRef.current?.resetSelection?.()
                  }
                  setMentionActive(true)
                  setMentionInfo({ atPos, query: afterAt })
                }
              }
            }
          } else {
            setMentionActive(false)
            setMentionInfo(null)
            mentionEmptyByAtRef.current.clear()
            if (mentionDismissedAtRef.current.size > 0) {
              mentionDismissedAtRef.current.clear()
              syncPortalMentionDismissed(ed, mentionDismissedAtRef.current)
            }
          }
        } else {
          setMentionActive(false)
          setMentionInfo(null)
          mentionEmptyByAtRef.current.clear()
          if (mentionDismissedAtRef.current.size > 0) {
            mentionDismissedAtRef.current.clear()
            syncPortalMentionDismissed(ed, mentionDismissedAtRef.current)
          }
        }
      },
    })
    useLayoutEffect(() => { editorRef.current = editor && !editor.isDestroyed ? editor : null })

    // Parent effects run after EditorContent's, so the editor view is in the DOM here.
    useEffect(() => {
      if (editor) markStartup('composer-ready')
    }, [editor])

    const { editorEchoTextRef, isProgrammaticSetRef } = useComposerDraftSync({
      editor, text, draftJson, attachments, sessionId: displayedSessionId, readOnly: isRemoteLocked,
    })

    // A mod's `$.prompt.read` / `fill` address this editor while it shows the session.
    useEffect(() => {
      if (!editor || !displayedSessionId || isRemoteLocked) return
      return registerModComposer(displayedSessionId, {
        caret: () => caretTextOffset(editor),
        fill: (value, mode, decorations) => {
          const content = plainTextToTiptapParagraphContent(value)
          const chain = editor.chain().focus()
          if (mode === 'replace') chain.setContent({ type: 'doc', content: [{ type: 'paragraph', content }] }, { emitUpdate: true }).focus('end')
          else if (mode === 'append') chain.insertContentAt(editor.state.doc.content.size - 1, content)
          else chain.insertContent(content)
          modEditByRef.current = 'app'
          chain.run()
          modEditByRef.current = null
          if (!decorations?.length) return
          // Runs are offsets into the whole text after the fill.
          const base = mode === 'replace' ? 0 : mode === 'append' ? editor.getText().length - value.length : caretTextOffset(editor) - value.length
          setModPromptDecorations(editor, decorations.map((d) => ({ ...d, start: d.start + base, end: d.end + base })))
        },
      })
    }, [editor, displayedSessionId, isRemoteLocked])

    // Edits go to the session's `prompt.edit` chain; a plugin's rewrite repaints the draft.
    useEffect(() => {
      if (!editor || !displayedSessionId || isRemoteLocked) return
      // An answer still in flight when the composer moves to another session (or
      // goes away) belongs to the old one: it is never compared or painted.
      let live = true
      const relay = new PromptEditRelay({
        send: (request) => sendPromptEdit(displayedSessionId, request),
        current: () => (live && !editor.isDestroyed ? { text: editor.getText(), cursor: caretTextOffset(editor) } : { text: '', cursor: -1 }),
        apply: (answer) => {
          if (!live || editor.isDestroyed) return
          // The CLI already holds its own answer as the box; it is not an edit to relay.
          modEditByRef.current = 'plugin'
          try {
            applyModPromptEdit(editor, answer)
          } finally {
            modEditByRef.current = null
          }
        },
      })
      const relayed = { sessionId: displayedSessionId, relay }
      promptRelayRef.current = relayed
      return () => {
        live = false
        if (promptRelayRef.current === relayed) promptRelayRef.current = null
      }
    }, [editor, displayedSessionId, isRemoteLocked])

    useEffect(() => {
      if (focusMountSessionRef.current !== displayedSessionId) {
        focusMountSessionRef.current = displayedSessionId
        initialAutoFocusOnMount.current = true
      }
      if (initialAutoFocusOnMount.current && !isRemoteLockedRef.current && !sessionScope && editor && !editor.isDestroyed && !showReviewPanel) {
        editor.commands.focus('end')
      }
    }, [editor, showReviewPanel, displayedSessionId, sessionScope])

    useEffect(() => {
      if (editor && !editor.isDestroyed) onMounted?.()
    }, [editor, onMounted])

    useEffect(() => {
      if (!chatInputFocusNonce) return
      if (!isRemoteLockedRef.current && editor && !editor.isDestroyed && !showReviewPanel) {
        editor.commands.focus('end')
      }
    }, [chatInputFocusNonce, editor, showReviewPanel])

    useEffect(() => {
      const changed = previousRestoreFocusNonceRef.current !== chatInputRestoreFocusNonce
      previousRestoreFocusNonceRef.current = chatInputRestoreFocusNonce
      if (!changed) return
      if (!isRemoteLockedRef.current && editor && !editor.isDestroyed && !showReviewPanel) {
        editor.commands.focus()
      }
    }, [chatInputRestoreFocusNonce, editor, showReviewPanel])

    useEffect(() => {
      if (showReviewPanel && editor && !editor.isDestroyed) {
        editor.commands.blur()
      }
    }, [showReviewPanel, editor])

    useEffect(() => {
      if (editor && !editor.isDestroyed && patchExtensionStorage(editor, 'slashDecoration', { slashCommands: activeSlashCommands })) {
        editor.view.dispatch(editor.state.tr)
      }
    }, [activeSlashCommands, editor])

    useEffect(() => {
      if (editor && !editor.isDestroyed && patchExtensionStorage(editor, 'sessionMentionDecoration', { context: sessionProjectOptions })) {
        editor.view.dispatch(editor.state.tr)
      }
    }, [sessionProjectOptions, editor])

    useEffect(() => {
      gitPortalsRef.current = effectiveGitPortals
      if (editor && !editor.isDestroyed && patchExtensionStorage(editor, 'gitMentionDecoration', { context: effectiveGitPortals })) {
        editor.view.dispatch(editor.state.tr)
      }
    }, [effectiveGitPortals, editor])

    useEffect(() => {
      if (editor && !editor.isDestroyed && patchExtensionStorage(editor, 'botMentionDecoration', { context: Boolean(activeBot) })) {
        editor.view.dispatch(editor.state.tr)
      }
    }, [activeBot, editor])

    // The first suggestion always takes the ghost slot (Tab accepts it), matching the
    // single-suggestion harnesses. Only the *alternatives* a multi-option harness offers
    // — currently just xAI/Grok, which emits `suggestions` — get a chip, so no string is
    // ever shown on both surfaces at once.
    const ghostSuggestion = promptSuggestion
    const alternateSuggestions = useMemo(
      () => promptSuggestions.filter((s) => s !== promptSuggestion),
      [promptSuggestions, promptSuggestion],
    )

    useEffect(() => {
      if (!editor || editor.isDestroyed) return
      const dom = editor.view.dom
      // Registered after ProseMirror's own copy handler, so the clipboard is filled.
      const remember = (event: ClipboardEvent) => {
        composerClipboard.lastCopy = event.clipboardData?.getData('text/plain') || null
      }
      dom.addEventListener('copy', remember)
      dom.addEventListener('cut', remember)
      return () => {
        dom.removeEventListener('copy', remember)
        dom.removeEventListener('cut', remember)
      }
    }, [editor])

    const applySuggestion = useCallback((text: string) => {
      const ed = editorRef.current
      if (ed && !ed.isDestroyed) {
        ed.commands.setContent(text)
        ed.commands.focus('end')
      }
      setText(text)
    }, [setText])

    useEffect(() => {
      if (editor && !editor.isDestroyed) {
        const active = status !== 'streaming' ? ghostSuggestion : null
        patchExtensionStorage(editor, 'promptSuggestion', {
          suggestion: active,
          hint: active ? modHint : null,
          onAccept: active && !isRemoteLocked ? applySuggestion : null,
          clickLabel: t('chat.promptSuggestion.clickToAccept'),
        })
        editor.view.dom.classList.toggle('has-prompt-suggestion', !!active)
        editor.view.dispatch(editor.state.tr)
      }
    }, [ghostSuggestion, modHint, status, editor, isRemoteLocked, applySuggestion, t])

    useEffect(() => {
      if (editor && !editor.isDestroyed) {
        editor.view.dispatch(editor.state.tr)
      }
    }, [shownPlaceholder, editor])

    useEffect(() => {
      syncPromptKeywords(editor, promptKeywords)
    }, [editor, promptKeywords])


    useEffect(() => {
      if (isRemoteLocked || !promptSuggestion || isStreaming || hasPendingInteraction) return
      function onKeyDown(e: KeyboardEvent) {
        if (e.key !== 'Tab' || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return
        const ed = editorRef.current
        if (!ed || !ed.isEmpty) return
        if (ed.view.hasFocus()) return
        e.preventDefault()
        ed.commands.setContent(promptSuggestion!)
        ed.commands.focus('end')
        setTextRef.current(promptSuggestion!)
      }
      window.addEventListener('keydown', onKeyDown)
      return () => window.removeEventListener('keydown', onKeyDown)
    }, [promptSuggestion, isStreaming, hasPendingInteraction, isRemoteLocked])

    // The document, not the DOM: a prompt suggestion's ghost text is a decoration.
    const isComposerEmpty = useCallback(() => editorRef.current?.isEmpty ?? true, [])

    return (
      // The composer's chips (mentions, attachments, pastes, quotes) act as the sent bubble's do.
      <DesktopUserBubblePorts>
      <div inert={isRemoteLocked} aria-disabled={isRemoteLocked} className={cn('relative', isRemoteLocked && 'opacity-60')}>
        <ChatInputDirsHint />
        {status !== 'streaming' && (
          <PromptSuggestionChips suggestions={alternateSuggestions} onSelect={applySuggestion} />
        )}
        <ModAbovePrompt isWorking={status === 'streaming'} sessionId={displayedSessionId ?? null} isComposerEmpty={isComposerEmpty} />
        <ModBesidePrompt isWorking={status === 'streaming'} />
        <PluginStatusLines statuses={pluginStatus} />
        <ComposerBox
          className={cn(
            borderMode && 'z-10 border-transparent',
            isBotDm && 'mb-3',
            isBotDm && !botComposerExpanded && 'rounded-full px-1.5 py-1.5',
            isDragging && 'ring-2 ring-inset ring-primary/50',
          )}
          onDragEnter={handleDragEnter}
          onDragLeave={handleDragLeave}
          onDragOver={handleDragOver}
          onDrop={handleDrop}
        >
        {borderMode && <ComposerModeBorder mode={borderMode} />}
        {showSlashPopup && (
          <div className="absolute bottom-full left-0 right-0 z-10 mb-1 flex max-h-64 flex-col overflow-hidden rounded-xl border border-border bg-popover p-1.5">
            {acpSlashInitialLoading && (
              <div className="mb-1 flex items-center gap-2 rounded-md px-2 py-1.5 text-xs text-muted-foreground">
                <Loader2 className="size-3.5 shrink-0 animate-spin" />
                <span>{t('chat.acpCommands.loading')}</span>
              </div>
            )}
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
              <SlashCommandSuggestions
                commands={matchingCommands}
                selectedIndex={slashIndex}
                onSelect={selectSlashCommand}
                itemRefs={slashItemElements}
              />
              {acpSlashInitialLoading && matchingCommands.length === 0 && (
                <div className="px-2 py-3 text-center text-xs text-muted-foreground">
                  {t('chat.acpCommands.loadingHint')}
                </div>
              )}
            </div>
          </div>
        )}

        {/* /provider popup layer retired — provider selection moved into the model selector (kept for reference)
        {commandPopup && commandPopup.command === 'provider' && (
          <div className="absolute bottom-full left-0 right-0 z-10 mb-1 overflow-hidden rounded-xl border border-border bg-popover">
            <ProviderSlashPopup onClose={dismissCommandPopup} />
          </div>
        )} */}

        {commandPopup && commandPopup.command === 'mcp' && (
          <div className="absolute bottom-full left-0 right-0 z-10 mb-1 overflow-hidden rounded-xl border border-border bg-popover">
            <McpSlashPopup onClose={dismissCommandPopup} />
          </div>
        )}

        {commandPopup && commandPopup.command === 'workflows' && (
          <div className="absolute bottom-full left-0 right-0 z-10 mb-1 overflow-hidden rounded-xl border border-border bg-popover">
            <WorkflowsSlashPopup onClose={dismissCommandPopup} />
          </div>
        )}

        {commandPopup && commandPopup.command !== 'provider' && commandPopup.command !== 'mcp' && commandPopup.command !== 'workflows' && (
          <div className="absolute bottom-full left-0 right-0 z-10 mb-1 flex max-h-96 flex-col overflow-hidden rounded-xl border border-border bg-popover">
            <div className="flex items-center justify-between px-3 py-1.5">
              <span className="text-xs font-medium text-muted-foreground">/{commandPopup.command}</span>
              <button
                onMouseDown={(e) => {
                  e.preventDefault()
                  dismissCommandPopup()
                }}
                className="rounded p-0.5 text-muted-foreground transition-colors hover:text-foreground"
              >
                <X className="size-3" />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto border-t border-border px-3 py-2">
              <ModCommandOutputSite command={commandPopup.command} content={commandPopup.content}>
                {(text) => <SlashCommandContent command={commandPopup.command} content={text} />}
              </ModCommandOutputSite>
            </div>
          </div>
        )}

        {addDirActive && (
          <AddDirPopup
            ref={addDirRef}
            argsText={addDirArgsText}
            selectedIndex={addDirIndex}
            onSetSelectedIndex={setAddDirIndex}
            onScopeFill={handleAddDirScopeFill}
            onPathNavigate={handleAddDirPathNavigate}
            onPathCommit={handleAddDirCommit}
            onAddViaPicker={handleAddDirPicker}
            onRemoveDir={handleAddDirRemove}
          />
        )}
        {workflowSlashActive && (
          <WorkflowSlashPopup
            ref={workflowSlashRef}
            argsText={workflowSlashArgsText}
            selectedIndex={workflowSlashIndex}
            onSetSelectedIndex={setWorkflowSlashIndex}
            onApply={handleWorkflowSlashApply}
            slashCommands={activeSlashCommands}
          />
        )}
        {showReviewPanel && <ReviewPanel />}

        {mentionQuery !== null && mentionActive && matchingCommands.length === 0 && !addDirActive && !workflowSlashActive && (
          <MentionPopup
            key={`${mentionProject}:${fileRoot}`}
            ref={mentionRef}
            activeBot={activeBot}
            query={mentionQuery}
            onSelect={handleMentionSelect}
            onResultState={handleMentionResultState}
            onClose={handleMentionClose}
            showAgents={showAgentMentions}
            mcpRoute={mcpRoute}
          />
        )}

        <div ref={botComposerTopRef}>
          <SlotList name="chat.composer.dock.top" props={{ sessionId: displayedSessionId ?? null, projectPath: sessionProject ?? null }} />

          <BrowserAnnotationChips annotations={browserAnnotations} onRemove={removeBrowserAnnotation} onClear={clearBrowserAnnotations} />

          <ReplyCommentChips comments={replyComments} onOpen={requestReplyCommentEdit} onRemove={removeReplyComment} onClear={clearReplyComments} />

          <McpAppContextAttachments />

          <ContextBar
            contexts={miniAppContexts}
            onToggle={toggleMiniAppContext}
            onDismiss={clearMiniAppContext}
            userSelections={userSelections}
            onRemoveUserSelectionAt={removeUserSelectionAt}
            onClearUserSelections={clearUserSelections}
          />
        </div>

        {isBotDm ? (
          <div
            ref={botComposerRowRef}
            className={cn(
              'flex flex-wrap content-start gap-1.5',
              botComposerExpanded ? 'items-end' : 'items-center',
            )}
            data-bot-simple-composer={botComposerExpanded ? 'expanded' : 'single'}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*,.pdf"
              multiple
              onChange={handleFileSelect}
              className="hidden"
            />
            <div
              ref={botActionsWrapRef}
              className={cn('flex shrink-0 items-center', botComposerExpanded ? 'order-2' : 'order-1')}
            >
              <ComposerActionsButton
                onAttach={() => fileInputRef.current?.click()}
                target={isRemoteLocked ? null : sessionScope ?? (activeProject && displayedSessionId ? { projectPath: activeProject, sessionId: displayedSessionId } : null)}
              />
            </div>
            <div
              ref={botEditorWrapRef}
              className={cn(
                'min-w-0 transition-[padding] duration-200 ease-out [&_.ProseMirror]:min-h-6 [&_.ProseMirror]:py-0 [&_.ProseMirror]:leading-6',
                botComposerExpanded ? 'order-1 w-full basis-full pb-1' : 'order-2 flex-1 self-center',
              )}
            >
              <EditorContent editor={editor} />
            </div>
            <div
              ref={botTrailingWrapRef}
              className="order-3 ml-auto flex shrink-0 items-center gap-1.5"
            >
              {(isStreaming || interruptPending) ? (
                <StopButton
                  onInterrupt={scopedInterrupt}
                  stopping={interruptPending}
                />
              ) : canSend ? (
                <button
                  type="button"
                  aria-label={t('chat.send')}
                  onClick={() => handleSend(false)}
                  className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full bg-primary text-primary-foreground transition-colors hover:bg-primary/90"
                >
                  <ArrowUp className="size-3.5" />
                </button>
              ) : null}
              {sessionProject && displayedSessionId && (
                <ComposerVoiceEntry
                  harness={activeProviderForResources}
                  projectPath={sessionProject}
                  sessionId={displayedSessionId}
                  additionalDirs={additionalDirs}
                  botVoiceId={botVoiceId}
                  disabled={isStreaming && !realtimeVoiceEngaged && !botVoiceId}
                  codexProviderId={resolvedCodexProviderId}
                  allowDoubao={!isRemoteLocked}
                />
              )}
            </div>
          </div>
        ) : (
          <>
            <EditorContent editor={editor} />
            <ComposerLinkPreview editor={editor} />

            <ComposerToolbarCompactProvider value={toolbarChipCompact}>
              <div ref={toolbarRef} className="mt-1.5 flex items-center justify-between gap-2">
                <div ref={leftGroupRef} className="flex min-w-0 items-center gap-2">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*,.pdf"
                    multiple
                    onChange={handleFileSelect}
                    className="hidden"
                  />
                  <ComposerActionsButton onAttach={() => fileInputRef.current?.click()} target={isRemoteLocked ? null : sessionScope ?? (activeProject && displayedSessionId ? { projectPath: activeProject, sessionId: displayedSessionId } : null)} />
                  <ModelSelector onCloseAutoFocus={(e) => { e.preventDefault(); if (editor && !editor.isDestroyed) editor.commands.focus() }} />
                  <SlotList name="chat.composer.toolbar.left" props={{ sessionId: displayedSessionId ?? null, projectPath: sessionProject ?? null, compact: toolbarChipCompact }} />
                  {goalCapability && goalActions && (sessionGoal || goalComposing) && (
                    <GoalIndicator
                      goal={sessionGoal}
                      capability={goalCapability}
                      harnessName={goalHarnessName}
                      composing={goalComposing}
                      compact={toolbarChipCompact}
                      onExitCompose={() => setGoalComposing(false)}
                      onDismiss={() => useChatStore.setState((state) => commitPerSession(state, sessionScope ?? undefined, () => ({ sessionGoal: null })))}
                      onEdit={() => enterGoalCompose(sessionGoal?.objective)}
                      onClear={goalActions.clear}
                      onPause={goalActions.pause}
                      onResume={goalActions.resume}
                    />
                  )}
                </div>

                <div ref={rightGroupRef} className="flex min-w-0 items-center gap-1.5">
                <SlotList name="chat.composer.toolbar.right" props={{ sessionId: displayedSessionId ?? null, projectPath: sessionProject ?? null, compact: toolbarChipCompact }} />
                <ModSessionMode />
                <ContextUsage />
                {(isStreaming || interruptPending) && (
                  <StopButton
                    onInterrupt={scopedInterrupt}
                    stopping={interruptPending}
                  />
                )}
                {(scheduleServed || scheduled) && <ScheduledSendButton
                  scheduled={scheduled}
                  canSend={canSend}
                  waitingFor={originalsUploading ? t('chat.attachmentOriginal.waiting') : undefined}
                  canArm={scheduleServed && !scheduled?.cancelOnly && canArmSchedule && !originalsHeld}
                  canEdit={scheduleServed && !scheduled?.cancelOnly}
                  onSendNow={handleSend}
                  onArm={handleArmScheduled}
                  onDisarm={scheduleServed && !scheduled?.cancelOnly ? handleDisarmScheduled : clearScheduled}
                  onDismiss={clearScheduled}
                  onSetSendAt={setSendAt}
                />}
                {sessionProject && displayedSessionId && (
                  <ComposerVoiceEntry
                    harness={activeProviderForResources}
                    projectPath={sessionProject}
                    sessionId={displayedSessionId}
                    additionalDirs={additionalDirs}
                    botVoiceId={botVoiceId}
                    disabled={isStreaming && !realtimeVoiceEngaged && !botVoiceId}
                    codexProviderId={resolvedCodexProviderId}
                    allowDoubao={!isRemoteLocked}
                  />
                )}
              </div>
            </div>
            </ComposerToolbarCompactProvider>
          </>
        )}

        {isDragging && (
          <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center rounded-[inherit] border-2 border-dashed border-primary bg-primary/10">
            <span className="text-xs font-medium text-primary">{t('chat.dropToAttach')}</span>
          </div>
        )}
        </ComposerBox>
      </div>
      </DesktopUserBubblePorts>
    )
  }

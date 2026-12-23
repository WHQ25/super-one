import { ContextAttachments } from '../ui/context-attachments'
import { McpMentionPreviewMenu } from '../ui/mcp-mention-preview'
import type { AnchorRect } from '../ui/popover-layout'
import { useMenuHost } from '../ui/menu-host'
import type { McpMentionReadResource, McpMentionSearchState } from '@superone/shared/mcp-app-mentions'
import type { ContextAttachment } from '@superone/shared/context-attachments'
import { NativeComposerInput, composerInputMinHeight, COMPOSER_INPUT_MAX_HEIGHT, type NativeComposerBinding } from '../ui/native-composer-input'
import { nativeMentionEditorAvailable } from '../ui/native-mention-editor'
import type { ComposerCursor } from '../composer-cursor'
import type { MentionSearchState } from '../navigation/use-composer-suggestions'
import { useState, type ReactNode } from 'react'
import { AttachmentStrip } from '../ui/attachment-strip'
import { SlashSuggestions, MentionSuggestions, PromptSuggestions } from '../ui/composer-suggestions'
import { ModelPicker } from '../ui/model-picker'
import type { ModelPickerHandoff } from '../ui/model-picker-sections'
import { AgentSelector } from '../ui/agent-selector'
import { ArrowUp, AtSign, FileText, Image as ImageIcon, Paperclip, ShipWheel } from 'lucide-react-native'
import { ScrollView, TextInput, View, useWindowDimensions } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { shouldUseTabletComposer } from '../layout-state'
import { useKeyboardVisible } from '../ui/use-keyboard-visible'
import { COMPOSER_HORIZONTAL_INSET, COMPOSER_TOP_GAP, PHONE_COMPOSER_RADIUS, collapsedPhoneStacksDelivery, composerBottomGap } from '../ui/composer-frame'
import type {
  HarnessId, ModelOption, ImageAttachment, RemoteActiveProvider, RemoteAgentOption,
  RemoteEffortOption, RemoteModeOption, RemoteProviderOption, SandboxInfo, SandboxMode,
  SandboxSupportLevel,
} from '@superone/shared/agent-types'
import type { GoalCapability } from '@superone/shared/harness/harness-capabilities'
import { HARNESS_LAUNCH_OPTIONS } from '@superone/shared/launch-options'
import { HARNESS_CAPABILITIES } from '@superone/shared/harness/harness-capabilities'
import { isEnvironmentMentionQuery } from '@superone/shared/environment-mention'
import { isAgentEnvironmentMentionQuery } from '@superone/shared/agent-environment-mention'
import type { SessionGoal } from '@superone/shared/agent-types'
import type { SelectorCatalogParam } from '../model-picker-state'
import type { MatchedSlashCommand } from '../slash'
import type { SlashCatalogStatus } from '../slash-catalog'
import type { MentionItem } from '../mentions'
import { mentionBreadcrumbs } from '../mention-browse-state'
import { isSessionMentionQuery } from '../session-mention'
import { isGitMentionQuery } from '../git-mention'
import type { MentionRow } from '../mention-rows'
import { useMobileTheme } from '../theme/context'
import { Text } from '../ui/text'
import { AdditionalDirsChip, ContextRing, GoalChip, IconButton, PermissionModeSelector, SandboxSelector, StopButton } from '../ui'
import type { UsageMeterProps } from '../ui/usage-panel'
import { CHIP_HEIGHT } from '../ui/chip-metrics'
import { ComposerModeBorder } from '../ui/composer-mode-border'
import type { ComposerMode } from '@superone/shared/composer-mode'
import type { ScheduledSendControls } from '../navigation/use-scheduled-send'
import { ScheduledSendControl } from '../ui/scheduled-send-control'

export type ComposerSelection = {
  model: string; models: ModelOption[]; effort: string; efforts: RemoteEffortOption[]
  defaultRegularEffort?: string | null; goalActive?: boolean
  providerName?: string; activeProvider?: RemoteActiveProvider | null; acpAgentId?: string | null
  onRefresh?: () => Promise<void>
  onModel: (model: string) => void; onEffort: (effort: string) => void
  /** Harness-native catalogs the desktop selector also shows. */
  agents?: RemoteAgentOption[]; agent?: string | null; onAgent?: (agent: string) => void
  modes?: RemoteModeOption[]; mode?: string | null; modeLabel?: string; modesLocked?: boolean
  onMode?: (mode: string) => void
  optionParams?: SelectorCatalogParam[]; onOptionParam?: (id: string, value: string) => void
  providers?: RemoteProviderOption[]; providerId?: string | null; onProvider?: (id: string | null) => void
  handoff?: ModelPickerHandoff
}

export type ChatComposerProps = {
  scheduledSend?: ScheduledSendControls
  hasConversation?: boolean
  voiceEntry?: ReactNode
  nativeDraft?: NativeComposerBinding
  provider: HarnessId
  contextAttachments?: ContextAttachment[]
  /** Add to Chat quotes and comments, above the field; see `ComposerQuoteChips`. */
  quoteChips?: ReactNode
  /** The chips hold something to send, even with an empty field. */
  hasQuotes?: boolean
  removingContexts?: string[]
  contextError?: string
  onRemoveContext?: (id: string) => void
  draft: string; streaming: boolean; attachments: ImageAttachment[]
  /** Stop was sent and the turn has not ended yet. */
  stopping?: boolean
  /**
   * What the next turn runs as, when it is special (Ultracode, ultrathink,
   * Codex Ultra): the input's border turns in that mode's colours.
   */
  composerMode?: ComposerMode | null
  /**
   * Session restore is in flight. The chips above the input belong to the
   * session being left, so they stay off until the new facts arrive.
   */
  loadingConversation?: boolean
  permissionModes: string[]; permissionMode: string
  /**
   * The folders the agent sees beyond the project root, by scope — a launch-time
   * readout, so the caller empties them once the session is running rather than
   * this row deciding for itself.
   */
  projectDirs: string[]
  sessionDirs: string[]
  /** Opens the page that lists and edits them — the same one `/add-dir` opens. */
  onManageDirectories: () => void
  /** Runtime fact from the host; `null` until it has reported one. */
  sandboxInfo: SandboxInfo | null
  /** Host platform sandbox capability, reported by the harness catalog. */
  sandboxSupport?: SandboxSupportLevel
  /**
   * The session goal and what may be done to it, or `null` on a harness with no
   * goal concept. Unlike desktop there is no goal *mode* here: `/goal` writes
   * its own line into the draft, so the chip only ever reports a goal that exists.
   */
  goal?: SessionGoal | null
  goalCapability?: GoalCapability | null
  onGoalEdit?: () => void
  onGoalClear?: () => void
  onGoalPause?: () => void
  onGoalResume?: () => void
  onGoalDismiss?: () => void
  contextTokens: number; contextWindow: number | null; totalCostUsd: number
  /** The credential's subscription meter, drawn as the ring's outer arc. */
  usage?: UsageMeterProps
  slashHits: MatchedSlashCommand[]; slashCatalogStatus: SlashCatalogStatus; mentionRows: MentionRow[]
  /**
   * End-of-turn follow-ups from the harness. Unlike desktop none of them go into
   * the input as ghost text — there is no Tab key to accept one — so the whole
   * list is tappable chips.
   */
  promptSuggestions?: string[]
  onPromptSuggestion?: (suggestion: string) => void
  onPromptSuggestionsDismiss?: () => void
  onDraft: (value: string) => void; onSend: () => void; onStop: () => void
  onSteer?: () => void
  canSteer?: boolean
  onSubmitFromKeyboard: () => void; onAttachmentMenu: () => void
  onAttachImage: () => void
  onAttachPdf: () => void
  /** Phone action-bar `/` and `@` — parent writes them at the caret. */
  onInsertSnippet: (snippet: string) => void
  onRemoveAttachment: (attachment: ImageAttachment) => void
  onPermissionMode: (mode: string) => void; onSandboxMode: (mode: SandboxMode) => void
  onSlash: (command: string) => void
  onSlashDismiss: () => void
  onMention: (item: MentionItem) => void; selection?: ComposerSelection
  onCursorChange?: (selection: ComposerCursor) => void
  requestedCursor?: ComposerCursor
  mentionSearch?: MentionSearchState
  onMentionRetry?: () => void
  /** The raw `@` query, so the overlay can show where in the tree it points. */
  mentionQuery?: string | null
  mentionGroupLabels?: Partial<Record<string, string>>
  /** The session's MCP servers answering `@`; see `MentionSuggestions`. */
  mcpMentions?: McpMentionSearchState
  /** What sending will inline for an MCP chip, opened by tapping it; absent before a session. */
  previewMcpMention?: (value: string) => Promise<McpMentionReadResource | null>
  placeholder?: string
  /**
   * Pin the chrome for stories. Unset in production — width and height decide
   * (`shouldUseTabletComposer`). A landscape phone is wide enough for the
   * sidebar but too short for the boxed card.
   */
  tablet?: boolean
  /**
   * Pin the phone action bar open (stories) or closed (a field in the chat
   * document holds the keyboard). Unset, the input's focus and the keyboard
   * decide: the native editor reports no focus, so the keyboard stands in.
   */
  focused?: boolean
  /**
   * The one overlay above the input, when a command owns it.
   *
   * Composer surfaces are mutually exclusive, not stacked: a command that opens
   * a panel is answering the same keystrokes the suggestion lists are, and
   * showing both is how `/add-dir` ended up drawn on top of a command list
   * still offering `/add-dir`. Desktop picks exactly one too.
   */
  overlay?: ReactNode
}

export function ChatComposer(props: ChatComposerProps) {
  const { tokens: { colors, radius } } = useMobileTheme()
  const mode = props.loadingConversation ? null : props.composerMode ?? null
  const { width, height } = useWindowDimensions()
  const tablet = props.tablet ?? shouldUseTabletComposer(width, height)
  // Line count counts only with a column width from this window, measured while
  // Send is still inside the field. After a rotation the sample is stale until
  // the next collapsed layout records the new width.
  const [lineSample, setLineSample] = useState({ windowWidth: width, columnWidth: 0, lines: 1 })
  const lineSampleReady = lineSample.windowWidth === width && lineSample.columnWidth > 0
  const [inputFocused, setInputFocused] = useState(false)
  const [schedulePanelOpen, setSchedulePanelOpen] = useState(false)
  const [mcpPreview, setMcpPreview] = useState<{ value: string; anchor: AnchorRect } | null>(null)
  const menuHost = useMenuHost()
  // The app's root SafeAreaView already clears the home indicator, so a gap of
  // our own on top of it left the composer a full input-height off the bottom.
  // Raising the keyboard hides that inset behind it without shrinking it, and
  // there the gap is ours to give.
  const insets = useSafeAreaInsets()
  const keyboardVisible = useKeyboardVisible()
  // Session switch (and swipe-dismiss) hide the keyboard without a blur from
  // the native editor, so the phone action bar would otherwise stay expanded.
  const [keyboardWasVisible, setKeyboardWasVisible] = useState(keyboardVisible)
  if (keyboardWasVisible !== keyboardVisible) {
    setKeyboardWasVisible(keyboardVisible)
    if (!keyboardVisible) setInputFocused(false)
  }
  const bottomGap = composerBottomGap(keyboardVisible, insets.bottom)
  const focused = props.focused ?? (inputFocused || keyboardVisible)
  const phoneActions = !tablet && focused
  const onFocus = () => setInputFocused(true)
  const onBlur = () => setInputFocused(false)
  // Two anchored groups, not one centred line. The left group is what the next
  // turn will *do* — model, effort, permission mode — and reads from the same
  // edge as the message above it; the right group is what the session currently
  // *is*, the readouts that belong against the send side. Only the left
  // scrolls: a long model name has to stay reachable, while the readouts are
  // fixed-width glyphs that must not drift off the edge they are anchored to.
  // `flex: 1` on the scroller is what pins the right group, so it holds whether
  // the left group is one chip or three.
  const controls = <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center' }}>
    <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled"
      style={{ flex: 1 }} contentContainerStyle={{ alignItems: 'center' }}>
      {props.selection ? <ModelPicker {...props.selection} goalActive={props.selection.goalActive ?? (props.goal?.status === 'active')} agents={undefined} onAgent={undefined} harness={props.provider} compact /> : null}
      {HARNESS_LAUNCH_OPTIONS[props.provider].permissionModes.length === 0 && props.selection?.onAgent && <AgentSelector agents={props.selection.agents ?? []} value={props.selection.agent ?? null}
        onChange={props.selection.onAgent} onRefresh={props.selection.onRefresh} />}
      <PermissionModeSelector harness={props.provider} modes={props.permissionModes} value={props.permissionMode} onChange={props.onPermissionMode} />
    </ScrollView>
    <View testID="composer-status-readouts" style={{ flexDirection: 'row', alignItems: 'center' }}>
      <ContextRing tokens={props.contextTokens} contextWindow={props.contextWindow} costUsd={props.totalCostUsd} usage={props.usage} />
      <SandboxSelector harness={props.provider} sandboxInfo={props.sandboxInfo}
        sandboxSupport={props.sandboxSupport} permissionMode={props.permissionMode} onChange={props.onSandboxMode} />
      {/* Last, on the outer edge: the two that come and go live here, so their
          arrival never shifts the standing readouts. They cannot collide — the
          folder chip answers for a session being configured and the goal only
          exists once one is running. */}
      <AdditionalDirsChip projectDirs={props.projectDirs} sessionDirs={props.sessionDirs}
        onManage={props.onManageDirectories} />
      {props.goalCapability ? <GoalChip goal={props.goal ?? null} capability={props.goalCapability}
        onEdit={() => props.onGoalEdit?.()} onClear={() => props.onGoalClear?.()}
        onPause={() => props.onGoalPause?.()} onResume={() => props.onGoalResume?.()}
        onDismiss={() => props.onGoalDismiss?.()} /> : null}
    </View>
  </View>
  const attach = <IconButton icon={Paperclip} label="Add attachment" onPress={props.onAttachmentMenu} />
  const empty = !props.draft.trim() && !props.attachments.length && !props.hasQuotes
  const deliveryHeld = !!props.scheduledSend?.scheduled?.armed || !!props.scheduledSend?.loading || !!props.scheduledSend?.busy
  // Hide send/steer when there is nothing to deliver; Stop still belongs mid-turn.
  // Cancelling an empty continuation must keep its open setup panel mounted.
  const send = props.scheduledSend && (!empty || props.scheduledSend.scheduled?.armed || schedulePanelOpen)
    ? <ScheduledSendControl controls={props.scheduledSend} tablet={tablet} empty={empty} loading={props.loadingConversation} onSend={props.onSend} onOpenChange={setSchedulePanelOpen} />
    : empty ? null : <IconButton icon={ArrowUp} label="Send"
    tone={tablet ? 'muted' : 'primary'} chrome={tablet ? 'circle' : 'plain'}
    iconSize={tablet ? 13 : 20}
    disabled={props.loadingConversation}
    onPress={props.onSend} />
  const stop = props.streaming ? <StopButton stopping={!!props.stopping} tablet={tablet} onStop={props.onStop} /> : null
  const steer = !empty && !deliveryHeld && props.streaming && props.canSteer
    ? <IconButton icon={ShipWheel} label="Steer now" chrome={tablet ? 'circle' : 'plain'}
      iconSize={tablet ? 13 : 18} onPress={() => props.onSteer?.()} /> : null
  const voiceEntry = props.voiceEntry ? <View testID="composer-voice-entry">{props.voiceEntry}</View> : null
  const phoneDelivery = voiceEntry || send ? <View testID="phone-composer-delivery"
    style={{ flexDirection: 'row', alignItems: 'center' }}>{voiceEntry}{send}</View> : null
  const collapsedPhone = !tablet && !phoneActions
  const stackDelivery = collapsedPhoneStacksDelivery({
    collapsed: collapsedPhone,
    hasStop: stop !== null,
    hasDelivery: phoneDelivery !== null,
    draft: props.draft,
    measuredWidth: lineSampleReady ? lineSample.columnWidth : 0,
    measuredLines: lineSampleReady ? lineSample.lines : 1,
  })
  const sendCluster = <>{steer}{tablet ? send : phoneDelivery}{stop}</>
  const actionBar = phoneActions ? <View testID="phone-composer-actions" style={{ flexDirection: 'row', alignItems: 'center' }}>
    <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="always"
      style={{ flex: 1 }} contentContainerStyle={{ alignItems: 'center' }}>
      <IconButton icon={ImageIcon} label="Add image" onPress={props.onAttachImage} />
      <IconButton icon={FileText} label="Add PDF" onPress={props.onAttachPdf} />
      <IconButton glyph="/" label="Insert slash command" onPress={() => props.onInsertSnippet('/')} />
      <IconButton icon={AtSign} label="Insert mention" onPress={() => props.onInsertSnippet('@')} />
    </ScrollView>
    {sendCluster}
  </View> : null
  // Header, transcript, todo strip and input are **one background**; the input's
  // own edge is a border, not a fill. Desktop's `ChatInput` is `border
  // border-border` with no `bg-` class for the same reason — a filled input
  // turns the chat column into stacked planes instead of one sheet.
  //
  // `keyboardShouldPersistTaps` keeps `/` and `@` from dismissing the keyboard
  // before they can write into the still-focused field.
  return <View style={{ paddingHorizontal: COMPOSER_HORIZONTAL_INSET, paddingTop: COMPOSER_TOP_GAP, paddingBottom: bottomGap, gap: 4, backgroundColor: colors.background }}>
    {/* Outside the field: its border clips overflow, and a clipped measure can miss a wrap. */}
    {!tablet && lineSampleReady && props.draft ? <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      style={{ position: 'absolute', opacity: 0, left: 0, top: 0, width: lineSample.columnWidth }}>
      <Text key={props.draft} testID="phone-composer-line-measure" onTextLayout={(event) => {
        const next = Math.max(1, event.nativeEvent.lines.length)
        setLineSample((current) => current.lines === next ? current : { ...current, lines: next })
      }} style={{ width: lineSample.columnWidth, fontSize: 15, lineHeight: 22, paddingHorizontal: 12 }}>{props.draft}</Text>
    </View> : null}
    {!tablet && !props.loadingConversation ? <View testID="phone-composer-status" style={{ flexDirection: 'row', minHeight: CHIP_HEIGHT }}>{controls}</View> : null}
    {props.overlay ?? <>
      {/* Only while there is nothing to send: a draft, or a typed `/` or `@`, is an
          answer in progress, and the turn's follow-ups are not competing for it. */}
      {empty && !props.streaming && !props.loadingConversation
        ? <PromptSuggestions suggestions={props.promptSuggestions ?? []}
          onSelect={(suggestion) => props.onPromptSuggestion?.(suggestion)}
          onDismiss={props.onPromptSuggestionsDismiss} />
        : null}
      <SlashSuggestions matches={props.slashHits} status={props.slashCatalogStatus} onSelect={props.onSlash} onDismiss={props.onSlashDismiss} />
      <MentionSuggestions rows={props.mentionRows} onSelect={props.onMention} search={props.mentionSearch}
        onRetry={props.onMentionRetry} groupLabels={props.mentionGroupLabels} mcp={props.mcpMentions}
        query={props.mentionQuery ?? ''}
        // A session title may contain a slash; only a path query has a trail.
        breadcrumbs={props.mentionQuery && !isSessionMentionQuery(props.mentionQuery) && !isEnvironmentMentionQuery(props.mentionQuery) && !isAgentEnvironmentMentionQuery(props.mentionQuery) && !isGitMentionQuery(props.mentionQuery)
          ? mentionBreadcrumbs(props.mentionQuery) : []} />
    </>}
    {/* A mode border's halo and sparkles reach past the input box, so nothing on the way up may clip them. */}
    <ScrollView keyboardShouldPersistTaps="always" scrollEnabled={false} style={{ flexGrow: 0, ...(mode ? { overflow: 'visible' as const } : null) }}>
      {actionBar}
      <View>
        {tablet && mode ? <ComposerModeBorder mode={mode} radius={radius.lg} /> : null}
        <View testID={tablet ? 'tablet-composer' : 'phone-composer'} style={tablet
          ? { borderWidth: 1, borderColor: mode ? 'transparent' : colors.border, borderRadius: radius.lg, padding: 6 }
          : { flexDirection: 'row', alignItems: 'flex-end', gap: 4 }}>
          <View style={tablet ? undefined : { flex: 1 }}>
            {!tablet && mode ? <ComposerModeBorder mode={mode} radius={PHONE_COMPOSER_RADIUS} /> : null}
            <View style={tablet ? undefined : { borderWidth: 1, borderColor: mode ? 'transparent' : colors.border, borderRadius: PHONE_COMPOSER_RADIUS, overflow: 'hidden' }}>
              <ContextAttachments items={props.contextAttachments ?? []} removing={props.removingContexts} error={props.contextError} onRemove={props.onRemoveContext} />
              {props.quoteChips}
              {props.previewMcpMention ? <McpMentionPreviewMenu press={mcpPreview} read={props.previewMcpMention} onDismiss={() => setMcpPreview(null)} /> : null}
              {props.attachments.length ? <View style={{ padding: 6 }}><AttachmentStrip attachments={props.attachments} onRemove={props.onRemoveAttachment} /></View> : null}
              <View testID="composer-input-row" style={{ flexDirection: 'row', alignItems: 'flex-end' }}>
                <View testID="composer-text-column" collapsable={false} style={{ flex: 1 }} onLayout={(event) => {
                  // The stacked field is wider by the delivery cluster. Recording
                  // that width would decide the draft fits on one line and put
                  // Send back inside, which wraps it again.
                  if (!collapsedPhone || stackDelivery) return
                  const columnWidth = Math.round(event.nativeEvent.layout.width)
                  if (columnWidth <= 0) return
                  setLineSample((current) => {
                    if (current.windowWidth === width && Math.abs(current.columnWidth - columnWidth) <= 1) return current
                    return { windowWidth: width, columnWidth, lines: current.windowWidth === width ? current.lines : 1 }
                  })
                }}>
                  {props.nativeDraft && nativeMentionEditorAvailable ? <NativeComposerInput key={props.nativeDraft.generation ?? 0} binding={props.nativeDraft} tablet={tablet}
                    editable={!props.loadingConversation} placeholder={props.placeholder ?? 'Make a wish…'} onSubmit={props.onSubmitFromKeyboard}
                    promptKeywords={HARNESS_CAPABILITIES[props.provider].promptKeywords}
                    onFocus={onFocus} onBlur={onBlur}
                    onMentionPress={props.previewMcpMention ? (press, editor) => {
                      if (press.kind !== 'mcp-resource') return
                      menuHost.measure(editor, (at) => setMcpPreview({ value: press.value, anchor: { ...press.frame, x: at.x + press.frame.x, y: at.y + press.frame.y } }))
                    } : undefined} /> : <TextInput
                    accessibilityLabel="Message"
                    editable={!props.loadingConversation}
                    style={{ color: colors.foreground, fontSize: 15, lineHeight: 22, minHeight: composerInputMinHeight(tablet), maxHeight: COMPOSER_INPUT_MAX_HEIGHT, paddingHorizontal: 12, paddingTop: 10, paddingBottom: 10, textAlignVertical: 'top' }}
                    placeholder={props.placeholder ?? 'Make a wish…'} placeholderTextColor={colors.mutedForeground}
                    value={props.draft} onChangeText={props.onDraft} multiline submitBehavior={tablet ? 'submit' : 'newline'}
                    selection={props.requestedCursor}
                    onSelectionChange={(event) => props.onCursorChange?.(event.nativeEvent.selection)}
                    onFocus={onFocus} onBlur={onBlur}
                    onSubmitEditing={props.onSubmitFromKeyboard} autoCorrect
                  />}
                </View>
                {!tablet && !phoneActions && !stackDelivery && phoneDelivery ? <View style={{ paddingRight: 2, paddingBottom: 2 }}>{phoneDelivery}</View> : null}
              </View>
            </View>
          </View>
          {tablet ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}>{attach}{props.loadingConversation ? null : controls}{sendCluster}{voiceEntry}</View>
            : stackDelivery ? <View testID="phone-composer-side-actions" style={{ alignItems: 'center' }}>{stop}{phoneDelivery}</View>
            : phoneActions ? null : stop}
        </View>
      </View>
    </ScrollView>
  </View>
}

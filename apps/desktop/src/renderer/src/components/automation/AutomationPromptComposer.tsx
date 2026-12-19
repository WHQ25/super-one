import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import { EditorContent, useEditor, type Editor } from '@tiptap/react'
import { Paperclip } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { PermissionMode, SandboxMode, SlashCommandInfo } from '@superone/shared/agent-types'
import { displayHostPath } from '@superone/shared/remote-resource-key'
import { isComposerPasteChip } from '@superone/shared/user-message-parts'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { resolveHarnessControls } from '@/harness-ui/controls'
import {
  registerAutomationPromptReader,
  submitActiveAutomation,
  updateActiveAutomationAgent,
} from '@/lib/automation-composer-actions'
import { toMentionPath } from '@/components/chat/chat-input-utils'
import { plainTextToTiptapDoc, plainTextToTiptapParagraphContent } from '@/lib/composer/plain-text-to-tiptap-doc'
import { cachedEnvironmentMentionLabels, loadEnvironmentMentionCandidates } from '@/lib/environment-mention-catalog'
import { hasOpenRadixOverlay } from '@/lib/radix-overlay'
import { useAppStore } from '@/stores/app'
import { useAutomationComposerStore } from '@/stores/automation-composer'
import type { MentionKind } from '@/stores/chat'
import { ComposerBox } from '@/components/chat/composer/ComposerBox'
import { ChipSelection } from '@/components/chat/composer/chip-selection'
import { PasteChipNode } from '@/components/chat/composer/paste-chip-node'
import { WebLinkDecoration } from '@/components/chat/composer/web-link-decoration'
import { COMPOSER_EDITOR_ATTRIBUTES, createComposerBaseExtensions } from '@/components/chat/composer/chat-input/composerEditorConfig'
import { computeMatchingSlashCommands } from '@/components/chat/composer/chat-input/computeMatchingSlashCommands'
import { patchExtensionStorage } from '@/components/chat/composer/chat-input/extension-storage'
import { resolveComposerMentionAttrs } from '@/components/chat/composer/chat-input/resolveComposerMention'
import { segmentsText } from '@/components/chat/composer/chat-input/segments-text'
import { serializeComposerDocument } from '@/components/chat/composer/chat-input/serializeComposerDocument'
import { EnvironmentMentionDecoration } from '@/components/chat/composer/mentions/environment-mention-decoration'
import { MentionNode } from '@/components/chat/composer/mentions/mention-node'
import { MentionPopup, type MentionPopupHandle } from '@/components/chat/composer/mentions/MentionPopup'
import { SessionMentionDecoration, syncPortalMentionDismissed } from '@/components/chat/composer/mentions/session-mention-decoration'
import { mentionQueryAllowsSpaces } from '@/components/chat/composer/mentions/session-mention-query'
import { SlashCommandSuggestions } from '@/components/chat/composer/slash/SlashCommandSuggestions'
import { SlashDecoration } from '@/components/chat/composer/slash/slash-decoration'
import { ComposerLinkPreview } from '@/components/chat/link-preview/ComposerLinkPreview'
import { DesktopUserBubblePorts } from '@/components/chat/transcript/user-bubble-ports'
import { HarnessPermissionPopover } from '@/components/chat/HarnessPermissionPopover'
import {
  SandboxModePopover,
  coerceSandboxModeForHarness,
  harnessSandboxModes,
  harnessSandboxSupportLevel,
  harnessSupportsSandbox,
} from '@/components/chat/SandboxModeSelector'
import { AutomationScheduleControl, AutomationStatusBanner } from './AutomationScheduleControl'
import { AutomationWorkDirControl } from './AutomationWorkDirControl'
import { useAutomationSlashCommands } from './use-automation-slash-commands'

export function AutomationPromptComposer() {
  const { t } = useTranslation()
  const draft = useAutomationComposerStore((state) => state.active)
  const setPrompt = useAutomationComposerStore((state) => state.setPrompt)
  const sandboxCapability = useAppStore((s) => s.sandboxCapability)

  const projectPath = draft?.projectPath ?? null
  const draftId = draft?.id ?? 0
  const draftMode = draft?.mode ?? 'create'
  const isView = draftMode === 'view'
  const placeholder = t('resources.automation.promptPlaceholder')
  // Read from the editor's callbacks, which are created once.
  const isViewRef = useRef(isView)
  const placeholderRef = useRef(placeholder)
  useLayoutEffect(() => {
    isViewRef.current = isView
    placeholderRef.current = placeholder
  })

  useEffect(() => {
    void loadEnvironmentMentionCandidates(projectPath)
  }, [projectPath])

  const [mentionActive, setMentionActive] = useState(false)
  const [slashIndex, setSlashIndex] = useState(-1)
  const [slashDismissed, setSlashDismissed] = useState(false)
  // Slash rows register their buttons here so the selection can scroll into view.
  const [slashItemElements] = useState(() => new Map<number, HTMLButtonElement>())
  const mentionRef = useRef<MentionPopupHandle>(null)
  // The open mention: the ref serves the editor's callbacks, the query state the popup.
  const mentionInfoRef = useRef<{ atPos: number; query: string } | null>(null)
  const [mentionQuery, setMentionQuery] = useState<string | null>(null)
  const setMentionInfo = useCallback((info: { atPos: number; query: string } | null) => {
    mentionInfoRef.current = info
    setMentionQuery(info?.query ?? null)
  }, [])
  const mentionEmptyByAtRef = useRef<Map<number, string>>(new Map())
  const mentionDismissedAtRef = useRef<Set<number>>(new Set())
  const editorRef = useRef<Editor | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const handleKeyDownRef = useRef<(event: KeyboardEvent) => boolean>(() => false)

  const harnessId = draft?.agent.harnessId ?? 'claude'
  const acpAgentId = draft?.agent.acpAgentId
  const activeSlashCommands = useAutomationSlashCommands(projectPath, harnessId, acpAgentId)
  const matchingCommands = useMemo(
    () => (isView ? [] : computeMatchingSlashCommands(draft?.prompt ?? '', activeSlashCommands, harnessId)),
    [isView, draft?.prompt, activeSlashCommands, harnessId],
  )
  const showSlashPopup = !isView && !mentionActive && !slashDismissed && matchingCommands.length > 0

  const editor = useEditor({
    extensions: [
      // eslint-disable-next-line react-hooks/refs -- the getter runs when ProseMirror draws the placeholder, never during render
      ...createComposerBaseExtensions(() => placeholderRef.current, { showOnlyWhenEditable: false }),
      SlashDecoration.configure({ slashCommands: [] }),
      MentionNode,
      PasteChipNode,
      ChipSelection,
      EnvironmentMentionDecoration,
      SessionMentionDecoration,
      WebLinkDecoration,
    ],
    editorProps: {
      attributes: COMPOSER_EDITOR_ATTRIBUTES,
      handleKeyDown: (_view, event) => handleKeyDownRef.current(event),
      handlePaste: (view, event) => {
        const plain = event.clipboardData?.getData('text/plain')
        if (!plain || !isComposerPasteChip(plain)) return false
        event.preventDefault()
        const { from, to } = view.state.selection
        const node = view.state.schema.nodes.pasteChip?.create({ text: plain })
        if (!node) return false
        view.dispatch(view.state.tr.replaceRangeWith(from, to, node))
        return true
      },
    },
    onUpdate: ({ editor: ed }) => {
      if (isViewRef.current) return
      setPrompt(ed.getText({ blockSeparator: '\n' }))
      setSlashDismissed(false)
      setSlashIndex(-1)
      const { $from } = ed.state.selection
      const textBefore = $from.parent.textBetween(0, $from.parentOffset, '\uFFFC')
      const atIdx = textBefore.lastIndexOf('@')
      if (atIdx !== -1) {
        const charBefore = atIdx > 0 ? textBefore[atIdx - 1] : ' '
        const afterAt = textBefore.slice(atIdx + 1)
        const allowSpaces = mentionQueryAllowsSpaces(afterAt, {
          gitPortals: [],
          environmentLabels: cachedEnvironmentMentionLabels(projectPath),
        })
        const validBoundary = charBefore === ' ' || charBefore === '\n' || charBefore === '\uFFFC' || atIdx === 0
        if (validBoundary && (allowSpaces || !afterAt.includes(' ')) && !afterAt.includes('\n')) {
          const absAtPos = $from.pos - afterAt.length - 1
          if (mentionDismissedAtRef.current.has(absAtPos)) {
            setMentionActive(false)
            setMentionInfo(null)
            return
          }
          const emptyPrefix = mentionEmptyByAtRef.current.get(absAtPos)
          if (emptyPrefix !== undefined && afterAt.startsWith(emptyPrefix)) {
            setMentionActive(false)
            setMentionInfo({ atPos: absAtPos, query: afterAt })
            return
          }
          setMentionInfo({ atPos: absAtPos, query: afterAt })
          setMentionActive(true)
          return
        }
      }
      setMentionActive(false)
      setMentionInfo(null)
    },
  })

  useLayoutEffect(() => { editorRef.current = editor })

  useEffect(() => {
    if (!editor || editor.isDestroyed) return
    if (patchExtensionStorage<{ slashCommands: SlashCommandInfo[] }>(editor, 'slashDecoration', { slashCommands: activeSlashCommands })) {
      editor.view.dispatch(editor.state.tr)
    }
  }, [editor, activeSlashCommands])

  useEffect(() => {
    if (slashIndex >= 0) {
      slashItemElements.get(slashIndex)?.scrollIntoView({ block: 'nearest' })
    }
  }, [slashIndex, slashItemElements])

  // Seeds the editor when the draft or mode switches; typing updates the prompt, not this.
  const seedEditor = useEffectEvent(() => {
    if (!editor || editor.isDestroyed || !draft) return
    editor.setEditable(!isView, false)
    if (isView) {
      if (editor.getText({ blockSeparator: '\n' }) !== '') {
        editor.commands.setContent('', { emitUpdate: false })
      }
      return
    }
    const nextText = draft.prompt
    if (editor.getText({ blockSeparator: '\n' }) !== nextText) {
      editor.commands.setContent(nextText ? plainTextToTiptapDoc(nextText) : '', { emitUpdate: false })
    }
    if (!hasOpenRadixOverlay()) {
      editor.commands.focus('end')
    }
  })
  useEffect(() => { seedEditor() }, [editor, draftId, isView])

  useEffect(() => {
    if (!editor || editor.isDestroyed || !draftId || isView) return
    return registerAutomationPromptReader(draftId, () => {
      const { segments } = serializeComposerDocument(editor.getJSON(), draft?.prompt ?? '', [])
      return segmentsText(segments)
    })
  }, [editor, draftId, isView, draft?.prompt])

  const handleMentionSelect = useCallback((value: string, action: 'navigate' | 'select', kindHint?: MentionKind, displayNameHint?: string) => {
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

    const { kind, value: mentionValue, displayName } = resolveComposerMentionAttrs(value, kindHint, displayNameHint)
    ed.chain()
      .focus()
      .deleteRange({ from: info.atPos, to: info.atPos + 1 + info.query.length })
      .insertContentAt(info.atPos, [{ type: 'mention', attrs: { kind, value: mentionValue, displayName } }])
      .run()
    setMentionActive(false)
    setMentionInfo(null)
    mentionEmptyByAtRef.current.clear()
    mentionDismissedAtRef.current.clear()
    syncPortalMentionDismissed(ed, mentionDismissedAtRef.current)
  }, [setMentionInfo])

  const handleMentionResultState = useCallback((query: string, isEmpty: boolean) => {
    const info = mentionInfoRef.current
    if (!info || !query || query !== info.query || editorRef.current?.view.composing) return
    const map = mentionEmptyByAtRef.current
    const cur = map.get(info.atPos)
    if (isEmpty) {
      if (cur === undefined || query.length < cur.length) map.set(info.atPos, query)
    } else if (cur !== undefined) {
      map.delete(info.atPos)
    }
  }, [])

  const insertFileMention = useCallback(async (rawPath: string) => {
    const ed = editorRef.current
    if (!ed || ed.isDestroyed) return
    const stat = await window.app.pathStat(rawPath).catch(() => null)
    const isDir = stat?.isDirectory ?? false
    const currentDraft = useAutomationComposerStore.getState().active
    if (currentDraft?.mode === 'view') {
      useAutomationComposerStore.getState().setMode('edit')
      ed.setEditable(true, false)
      const nextText = currentDraft.prompt
      if (ed.getText({ blockSeparator: '\n' }) !== nextText) {
        ed.commands.setContent(nextText ? plainTextToTiptapDoc(nextText) : '', { emitUpdate: false })
      }
      ed.commands.focus('end')
    }
    const absForMention = isDir && !rawPath.endsWith('/') ? `${rawPath}/` : rawPath
    const fileRoot = projectPath ? displayHostPath(projectPath) : null
    let mentionValue = toMentionPath(absForMention, fileRoot)
    if (isDir && mentionValue !== '.' && !mentionValue.endsWith('/')) mentionValue += '/'
    const displayName = mentionValue.split('/').filter(Boolean).pop() || mentionValue
    const cursor = ed.state.selection.from
    ed.chain()
      .focus()
      .insertContentAt(cursor, [{ type: 'mention', attrs: { kind: isDir ? 'directory' : 'file', value: mentionValue, displayName } }])
      .run()
  }, [projectPath])

  const handleFileSelect = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files
    if (!files?.length) return
    for (const file of Array.from(files)) {
      const filePath = window.app.getPathForFile(file)
      if (filePath) void insertFileMention(filePath)
    }
    event.target.value = ''
  }, [insertFileMention])

  const handleMentionClose = useCallback(() => {
    const atPos = mentionInfoRef.current?.atPos
    if (atPos !== undefined) mentionDismissedAtRef.current.add(atPos)
    syncPortalMentionDismissed(editorRef.current, mentionDismissedAtRef.current)
    setMentionActive(false)
    setMentionInfo(null)
  }, [setMentionInfo])

  const selectSlashCommand = useCallback((cmd: SlashCommandInfo) => {
    const ed = editorRef.current
    if (!ed || ed.isDestroyed) return
    const name = cmd.name.replace(/^\//, '').trim()
    const prefix = name.includes(' ') ? `/${name}` : `/${name} `
    const paragraph = ed.state.doc.firstChild
    if (!paragraph || paragraph.type.name !== 'paragraph') return
    let breakOffset: number | null = null
    paragraph.forEach((node, offset) => {
      if (breakOffset === null && node.type.name === 'hardBreak') breakOffset = offset
    })
    if (breakOffset === null) {
      ed.chain().focus().setContent(plainTextToTiptapDoc(prefix)).focus('end').run()
    } else {
      ed.chain().focus().insertContentAt(
        { from: 1, to: 1 + breakOffset },
        plainTextToTiptapParagraphContent(prefix),
      ).run()
    }
    setPrompt(ed.getText({ blockSeparator: '\n' }))
    setSlashIndex(-1)
    setSlashDismissed(name.includes(' '))
  }, [setPrompt])

  const handleKeyDownCore = (event: KeyboardEvent) => {
    if (event.isComposing || isViewRef.current) return false

    if (showSlashPopup) {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        setSlashIndex((idx) => (idx + 1) % matchingCommands.length)
        return true
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        setSlashIndex((idx) => (idx <= 0 ? matchingCommands.length - 1 : idx - 1))
        return true
      }
      if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey && !event.altKey)) {
        const picked = matchingCommands[slashIndex >= 0 ? slashIndex : 0]
        if (picked) {
          event.preventDefault()
          selectSlashCommand(picked)
          return true
        }
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        setSlashDismissed(true)
        setSlashIndex(-1)
        return true
      }
    }

    if (mentionInfoRef.current && mentionActive) {
      const count = mentionRef.current?.getItemCount() ?? 0
      if (count > 0) {
        if (event.key === 'ArrowDown') {
          event.preventDefault()
          mentionRef.current?.moveSelection?.(1)
          return true
        }
        if (event.key === 'ArrowUp') {
          event.preventDefault()
          mentionRef.current?.moveSelection?.(-1)
          return true
        }
        if (event.key === 'Tab') {
          event.preventDefault()
          mentionRef.current?.confirmTab()
          return true
        }
        if (event.key === 'Enter' && !event.shiftKey && !event.altKey) {
          event.preventDefault()
          mentionRef.current?.confirmEnter()
          return true
        }
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        handleMentionClose()
        return true
      }
    }

    if (event.key === 'Enter' && (event.shiftKey || event.altKey)) {
      event.preventDefault()
      editorRef.current?.chain().setHardBreak().scrollIntoView().run()
      return true
    }

    if (event.key === 'Enter' && !event.repeat) {
      event.preventDefault()
      void submitActiveAutomation()
      return true
    }

    return false
  }
  // The editor's key handler reads this at keypress time; sync it after every commit.
  useLayoutEffect(() => { handleKeyDownRef.current = handleKeyDownCore })

  if (!draft) return null

  const { agent } = draft
  const resolved = resolveHarnessControls(agent.harnessId, { acpAgentId: agent.acpAgentId })
  const LaunchModelControl = resolved?.controls.LaunchModelControl

  return (
    <DesktopUserBubblePorts>
      <div className="mx-auto w-full min-w-0 max-w-3xl shrink-0 pt-3">
        {!isView && (
          <div className="px-3">
            <AutomationStatusBanner />
          </div>
        )}
        <ComposerBox>
          {showSlashPopup && (
            <div className="absolute bottom-full left-0 right-0 z-10 mb-1 flex max-h-64 flex-col overflow-hidden rounded-xl border border-border bg-popover p-1.5">
              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
                <SlashCommandSuggestions
                  commands={matchingCommands}
                  selectedIndex={slashIndex}
                  onSelect={selectSlashCommand}
                  itemRefs={slashItemElements}
                />
              </div>
            </div>
          )}
          {mentionQuery !== null && mentionActive && (
            <MentionPopup
              key={draft.projectPath}
              ref={mentionRef}
              query={mentionQuery}
              onSelect={handleMentionSelect}
              onResultState={handleMentionResultState}
              onClose={handleMentionClose}
            />
          )}

          <EditorContent editor={editor} />
          <ComposerLinkPreview editor={editor} />

          <div className="mt-1.5 flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                multiple
                onChange={handleFileSelect}
                className="hidden"
              />
              <IconButton
                aria-label={t('mediaComposer.attach')}
                tooltip={t('mediaComposer.attach')}
                disabled={draft.busy}
                onClick={() => fileInputRef.current?.click()}
              >
                <Paperclip />
              </IconButton>
              {LaunchModelControl && (
                <div
                  className={draft.busy ? 'pointer-events-none opacity-50' : undefined}
                  aria-disabled={draft.busy}
                >
                  <LaunchModelControl
                    profile={undefined}
                    catalog="local"
                    acpAgentId={agent.acpAgentId}
                    apiProviderId={agent.apiProviderId}
                    model={agent.model}
                    effort={agent.effort}
                    onChange={(patch) => void updateActiveAutomationAgent({
                      ...(patch.model !== undefined ? { model: patch.model } : {}),
                      ...(patch.effort !== undefined ? { effort: patch.effort } : {}),
                      ...(patch.apiProviderId !== undefined ? { apiProviderId: patch.apiProviderId } : {}),
                    })}
                  />
                </div>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <AutomationScheduleControl />
            </div>
          </div>
        </ComposerBox>

        <div className="relative flex items-center gap-2 whitespace-nowrap px-3 pb-0.5 @lg:px-7 text-xs text-muted-foreground">
          <AutomationWorkDirControl />

          {resolved?.controls.launchPermission && (
            <>
              <div className="h-3 w-px bg-border" />
              <HarnessPermissionPopover
                harnessId={resolved.harnessId}
                value={agent.permissionMode}
                disabled={draft.busy}
                onChange={(permissionMode: PermissionMode) => void updateActiveAutomationAgent({ permissionMode })}
              />
            </>
          )}

          <div className="flex-1" />

          {resolved && harnessSupportsSandbox(resolved.harnessId) && (
            <SandboxModePopover
              value={coerceSandboxModeForHarness(resolved.harnessId, agent.sandboxMode ?? 'off')}
              disabled={draft.busy}
              onValueChange={(sandboxMode: SandboxMode) => void updateActiveAutomationAgent({ sandboxMode })}
              supportLevel={harnessSandboxSupportLevel(resolved.harnessId, sandboxCapability?.supportLevel ?? 'always')}
              availableModes={harnessSandboxModes(resolved.harnessId)}
            />
          )}
        </div>
      </div>
    </DesktopUserBubblePorts>
  )
}

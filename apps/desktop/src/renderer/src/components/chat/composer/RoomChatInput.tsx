import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { EditorContent, useEditor, type Editor } from '@tiptap/react'
import { ArrowUp, Loader2, Square } from 'lucide-react'
import { toast } from 'sonner'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import type { BotSummary } from '@superone/shared/bot'
import { RoomMentionMembersProvider } from '@superone/chat-view/presenters/RoomMentionMembers'
import { UserSelectionChip } from '@superone/chat-view/presenters/UserSelectionChip'
import { ROOM_MESSAGE_MAX, type RoomMember, type RoomPostOptions } from '@superone/shared/bot-rooms'
import { isComposerPasteChip } from '@superone/shared/user-message-parts'
import { findMiniAppMentionMarkers } from '@superone/shared/miniapp-mention-marker'
import type { MentionKind, ReplyComment } from '@/stores/chat'
import { messageContextSuffix } from '@superone/shared/message-context-text'
import { useAppStore } from '@/stores/app'
import { useMiniAppStore } from '@/stores/miniapp'
import { cachedEnvironmentMentionLabels, loadEnvironmentMentionCandidates } from '@/lib/environment-mention-catalog'
import { COMPOSER_EDITOR_ATTRIBUTES, createComposerBaseExtensions } from './chat-input/composerEditorConfig'
import { patchExtensionStorage } from './chat-input/extension-storage'
import { resolveComposerMentionAttrs } from './chat-input/resolveComposerMention'
import { segmentsText } from './chat-input/segments-text'
import { serializeComposerDocument } from './chat-input/serializeComposerDocument'
import { ChipSelection } from './chip-selection'
import { ComposerBox } from './ComposerBox'
import { EnvironmentMentionDecoration } from './mentions/environment-mention-decoration'
import { MentionNode } from './mentions/mention-node'
import { MentionPopup, type MentionPopupHandle } from './mentions/MentionPopup'
import { PasteChipNode } from './paste-chip-node'
import { SessionMentionDecoration, syncPortalMentionDismissed } from './mentions/session-mention-decoration'
import { mentionQueryAllowsSpaces, sessionProjectsOnHost } from './mentions/session-mention-query'
import { useMentionContext } from './mentions/use-mention-context'
import { DesktopUserBubblePorts } from '../transcript/user-bubble-ports'
import { requestReplyCommentEdit } from '../transcript/reply-comment-target'
import { ReplyCommentChips } from './ReplyCommentChips'
import { WebLinkDecoration } from './web-link-decoration'

import { plainTextToTiptapDoc } from '@/lib/composer/plain-text-to-tiptap-doc'
import { restorableDraftDoc } from './chat-input/restorable-draft-doc'
import { clearRoomDraft, getRoomDraft, setRoomDraft } from '@/stores/room-drafts'

export interface RoomComposerProps {
  draftKey?: string
  members: RoomMember[]
  bots?: BotSummary[]
  replying?: boolean
  autoFocusOnMount?: boolean
  onMounted?: () => void
  onSend: (text: string, options?: RoomPostOptions) => Promise<void>
  onStop: () => Promise<void> | void
  quotes?: string[]
  onRemoveQuoteAt?: (index: number) => void
  onClearQuotes?: () => void
  replyComments?: ReplyComment[]
  onRemoveReplyComment?: (id: string) => void
  onClearReplyComments?: () => void
}

export function RoomChatInput(props: RoomComposerProps) {
  return <RoomComposer key={props.draftKey} {...props} />
}

function RoomComposer({
  draftKey,
  members,
  bots,
  replying = false,
  autoFocusOnMount = false,
  onMounted,
  onSend,
  onStop,
  quotes = [],
  onRemoveQuoteAt,
  onClearQuotes,
  replyComments = [],
  onRemoveReplyComment,
  onClearReplyComments,
}: RoomComposerProps) {
  const { t } = useTranslation()
  const placeholder = t('rooms.composerPlaceholder')
  const placeholderRef = useRef(placeholder)
  const { projectPath: mentionProject } = useMentionContext()
  const recentFolders = useAppStore((s) => s.recentFolders)
  const sessionProjectOptions = useMemo(
    () => sessionProjectsOnHost(recentFolders, mentionProject),
    [recentFolders, mentionProject],
  )
  const mentionProjectRef = useRef(mentionProject)
  useEffect(() => { void loadEnvironmentMentionCandidates(mentionProject) }, [mentionProject])

  const [draft, setDraft] = useState('')
  const [hasPasteChips, setHasPasteChips] = useState(false)
  const [mentionActive, setMentionActive] = useState(false)
  const [sending, setSending] = useState(false)
  const sendingRef = useRef(sending)
  const onSendRef = useRef(onSend)
  const quotesRef = useRef(quotes)
  const onClearQuotesRef = useRef(onClearQuotes)
  const replyCommentsRef = useRef(replyComments)
  const onClearReplyCommentsRef = useRef(onClearReplyComments)
  const editorRef = useRef<Editor | null>(null)
  const mentionRef = useRef<MentionPopupHandle>(null)
  // The open mention: the ref serves the editor's callbacks, the query state the popup.
  const mentionInfoRef = useRef<{ atPos: number; query: string } | null>(null)
  const [mentionQuery, setMentionQuery] = useState<string | null>(null)
  const setMentionInfo = useCallback((info: { atPos: number; query: string } | null) => {
    mentionInfoRef.current = info
    setMentionQuery(info?.query ?? null)
  }, [])
  const mentionActiveRef = useRef(mentionActive)
  const mentionEmptyByAtRef = useRef<Map<number, string>>(new Map())
  const mentionDismissedAtRef = useRef<Set<number>>(new Set())
  // Latest props and state for the editor's callbacks, which outlive each render.
  useLayoutEffect(() => {
    placeholderRef.current = placeholder
    mentionProjectRef.current = mentionProject
    sendingRef.current = sending
    onSendRef.current = onSend
    quotesRef.current = quotes
    onClearQuotesRef.current = onClearQuotes
    replyCommentsRef.current = replyComments
    onClearReplyCommentsRef.current = onClearReplyComments
    mentionActiveRef.current = mentionActive
  })

  const handleMentionSelect = useCallback(
    (value: string, action: 'navigate' | 'select', kindHint?: MentionKind, displayNameHint?: string) => {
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
        .insertContentAt(info.atPos, [
          { type: 'mention', attrs: { kind, value: mentionValue, displayName } },
        ])
        .run()

      setMentionActive(false)
      setMentionInfo(null)
      mentionEmptyByAtRef.current.clear()
      mentionDismissedAtRef.current.clear()
      syncPortalMentionDismissed(editorRef.current, mentionDismissedAtRef.current)
    },
    [setMentionInfo],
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

  const send = useCallback(async () => {
    const ed = editorRef.current
    if (!ed || ed.isDestroyed || sendingRef.current) return
    const sentDraft = draftKey ? getRoomDraft(draftKey) : null
    const { segments, mentions: editorMentions } = serializeComposerDocument(ed.getJSON(), ed.getText(), [])
    const trimmed = segmentsText(segments).trim()
    const currentQuotes = quotesRef.current
    const currentReplyComments = replyCommentsRef.current
    if (!trimmed && currentQuotes.length === 0 && currentReplyComments.length === 0) return
    // The room keeps only this text; its bubble parses the chips back out (`parseMessageContextText`).
    const suffix = messageContextSuffix({ userSelections: currentQuotes, replyComments: currentReplyComments })
    const payload = trimmed ? `${trimmed}${suffix}` : suffix.trimStart()
    if (payload.length > ROOM_MESSAGE_MAX) {
      toast.error(t('rooms.messageTooLong', { max: ROOM_MESSAGE_MAX }))
      return
    }
    setSending(true)
    try {
      const mentions = editorMentions.map((m) =>
        m.upToMessageId === undefined
          ? { kind: m.kind, value: m.value, displayName: m.displayName }
          : m,
      )
      await onSendRef.current(
        payload,
        mentions.length > 0 ? { mentions } : undefined,
      )
      // A newer edit may have arrived while the send was pending.
      if (draftKey && getRoomDraft(draftKey) !== sentDraft) return
      if (draftKey) clearRoomDraft(draftKey)
      if (ed.isDestroyed || !ed.view.dom.isConnected) return
      onClearQuotesRef.current?.()
      onClearReplyCommentsRef.current?.()
      ed.commands.clearContent(true)
      setDraft('')
      setHasPasteChips(false)
      setMentionActive(false)
      setMentionInfo(null)
      mentionEmptyByAtRef.current.clear()
      mentionDismissedAtRef.current.clear()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setSending(false)
    }
  }, [t, setMentionInfo, draftKey])

  const handleKeyDownRef = useRef<(event: KeyboardEvent) => boolean>(() => false)
  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.isComposing) return false
    if (mentionInfoRef.current && mentionActiveRef.current) {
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
        if (dismissedAt !== undefined) mentionDismissedAtRef.current.add(dismissedAt)
        syncPortalMentionDismissed(editorRef.current, mentionDismissedAtRef.current)
        setMentionActive(false)
        setMentionInfo(null)
        return true
      }
    }
    if (e.key === 'Enter' && (e.shiftKey || e.altKey)) {
      e.preventDefault()
      editorRef.current?.chain().setHardBreak().scrollIntoView().run()
      return true
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      if (!e.repeat) void send()
      return true
    }
    return false
  }
  useLayoutEffect(() => { handleKeyDownRef.current = handleKeyDown })

  const editor = useEditor({
    extensions: [
      // eslint-disable-next-line react-hooks/refs -- the getter runs when ProseMirror draws the placeholder, never during render
      ...createComposerBaseExtensions(() => placeholderRef.current),
      MentionNode,
      PasteChipNode,
      ChipSelection,
      SessionMentionDecoration.configure({ context: sessionProjectOptions }),
      EnvironmentMentionDecoration.configure({ context: null }),
      WebLinkDecoration,
    ],
    content: '',
    editorProps: {
      attributes: {
        ...COMPOSER_EDITOR_ATTRIBUTES,
        role: 'textbox',
        'aria-label': placeholder,
      },
      handleKeyDown: (_view, event) => handleKeyDownRef.current(event),
      handlePaste: (_view, event) => {
        const plainText = event.clipboardData?.getData('text/plain')
        if (plainText) {
          const markers = findMiniAppMentionMarkers(plainText)
          if (markers.length > 0) {
            const installedAppIds = new Set(useMiniAppStore.getState().apps.map((a) => a.id))
            const content: { type: string; text?: string; attrs?: Record<string, unknown> }[] = []
            let cursor = 0
            for (const m of markers) {
              if (m.start > cursor) content.push({ type: 'text', text: plainText.slice(cursor, m.start) })
              if (installedAppIds.has(m.appId)) {
                content.push({ type: 'mention', attrs: { kind: 'miniapp', value: m.appId, displayName: m.appName } })
              } else {
                content.push({ type: 'text', text: `@${m.appName}` })
              }
              cursor = m.end
            }
            if (cursor < plainText.length) content.push({ type: 'text', text: plainText.slice(cursor) })
            event.preventDefault()
            editorRef.current?.chain().focus().insertContent(content).run()
            return true
          }
          if (plainText.trim() && isComposerPasteChip(plainText)) {
            event.preventDefault()
            editorRef.current?.chain().focus().insertContent({ type: 'pasteChip', attrs: { text: plainText } }).run()
            return true
          }
        }
        return false
      },
    },
    onUpdate: ({ editor: ed }) => {
      const text = ed.getText()
      setDraft(text)
      let hasPaste = false
      let hasMentions = false
      ed.state.doc.descendants((node) => {
        if (node.type.name === 'pasteChip') hasPaste = true
        else if (node.type.name === 'mention') hasMentions = true
      })
      setHasPasteChips(hasPaste || hasMentions)
      if (draftKey) {
        if (text.trim() || hasPaste || hasMentions) setRoomDraft(draftKey, { text, docJson: ed.getJSON() })
        else clearRoomDraft(draftKey)
      }

      const { from } = ed.state.selection
      const $pos = ed.state.doc.resolve(from)
      const textInParent = $pos.parent.textBetween(0, $pos.parentOffset, undefined, '\0')
      const lastAt = textInParent.lastIndexOf('@')
      if (lastAt !== -1) {
        const afterAt = textInParent.slice(lastAt + 1)
        const spaceOk = mentionQueryAllowsSpaces(afterAt, {
          gitPortals: [],
          environmentLabels: cachedEnvironmentMentionLabels(mentionProjectRef.current),
        })
        if ((!afterAt.includes(' ') || spaceOk) && !afterAt.includes('\0')) {
          const atPos = $pos.start() + lastAt
          let dismissChanged = false
          for (const pos of [...mentionDismissedAtRef.current]) {
            if (pos !== atPos) {
              mentionDismissedAtRef.current.delete(pos)
              dismissChanged = true
            }
          }
          if (mentionDismissedAtRef.current.has(atPos)) {
            if (dismissChanged) syncPortalMentionDismissed(ed, mentionDismissedAtRef.current)
            setMentionActive(false)
            setMentionInfo(null)
            return
          }
          if (dismissChanged) syncPortalMentionDismissed(ed, mentionDismissedAtRef.current)
          if (ed.view.composing) {
            if (!mentionActiveRef.current) mentionRef.current?.resetSelection?.()
            setMentionActive(true)
            setMentionInfo({ atPos, query: afterAt })
            return
          }
          const firstEmptyQuery = mentionEmptyByAtRef.current.get(atPos)
          if (firstEmptyQuery !== undefined && !afterAt.startsWith(firstEmptyQuery)) {
            mentionEmptyByAtRef.current.delete(atPos)
          }
          const stillEmpty = mentionEmptyByAtRef.current.get(atPos)
          if (stillEmpty !== undefined && afterAt.startsWith(stillEmpty)) {
            setMentionActive(false)
            setMentionInfo(null)
          } else {
            if (!mentionActiveRef.current) mentionRef.current?.resetSelection?.()
            setMentionActive(true)
            setMentionInfo({ atPos, query: afterAt })
          }
          return
        }
      }
      setMentionActive(false)
      setMentionInfo(null)
      mentionEmptyByAtRef.current.clear()
      if (mentionDismissedAtRef.current.size > 0) {
        mentionDismissedAtRef.current.clear()
        syncPortalMentionDismissed(ed, mentionDismissedAtRef.current)
      }
    },
  })

  useLayoutEffect(() => { editorRef.current = editor }, [editor])

  useEffect(() => {
    if (!editor || editor.isDestroyed || !draftKey) return
    const saved = getRoomDraft(draftKey)
    if (!saved) return
    const doc = saved.docJson ? restorableDraftDoc(saved.docJson) : plainTextToTiptapDoc(saved.text)
    editor.commands.setContent(doc, { emitUpdate: false })
    setDraft(editor.getText())
    let hasSpecialNode = false
    editor.state.doc.descendants((node) => {
      if (node.type.name === 'mention' || node.type.name === 'pasteChip') hasSpecialNode = true
    })
    setHasPasteChips(hasSpecialNode)
  }, [editor, draftKey])

  useEffect(() => {
    if (editor && !editor.isDestroyed && patchExtensionStorage(editor, 'sessionMentionDecoration', { context: sessionProjectOptions })) {
      editor.view.dispatch(editor.state.tr)
    }
  }, [sessionProjectOptions, editor])

  useEffect(() => {
    if (!editor || editor.isDestroyed) return
    editor.view.dom.setAttribute('aria-label', placeholder)
    editor.view.dispatch(editor.state.tr)
  }, [editor, placeholder])

  useEffect(() => {
    if (autoFocusOnMount && editor && !editor.isDestroyed) {
      editor.commands.focus()
    }
    onMounted?.()
  }, [autoFocusOnMount, editor, onMounted])

  const hasContent = Boolean(draft.trim()) || hasPasteChips || quotes.length > 0 || replyComments.length > 0

  return (
    <DesktopUserBubblePorts>
      <ComposerBox constrainWidth data-room-composer="">
        {replyComments.length > 0 && onRemoveReplyComment && onClearReplyComments && (
          <ReplyCommentChips
            comments={replyComments}
            onOpen={requestReplyCommentEdit}
            onRemove={onRemoveReplyComment}
            onClear={onClearReplyComments}
          />
        )}
        {quotes.length > 0 && onRemoveQuoteAt && onClearQuotes && (
          <div className="mb-1.5 flex flex-wrap gap-1.5">
            <UserSelectionChip
              selections={quotes}
              onRemoveAt={onRemoveQuoteAt}
              onClear={onClearQuotes}
            />
          </div>
        )}
        <RoomMentionMembersProvider members={members}>
          {mentionQuery !== null && mentionActive && (
            <MentionPopup
              ref={mentionRef}
              roomMembers={members}
              roomBots={bots}
              query={mentionQuery}
              onSelect={handleMentionSelect}
              onResultState={handleMentionResultState}
              onClose={handleMentionClose}
              showAgents={false}
              mcpRoute={null}
            />
          )}
          <EditorContent editor={editor} />
        </RoomMentionMembersProvider>
        <div className="mt-1.5 flex items-center justify-end gap-1.5">
          {replying ? (
            <IconButton
              variant="ghost"
              size="sm"
              aria-label={t('rooms.stop')}
              tooltip={t('rooms.stop')}
              className="rounded-full border border-border"
              onClick={() => void onStop()}
            >
              <Square className="size-2.5" />
            </IconButton>
          ) : (
            <IconButton
              variant="ghost"
              size="sm"
              aria-label={t('rooms.send')}
              tooltip={t('rooms.send')}
              disabled={!hasContent || sending}
              className="rounded-full border border-foreground bg-foreground text-background hover:bg-foreground/90 hover:text-background disabled:border-border disabled:bg-transparent disabled:text-muted-foreground disabled:opacity-30"
              onClick={() => void send()}
            >
              {sending ? <Loader2 className="animate-spin" /> : <ArrowUp />}
            </IconButton>
          )}
        </div>
      </ComposerBox>
    </DesktopUserBubblePorts>
  )
}

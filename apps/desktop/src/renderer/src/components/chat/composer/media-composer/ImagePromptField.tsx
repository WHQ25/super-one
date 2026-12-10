import { createContext, useContext, useEffect, useLayoutEffect, useRef } from 'react'
import { Extension, Node, type JSONContent } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import { EditorContent, NodeViewWrapper, ReactNodeViewRenderer, useEditor, type NodeViewProps } from '@tiptap/react'
import { useTranslation } from 'react-i18next'
import type { ImageAttachment } from '@superone/shared/agent-types'
import { ChipHoverCard } from '@superone/ui/components/chat/chip-hover-card'
import { AttachmentChipPresenter } from '@superone/chat-view/presenters/AttachmentChip'
import { MentionChipContent } from '@superone/chat-view/presenters/MentionChipBody'
import { ImageEditIcon } from '@superone/chat-view/presenters/MessageContextChips'
import { createComposerBaseExtensions } from '../chat-input/composerEditorConfig'
import { DesktopUserBubblePorts } from '../../transcript/user-bubble-ports'
import { promptToken, splitPrompt } from './prompt-tokens'

/** What a token's chip shows, looked up live so names and numbers follow what it stands for. */
export type PromptChip =
  | {
    type: 'reference'
    image: ImageAttachment
    /** The viewer's Save replaces the reference's picture. */
    onReplace: (base64: string, mimeType: string) => void
  }
  | {
    type: 'mark'
    /** An `ImageEditChangeKind`, for the icon and the removal's red. */
    kind: string
    label: string
    /** What the request says for this mark, shown on hover. */
    content: string
    /** The mark is the one being edited on the stage. */
    active: boolean
    /** Picks the mark on the stage. */
    onActivate: () => void
  }

const ChipsContext = createContext<(id: string) => PromptChip | undefined>(() => undefined)

function MarkChip({ chip }: { chip: Extract<PromptChip, { type: 'mark' }> }) {
  // Plain CSS colours a blended chip, so the tone goes inline to win over it.
  const tone = chip.kind === 'remove' ? 'var(--destructive)' : chip.active ? 'var(--primary)' : undefined
  return (
    <ChipHoverCard title={chip.label} card={<p className="whitespace-pre-wrap break-words text-muted-foreground">{chip.content}</p>}>
      <MentionChipContent
        kind="image-mark"
        role="button"
        aria-pressed={chip.active}
        icon={<ImageEditIcon kind={chip.kind} />}
        label={chip.label}
        onClick={chip.onActivate}
        className="cursor-pointer"
        style={tone ? { color: tone } : undefined}
        data-testid="ai-editor-mark-chip"
      />
    </ChipHoverCard>
  )
}

function ChipView({ node }: NodeViewProps) {
  const chip = useContext(ChipsContext)(node.attrs.id as string)
  // What the chip stood for is gone and the prompt is about to drop its token.
  if (!chip) return <NodeViewWrapper as="span" contentEditable={false} />
  return (
    <NodeViewWrapper as="span" contentEditable={false} className="select-none">
      {chip.type === 'mark'
        ? <MarkChip chip={chip} />
        : <AttachmentChipPresenter att={chip.image} onReplaceAttachment={chip.onReplace} />}
    </NodeViewWrapper>
  )
}

const ChipNode = Node.create({
  name: 'promptChip',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  draggable: false,
  addAttributes() {
    return { id: { default: '', parseHTML: (element) => element.getAttribute('data-prompt-chip'), renderHTML: () => ({}) } }
  },
  parseHTML() {
    return [{ tag: 'span[data-prompt-chip]' }]
  },
  renderHTML({ node }) {
    return ['span', { 'data-prompt-chip': node.attrs.id as string }]
  },
  renderText() {
    return ''
  },
  addNodeView() {
    return ReactNodeViewRenderer(ChipView, { as: 'span', className: 'mention-chip-wrapper' })
  },
})

/** The prompt as text with tokens: lines are hard breaks, paragraphs are lines too. */
function serialize(doc: PMNode): string {
  const lines: string[] = []
  doc.forEach((block) => {
    let line = ''
    block.forEach((node) => {
      if (node.isText) line += node.text
      else if (node.type.name === 'hardBreak') line += '\n'
      else if (node.type.name === ChipNode.name) line += promptToken(node.attrs.id as string)
    })
    lines.push(line)
  })
  return lines.join('\n')
}

function toDoc(prompt: string): JSONContent {
  const content: JSONContent[] = []
  prompt.split('\n').forEach((line, index) => {
    if (index) content.push({ type: 'hardBreak' })
    for (const part of splitPrompt(line)) {
      content.push('token' in part ? { type: ChipNode.name, attrs: { id: part.token } } : { type: 'text', text: part.text })
    }
  })
  return { type: 'doc', content: [{ type: 'paragraph', content }] }
}

/**
 * The image composer's prompt, with each reference image and editor mark it mentions as an
 * inline chip. Enter submits, Shift+Enter or Alt+Enter starts a new line, pasted files go to
 * `onFiles`. Deleting a chip from the text reaches the host as a token gone from `value`.
 */
export function ImagePromptField({ value, onChange, onSubmit, onFiles, chip, disabled, placeholder }: {
  /** Text with tokens. */
  value: string
  onChange: (value: string) => void
  onSubmit: () => void
  onFiles?: (files: File[]) => void
  chip: (id: string) => PromptChip | undefined
  disabled?: boolean
  placeholder: string
}) {
  const { t } = useTranslation()
  const latest = useRef({ onChange, onSubmit, onFiles, placeholder })
  useLayoutEffect(() => {
    latest.current = { onChange, onSubmit, onFiles, placeholder }
  })
  const editor = useEditor({
    extensions: [
      // eslint-disable-next-line react-hooks/refs -- the getter runs when ProseMirror draws the placeholder, never during render
      ...createComposerBaseExtensions(() => latest.current.placeholder),
      ChipNode,
      Extension.create({
        name: 'imagePromptKeys',
        addKeyboardShortcuts: () => ({
          Enter: ({ editor }) => {
            if (editor.view.composing) return false
            latest.current.onSubmit()
            return true
          },
          'Alt-Enter': ({ editor }) => editor.commands.setHardBreak(),
        }),
      }),
    ],
    content: toDoc(value),
    editable: !disabled,
    editorProps: {
      attributes: {
        // Chips spaced as in the chat input, which alone carries `data-chat-input-editor` for focus and keys.
        'data-image-prompt-editor': 'true',
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': t('mediaComposer.prompt'),
        class: 'min-h-9 max-h-[8.25rem] overflow-y-auto py-1.5 text-sm leading-6 text-foreground outline-none',
      },
      handlePaste: (_view, event) => {
        const files = Array.from(event.clipboardData?.files ?? [])
        if (!files.length || !latest.current.onFiles) return false
        event.preventDefault()
        latest.current.onFiles(files)
        return true
      },
      // Dropped files are references; the composer's drop target takes them.
      handleDrop: (_view, event) => Boolean(event.dataTransfer?.files.length),
    },
    onUpdate: ({ editor }) => latest.current.onChange(serialize(editor.state.doc)),
  })

  useEffect(() => {
    if (!editor) return
    // Chip node views render with flushSync, which React refuses inside an effect: apply after it.
    let live = true
    queueMicrotask(() => {
      if (!live || editor.isDestroyed || serialize(editor.state.doc) === value) return
      // A change from outside (a chip added or removed by the host) is not the user's typing to undo.
      const doc = editor.schema.nodeFromJSON(toDoc(value))
      editor.view.dispatch(editor.state.tr.replaceWith(0, editor.state.doc.content.size, doc.content)
        .setMeta('addToHistory', false).setMeta('preventUpdate', true))
    })
    return () => { live = false }
  }, [editor, value])

  useEffect(() => {
    editor?.setEditable(!disabled, false)
  }, [editor, disabled])

  return (
    <DesktopUserBubblePorts>
      <ChipsContext.Provider value={chip}>
        <EditorContent editor={editor} className={disabled ? 'opacity-60' : undefined} data-testid="image-prompt" />
      </ChipsContext.Provider>
    </DesktopUserBubblePorts>
  )
}

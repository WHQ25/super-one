import type { Meta, StoryObj } from '@storybook/react-vite'
import { useEffect, useState } from 'react'
import { EditorContent, useEditor, type Content, type Editor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { userEvent } from 'storybook/test'
import { encodeMcpMentionValue, type McpMentionReadResource } from '@superone/shared/mcp-app-mentions'
import { encodeGitMentionValue } from '@superone/shared/git-mention-query'
import { createDefaultPerSessionState, createDefaultProjectState, useChatStore } from '@/stores/chat'
import { rememberMcpMentionIcons } from '@/components/mcp-apps/mention-icons'
import { MentionNode } from './mention-node'
import { AttachmentNode } from '../attachment-node'
import { PasteChipNode } from '../paste-chip-node'
import { DesktopUserBubblePorts } from '../../transcript/user-bubble-ports'
import { ChipSelection } from '../chip-selection'
import { CAD_ICON } from '@/components/mcp-apps/story-fixture'
import { MountAfterSeed } from '../../__fixtures__/mount-after-seed'
import type { AttachmentOriginalStatus } from '@superone/shared/agent-types'
import { useOriginalUploads } from '../attachment-originals'

const PROJECT = '/storybook/mention-composer'
rememberMcpMentionIcons([{ server: 'bits-and-bolts', tool: 'search_mentions', title: 'Bits & Bolts', icon: CAD_ICON, items: [] }])

type Answer = 'text' | 'binary' | 'failed'
const HEX_BOLT = '# Hex bolt M8 × 40\n\nISO 4017 hex head screw, fully threaded.\n\nTags: fastener, metric, iso-4017'
const SCREENSHOT_SVG = 'PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxNjAgMTAwIj48ZGVmcz48bGluZWFyR3JhZGllbnQgaWQ9ImciIHgyPSIxIiB5Mj0iMSI+PHN0b3Agb2Zmc2V0PSIwIiBzdG9wLWNvbG9yPSIjNjBhNWZhIi8+PHN0b3Agb2Zmc2V0PSIxIiBzdG9wLWNvbG9yPSIjYTc4YmZhIi8+PC9saW5lYXJHcmFkaWVudD48L2RlZnM+PHJlY3Qgd2lkdGg9IjE2MCIgaGVpZ2h0PSIxMDAiIGZpbGw9InVybCgjZykiLz48cmVjdCB4PSIxNiIgeT0iMTgiIHdpZHRoPSI5MCIgaGVpZ2h0PSIxMCIgcng9IjMiIGZpbGw9IiNmZmYiIG9wYWNpdHk9Ii44NSIvPjxyZWN0IHg9IjE2IiB5PSIzOCIgd2lkdGg9IjEyOCIgaGVpZ2h0PSI4IiByeD0iMyIgZmlsbD0iI2ZmZiIgb3BhY2l0eT0iLjYiLz48cmVjdCB4PSIxNiIgeT0iNTQiIHdpZHRoPSIxMTAiIGhlaWdodD0iOCIgcng9IjMiIGZpbGw9IiNmZmYiIG9wYWNpdHk9Ii42Ii8+PC9zdmc+'
const PASTED = Array.from({ length: 12 }, (_, i) => `line ${i + 1} of the pasted log`).join('\n')
let story = 0

const MENTIONS_DOC: Content = {
  type: 'doc',
  content: [{
    type: 'paragraph',
    content: [
      { type: 'text', text: 'Check ' },
      { type: 'mention', attrs: { kind: 'mcp-resource', value: encodeMcpMentionValue('bits-and-bolts', 'cad://parts/hex-bolt-m8'), displayName: 'Hex bolt M8 × 40' } },
      { type: 'text', text: ' with ' },
      { type: 'mention', attrs: { kind: 'agent-profile', value: 'codex-base', displayName: 'Codex' } },
      { type: 'text', text: ' on ' },
      { type: 'mention', attrs: { kind: 'git', value: encodeGitMentionValue('branch', 'main'), displayName: 'main' } },
      { type: 'text', text: ' against ' },
      { type: 'mention', attrs: { kind: 'file', value: 'docs/torque.md', displayName: 'torque.md' } },
    ],
  }],
}

/** Every chip the composer can hold, between plain text, for the selection story. */
const ALL_CHIPS_DOC: Content = {
  type: 'doc',
  content: [
    {
      type: 'paragraph',
      content: [
        { type: 'text', text: '看看工作区的改动， ' },
        { type: 'mention', attrs: { kind: 'file', value: 'docs/plans/input-surfaces.md', displayName: 'input-surfaces.md' } },
        { type: 'text', text: ' 这个计划执行到哪里了？问问 ' },
        { type: 'mention', attrs: { kind: 'agent-profile', value: 'codex-base', displayName: 'Codex' } },
        { type: 'text', text: ' 再看截图 ' },
        { type: 'attachment', attrs: { id: 'story-shot' } },
        { type: 'text', text: ' 和日志 ' },
        { type: 'pasteChip', attrs: { text: PASTED } },
        { type: 'text', text: ' 对照 ' },
        { type: 'mention', attrs: { kind: 'directory', value: 'docs/plans/', displayName: 'plans' } },
      ],
    },
    { type: 'paragraph', content: [{ type: 'text', text: '下一步做什么？' }] },
  ],
}

/** Files dropped into a remote session's composer, one per upload state. */
const STAGE = '/zone/story/attachment'
const NODE = '/home/me/.superone/node/sync/story/attachment'
const stagedFile = (tag: string, name: string) => ({ type: 'mention', attrs: { kind: 'file', value: `${NODE}/${tag}/${name}`, displayName: name, uploadPath: `${STAGE}/${tag}/${name}` } })
const REMOTE_FILES_DOC: Content = {
  type: 'doc',
  content: [{
    type: 'paragraph',
    content: [
      { type: 'text', text: 'Compare ' },
      stagedFile('a', 'q3-revenue-final-reviewed-by-finance.xlsx'),
      { type: 'text', text: ' with ' },
      stagedFile('b', 'q2-revenue.xlsx'),
      { type: 'text', text: ', ' },
      stagedFile('c', 'notes.md'),
      { type: 'text', text: ', ' },
      stagedFile('d', 'dump.sql'),
      { type: 'text', text: ' and ' },
      stagedFile('e', 'schema.prisma'),
    ],
  }],
}
const NO_UPLOADS: Record<string, AttachmentOriginalStatus> = {}
const REMOTE_FILE_UPLOADS: Record<string, AttachmentOriginalStatus> = {
  // `b` has no status yet: a restored draft before its first poll.
  [`${STAGE}/a/q3-revenue-final-reviewed-by-finance.xlsx`]: { state: 'uploading', progress: 0.4 },
  [`${STAGE}/c/notes.md`]: { state: 'failed', retryable: true },
  [`${STAGE}/d/dump.sql`]: { state: 'failed', retryable: false },
  [`${STAGE}/e/schema.prisma`]: { state: 'ready' },
}

/**
 * The composer as ChatInput builds it, reduced to the nodes these chips need: the
 * production MentionNode draws the chips. `answer` is what the preview read returns.
 */
function Composer({ answer, width = 560, content = MENTIONS_DOC, selection, uploads = NO_UPLOADS }: { answer: Answer; width?: number; content?: Content; selection?: 'all' | { from: number; to: number }; uploads?: Record<string, AttachmentOriginalStatus> }) {
  // A session per render so the preview cache never leaks between stories.
  const [sessionId] = useState(() => `story-composer-${answer}-${++story}`)
  useEffect(() => {
    const env = (window as unknown as { environment?: Record<string, unknown> }).environment ?? {}
    ;(window as unknown as { environment: Record<string, unknown> }).environment = {
      ...env,
      // The file chip's right-click menu asks which MCP Apps open the file: none here.
      mcpAppFileHandlers: async () => ({ ok: true, value: { handlers: [] } }),
      mcpAppMentionRead: async (_project: string, _session: string, targets: Array<{ server: string; uri: string }>) => ({
        ok: true,
        value: targets.map((target): McpMentionReadResource => answer === 'text'
          ? { ...target, mimeType: 'text/markdown', text: HEX_BOLT }
          : { ...target, skipped: answer }),
      }),
    }
    const project = createDefaultProjectState()
    project._activeSessionId = sessionId
    const session = createDefaultPerSessionState()
    session.attachments = [{ id: 'story-shot', mimeType: 'image/svg+xml', base64: SCREENSHOT_SVG, name: 'Screenshot 2026-10-05.png' }]
    project._sessions = { [sessionId]: session }
    useChatStore.setState({ activeProject: PROJECT, projectSessions: { [PROJECT]: project } })
    useOriginalUploads.setState({ statuses: uploads })
  }, [answer, sessionId, uploads])
  const editor = useEditor({
    extensions: [StarterKit.configure({ heading: false, blockquote: false, bulletList: false, orderedList: false, codeBlock: false, horizontalRule: false, listItem: false, code: false, bold: false, italic: false, strike: false, dropcursor: false }), MentionNode, AttachmentNode, PasteChipNode, ChipSelection],
    editorProps: { attributes: { class: 'w-full min-h-9 text-sm leading-6 outline-none text-foreground', 'data-chat-input-editor': 'true' } },
    content,
  })
  return (
    <MountAfterSeed>
      <div className="rounded-xl border border-border bg-background px-3 py-2" style={{ width, maxWidth: '100%' }}>
        <EditorContent editor={editor} />
      </div>
      <ApplySelection editor={editor} selection={selection} />
    </MountAfterSeed>
  )
}

/** Sibling after the editor so its effect runs once the editor content is mounted. */
function ApplySelection({ editor, selection }: { editor: Editor | null; selection?: 'all' | { from: number; to: number } }) {
  useEffect(() => {
    if (!editor || !selection) return
    if (selection === 'all') editor.commands.focus('all')
    else editor.chain().focus().setTextSelection(selection).run()
  }, [editor, selection])
  return null
}

const meta = {
  title: 'Chat/MentionChip/Composer',
  component: Composer,
  parameters: { layout: 'padded' },
  // The production chips draw their icons and actions through the composer's ports.
  decorators: [(Story) => <DesktopUserBubblePorts><Story /></DesktopUserBubblePorts>],
  play: async ({ canvasElement }) => {
    const chip = await new Promise<HTMLElement>((resolve) => {
      const find = () => {
        const found = canvasElement.querySelector<HTMLElement>('[data-mention-kind="mcp-resource"] .mention-chip__label')
        if (found) resolve(found)
        else setTimeout(find, 50)
      }
      find()
    })
    await userEvent.hover(chip)
  },
} satisfies Meta<typeof Composer>

export default meta
type Story = StoryObj<typeof meta>

/**
 * The MCP chip sits with @collaborator and @git chips in the same blended style; hovering
 * it reads the resource and shows what sending will inline.
 */
export const PreviewContent: Story = { args: { answer: 'text' } }

/** Binary content is never inlined: the preview says only the link will go. */
export const PreviewLinkOnly: Story = { args: { answer: 'binary' } }

/** The server did not answer: sending will try again. */
export const PreviewFailed: Story = { args: { answer: 'failed' } }

export const Narrow: Story = { args: { answer: 'text', width: 320 } }

/** A file chip in the composer acts like FileChip: click opens the file, the icon drags it out, right-click shows the file menu. */
export const FileMentionContextMenu: Story = {
  args: { answer: 'text' },
  play: async ({ canvasElement }) => {
    const chip = await new Promise<HTMLElement>((resolve) => {
      const find = () => {
        const found = canvasElement.querySelector<HTMLElement>('[data-mention-kind="file"]')
        if (found) resolve(found)
        else setTimeout(find, 50)
      }
      find()
    })
    await userEvent.pointer({ keys: '[MouseRight]', target: chip })
  },
}

/**
 * Chips are user-select:none, so the native highlight skips them; a selection
 * across text, mention, attachment and paste chips lights every chip it covers.
 */
export const SelectionAcrossChips: Story = {
  args: { answer: 'text', content: ALL_CHIPS_DOC, selection: 'all' },
  play: async () => {},
}

/** A partial selection: chips outside the range stay unlit. */
export const SelectionPartial: Story = {
  args: { answer: 'text', content: ALL_CHIPS_DOC, selection: { from: 3, to: 28 } },
  play: async () => {},
}

export const SelectionAcrossChipsNarrow: Story = {
  args: { answer: 'text', content: ALL_CHIPS_DOC, selection: 'all', width: 320 },
  play: async () => {},
}

/**
 * Files dropped into a remote session upload to the node before Send is allowed: a ring while
 * uploading (spinning before the first chunk), an alert when it failed (click retries when it can).
 * The last file has arrived and reads as a plain file chip.
 */
export const RemoteFileUploads: Story = {
  args: { answer: 'text', content: REMOTE_FILES_DOC, uploads: REMOTE_FILE_UPLOADS },
  play: async () => {},
}

export const RemoteFileUploadsNarrow: Story = {
  args: { answer: 'text', content: REMOTE_FILES_DOC, uploads: REMOTE_FILE_UPLOADS, width: 320 },
  play: async () => {},
}

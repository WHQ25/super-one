import { useRef } from 'react'
import { NodeViewWrapper } from '@tiptap/react'
import type { NodeViewProps } from '@tiptap/react'
import { MentionChipBody } from '@superone/chat-view/presenters/MentionChipBody'
import { MentionChipIcon } from '@superone/chat-view/presenters/UserText'
import { McpMentionPreviewHover } from './McpMentionSent'
import type { MentionNodeAttrs } from './mention-node'
import { AdaptiveContextMenu } from '@/components/AdaptiveContextMenu'
import { absoluteFilePath, useFileChipActions } from '../../file-chip-context-menu'
import { useFileDragProps } from '../../DraggableFileIcon'
import { hasSelectionOutsideElement } from '@/lib/file-link'
import { useMentionContext } from './use-mention-context'
import { remoteActiveFileRoot } from '@superone/shared/remote-resource-key'
import { gitHubUrlForMentionValue } from '@superone/shared/git-mention-query'
import { useGitMentionCapabilities } from './use-git-mention-capabilities'
import { WebLinkHoverCard } from '../../link-preview/WebLink'

/**
 * A file mention, in the composer or a sent bubble, acts like FileChip: click
 * opens the file, the icon drags it out, right-click shows the file menu.
 */
export function useFileMentionActions(
  value: string,
  label: string,
  options?: { ignoreSelection?: boolean },
) {
  const { fileRoot } = useMentionContext()
  const filePath = absoluteFilePath(value, fileRoot)
  const { dragEndRef, menu, handleClick } = useFileChipActions(filePath, undefined, fileRoot, options)
  const dragProps = useFileDragProps(label, fileRoot ? remoteActiveFileRoot(fileRoot, filePath) : filePath, dragEndRef)
  return {
    menu,
    chipProps: { role: 'button', title: value, onClick: handleClick },
    iconProps: dragProps && { ...dragProps, className: 'cursor-grab active:cursor-grabbing' },
  }
}

function FileMentionNodeView({ value, label }: { value: string; label: string }) {
  const chipRef = useRef<HTMLSpanElement>(null)
  const { menu, chipProps, iconProps } = useFileMentionActions(value, label, { ignoreSelection: true })
  const yieldToExternalSelection = () =>
    hasSelectionOutsideElement(chipRef.current?.closest('.mention-chip-wrapper') ?? chipRef.current)
  return (
    <AdaptiveContextMenu items={menu.items} onOpen={menu.onOpen} yieldWhen={yieldToExternalSelection}>
      <NodeViewWrapper
        ref={chipRef}
        as="span"
        contentEditable={false}
        data-mention=""
        data-mention-kind="file"
        {...chipProps}
        className="mention-chip mention-chip--blended cursor-pointer select-none"
      >
        <MentionChipBody icon={<MentionChipIcon kind="file" value={value} label={label} />} label={label} iconProps={iconProps} />
      </NodeViewWrapper>
    </AdaptiveContextMenu>
  )
}

function GitMentionNodeView({ value, label }: { value: string; label: string }) {
  const { fileRoot } = useMentionContext()
  const { caps } = useGitMentionCapabilities(fileRoot)
  const href = gitHubUrlForMentionValue(value, caps?.githubRepo)
  const nodeView = (
    <NodeViewWrapper
      as="span"
      contentEditable={false}
      data-mention=""
      data-mention-kind="git"
      className="mention-chip mention-chip--blended select-none"
    >
      <MentionChipBody icon={<MentionChipIcon kind="git" value={value} label={label} />} label={label} />
    </NodeViewWrapper>
  )
  return href ? <WebLinkHoverCard href={href}>{nodeView}</WebLinkHoverCard> : nodeView
}

export function MentionChip({ node }: NodeViewProps) {
  const { kind, value, displayName } = node.attrs as MentionNodeAttrs
  if (kind === 'file') return <FileMentionNodeView value={value} label={displayName} />
  if (kind === 'git') return <GitMentionNodeView value={value} label={displayName} />
  const label = kind === 'agent' && displayName.includes(':') ? displayName.split(':').pop()! : displayName

  return (
    <NodeViewWrapper
      as="span"
      contentEditable={false}
      data-mention=""
      data-mention-kind={kind}
      className="mention-chip mention-chip--blended select-none"
    >
      {kind === 'mcp-resource' ? (
        <McpMentionPreviewHover value={value}>
          <MentionChipBody icon={<MentionChipIcon kind={kind} value={value} label={displayName} />} label={label} />
        </McpMentionPreviewHover>
      ) : (
        <MentionChipBody icon={<MentionChipIcon kind={kind} value={value} label={displayName} />} label={label} />
      )}
    </NodeViewWrapper>
  )
}

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { X } from 'lucide-react'
import type { ImageAttachment } from '@superone/shared/agent-types'
import type { UserMentionKind } from '@superone/shared/user-mention-parser'
import {
  DefaultMentionIcon, UserBubblePortsProvider, type AttachmentViewerProps, type FileMentionProps, type GitMentionProps, type UserBubblePorts,
} from '@superone/chat-view/presenters/user-bubble-ports'
import { gitHubUrlForMentionValue } from '@superone/shared/git-mention-query'
import { openBrowserTab } from '@/lib/activity/activity-panel-api'
import { requestOpenExternalLink } from '@/lib/external-link'
import { useGitMentionCapabilities } from '../composer/mentions/use-git-mention-capabilities'
import { ChipHoverCard } from '@superone/ui/components/chat/chip-hover-card'
import { Dialog, DialogClose, DialogContent, DialogTitle } from '@superone/ui/components/ui/dialog'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { AdaptiveContextMenu } from '@/components/AdaptiveContextMenu'
import { useMentionAppIcon } from '@/lib/mention-catalog'
import { useAppIcon } from '@/hooks/use-app-icon'
import { useIsDark } from '@/hooks/use-is-dark'
import { tryCopy, tryCopyImage } from '@/lib/clipboard'
import { toLocalFileUrl } from '@/lib/path-utils'
import { hasTextSelection } from '@/lib/file-link'
import { useMentionContext } from '../composer/mentions/use-mention-context'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import { FileChipIcon } from '../FileChipIcon'
import { ImageLightbox } from '../image-lightbox'
import { McpMentionChipIcon } from '../composer/mentions/McpMentionRows'
import { McpMentionSentHover } from '../composer/mentions/McpMentionSent'
import { useFileMentionActions } from '../composer/mentions/MentionChip'
import { PdfPreview } from '../PdfPreview'
import { QuoteCodeBody } from './QuoteCodeBody'
import { WebLink, WebLinkHoverCard } from '../link-preview/WebLink'

function HostMentionAppIcon({ kind, value, label }: { kind: string; value: string; label: string }) {
  const { projectPath } = useMentionContext()
  const catalogUri = useMentionAppIcon(projectPath, kind, value)
  const isLocalDesktopApp = kind === 'desktop-app' && !catalogUri && !(projectPath && parseRemoteProjectKey(projectPath))
  const localAppIcon = useAppIcon(isLocalDesktopApp ? value : null)
  const uri = catalogUri ?? localAppIcon
  return uri ? <img src={uri} alt="" draggable={false} className="size-3.5 rounded object-contain" />
    : <DefaultMentionIcon kind={kind} value={value} label={label} />
}

function MentionFileIcon({ value, label }: { value: string; label: string }) {
  const { fileRoot } = useMentionContext()
  return <FileChipIcon name={label} filePath={value} fileRoot={fileRoot} />
}

function DesktopMentionIcon({ kind, value, label }: { kind: string; value: string; label: string }) {
  if (kind === 'miniapp' || kind === 'desktop-app') return <HostMentionAppIcon kind={kind} value={value} label={label} />
  if (kind === 'mcp-resource') return <McpMentionChipIcon value={value} />
  if (kind === 'file') return <MentionFileIcon value={value} label={label} />
  return <DefaultMentionIcon kind={kind} value={value} label={label} />
}

/**
 * Mentions re-parsed from plain text only know a directory by its trailing `/`.
 * Older inserts (and some drop paths) lost that marker and rendered folders as
 * files, so an extensionless file mention is stat'ed once to recover it.
 */
function useDesktopMentionKind(kind: UserMentionKind, value: string): UserMentionKind {
  const { fileRoot } = useMentionContext()
  // The stat answer is kept with the inputs it answered, so new inputs fall back to `kind`.
  const [directory, setDirectory] = useState<{ kind: UserMentionKind; value: string; fileRoot: typeof fileRoot } | null>(null)
  useEffect(() => {
    if (kind !== 'file') return
    const bare = value.replace(/\/$/, '')
    const baseName = bare.split(/[/\\]/).pop() || bare
    if (!bare || baseName.includes('.')) return
    let cancelled = false
    const projectRoot = fileRoot
    if (projectRoot && parseRemoteProjectKey(projectRoot)) return
    const abs = bare.startsWith('/') ? bare : projectRoot ? `${projectRoot}/${bare}` : null
    if (!abs) return
    void window.app.pathStat(abs).then((stat) => {
      if (!cancelled && stat?.isDirectory) setDirectory({ kind, value, fileRoot })
    })
    return () => { cancelled = true }
  }, [kind, value, fileRoot])
  return directory && directory.kind === kind && directory.value === value && directory.fileRoot === fileRoot ? 'directory' : kind
}

/** A file mention acts like FileChip: click opens the file, the icon drags it out, right-click shows the file menu. */
function FileMentionActions({ value, label, chip }: FileMentionProps) {
  const { menu, chipProps, iconProps } = useFileMentionActions(value, label)
  return (
    <AdaptiveContextMenu items={menu.items} onOpen={menu.onOpen} yieldWhen={hasTextSelection}>
      {chip({ chipProps, iconProps })}
    </AdaptiveContextMenu>
  )
}

function DesktopFileMention(props: FileMentionProps) {
  return props.kind === 'file' ? <FileMentionActions {...props} /> : props.chip({})
}

function DesktopGitMention({ value, chip }: GitMentionProps) {
  const { fileRoot } = useMentionContext()
  const { caps } = useGitMentionCapabilities(fileRoot)
  const href = gitHubUrlForMentionValue(value, caps?.githubRepo)
  if (!href) return chip({})
  return (
    <WebLinkHoverCard href={href}>
      {chip({
        chipProps: {
          role: 'link',
          onClick: (e) => {
            if (hasTextSelection()) return
            e.preventDefault()
            const openInApp = window.app.platform === 'darwin' ? e.metaKey : e.ctrlKey
            if (openInApp) openBrowserTab(href)
            else requestOpenExternalLink(href)
          },
        },
      })}
    </WebLinkHoverCard>
  )
}

function DocumentAttachmentDialog({ attachment, onClose }: { attachment: ImageAttachment; onClose: () => void }) {
  const { t } = useTranslation()
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent showCloseButton={false} className="max-h-[90vh] max-w-4xl gap-0 overflow-hidden p-0">
        <div className="flex items-center justify-between border-b px-4 py-2.5">
          <DialogTitle className="truncate text-sm font-medium">{attachment.name}</DialogTitle>
          <DialogClose asChild>
            <IconButton size="sm">
              <X />
            </IconButton>
          </DialogClose>
        </div>
        {attachment.mimeType === 'application/pdf' ? <PdfPreview base64={attachment.base64} /> : (
          <a className="p-4 underline" download={attachment.name} href={`data:application/octet-stream;base64,${attachment.base64}`}>
            {t('chat.image.download')}
          </a>
        )}
      </DialogContent>
    </Dialog>
  )
}

/** A local zone file the window named, as a URL the renderer can paint. */
function localZoneImageSrc(attachment: ImageAttachment): string | null {
  const path = attachment.originalPath
  if (!path || attachment.mimeType === 'application/pdf') return null
  if (!path.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(path)) return null
  return toLocalFileUrl(path)
}

const HomeBotContext = createContext<string | undefined>(undefined)

function DesktopAttachmentViewer({
  attachment: preview,
  messageId,
  isDocument,
  open,
  onOpenChange,
  initialEditing,
  onReplaceAttachment,
}: AttachmentViewerProps) {
  const botId = useContext(HomeBotContext)
  const [original, setOriginal] = useState<{ preview: ImageAttachment; bytes: ImageAttachment }>()
  useEffect(() => {
    if (!open || !botId || !messageId || !preview.id || !preview.preview) return
    let current = true
    void window.app?.bots?.homeAttachment?.({ botId, messageId, attachmentId: preview.id })
      .then((result) => { if (current) setOriginal({ preview, bytes: result }) })
      .catch(() => { if (current) onOpenChange(false) })
    return () => { current = false; setOriginal(undefined) }
  }, [botId, messageId, preview, open, onOpenChange])
  const attachment = original?.preview === preview ? original.bytes : preview
  if (isDocument) {
    if (!attachment.base64) return null
    return open ? <DocumentAttachmentDialog attachment={attachment} onClose={() => onOpenChange(false)} /> : null
  }
  const inline = attachment.base64 ? `data:${attachment.mimeType};base64,${attachment.base64}` : null
  // A window thumbnail is the small copy. Open the zone file when this machine has it.
  const src = (!inline || attachment.preview) ? localZoneImageSrc(attachment) ?? inline : inline
  if (!src) return null
  return (
    <ImageLightbox
      src={src}
      alt={attachment.name}
      fileName={attachment.name}
      open={open}
      onOpenChange={onOpenChange}
      initialEditing={initialEditing}
      onReplaceAttachment={onReplaceAttachment}
    />
  )
}

const DESKTOP_USER_BUBBLE_PORTS: UserBubblePorts = {
  MentionIcon: DesktopMentionIcon,
  useMentionKind: useDesktopMentionKind,
  FileMention: DesktopFileMention,
  McpMention: McpMentionSentHover,
  GitMention: DesktopGitMention,
  ChipCard: ChipHoverCard,
  WebLink,
  copyText: tryCopy,
  copyImage: (attachment) => tryCopyImage(attachment.mimeType, attachment.base64),
  localAttachmentSrc: localZoneImageSrc,
  AttachmentViewer: DesktopAttachmentViewer,
  QuoteBody: QuoteCodeBody,
  useIsDark,
}

/** The desktop's hover, menus, drag and viewers for user-bubble and composer chips. */
export function DesktopUserBubblePorts({ children, homeBotId }: { children: ReactNode; homeBotId?: string }) {
  return (
    <HomeBotContext.Provider value={homeBotId}>
      <UserBubblePortsProvider value={DESKTOP_USER_BUBBLE_PORTS}>{children}</UserBubblePortsProvider>
    </HomeBotContext.Provider>
  )
}

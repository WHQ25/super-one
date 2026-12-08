import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertCircle, Check, Copy, ImageIcon, Maximize2, Pencil, RotateCw } from 'lucide-react'
import type { AttachmentOriginalStatus, ImageAttachment } from '@superone/shared/agent-types'
import { FileIcon } from '@superone/ui/components/icons/file-icon'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { MentionChipContent } from './MentionChipBody'
import { cn } from '@superone/ui/lib/utils'
import { useCopiedFlag } from './PasteChip'
import { useUserBubblePorts } from './user-bubble-ports'

/**
 * A composer chip's full-size original on its way to a remote node. Send waits for it; a failed
 * upload is retried, or the attachment removed and added again.
 */
export interface AttachmentOriginalUpload {
  status: AttachmentOriginalStatus | undefined
  onRetry: () => void
}

/**
 * Inline attachment chip: an image thumbnail or a file-type icon, then the file
 * name, in the composer and in a sent bubble on both hosts. Click or tap opens
 * the host's viewer; where the host has hover, a card shows the image larger
 * with copy / edit / open. `selectable` lets a sent bubble's selection take the chip.
 * `messageId` lets a host fetch an original the transcript only holds a
 * thumbnail of.
 */
export function AttachmentChipPresenter({ att, document, messageId, selectable, original, onReplaceAttachment }: {
  att: ImageAttachment
  /** A document block: its bytes may be gone (a phone transcript), so its mime type cannot say. */
  document?: boolean
  messageId?: string
  selectable?: boolean
  original?: AttachmentOriginalUpload
  /** Provided when rendered inside the composer so Save replaces the attachment in place. */
  onReplaceAttachment?: (base64: string, mimeType: string) => Promise<void> | void
}) {
  const { t } = useTranslation()
  const { ChipCard, AttachmentViewer, copyImage, localAttachmentSrc } = useUserBubblePorts()
  const [open, setOpen] = useState(false)
  const [initialEditing, setInitialEditing] = useState(false)
  const [dimensions, setDimensions] = useState<{ width: number; height: number } | null>(null)
  const { copied, run } = useCopiedFlag()
  const isPdf = document || att.mimeType === 'application/pdf'
  // Bytes when the window carried a thumbnail. Otherwise the host may still
  // have the file (the desktop mirror of a picture this machine uploaded).
  const src = isPdf ? null : att.base64 ? `data:${att.mimeType};base64,${att.base64}` : localAttachmentSrc?.(att) ?? null
  // A new image measures itself again on load.
  const [measuredSrc, setMeasuredSrc] = useState(src)
  if (measuredSrc !== src) {
    setMeasuredSrc(src)
    setDimensions(null)
  }
  const byteSize = isPdf ? 0 : base64ByteSize(att.base64)
  const sizeParts: string[] = []
  if (dimensions) sizeParts.push(`${dimensions.width}×${dimensions.height}`)
  if (byteSize > 0) sizeParts.push(formatByteSize(byteSize))
  const sizeLabel = sizeParts.length > 0 ? sizeParts.join(' · ') : null
  const upload = original?.status
  const uploading = upload?.state === 'uploading'
  const failed = upload?.state === 'failed'
  const uploadNote = uploading ? t('chat.attachmentOriginal.uploading', { percent: Math.round(upload.progress * 100) })
    : failed ? t(upload.retryable ? 'chat.attachmentOriginal.failed' : 'chat.attachmentOriginal.failedReattach') : null
  const openViewer = (edit: boolean) => {
    setInitialEditing(edit)
    setOpen(true)
  }
  return (
    <>
      <ChipCard
        title={att.name}
        actions={(
          <>
            {failed && upload.retryable && (
              <IconButton tooltip={t('chat.attachmentOriginal.retry')} onClick={original!.onRetry}>
                <RotateCw />
              </IconButton>
            )}
            {!isPdf && copyImage && (
              <IconButton tooltip={t('chat.image.copyImage')} onClick={() => void run(() => copyImage(att))}>
                {copied ? <Check className="text-success" /> : <Copy />}
              </IconButton>
            )}
            {!isPdf && src && (onReplaceAttachment || copyImage) && (
              <IconButton
                tooltip={t('chat.attachmentChip.edit')}
                aria-label={t('chat.attachmentChip.edit')}
                data-testid="attachment-chip-edit-button"
                onClick={() => openViewer(true)}
              >
                <Pencil />
              </IconButton>
            )}
            <IconButton tooltip={t('chat.attachmentChip.open')} onClick={() => openViewer(false)}>
              <Maximize2 />
            </IconButton>
          </>
        )}
        card={isPdf || !src ? undefined : (
          <>
            <img
              src={src}
              alt={att.name}
              onLoad={(e) => {
                const { naturalWidth, naturalHeight } = e.currentTarget
                if (naturalWidth > 0 && naturalHeight > 0) {
                  setDimensions({ width: naturalWidth, height: naturalHeight })
                }
              }}
              className="max-h-64 w-full rounded-md object-contain"
            />
            {(sizeLabel || att.originalPath || att.note || uploadNote) && (
              <div className="mt-1.5 space-y-1 text-xs text-muted-foreground">
                {sizeLabel && <p className="tabular-nums">{sizeLabel}</p>}
                {att.originalPath && <p className="break-all font-mono text-[11px]">{att.originalPath}</p>}
                {att.note && <p className="break-words text-foreground/80">{att.note}</p>}
                {uploadNote && <p className={cn(failed && 'text-error')}>{uploadNote}</p>}
              </div>
            )}
          </>
        )}
      >
        <MentionChipContent
          role="button"
          kind="attachment"
          className={cn('break-normal cursor-pointer', selectable && 'select-text')}
          aria-description={uploadNote ?? undefined}
          // Copied as a separator plus, in the HTML flavour, the image in place;
          // its name as text would duplicate it on paste.
          data-copy-text=" "
          data-copy-image={isPdf ? undefined : ''}
          onClick={() => openViewer(false)}
          icon={isPdf
            ? <FileIcon name={att.name} size={16} />
            : !src ? <ImageIcon />
            : uploading ? <UploadProgressRing src={src} alt={att.name} progress={upload.progress} />
            : failed ? <AlertCircle className="text-error" />
            // Inline style: .mention-chip__icon > img forces object-fit: contain.
            : <img src={src} alt={att.name} className="rounded-[2px]" style={{ objectFit: 'cover' }} />}
          label={att.name}
        />
      </ChipCard>
      <AttachmentViewer
        attachment={att}
        isDocument={isPdf}
        messageId={messageId}
        open={open}
        onOpenChange={(next) => {
          setOpen(next)
          if (!next) setInitialEditing(false)
        }}
        initialEditing={initialEditing}
        onReplaceAttachment={onReplaceAttachment}
      />
    </>
  )
}

const RING_RADIUS = 5.5
const RING_LENGTH = 2 * Math.PI * RING_RADIUS

function base64ByteSize(base64: string): number {
  if (!base64) return 0
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0
  return Math.max(0, Math.floor((base64.length * 3) / 4) - padding)
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/**
 * An upload's progress ring, over a dimmed thumbnail when there is one. Progress moves a chunk at a
 * time, so until the first chunk lands a short arc spins instead of a ring stuck at zero.
 */
export function UploadProgressRing({ progress, src, alt }: { progress: number; src?: string; alt?: string }) {
  const started = progress > 0
  // White reads over the dimmed picture; without one the ring takes the chip's text colour.
  const stroke = src ? 'white' : 'currentColor'
  return (
    <span className="relative" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)}>
      {src && <img src={src} alt={alt} className="absolute inset-0 size-full rounded-[2px] brightness-50" style={{ objectFit: 'cover' }} />}
      <svg viewBox="0 0 16 16" className={cn('absolute inset-0 size-full -rotate-90', !started && 'animate-spin')} aria-hidden="true">
        <circle cx="8" cy="8" r={RING_RADIUS} fill="none" stroke={stroke} strokeOpacity={0.35} strokeWidth={2.5} />
        <circle
          cx="8" cy="8" r={RING_RADIUS} fill="none" stroke={stroke} strokeWidth={2.5} strokeLinecap="round"
          strokeDasharray={RING_LENGTH}
          strokeDashoffset={RING_LENGTH * (1 - (started ? progress : 0.25))}
          className="transition-[stroke-dashoffset] duration-300"
        />
      </svg>
    </span>
  )
}

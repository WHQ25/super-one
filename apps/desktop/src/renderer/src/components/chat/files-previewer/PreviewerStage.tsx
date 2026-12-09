import { formatBytes } from '@superone/shared/format-bytes'
import { lazy, Suspense, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { FileX2, FileWarning, Loader2, RefreshCw } from 'lucide-react'
import { cn } from '@superone/ui/lib/utils'
import { Button } from '@superone/ui/components/ui/button'
import { FileIcon } from '@superone/ui/components/icons/file-icon'
import type { PreviewerFile } from '@superone/shared/generative-ui/native-widgets'
import { PdfPreview } from '@/components/chat/PdfPreview'
import { OfficePreview } from '@/components/coding/OfficePreview'
import { CopyableMarkdown } from '@/components/chat/markdown/CopyableMarkdown'
import { VirtualMarkdownViewport } from '@/components/chat/transcript/VirtualMarkdownViewport'
import { MarkdownAudioPlayer, MarkdownVideoPlayer } from '@/components/chat/markdown/markdown-media-player'
import { localFileUrlToPath } from '@/lib/path-utils'
import { isAbsoluteLocalPath } from '@/lib/file-link'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import { resolveMediaSrcForProject } from '@/lib/remote-media-url'
import { ImageContextMenu } from '@/components/chat/image-shared'
import { ImagePreview } from '@/components/coding/ImagePreview'
import { NotebookPreview } from '@/components/coding/NotebookPreview'
import { FileWithDiffView } from '@/components/coding/source-control/FileWithDiffView'
import type { ModelPreviewViewState } from '@/components/coding/ModelPreview'
import type { PreviewerLoadError, PreviewerLoadState } from './use-previewer-file'

const ModelPreview = lazy(() => import('@/components/coding/ModelPreview').then((module) => ({ default: module.ModelPreview })))

export type PreviewerStageMode = 'card' | 'fullscreen'

interface PreviewerStageProps {
  file: PreviewerFile
  state: PreviewerLoadState
  mode: PreviewerStageMode
  root: string
  projectPath?: string | null
  initialModelViewState?: ModelPreviewViewState | null
  onModelViewStateChange?: (state: ModelPreviewViewState) => void
  onUndecodable: () => void
  onRetry: () => void
}

function errorLabelKey(error: PreviewerLoadError): string {
  switch (error) {
    case 'missing': return 'chat.filesPreviewer.missing'
    case 'binary': return 'chat.filesPreviewer.unpreviewableBinary'
    case 'too_large': return 'chat.filesPreviewer.unpreviewableTooLarge'
    case 'outside': return 'chat.filesPreviewer.unpreviewableOutside'
    case 'undecodable': return 'chat.filesPreviewer.undecodable'
    case 'io': return 'chat.filesPreviewer.readFailed'
  }
}

/**
 * A local file the image menu can copy and save. Remote bytes arrive as a data
 * URI or as the mirror's local-file URL; a node path is not a file on this machine.
 */
function previewerLocalFilePath(root: string, file: PreviewerFile, url: string | undefined): string | null {
  if (file.absolutePath.startsWith('data:')) return null
  const mirrored = url ? localFileUrlToPath(url) : null
  if (mirrored) return mirrored
  if (url?.startsWith('data:') || parseRemoteProjectKey(root)) return null
  return isAbsoluteLocalPath(file.absolutePath) ? file.absolutePath : null
}

export function previewerImageMenuPath(root: string, file: PreviewerFile, url: string | undefined): string | null {
  if (file.kind !== 'image') return null
  return previewerLocalFilePath(root, file, url)
}

/** Only a verdict that can change with time is worth a retry button. */
function isRetryable(error: PreviewerLoadError): boolean {
  return error === 'missing' || error === 'undecodable' || error === 'io'
}

function StageError({ file, error, onRetry }: { file: PreviewerFile; error: PreviewerLoadError; onRetry: () => void }) {
  const { t } = useTranslation()
  const [retrying, setRetrying] = useState(false)
  const Icon = error === 'missing' ? FileX2 : FileWarning
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-muted-foreground" data-testid="previewer-error">
      <Icon className="size-6" />
      <div className="max-w-full truncate font-mono text-xs">{file.name}</div>
      <div className="text-sm">{t(errorLabelKey(error))}</div>
      {file.size !== undefined && error !== 'missing' && (
        <div className="text-xs">{formatBytes(file.size)}</div>
      )}
      {isRetryable(error) && (
        <Button
          variant="outline"
          size="sm"
          className="mt-1"
          disabled={retrying}
          data-previewer-control
          onClick={(e) => {
            e.stopPropagation()
            setRetrying(true)
            Promise.resolve(onRetry()).finally(() => setRetrying(false))
          }}
        >
          <RefreshCw className={cn('size-3.5', retrying && 'animate-spin')} />
          {t('chat.filesPreviewer.retry')}
        </Button>
      )}
    </div>
  )
}

/**
 * One slide. In `card` mode the content is passive: text selection is off here
 * and the card intercepts clicks in the capture phase, so Markdown links and
 * copy buttons never fire and every click means "open". Media controls remain
 * interactive and bypass the card's click capture. `fullscreen` mode mounts
 * the panel's full renderers with everything on.
 */
export function PreviewerStage({ file, state, mode, root, projectPath, initialModelViewState, onModelViewStateChange, onUndecodable, onRetry }: PreviewerStageProps) {
  const { t } = useTranslation()
  const card = mode === 'card'

  if (state.status === 'error') return <StageError file={file} error={state.error} onRetry={onRetry} />
  if (state.status === 'idle' || state.status === 'loading') {
    return (
      <div className="flex h-full items-center justify-center text-muted-foreground" data-testid="previewer-loading">
        <Loader2 className="size-5 animate-spin" />
        <span className="sr-only">{t('chat.filesPreviewer.loading')}</span>
      </div>
    )
  }

  const inert = card ? 'select-none' : ''

  switch (file.kind) {
    case 'image': {
      const path = previewerImageMenuPath(root, file, state.url)
      const body = card
        ? (
          <img
            src={state.url}
            alt={file.name}
            draggable={false}
            // Local files send CORS headers, so the drag can snapshot this
            // picture; the main process cannot thumbnail every format (SVG).
            crossOrigin={path ? 'anonymous' : undefined}
            onError={onUndecodable}
            className={cn('max-h-full max-w-full object-contain', inert)}
          />
        )
        : <ImagePreview src={state.url!} alt={file.name} disableArrowKeys />
      if (!path) return body
      return (
        <ImageContextMenu savedPath={path} fileDrag={card} className={card ? 'absolute inset-0 flex items-center justify-center' : 'size-full'}>
          {body}
        </ImageContextMenu>
      )
    }
    case 'pdf':
      return (
        <div className={cn('h-full w-full', inert)}>
          <PdfPreview url={state.url!} className="h-full" variant={card ? 'stage' : 'full'} />
        </div>
      )
    case 'office':
      return (
        <div className={cn('h-full min-h-0 w-full overflow-hidden', inert)}>
          <OfficePreview url={state.url!} name={file.name} variant={card ? 'stage' : 'full'} />
        </div>
      )
    case 'video':
      return (
        <div data-previewer-media className="h-full w-full cursor-default p-2">
          <MarkdownVideoPlayer
            src={state.url}
            filePath={previewerLocalFilePath(root, file, state.url) ?? undefined}
            onError={onUndecodable}
            fitToContainer
            allowFullscreen={!card}
          />
        </div>
      )
    case 'audio':
      return (
        <div data-previewer-media className="flex h-full w-full cursor-default items-center justify-center p-2">
          <MarkdownAudioPlayer
            src={state.url}
            source={file.absolutePath.startsWith('data:') ? file.name : resolveMediaSrcForProject(file.absolutePath, root)}
            onError={onUndecodable}
            className="my-0 max-h-full max-w-md"
          />
        </div>
      )
    case 'model':
      return (
        <Suspense fallback={<div className="size-full" />}>
          <ModelPreview
            src={state.url!}
            name={file.name}
            interactive={!card}
            initialViewState={initialModelViewState}
            onViewStateChange={onModelViewStateChange}
            onError={onUndecodable}
          />
        </Suspense>
      )
    case 'markdown':
      return (
        <VirtualMarkdownViewport
          key={file.absolutePath}
          enabled={(state.content?.length ?? 0) >= 8192}
          className={cn('h-full w-full overflow-auto py-4', card ? 'px-6 text-sm' : 'px-8')}
        >
          <div className={inert}>
            <CopyableMarkdown text={state.content ?? ''} isStreaming={false} projectPath={projectPath ?? undefined} />
          </div>
        </VirtualMarkdownViewport>
      )
    case 'notebook':
      return (
        <div className="h-full w-full overflow-auto">
          <div className={inert}>
            <NotebookPreview content={state.content ?? ''} />
          </div>
        </div>
      )
    case 'text':
      return (
        <div className={cn('h-full w-full', inert)}>
          <FileWithDiffView filePath={file.absolutePath} content={state.content ?? ''} diff="" />
        </div>
      )
    default:
      return (
        <div className="flex h-full flex-col items-center justify-center gap-2 text-muted-foreground">
          <FileIcon name={file.name} size={24} />
          <span className="font-mono text-xs">{file.name}</span>
        </div>
      )
  }
}

import { lazy, Suspense, useMemo, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Dialog, DialogContent, DialogTitle } from '@superone/ui/components/ui/dialog'
import { activeSessionTarget } from '@/components/annotations/code-comment-note'
import { useMediaUrl } from '@/hooks/use-media-server-port'
import { closeImageAIEditor, getImageAIEditorRequest, subscribeImageAIEditor } from './image-ai-editor-host'
import type { AiEditSubmission } from './ImageAIEditor'

const ImageAIEditor = lazy(() => import('./ImageAIEditor').then((m) => ({ default: m.ImageAIEditor })))

function fileName(path: string): string {
  return path.split(/[\\/]/).pop() || 'image'
}

/**
 * The one full-window AI editor of a window. Image surfaces open it through
 * `openImageAIEditor`; the editor code loads on first use.
 */
export function ImageAIEditorHost() {
  const { t } = useTranslation()
  const request = useSyncExternalStore(subscribeImageAIEditor, getImageAIEditorRequest, getImageAIEditorRequest)
  const src = useMediaUrl(request?.path)
  // Generated pictures go to the session the editor was opened over.
  const session = useMemo(() => (request ? activeSessionTarget() : undefined), [request])
  if (!request) return null
  const name = request.name || fileName(request.path)

  const sendToAgent = async (submission: AiEditSubmission): Promise<boolean> => {
    const { sendAiEditToAgent } = await import('./image-ai-editor-handoff')
    const result = await sendAiEditToAgent(submission, { path: request.path, name }, session)
    if (result.ok) {
      toast.success(t('chat.imageAiEditor.sentToAgent'))
      return true
    }
    toast.error(t(`chat.imageAiEditor.${result.reason}`))
    return false
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) closeImageAIEditor() }} modal={false}>
      <DialogContent
        showCloseButton={false}
        // The editor owns Escape: it leaves a field or a selection before it closes.
        onEscapeKeyDown={(event) => event.preventDefault()}
        onInteractOutside={(event) => event.preventDefault()}
        className="left-0 top-0 h-screen max-h-none w-screen max-w-none translate-x-0 translate-y-0 gap-0 overflow-hidden rounded-none border-0 bg-background p-0 shadow-none sm:max-w-none"
      >
        <DialogTitle className="sr-only">{t('chat.imageAiEditor.editWithAi')}</DialogTitle>
        {src && (
          <Suspense fallback={null}>
            <ImageAIEditor key={request.path} src={src} name={name} filePath={request.path} session={session} onSendToAgent={sendToAgent} onClose={closeImageAIEditor} />
          </Suspense>
        )}
      </DialogContent>
    </Dialog>
  )
}

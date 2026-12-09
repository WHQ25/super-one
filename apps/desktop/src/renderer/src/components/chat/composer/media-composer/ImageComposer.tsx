import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2, Paperclip } from 'lucide-react'
import type { SessionWriteTarget } from '@/stores/chat'
import { composerForSession, type OpenedComposerProps } from '../composer-slot/composer-registry'
import { MediaComposerFrame, MediaGenerateButton, MediaRunModeSelector, MediaStopButton } from './MediaComposerFrame'
import { MediaComposerResults } from './MediaComposerResults'
import { MediaReferencePicker, MediaReferences } from './MediaReferences'
import { useImageControls } from './MediaSelectors'
import { MediaComposerStatus } from './MediaComposerStatus'
import { cancelMediaGeneration } from './media-composer-runs'
import { useMediaComposer, type MediaComposerState } from './use-media-composer'

export interface ImageComposerBodyProps {
  media: MediaComposerState
  instanceId: string
  /** Where results are delivered. */
  session: SessionWriteTarget
  active: boolean
  /** Leaves the mode; without it the mode chip is a plain label. */
  onExit?: () => void
  /** A result was used: the composer's work is done. */
  onUse: () => void
  /** Back to the chat once a result went into it. */
  onReturn: () => void
  /** Rows above the references, e.g. what the request is built from. */
  above?: ReactNode
  placeholder?: string
  /** Replace the form's own generate, for hosts that build the request themselves. */
  canGenerate?: boolean
  onGenerate?: () => void
  /** The host is preparing the request. */
  preparing?: boolean
  /** A host-side problem, shown where the composer shows its own. */
  error?: string
}

/** The image composer's content, shared by the composer slot and the AI image editor. */
export function ImageComposerBody({ media, instanceId, session, active, onExit, onUse, onReturn, above, placeholder,
  canGenerate = media.canGenerate, onGenerate = () => media.generate(), preparing = false, error }: ImageComposerBodyProps) {
  const { t } = useTranslation()
  const { form, change, run } = media
  const generating = !!run.requestId
  const busy = media.busy || preparing
  const controls = useImageControls({ models: media.models, selected: media.selected, onSelectModel: media.selectModel,
    onRefreshModels: () => void media.loadModels(), modelsLoading: media.loading, modelError: media.modelError, aspectRatio: form.aspectRatio, size: form.size, onChange: change })
  return (
    <MediaComposerFrame
      kind="image"
      prompt={form.prompt}
      onPromptChange={prompt => change({ prompt })}
      onSubmit={onGenerate}
      promptDisabled={!active || busy}
      controlsDisabled={!active || busy}
      onExit={onExit}
      onFiles={media.addFiles}
      placeholder={placeholder}
      above={<>
        {above}
        {generating && <div className="pb-2 pt-1"><div className="flex h-30 w-40 animate-pulse items-center justify-center rounded-lg bg-muted" role="status" aria-label={t('mediaComposer.generating')}><Loader2 className="size-4 animate-spin text-muted-foreground" /></div></div>}
        {run.result?.status === 'succeeded' && <MediaComposerResults target={session} result={run.result} disabled={!active} onUse={onUse} onReturn={onReturn} />}
      </>}
      references={form.references.length > 0 && <MediaReferences kind="image" references={form.references} onChange={references => change({ references })} onAdd={media.addFiles} />}
      leadingControls={!form.references.length && <MediaReferencePicker onAdd={media.addFiles} className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
        <Paperclip className="size-4" />
      </MediaReferencePicker>}
      controls={controls}
      actions={<>
        <MediaRunModeSelector value={form.runMode} onChange={runMode => change({ runMode })} />
        {generating
          ? <MediaStopButton label={t('mediaComposer.cancel')} disabled={!active} onClick={() => void cancelMediaGeneration(instanceId).catch(cause => media.setError(String(cause)))} />
          : <MediaGenerateButton mode={form.runMode} busy={media.delegating || preparing} disabled={!canGenerate || busy} onClick={onGenerate} />}
      </>}
      status={<MediaComposerStatus error={error || media.error || (media.models.length ? media.modelError : '')}
        busyLabel={generating ? t('mediaComposer.generating') : undefined} />}
    />
  )
}

/** The user-started image composer, opened as `superone.image`. */
export function ImageComposer(props: OpenedComposerProps) {
  const { instanceId, session, active, submit, cancel } = props
  const media = useMediaComposer('image', props)
  return (
    <ImageComposerBody
      media={media}
      instanceId={instanceId}
      session={session}
      active={active}
      onExit={active ? cancel : undefined}
      onUse={() => submit({ result: media.run.result })}
      onReturn={() => composerForSession(session).returnToChat()}
    />
  )
}

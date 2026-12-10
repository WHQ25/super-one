import { useEffect, useRef, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2 } from 'lucide-react'
import type { SessionWriteTarget } from '@/stores/chat'
import { composerForSession, type OpenedComposerProps } from '../composer-slot/composer-registry'
import { MediaComposerFrame, MediaSendButton, MediaStopButton } from './MediaComposerFrame'
import { MediaComposerResults } from './MediaComposerResults'
import { ImagePromptField, type PromptChip } from './ImagePromptField'
import type { ComposerReference } from './MediaReferences'
import { useImageControls } from './MediaSelectors'
import { MediaComposerStatus } from './MediaComposerStatus'
import type { ToolbarControl } from './OverflowControls'
import { cancelMediaGeneration } from './media-composer-runs'
import { applyPromptItems, reconcilePromptTokens, type RemovedByPrompt } from './prompt-tokens'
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
  /** Rows above the prompt. */
  above?: ReactNode
  /** The host's own options, in More Settings after the size controls. */
  options?: ToolbarControl[]
  /** The host's own chips, mentioned in the prompt after its references. */
  marks?: PromptMarks
  placeholder?: string
  /** Replace the form's own generate, for hosts that build the request themselves. */
  canGenerate?: boolean
  onGenerate?: () => void
  /** The host is preparing the request. */
  preparing?: boolean
  /** A host-side problem, shown where the composer shows its own. */
  error?: string
}

export interface PromptMarks {
  ids: readonly string[]
  chip: (id: string) => PromptChip | undefined
  /** The prompt is about to change from `prompt` to `next`: drop the marks whose chips went, restore those it brings back. */
  onPromptEdit: (prompt: string, next: string) => void
}

/** The image composer's content, shared by the composer slot and the AI image editor. */
export function ImageComposerBody({ media, instanceId, session, active, onExit, onUse, onReturn, above, options = [], marks, placeholder,
  canGenerate = media.canGenerate, onGenerate = () => media.generate(), preparing = false, error }: ImageComposerBodyProps) {
  const { t } = useTranslation()
  const { form, change, run } = media
  const generating = !!run.requestId
  const busy = media.busy || preparing
  const { references } = form
  // Pictures added, and marks drawn or undone on the host, come and go in the prompt as chips.
  useEffect(() => {
    const next = reconcilePromptTokens(form.prompt, [...(marks?.ids ?? []), ...references.map(reference => reference.id)])
    if (next !== form.prompt) change({ prompt: next })
  })
  /** References whose chips were deleted from the prompt, so the prompt's own undo brings them back. */
  const removed = useRef<RemovedByPrompt<{ index: number; item: ComposerReference }>>(new Map())
  const changePrompt = (next: string) => {
    marks?.onPromptEdit(form.prompt, next)
    change({ prompt: next, references: applyPromptItems(references, form.prompt, next, removed.current) })
  }
  const chip = (id: string): PromptChip | undefined => {
    const reference = references.find(item => item.id === id)
    if (!reference) return marks?.chip(id)
    return {
      type: 'reference',
      image: { id, name: reference.name, mimeType: reference.mediaType, base64: reference.base64 },
      onReplace: (base64, mediaType) => change({ references: references.map(item => (item.id === id ? { ...item, base64, mediaType } : item)) }),
    }
  }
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
      promptField={<ImagePromptField
        value={form.prompt}
        onChange={changePrompt}
        onSubmit={onGenerate}
        onFiles={media.addFiles}
        chip={chip}
        disabled={!active || busy}
        placeholder={placeholder ?? t('mediaComposer.imagePlaceholder')}
      />}
      above={<>
        {above}
        {generating && <div className="pb-2 pt-1"><div className="flex h-30 w-40 animate-pulse items-center justify-center rounded-lg bg-muted" role="status" aria-label={t('mediaComposer.generating')}><Loader2 className="size-4 animate-spin text-muted-foreground" /></div></div>}
        {run.result?.status === 'succeeded' && <MediaComposerResults target={session} result={run.result} disabled={!active} onUse={onUse} onReturn={onReturn} />}
      </>}
      controls={[...controls, ...options]}
      actions={generating
        ? <MediaStopButton label={t('mediaComposer.cancel')} disabled={!active} onClick={() => void cancelMediaGeneration(instanceId).catch(cause => media.setError(String(cause)))} />
        : <MediaSendButton mode={form.runMode} onModeChange={runMode => change({ runMode })} busy={media.delegating || preparing} disabled={!canGenerate || busy} onClick={onGenerate} />}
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

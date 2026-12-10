import { useCallback, useEffect, useState } from 'react'
import type { MediaComposerKind, MediaComposerModel, MediaComposerReference } from '@superone/shared/media-composer'
import { useAppStore } from '@/stores/app'
import type { SessionWriteTarget } from '@/stores/chat'
import { composerForSession, type OpenedComposerProps } from '../composer-slot/composer-registry'
import type { MediaRunMode } from './MediaComposerFrame'
import { useReferenceFiles, type ComposerReference } from './MediaReferences'
import { GENERIC_IMAGE, GENERIC_VIDEO, fitImageSettings, fitVideoSettings, referenceRoles } from './media-capabilities'
import { delegateMediaToAgent } from './media-composer-output'
import { runMediaGeneration, useMediaRuns, type MediaRun } from './media-composer-runs'
import { resolvePromptTokens } from './prompt-tokens'

export interface MediaComposerForm {
  /** The image composer's prompt carries a token per reference chip; see `prompt-tokens.ts`. */
  prompt: string
  providerId?: string
  model?: string
  references: ComposerReference[]
  size?: string
  aspectRatio?: string
  duration?: number
  resolution?: string
  seed?: number
  generateAudio?: boolean
  watermark?: boolean
  cameraFixed?: boolean
  runMode: MediaRunMode
  paused?: boolean
}

const EMPTY_RUN: MediaRun = {}

export function openProviderSettings() {
  useAppStore.getState().setSettingsTab('providers')
  useAppStore.getState().navigateTo('settings')
}

/** A request worked out by the surface hosting the composer instead of taken from the form as it stands. */
export interface MediaGenerateOverride {
  prompt: string
  references: MediaComposerReference[]
  /** Where the result goes, when preparing the session replaced the composer's own target. */
  session?: SessionWriteTarget
}

export type MediaComposerHost = Pick<OpenedComposerProps, 'instanceId' | 'session' | 'value' | 'onValueChange' | 'active'>
export type MediaComposerState = ReturnType<typeof useMediaComposer>

/** State shared by the user-started image and video composers, and the AI image editor. */
export function useMediaComposer(kind: MediaComposerKind, { instanceId, session, value, onValueChange, active }: MediaComposerHost) {
  const [models, setModels] = useState<MediaComposerModel[]>([])
  const [loading, setLoading] = useState(true)
  const [modelError, setModelError] = useState('')
  const [error, setError] = useState('')
  const [delegating, setDelegating] = useState(false)
  const run = useMediaRuns(state => state.runs[instanceId] ?? EMPTY_RUN)
  const form: MediaComposerForm = {
    ...value,
    prompt: typeof value.prompt === 'string' ? value.prompt : '',
    references: Array.isArray(value.references) ? value.references : [],
    runMode: value.runMode === 'agent' ? 'agent' : 'direct',
  }
  const change = (patch: Partial<MediaComposerForm>) => onValueChange({ ...value, ...patch })
  const selected = form.providerId || form.model ? models.find(model => model.providerId === form.providerId && model.model === form.model)
    : models.find(model => model.default) ?? models[0]
  const videoCapabilities = selected?.video ?? GENERIC_VIDEO
  // New files arrive as plain references; a model without them gives each a role it reads.
  const addFiles = useReferenceFiles(form.references, references => change({
    references: kind === 'video' ? fitVideoSettings({ references }, videoCapabilities, true).references : references }))

  const fetchModels = useCallback(async () => {
    try { setModels(await window.environment.mediaModels(kind)) }
    catch (cause) { setModelError(String(cause)) }
    finally { setLoading(false) }
  }, [kind])
  const loadModels = useCallback(async () => {
    setLoading(true); setModelError('')
    await fetchModels()
  }, [fetchModels])
  // Each kind's catalog starts loading during render; the effect fetches it.
  const [modelsFor, setModelsFor] = useState<MediaComposerKind | null>(null)
  if (modelsFor !== kind) {
    setModelsFor(kind)
    setLoading(true); setModelError('')
  }
  // eslint-disable-next-line react-hooks/set-state-in-effect -- fetchModels sets state only after awaiting the catalog
  useEffect(() => { void fetchModels() }, [fetchModels])

  const busy = !!run.requestId || run.result?.status === 'running' || delegating
  /** Everything but the prompt is in place. */
  const ready = active && !busy && !loading && !!selected
  // References only travel when the model reads image inputs at all.
  const references = kind === 'video' && !referenceRoles(videoCapabilities).length ? [] : form.references
  /** The id only links a reference to its chip; requests carry the picture alone. */
  const sent = references.map(({ id: _id, ...reference }) => reference)
  /** The prompt as sent: each reference chip named as the receiver numbers the pictures it gets. */
  const promptFor = (mode: MediaRunMode) => resolvePromptTokens(form.prompt, (id) => {
    const index = references.findIndex(ref => ref.id === id)
    return index < 0 ? '' : `${mode === 'agent' ? 'attached image' : 'image'} ${index + 1}`
  })
  const canGenerate = ready && !!promptFor(form.runMode)
  const settings = kind === 'image'
    ? { aspectRatio: form.aspectRatio || undefined, size: form.size || undefined }
    : { aspectRatio: form.aspectRatio || undefined, duration: form.duration, resolution: form.resolution || undefined,
        seed: form.seed, generateAudio: form.generateAudio, watermark: form.watermark, cameraFixed: form.cameraFixed }
  const generate = (override?: MediaGenerateOverride) => {
    if (!selected || (override ? !ready || !override.prompt.trim() : !canGenerate)) return
    setError('')
    if (!override && form.runMode === 'agent') {
      setDelegating(true)
      void delegateMediaToAgent(session, { kind, model: selected, prompt: promptFor('agent'), references: sent, ...settings })
        .then(() => composerForSession(session).returnToChat())
        .catch(cause => setError(cause instanceof Error ? cause.message : String(cause)))
        .finally(() => setDelegating(false))
      return
    }
    void runMediaGeneration(instanceId, { ...(override?.session ?? session), requestId: crypto.randomUUID(), kind,
      providerId: selected.providerId, model: selected.model, prompt: override?.prompt ?? promptFor('direct'), references: override?.references ?? sent, ...settings })
  }
  const selectModel = (model: MediaComposerModel) => change({ providerId: model.providerId, model: model.model,
    ...(kind === 'image' ? fitImageSettings(form, model.image ?? GENERIC_IMAGE) : fitVideoSettings(form, model.video ?? GENERIC_VIDEO, true)) })
  return { form, change, models, selected, selectModel, videoCapabilities, loading, loadModels, run, busy, delegating, ready, canGenerate, generate, addFiles,
    modelError, error: error || run.error || run.result?.error || '', setError }
}

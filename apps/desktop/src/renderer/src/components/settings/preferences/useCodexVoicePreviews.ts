import { useCallback, useEffect, useRef, useState } from 'react'
import type { CodexVoicePreviews } from '@superone/shared/codex-voice-previews'

/** Playback also stops when `value` (the selected voice) changes. */
export function useCodexVoicePreviews(open: boolean, disabled: boolean, language: string, projectPath: string | null, value: string) {
  const [voices, setVoices] = useState<CodexVoicePreviews>({})
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState(false)
  const [playError, setPlayError] = useState(false)
  const [playing, setPlaying] = useState<string | null>(null)
  const [buffering, setBuffering] = useState(false)
  const [retry, setRetry] = useState(0)
  const context = `${language}\0${projectPath ?? ''}`
  const [loadedContext, setLoadedContext] = useState<string | null>(null)
  const ready = loadedContext === context
  const player = useRef<HTMLAudioElement | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const halt = useCallback(() => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    const audio = player.current
    player.current = null
    if (audio) {
      audio.onended = null
      audio.onerror = null
      audio.pause()
      audio.removeAttribute('src')
      audio.load()
    }
  }, [])

  const stop = useCallback(() => {
    halt()
    setPlaying(null)
    setBuffering(false)
  }, [halt])

  // Prepare grouping before opening; closing the picker only stops playback.
  const [loadFor, setLoadFor] = useState<{ context: string; retry: number } | null>(null)
  if (!loadFor || loadFor.context !== context || loadFor.retry !== retry) {
    setLoadFor({ context, retry })
    setVoices({})
    setLoading(true)
    setLoadError(false)
    setPlayError(false)
  }

  useEffect(() => {
    let current = true
    window.app.codexListRealtimeVoicePreviews(language)
      .then((result) => { if (current) setVoices(result) })
      .catch(() => { if (current) setLoadError(true) })
      .finally(() => {
        if (current) { setLoading(false); setLoadedContext(context) }
      })
    return () => { current = false }
  }, [language, projectPath, context, retry])

  // Playback stops when the picker or its context changes (which also clears a
  // play error) and when the selected voice changes.
  const [playbackFor, setPlaybackFor] = useState<{ open: boolean; disabled: boolean; language: string; projectPath: string | null; value: string } | null>(null)
  if (
    !playbackFor
    || playbackFor.open !== open
    || playbackFor.disabled !== disabled
    || playbackFor.language !== language
    || playbackFor.projectPath !== projectPath
    || playbackFor.value !== value
  ) {
    const contextChanged = !playbackFor
      || playbackFor.open !== open
      || playbackFor.disabled !== disabled
      || playbackFor.language !== language
      || playbackFor.projectPath !== projectPath
    setPlaybackFor({ open, disabled, language, projectPath, value })
    setPlaying(null)
    setBuffering(false)
    if (contextChanged) setPlayError(false)
  }

  useEffect(() => {
    halt()
    return halt
  }, [open, disabled, language, projectPath, value, halt])

  const toggle = useCallback((voice: string) => {
    const wasPlaying = playing === voice
    stop()
    setPlayError(false)
    const url = voices[voice]?.previewUrl
    if (wasPlaying || !open || disabled || !ready || !url) return
    const audio = new Audio(url)
    player.current = audio
    setPlaying(voice)
    setBuffering(true)
    const fail = () => {
      if (player.current !== audio) return
      stop()
      setPlayError(true)
    }
    audio.onended = () => { if (player.current === audio) stop() }
    audio.onerror = fail
    timer.current = setTimeout(fail, 15_000)
    try {
      void audio.play().then(() => {
        if (player.current !== audio) return
        if (timer.current) clearTimeout(timer.current)
        timer.current = null
        setBuffering(false)
      }).catch(fail)
    } catch { fail() }
  }, [playing, stop, open, disabled, ready, voices])

  return { voices, ready, loading, loadError, playError, playing, buffering, stop, toggle, reload: () => setRetry((value) => value + 1) }
}

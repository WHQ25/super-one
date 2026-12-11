import { useCallback, useEffect, useRef, useState } from 'react'

/** Plays one voice sample at a time. Any change of `resetKey` stops playback and clears its error. */
export function useCodexVoicePreviews(resetKey: string) {
  const [playError, setPlayError] = useState(false)
  const [playing, setPlaying] = useState<string | null>(null)
  const [buffering, setBuffering] = useState(false)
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

  const [resetFor, setResetFor] = useState(resetKey)
  if (resetFor !== resetKey) {
    setResetFor(resetKey)
    setPlaying(null)
    setBuffering(false)
    setPlayError(false)
  }

  useEffect(() => {
    halt()
    return halt
  }, [resetKey, halt])

  const toggle = useCallback((voice: string, url: string | undefined) => {
    const wasPlaying = playing === voice
    stop()
    setPlayError(false)
    if (wasPlaying || !url) return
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
  }, [playing, stop])

  return { playError, playing, buffering, stop, toggle }
}

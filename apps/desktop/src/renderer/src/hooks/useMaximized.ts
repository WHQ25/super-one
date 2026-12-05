import { useState, useEffect } from 'react'

export function useMaximized(): boolean {
  const [isMaximized, setIsMaximized] = useState(false)

  useEffect(() => {
    void window.app.getMaximized?.().then(setIsMaximized)
    const unsub = window.app.onMaximizedChanged?.(setIsMaximized)
    return () => {
      if (typeof unsub === 'function') unsub()
    }
  }, [])

  return isMaximized
}

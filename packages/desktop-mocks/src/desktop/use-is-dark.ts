import { useSyncExternalStore } from "react"

function subscribe(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange)
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] })
  return () => observer.disconnect()
}

function isDarkSnapshot(): boolean {
  return document.documentElement.classList.contains("dark")
}

function isDarkOnServer(): boolean {
  return false
}

export function useIsDark(): boolean {
  return useSyncExternalStore(subscribe, isDarkSnapshot, isDarkOnServer)
}

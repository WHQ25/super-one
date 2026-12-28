import { create } from 'zustand'

const STORAGE_KEY = 'superone:bot-show-raw-files'

function readInitial(): boolean {
  try {
    return typeof window !== 'undefined' && window.localStorage?.getItem(STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

interface BotFileTreePrefState {
  showBotRawFiles: boolean
  setShowBotRawFiles: (next: boolean) => void
}

export const useBotFileTreePref = create<BotFileTreePrefState>((set) => ({
  showBotRawFiles: readInitial(),
  setShowBotRawFiles: (next) => {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        if (next) window.localStorage.setItem(STORAGE_KEY, '1')
        else window.localStorage.removeItem(STORAGE_KEY)
      }
    } catch {
      set({ showBotRawFiles: next })
      return
    }
    set({ showBotRawFiles: next })
  },
}))

import { create } from 'zustand'

interface BotSelectionState {
  activeScopeId: string | null
  selectedIds: string[]
  singleForward: { scopeId: string; messageId: string } | null
  startSelection: (scopeId: string, initialMessageId?: string) => void
  toggleSelection: (scopeId: string, messageId: string) => void
  clearSelection: () => void
  openSingleForward: (scopeId: string, messageId: string) => void
  closeSingleForward: () => void
}

export const useBotSelectionStore = create<BotSelectionState>((set) => ({
  activeScopeId: null,
  selectedIds: [],
  singleForward: null,
  startSelection: (scopeId, initialMessageId) =>
    set({
      activeScopeId: scopeId,
      selectedIds: initialMessageId ? [initialMessageId] : [],
      singleForward: null,
    }),
  toggleSelection: (scopeId, messageId) =>
    set((state) => {
      if (state.activeScopeId !== scopeId) {
        return { activeScopeId: scopeId, selectedIds: [messageId] }
      }
      const exists = state.selectedIds.includes(messageId)
      return {
        selectedIds: exists
          ? state.selectedIds.filter((id) => id !== messageId)
          : [...state.selectedIds, messageId],
      }
    }),
  clearSelection: () => set({ activeScopeId: null, selectedIds: [] }),
  openSingleForward: (scopeId, messageId) =>
    set({ singleForward: { scopeId, messageId } }),
  closeSingleForward: () => set({ singleForward: null }),
}))

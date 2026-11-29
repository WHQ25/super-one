import { create } from 'zustand'

interface BotSelectionState {
  activeScopeId: string | null
  selectedIds: string[]
  startSelection: (scopeId: string, initialMessageId?: string) => void
  toggleSelection: (scopeId: string, messageId: string) => void
  clearSelection: () => void
}

export const useBotSelectionStore = create<BotSelectionState>((set) => ({
  activeScopeId: null,
  selectedIds: [],
  startSelection: (scopeId, initialMessageId) =>
    set({
      activeScopeId: scopeId,
      selectedIds: initialMessageId ? [initialMessageId] : [],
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
}))

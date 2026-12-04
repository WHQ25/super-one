import type { CompletionSuggestion } from '@/lib/global-search/query-completion'
import {
  FILTER_POPOVER_GROUPS,
  findNextEnabledFilterIndex,
  type FilterPopoverEntry,
  type FilterPopoverGroup,
} from './GlobalSearchFilterPopover'

export interface InputBarKeyDownState {
  completionOpen: boolean
  completionSuggestions: CompletionSuggestion[]
  completionIndex: number
  filterOpen: boolean
  filterGroup: FilterPopoverGroup
  filterEntries: FilterPopoverEntry[]
  filterActiveIndex: number
  canClearActiveGroup: boolean
  showFilterControl: boolean
  queryLength: number
  cursorPos: number
  inputRef: React.RefObject<HTMLInputElement | null>
  setCompletionIndex: React.Dispatch<React.SetStateAction<number>>
  handleAcceptCompletion: (suggestion: CompletionSuggestion) => void
  dismissCompletion: () => void
  setFilterGroup: (group: FilterPopoverGroup) => void
  setFilterActiveIndex: React.Dispatch<React.SetStateAction<number>>
  handleToggleFilterEntry: (entry: FilterPopoverEntry) => void
  handleClearActiveGroupFilters: () => void
  closeFilter: () => void
  openFilterPopover: () => void
}

export function dispatchInputBarKeyDown(
  event: React.KeyboardEvent,
  state: InputBarKeyDownState,
): boolean {
  if (state.completionOpen) {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      state.setCompletionIndex((prev) => (prev + 1) % state.completionSuggestions.length)
      return true
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      state.setCompletionIndex(
        (prev) => (prev - 1 + state.completionSuggestions.length) % state.completionSuggestions.length,
      )
      return true
    }
    if (event.key === 'Enter' || event.key === 'Tab') {
      const chosen = state.completionSuggestions[state.completionIndex]
      if (chosen) {
        event.preventDefault()
        state.handleAcceptCompletion(chosen)
        return true
      }
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      state.dismissCompletion()
      return true
    }
    return false
  }

  if (state.filterOpen) {
    if (event.key === 'Tab') {
      event.preventDefault()
      const idx = FILTER_POPOVER_GROUPS.indexOf(state.filterGroup)
      const delta = event.shiftKey ? -1 : 1
      const nextGroup = FILTER_POPOVER_GROUPS[
        (idx + delta + FILTER_POPOVER_GROUPS.length) % FILTER_POPOVER_GROUPS.length
      ]!
      state.setFilterGroup(nextGroup)
      return true
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      state.setFilterActiveIndex((prev) => findNextEnabledFilterIndex(state.filterEntries, prev, 1))
      return true
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      state.setFilterActiveIndex((prev) => findNextEnabledFilterIndex(state.filterEntries, prev, -1))
      return true
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      const entry = state.filterEntries[state.filterActiveIndex]
      if (entry) state.handleToggleFilterEntry(entry)
      return true
    }
    if (event.key === 'Backspace' || event.key === 'Delete') {
      event.preventDefault()
      if ((event.metaKey || event.ctrlKey) && state.canClearActiveGroup) {
        state.handleClearActiveGroupFilters()
        return true
      }
      const entry = state.filterEntries[state.filterActiveIndex]
      if (entry?.selected) state.handleToggleFilterEntry(entry)
      return true
    }
    if (event.key === 'ArrowLeft') {
      event.preventDefault()
      event.stopPropagation()
      const idx = FILTER_POPOVER_GROUPS.indexOf(state.filterGroup)
      if (idx <= 0) {
        state.closeFilter()
      } else {
        state.setFilterGroup(FILTER_POPOVER_GROUPS[idx - 1]!)
      }
      return true
    }
    if (event.key === 'ArrowRight') {
      event.preventDefault()
      const idx = FILTER_POPOVER_GROUPS.indexOf(state.filterGroup)
      const nextGroup = FILTER_POPOVER_GROUPS[(idx + 1) % FILTER_POPOVER_GROUPS.length]!
      state.setFilterGroup(nextGroup)
      return true
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      state.closeFilter()
      return true
    }
    return false
  }

  if (
    event.key === 'ArrowRight'
    && !event.shiftKey
    && !event.metaKey
    && !event.ctrlKey
    && !event.altKey
    && state.showFilterControl
  ) {
    const input = state.inputRef.current
    const selStart = input?.selectionStart ?? state.cursorPos
    const selEnd = input?.selectionEnd ?? state.cursorPos
    if (selStart === state.queryLength && selEnd === state.queryLength) {
      event.preventDefault()
      state.openFilterPopover()
      return true
    }
  }

  return false
}

import { create } from 'zustand'
import type {
  EnvironmentFilterValue,
  GlobalSearchOpenOptions,
  GlobalSearchScope,
  ProjectFilterValue,
} from '@/lib/global-search/types'

interface GlobalSearchState {
  open: boolean
  nonce: number
  scope: GlobalSearchScope
  environmentId: EnvironmentFilterValue
  projectPath: ProjectFilterValue
  initialQuery: string
  openSearch: (options?: GlobalSearchOpenOptions) => void
  closeSearch: () => void
  toggleSearch: (options?: GlobalSearchOpenOptions) => void
}

export const useGlobalSearchStore = create<GlobalSearchState>((set, get) => ({
  open: false,
  nonce: 0,
  scope: 'all',
  environmentId: 'all',
  projectPath: 'default',
  initialQuery: '',

  openSearch: (options) => {
    set({
      open: true,
      nonce: get().nonce + 1,
      scope: options?.scope ?? 'all',
      environmentId: options?.environmentId ?? 'all',
      projectPath: options?.projectPath ?? 'default',
      initialQuery: options?.query ?? '',
    })
  },

  closeSearch: () => {
    if (get().open) set({ open: false })
  },

  toggleSearch: (options) => {
    if (get().open) {
      set({ open: false })
      return
    }
    get().openSearch(options)
  },
}))

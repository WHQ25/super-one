import { create } from 'zustand'
import type { GitStatusFile } from '@superone/shared/agent-types'
import { parseFileLinkTarget } from '@/lib/file-link'

/**
 * Git status list plus the file selected for highlight / jump-to-line.
 * File content and diff are loaded by the opened file tab (`useOwnFileData`),
 * not here, so one open issues one read and one diff.
 */
interface SourceControlState {
  files: GitStatusFile[]
  loading: boolean
  selectedFile: string | null
  scrollToLine: { line: number; seq: number } | null
  fetchFiles: (projectPath: string) => Promise<void>
  selectFile: (path: string, lineNumber?: number) => void
  refresh: (projectPath: string) => Promise<void>
  reset: () => void
}

export const useSourceControlStore = create<SourceControlState>((set, get) => ({
  files: [],
  loading: false,
  selectedFile: null,
  scrollToLine: null,

  fetchFiles: async (projectPath) => {
    set({ loading: true })
    try {
      const files = await window.app.getGitStatusFiles(projectPath)
      set({ files, loading: false })
    } catch {
      set({ files: [], loading: false })
    }
  },

  selectFile: (path, lineNumber) => {
    const parsed = parseFileLinkTarget(path)
    const targetPath = parsed.filePath
    const targetLineNumber = lineNumber ?? parsed.lineNumber
    const isSameFile = get().selectedFile === targetPath
    set({
      selectedFile: targetPath,
      ...(targetLineNumber != null
        ? { scrollToLine: { line: targetLineNumber, seq: Date.now() } }
        : isSameFile
          ? {}
          : { scrollToLine: null }),
    })
  },

  refresh: (projectPath) => get().fetchFiles(projectPath),

  reset: () => set({
    files: [],
    loading: false,
    selectedFile: null,
    scrollToLine: null,
  }),
}))

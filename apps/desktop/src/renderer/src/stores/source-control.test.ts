import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockGetGitStatusFiles = vi.fn().mockResolvedValue([])
const mockGetGitDiffFile = vi.fn()
const mockReadProjectFile = vi.fn()

vi.stubGlobal('window', {
  app: {
    getGitStatusFiles: mockGetGitStatusFiles,
    getGitDiffFile: mockGetGitDiffFile,
    readProjectFile: mockReadProjectFile,
  },
})

const { useSourceControlStore } = await import('./source-control')
const store = useSourceControlStore

beforeEach(() => {
  store.getState().reset()
  vi.clearAllMocks()
})

describe('selectFile', () => {
  it('selects the file without loading its content or diff', () => {
    store.getState().selectFile('src/index.ts')

    expect(store.getState().selectedFile).toBe('src/index.ts')
    expect(store.getState().scrollToLine).toBeNull()
    expect(mockReadProjectFile).not.toHaveBeenCalled()
    expect(mockGetGitDiffFile).not.toHaveBeenCalled()
  })

  it('strips a colon line suffix into scrollToLine', () => {
    store.getState().selectFile('README.md:12')

    expect(store.getState().selectedFile).toBe('README.md')
    expect(store.getState().scrollToLine?.line).toBe(12)
  })

  it('prefers an explicit line number over the path suffix', () => {
    store.getState().selectFile('README.md:12', 30)

    expect(store.getState().scrollToLine?.line).toBe(30)
  })

  it('keeps the pending line jump when the same file is reselected without a line', () => {
    store.getState().selectFile('a.ts', 5)
    const jump = store.getState().scrollToLine
    store.getState().selectFile('a.ts')

    expect(store.getState().scrollToLine).toBe(jump)
  })

  it('clears the line jump when another file is selected without a line', () => {
    store.getState().selectFile('a.ts', 5)
    store.getState().selectFile('b.ts')

    expect(store.getState().selectedFile).toBe('b.ts')
    expect(store.getState().scrollToLine).toBeNull()
  })
})

describe('refresh', () => {
  it('reloads the status list without reading the selected file', async () => {
    store.getState().selectFile('a.ts')
    await store.getState().refresh('/project')

    expect(mockGetGitStatusFiles).toHaveBeenCalledWith('/project')
    expect(mockReadProjectFile).not.toHaveBeenCalled()
    expect(mockGetGitDiffFile).not.toHaveBeenCalled()
  })
})

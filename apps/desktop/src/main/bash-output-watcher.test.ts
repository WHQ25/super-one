import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest'

vi.mock('fs/promises', () => ({
  open: vi.fn(),
  readFile: vi.fn(),
  stat: vi.fn(),
}))
vi.mock('fs', () => ({
  watch: vi.fn(),
}))
vi.mock('./logger', () => ({ default: { debug: vi.fn(), warn: vi.fn() } }))

import { open, readFile, stat } from 'fs/promises'
import { watch as fsWatch } from 'fs'
import {
  readBashOutputTail,
  setBashOutputWindow,
  tailLines,
  unwatchAll,
  watchBashOutput,
} from './bash-output-watcher'

describe('tailLines', () => {
  it('should return all lines when fewer than max', () => {
    expect(tailLines('a\nb', 5)).toBe('a\nb')
  })

  it('should return all lines when exactly max', () => {
    expect(tailLines('a\nb\nc', 3)).toBe('a\nb\nc')
  })

  it('should return last N lines when more than max', () => {
    expect(tailLines('a\nb\nc\nd\ne', 3)).toBe('c\nd\ne')
  })

  it('should return empty string for empty input', () => {
    expect(tailLines('', 5)).toBe('')
  })

  it('should return single line unchanged', () => {
    expect(tailLines('hello', 5)).toBe('hello')
  })

  it('should preserve trailing newline as an empty last element', () => {
    const text = 'a\nb\nc\n'
    expect(tailLines(text, 3)).toBe('b\nc\n')
  })

  it('should return last N lines including trailing empty line', () => {
    expect(tailLines('a\nb\nc\n', 2)).toBe('c\n')
  })

  it('should return full text when maxLines = 0 (slice(-0) returns all)', () => {
    expect(tailLines('a\nb\nc', 0)).toBe('a\nb\nc')
  })

  it('should handle maxLines = 1 returning only last line', () => {
    expect(tailLines('a\nb\nc', 1)).toBe('c')
  })
})

describe('readBashOutputTail', () => {
  const mockedOpen = vi.mocked(open)
  const mockedReadFile = vi.mocked(readFile)
  const mockedStat = vi.mocked(stat)

  beforeEach(() => {
    vi.clearAllMocks()
    mockedStat.mockResolvedValue({ size: 128 } as Awaited<ReturnType<typeof stat>>)
  })

  it('should read file and return tailed content', async () => {
    mockedReadFile.mockResolvedValue('line1\nline2\nline3\nline4\nline5')
    const result = await readBashOutputTail('/tmp/test.txt', 3)
    expect(result).toBe('line3\nline4\nline5')
    expect(mockedReadFile).toHaveBeenCalledWith('/tmp/test.txt', 'utf-8')
  })

  it('should return full content when lines <= max', async () => {
    mockedReadFile.mockResolvedValue('line1\nline2')
    const result = await readBashOutputTail('/tmp/test.txt', 5)
    expect(result).toBe('line1\nline2')
  })

  it('should return empty string when file not found', async () => {
    mockedStat.mockRejectedValue(new Error('ENOENT'))
    const result = await readBashOutputTail('/tmp/nonexistent.txt', 10)
    expect(result).toBe('')
  })

  it('should return full content when exactly at line limit', async () => {
    mockedReadFile.mockResolvedValue('a\nb\nc')
    const result = await readBashOutputTail('/tmp/test.txt', 3)
    expect(result).toBe('a\nb\nc')
  })

  it('should handle empty file', async () => {
    mockedStat.mockResolvedValue({ size: 0 } as Awaited<ReturnType<typeof stat>>)
    const result = await readBashOutputTail('/tmp/test.txt', 5)
    expect(result).toBe('')
    expect(mockedReadFile).not.toHaveBeenCalled()
  })

  it('reads only the tail window for large files without calling readFile', async () => {
    const fileSize = 2 * 1024 * 1024
    mockedStat.mockResolvedValue({ size: fileSize } as Awaited<ReturnType<typeof stat>>)
    const chunk = Buffer.from('partial-head\nlineA\nlineB\nlineC')
    const close = vi.fn().mockResolvedValue(undefined)
    const read = vi.fn(async (buf: Buffer, offset: number, length: number, position: number) => {
      chunk.copy(buf, offset)
      return { bytesRead: chunk.length, buffer: buf, length, position }
    })
    mockedOpen.mockResolvedValue({ read, close } as never)

    const result = await readBashOutputTail('/tmp/huge.log', 2)
    expect(result).toBe('lineB\nlineC')
    expect(mockedReadFile).not.toHaveBeenCalled()
    expect(mockedOpen).toHaveBeenCalledWith('/tmp/huge.log', 'r')
    expect(read).toHaveBeenCalledWith(expect.any(Buffer), 0, 65536, fileSize - 65536)
    expect(close).toHaveBeenCalledTimes(1)
  })
})

function mockWatcher() {
  let errorHandler: ((error: Error) => void) | null = null
  let changeHandler: ((eventType: string) => void) | null = null
  const watcher = {
    close: vi.fn(),
    on: vi.fn((event: string, handler: (error: Error) => void) => {
      if (event === 'error') errorHandler = handler
      return watcher
    }),
    emitError: (error: Error) => errorHandler?.(error),
    setChangeHandler: (handler: (eventType: string) => void) => { changeHandler = handler },
    emitChange: (eventType: string) => changeHandler?.(eventType),
  }
  return watcher
}

describe('watchBashOutput polling fallback', () => {
  const mockedReadFile = vi.mocked(readFile)
  const mockedStat = vi.mocked(stat)
  const mockedFsWatch = vi.mocked(fsWatch)
  let sendMock: ReturnType<typeof vi.fn>

  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    mockedStat.mockResolvedValue({ size: 3 } as Awaited<ReturnType<typeof stat>>)
    mockedReadFile.mockResolvedValue('abc')
    sendMock = vi.fn()
    setBashOutputWindow({
      isDestroyed: () => false,
      webContents: { send: sendMock },
    } as never)
  })

  afterEach(() => {
    unwatchAll()
    vi.useRealTimers()
  })

  it('does not keep polling after fs.watch starts successfully', async () => {
    mockedFsWatch.mockReturnValue(mockWatcher() as never)

    watchBashOutput('tool-1', '/tmp/tool-1.output')
    await vi.advanceTimersByTimeAsync(0)
    const statCalls = mockedStat.mock.calls.length
    await vi.advanceTimersByTimeAsync(1500)

    expect(statCalls).toBe(1)
    expect(mockedStat).toHaveBeenCalledTimes(statCalls)
  })

  it('throttles rapid fs.watch bursts and emits a single trailing update', async () => {
    const watcher = mockWatcher()
    mockedFsWatch.mockImplementationOnce((_path, handler) => {
      watcher.setChangeHandler(handler as (eventType: string) => void)
      return watcher as never
    })
    let size = 3
    let text = 'line1'
    mockedStat.mockImplementation(async () => ({ size } as Awaited<ReturnType<typeof stat>>))
    mockedReadFile.mockImplementation(async () => text)

    watchBashOutput('tool-burst', '/tmp/burst.log')
    await vi.advanceTimersByTimeAsync(0)
    expect(mockedReadFile).toHaveBeenCalledTimes(1)
    expect(sendMock).toHaveBeenCalledTimes(1)

    for (let i = 2; i <= 10; i++) {
      size += 6
      text = `line${i}`
      watcher.emitChange('change')
    }
    await vi.advanceTimersByTimeAsync(100)
    expect(mockedReadFile).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(120)
    expect(mockedReadFile).toHaveBeenCalledTimes(2)
    expect(sendMock).toHaveBeenCalledTimes(2)
    expect(sendMock).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.objectContaining({ toolUseId: 'tool-burst', content: 'line10', finished: false }),
    )
  })

  it('falls back to polling after fs.watch emits an error', async () => {
    const firstWatcher = mockWatcher()
    const recoveredWatcher = mockWatcher()
    mockedFsWatch
      .mockReturnValueOnce(firstWatcher as never)
      .mockReturnValueOnce(recoveredWatcher as never)

    watchBashOutput('tool-1', '/tmp/tool-1.output')
    await vi.advanceTimersByTimeAsync(0)
    firstWatcher.emitError(new Error('watch failed'))
    await vi.advanceTimersByTimeAsync(500)

    expect(mockedFsWatch).toHaveBeenCalledTimes(2)
    const statCallsAfterRecovery = mockedStat.mock.calls.length
    await vi.advanceTimersByTimeAsync(1000)
    expect(mockedStat).toHaveBeenCalledTimes(statCallsAfterRecovery)
  })

  it('re-establishes fs.watch when the output file is renamed', async () => {
    const firstWatcher = mockWatcher()
    const recoveredWatcher = mockWatcher()
    mockedFsWatch
      .mockImplementationOnce((_path, handler) => {
        firstWatcher.setChangeHandler(handler as (eventType: string) => void)
        return firstWatcher as never
      })
      .mockReturnValueOnce(recoveredWatcher as never)

    watchBashOutput('tool-1', '/tmp/tool-1.output')
    await vi.advanceTimersByTimeAsync(0)
    firstWatcher.emitChange('rename')
    await vi.advanceTimersByTimeAsync(0)

    expect(firstWatcher.close).toHaveBeenCalledTimes(1)
    expect(mockedFsWatch).toHaveBeenCalledTimes(2)
    const statCallsAfterRecovery = mockedStat.mock.calls.length
    await vi.advanceTimersByTimeAsync(1000)
    expect(mockedStat).toHaveBeenCalledTimes(statCallsAfterRecovery)
  })

  it('polls until a missing output file can be watched', async () => {
    const recoveredWatcher = mockWatcher()
    mockedFsWatch
      .mockImplementationOnce(() => { throw new Error('ENOENT') })
      .mockReturnValueOnce(recoveredWatcher as never)
    mockedStat
      .mockRejectedValueOnce(new Error('ENOENT'))
      .mockResolvedValue({ size: 3 } as Awaited<ReturnType<typeof stat>>)

    watchBashOutput('tool-1', '/tmp/tool-1.output')
    await vi.advanceTimersByTimeAsync(500)

    expect(mockedFsWatch).toHaveBeenCalledTimes(2)
    const statCallsAfterRecovery = mockedStat.mock.calls.length
    await vi.advanceTimersByTimeAsync(1000)
    expect(mockedStat).toHaveBeenCalledTimes(statCallsAfterRecovery)
  })
})

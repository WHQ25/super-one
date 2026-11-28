import { createRequire } from 'node:module'
import type { Terminal as XTermHeadless } from '@xterm/headless'

const nodeRequire = createRequire(import.meta.url)

/** Lines kept above the viewport — what `terminal_snapshot scrollback` can reach. */
const SCROLLBACK_LINES = 5_000

export interface TerminalScreenCursor {
  row: number
  col: number
}

/**
 * The rendered screen of one PTY: a headless xterm fed with the PTY's output.
 * Agent tools read this, not raw ANSI (docs/features/terminal-agent-tools.md §1).
 * Shared by every host that runs PTYs — the desktop's `TerminalSession` and the
 * node's `NodeTerminalManager`.
 */
export class TerminalScreen {
  readonly term: XTermHeadless
  private _rows: number

  constructor(opts: { cols: number; rows: number }) {
    // Loaded at the use site: the node only pays for xterm once a terminal exists.
    const { Terminal } = nodeRequire('@xterm/headless') as typeof import('@xterm/headless')
    this._rows = opts.rows
    this.term = new Terminal({ cols: opts.cols, rows: opts.rows, allowProposedApi: true, scrollback: SCROLLBACK_LINES })
  }

  write(data: string): void {
    this.term.write(data)
  }

  resize(cols: number, rows: number): void {
    this._rows = rows
    this.term.resize(cols, rows)
  }

  /** Flush pending writes into the headless terminal so reads see the latest bytes. */
  settle(): Promise<void> {
    return new Promise<void>((resolve) => this.term.write('', resolve))
  }

  /** True while a full-screen program (vim, htop) owns the terminal. */
  get altScreen(): boolean {
    return this.term.buffer.active.type === 'alternate'
  }

  /** DECCKM — full-screen programs expect `ESC O A` style cursor keys while set. */
  get applicationCursor(): boolean {
    return this.term.modes.applicationCursorKeysMode
  }

  cursor(): TerminalScreenCursor {
    const buffer = this.term.buffer.active
    return { row: buffer.cursorY, col: buffer.cursorX }
  }

  /** The visible rows as plain text, trailing blank lines dropped. */
  async screenLines(): Promise<string[]> {
    await this.settle()
    const buffer = this.term.buffer.active
    return trimTrailingBlankLines(
      Array.from({ length: this._rows }, (_, y) => buffer.getLine(buffer.baseY + y)?.translateToString(true) ?? ''),
    )
  }

  /** The last `tail` lines of scrollback + viewport as plain text. */
  async bufferTail(tail: number): Promise<{ lines: string[]; totalLines: number }> {
    await this.settle()
    const buffer = this.term.buffer.active
    const totalLines = buffer.baseY + this._rows
    const start = Math.max(0, totalLines - tail)
    const lines: string[] = []
    for (let y = start; y < totalLines; y++) lines.push(buffer.getLine(y)?.translateToString(true) ?? '')
    return { lines: trimTrailingBlankLines(lines), totalLines }
  }

  dispose(): void {
    try {
      this.term.dispose()
    } catch {
      /* already disposed */
    }
  }
}

function trimTrailingBlankLines(lines: string[]): string[] {
  let end = lines.length
  while (end > 0 && lines[end - 1].trim() === '') end -= 1
  return lines.slice(0, end)
}

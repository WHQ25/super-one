import { StringDecoder } from 'node:string_decoder'
import type { ReviewDetail, ReviewFileDiff, ReviewPatchPage } from '@superone/shared/review-types'
import { gitStream } from './review-git'
import { loadReviewFile } from './turn-diff-repo'
import { readVersion, versionDiff, withVersions } from './review-versions'

export function attachDetail(sessionId: string, file: ReviewFileDiff, turnIndex?: number): ReviewFileDiff {
  if (file.isBinary || !file.versions) return file
  const { versions: { before, after }, ...summary } = file
  return { ...summary, detail: { sessionId, turnIndex, path: file.path, revision: [before, after].join(':') } }
}

async function* lines(stream: AsyncIterable<Buffer>) {
  const decoder = new StringDecoder('utf8')
  let rest = ''
  for await (const bytes of stream) {
    let text = rest + decoder.write(bytes)
    let start = 0
    const limit = 96 * 1024
    for (;;) {
      const end = text.indexOf('\n', start)
      if ((end < 0 ? text.length : end) - start > limit) {
        // Minified JSON and generated sources can be one enormous line.
        // Keep the original +/- marker and line number on every fragment.
        let cut = start + limit
        if (/[\uD800-\uDBFF]/.test(text[cut - 1])) cut--
        yield { line: text.slice(start, cut), more: true }
        text = text[start] + text.slice(cut)
        start = 0
      } else if (end >= 0) {
        yield { line: text.slice(start, end), more: false }
        start = end + 1
      } else break
    }
    rest = text.slice(start)
  }
  rest += decoder.end()
  if (rest) yield { line: rest, more: false }
}

// Split inside a hunk when needed. Rebase the hunk header so line selection
// and review comments still use the file's original line numbers on every page.
export async function patchPage(
  stream: AsyncIterable<Buffer>, path: string, offset: number, oldPath = path,
): Promise<ReviewPatchPage> {
  const label = (prefix: string, value: string) => /[\n\t\r"]/.test(value)
    ? JSON.stringify(prefix + value) : prefix + value
  const a = label('a/', oldPath)
  const b = label('b/', path)
  const output = ['diff --git ' + a + ' ' + b, '--- ' + a, '+++ ' + b]
  let oldLine = 0
  let newLine = 0
  let oldStart = 0
  let newStart = 0
  let active = false
  let cursor = 0
  let chars = 0
  const body: string[] = []
  function flush() {
    if (!body.length) return
    const removed = oldLine - oldStart
    const added = newLine - newStart
    output.push('@@ -' + (removed ? oldStart : oldStart - 1) + ',' + removed +
      ' +' + (added ? newStart : newStart - 1) + ',' + added + ' @@', ...body)
    body.length = 0
  }
  for await (const { line, more } of lines(stream)) {
    if (line.startsWith('@@')) {
      flush()
      const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line)
      if (!hunk) throw new Error('Invalid review hunk')
      active = true
      oldLine = Number(hunk[1]) + Number(hunk[2] === '0')
      newLine = Number(hunk[3]) + Number(hunk[4] === '0')
      continue
    }
    if (!active) continue
    if (line.startsWith('\\')) {
      if (body.length) body.push(line)
      continue
    }
    if (cursor >= offset) {
      if (cursor - offset >= 1500 || chars + line.length > 192 * 1024) {
        flush()
        return { patch: output.join('\n') + '\n', next: cursor }
      }
      if (!body.length) {
        oldStart = oldLine
        newStart = newLine
      }
      body.push(line)
      chars += line.length + 1
    }
    cursor++
    if (more && cursor <= offset) continue
    if (line[0] !== '+') oldLine++
    if (line[0] !== '-') newLine++
    if (more) {
      flush()
      return { patch: output.join('\n') + '\n', next: cursor }
    }
  }
  flush()
  return { patch: output.length > 3 ? output.join('\n') + '\n' : '' }
}

// For a pure add or delete only decompress the chunks needed for this page.
// Preserve partial UTF-8 sequences for the line decoder across block boundaries.
export async function* singleSidePatch(stream: AsyncIterable<Buffer>, sign: '+' | '-') {
  yield Buffer.from(sign === '+' ? '@@ -0,0 +1 @@\n' : '@@ -1 +0,0 @@\n')
  let atStart = true
  for await (const block of stream) {
    if (!block.length) continue
    const out = Buffer.allocUnsafe(block.length * 2)
    let bytes = 0
    for (let i = 0; i < block.length; i++) {
      if (atStart) out[bytes++] = sign.charCodeAt(0)
      out[bytes++] = block[i]
      atStart = block[i] === 10
    }
    yield out.subarray(0, bytes)
  }
  if (!atStart) yield Buffer.from('\n\\ No newline at end of file\n')
}

export async function sessionPatch(
  detail: Extract<ReviewDetail, { sessionId: string }>, offset: number,
): Promise<ReviewPatchPage> {
  const { sessionId, turnIndex, path } = detail
  const file = loadReviewFile(sessionId, path, turnIndex)
  if (!file?.versions || attachDetail(sessionId, file, turnIndex).detail?.revision !== detail.revision) {
    throw new Error('Review version unavailable')
  }
  const { before, after } = file.versions
  if (!before || !after) {
    const id = before ?? after
    if (!id) return { patch: '' }
    return patchPage(singleSidePatch(readVersion(sessionId, id), before ? '-' : '+'), path, offset)
  }
  return withVersions(sessionId, file.versions, dir => patchPage(
    gitStream(dir, [...versionDiff, '-U3', '--', 'before', 'after'], {}, undefined, true), path, offset, file.oldPath,
  ))
}

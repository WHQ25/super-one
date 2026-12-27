/**
 * electron-vite appends a CommonJS `__dirname` / `require` shim after the last
 * `import` its regex sees. That regex also matches text inside template
 * strings — `unresolved import '${specifier}'` in bot revision checks is one —
 * and JSDoc examples. The shim then sits in a string or a comment. A comment
 * can be stripped before this pass; a string keeps the text, so a line-based
 * search thinks `__dirname` is already bound. Startup then throws
 * `ReferenceError: __dirname is not defined` at
 * `registerRendererProtocol(join(__dirname, '../renderer'))`.
 *
 * This runs from `generateBundle`, after that pass. It removes a shim that
 * landed in a string or comment, and adds bindings that are still missing.
 */

import { tokenizer, type Comment } from 'acorn'

// `$` so `const require$1` is not treated as a binding for `require`.
const LINE_BINDING = /^(?:const|let|var|function)\s+(?<name>__dirname|__filename|require)(?![\w$])/gm

const BINDING_KEYWORDS = new Set(['const', 'let', 'var', 'function'])
const BINDING_NAMES = new Set(['__dirname', '__filename', 'require'])

/**
 * Texts inserted by electron-vite's `vite:esm-shim`: import.meta paths first,
 * then the older `fileURLToPath` form.
 */
const CJS_SHIMS = [
  `
// -- CommonJS Shims --
import __cjs_mod__ from 'node:module';
const __filename = import.meta.filename;
const __dirname = import.meta.dirname;
const require = __cjs_mod__.createRequire(import.meta.url);
`,
  `
// -- CommonJS Shims --
import __cjs_url__ from 'node:url';
import __cjs_path__ from 'node:path';
import __cjs_mod__ from 'node:module';
const __filename = __cjs_url__.fileURLToPath(import.meta.url);
const __dirname = __cjs_path__.dirname(__filename);
const require = __cjs_mod__.createRequire(import.meta.url);
`,
]

function lineBindings(code: string): Set<string> {
  const names = new Set<string>()
  LINE_BINDING.lastIndex = 0
  for (const match of code.matchAll(LINE_BINDING)) {
    if (match.groups?.name) names.add(match.groups.name)
  }
  return names
}

/** Real `const __dirname` bindings, plus string/comment spans the shim may have landed in. */
function scanBindings(code: string): { bindings: Set<string>; inert: Array<{ start: number; end: number }> } {
  const bindings = new Set<string>()
  const inert: Array<{ start: number; end: number }> = []
  const comments: Comment[] = []
  let previousLabel = ''
  for (const token of tokenizer(code, {
    ecmaVersion: 'latest',
    sourceType: 'module',
    allowHashBang: true,
    onComment: comments,
  })) {
    const label = token.type.label
    if (label === 'string' || label === 'template') inert.push({ start: token.start, end: token.end })
    if (BINDING_KEYWORDS.has(previousLabel) && label === 'name') {
      const name = code.slice(token.start, token.end)
      if (BINDING_NAMES.has(name)) bindings.add(name)
    }
    previousLabel = label
  }
  for (const comment of comments) inert.push({ start: comment.start, end: comment.end })
  return { bindings, inert }
}

function stripInertShims(code: string, inert: ReadonlyArray<{ start: number; end: number }>): string {
  const cuts: Array<{ start: number; end: number }> = []
  for (const shim of CJS_SHIMS) {
    let from = 0
    while (from < code.length) {
      const at = code.indexOf(shim, from)
      if (at < 0) break
      const end = at + shim.length
      if (inert.some((span) => at >= span.start && end <= span.end)) cuts.push({ start: at, end })
      from = end
    }
  }
  if (cuts.length === 0) return code
  cuts.sort((a, b) => b.start - a.start)
  let next = code
  for (const cut of cuts) next = next.slice(0, cut.start) + next.slice(cut.end)
  return next
}

/** Offset just after the leading import declarations, skipping a hashbang and comments. */
export function leadingImportEnd(code: string): number {
  let i = 0
  const len = code.length
  if (code.startsWith('#!')) {
    const nl = code.indexOf('\n')
    i = nl === -1 ? len : nl + 1
  }
  while (i < len) {
    const ch = code[i]
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i += 1
      continue
    }
    if (code.startsWith('//', i)) {
      const nl = code.indexOf('\n', i)
      i = nl === -1 ? len : nl + 1
      continue
    }
    if (code.startsWith('/*', i)) {
      const end = code.indexOf('*/', i + 2)
      i = end === -1 ? len : end + 2
      continue
    }
    if (!code.startsWith('import', i)) break
    const next = code[i + 'import'.length]
    if (next !== ' ' && next !== '\n' && next !== '\t' && next !== '\r' && next !== '{' && next !== '*' && next !== '"' && next !== "'") {
      break
    }
    let quote: '"' | "'" | '`' | null = null
    let j = i + 'import'.length
    while (j < len) {
      const cur = code[j]
      if (quote) {
        if (cur === '\\') {
          j += 2
          continue
        }
        if (cur === quote) quote = null
        j += 1
        continue
      }
      if (cur === '"' || cur === "'" || cur === '`') {
        quote = cur
        j += 1
        continue
      }
      if (cur === ';') {
        j += 1
        break
      }
      j += 1
    }
    i = j
  }
  return i
}

/**
 * Define `__dirname` and a CommonJS `require` when the chunk uses them and no
 * top-level binding exists yet. An `import` inside a template string is ignored.
 */
export function injectMainEsmShim(code: string): string {
  const hasShim = code.includes('// -- CommonJS Shims --')
  let working = code
  let bound: Set<string> | undefined
  if (hasShim) {
    try {
      const scanned = scanBindings(code)
      working = stripInertShims(code, scanned.inert)
      bound = scanned.bindings
    } catch {
      bound = lineBindings(code)
    }
  }

  const needsDirname = /(?<![\w$.])__dirname\b/.test(working)
  const needsFilename = /(?<![\w$.])__filename\b/.test(working)
  const needsRequire = /(?<![\w$.])require\s*(?:\(\s*['"`]|\.resolve\s*\()/.test(working)
  if (!needsDirname && !needsFilename && !needsRequire) return working

  if (!bound) {
    try {
      bound = scanBindings(working).bindings
    } catch {
      bound = lineBindings(working)
    }
  }

  const lines: string[] = []
  if ((needsDirname && !bound.has('__dirname')) || (needsFilename && !bound.has('__filename'))) {
    if (needsFilename && !bound.has('__filename')) lines.push('const __filename = import.meta.filename;')
    if (needsDirname && !bound.has('__dirname')) lines.push('const __dirname = import.meta.dirname;')
  }
  if (needsRequire && !bound.has('require')) {
    lines.unshift("import { createRequire as __cjs_createRequire } from 'node:module';")
    lines.push('const require = __cjs_createRequire(import.meta.url);')
  }
  if (lines.length === 0) return working
  const at = leadingImportEnd(working)
  const shim = `${lines.join('\n')}\n`
  return working.slice(0, at) + shim + working.slice(at)
}

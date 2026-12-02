/**
 * Shared logic for the harness-branch ratchet tests (desktop renderer, mobile,
 * chat-view). Generic code reads `HARNESS_CAPABILITIES` instead of comparing a
 * harness id; each ratchet keeps a per-file allowlist whose counts may only fall.
 *
 * Counts `===`/`!==`/`==`/`!=` with a harness-id string literal on either side
 * and `case '<harnessId>':` labels. Literal-only by design (no type info).
 *
 * Node-only test helper: Metro never imports it. Callers pass the TypeScript
 * module their own package depends on, so this file pins no compiler version.
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { HARNESS_CAPABILITIES } from '../harness/harness-capabilities'

interface TsNode { kind: number }

/** The slice of the TypeScript compiler API the counter uses. */
export interface RatchetTypeScript {
  SyntaxKind: {
    EqualsEqualsEqualsToken: number
    ExclamationEqualsEqualsToken: number
    EqualsEqualsToken: number
    ExclamationEqualsToken: number
  }
  ScriptTarget: { Latest: number }
  ScriptKind: { TS: number; TSX: number }
  createSourceFile(fileName: string, text: string, target: number, setParentNodes: boolean, kind: number): TsNode
  forEachChild(node: TsNode, visit: (node: TsNode) => void): void
  isStringLiteral(node: TsNode): node is TsNode & { text: string }
  isNoSubstitutionTemplateLiteral(node: TsNode): node is TsNode & { text: string }
  isBinaryExpression(node: TsNode): node is TsNode & { left: TsNode; right: TsNode; operatorToken: TsNode }
  isCaseClause(node: TsNode): node is TsNode & { expression: TsNode }
}

export interface RatchetAllowEntry { count: number; reason: string }
export type RatchetAllowlist = Record<string, RatchetAllowEntry>

const HARNESS_IDS = new Set(Object.keys(HARNESS_CAPABILITIES))
const SKIPPED_FILE = /\.(test|test-fixtures|story-fixtures|stories)\.tsx?$/

export function countHarnessBranches(ts: RatchetTypeScript, fileName: string, text: string): number {
  const equality = new Set([
    ts.SyntaxKind.EqualsEqualsEqualsToken,
    ts.SyntaxKind.ExclamationEqualsEqualsToken,
    ts.SyntaxKind.EqualsEqualsToken,
    ts.SyntaxKind.ExclamationEqualsToken,
  ])
  const isHarnessLiteral = (node: TsNode): boolean =>
    (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && HARNESS_IDS.has(node.text)
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, false,
    fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  let count = 0
  const visit = (node: TsNode): void => {
    if (ts.isBinaryExpression(node) && equality.has(node.operatorToken.kind)
      && (isHarnessLiteral(node.left) || isHarnessLiteral(node.right))) count++
    else if (ts.isCaseClause(node) && isHarnessLiteral(node.expression)) count++
    ts.forEachChild(node, visit)
  }
  visit(source)
  return count
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return entry.name === '__snapshots__' ? [] : sourceFiles(path)
    return /\.tsx?$/.test(entry.name) && !SKIPPED_FILE.test(entry.name) && !entry.name.endsWith('.d.ts') ? [path] : []
  })
}

/** Branch counts per source file under `root`, keyed by `/`-separated relative path. */
export function harnessBranchCounts(ts: RatchetTypeScript, root: string, exempt: readonly RegExp[] = []): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const path of sourceFiles(root)) {
    const file = relative(root, path).split('\\').join('/')
    if (exempt.some((pattern) => pattern.test(file))) continue
    const count = countHarnessBranches(ts, path, readFileSync(path, 'utf8'))
    if (count > 0) counts[file] = count
  }
  return counts
}

/**
 * Compares current counts with the allowlist at `allowlistPath`. With
 * `UPDATE_HARNESS_RATCHET` set, lowers the allowlist to the current counts
 * instead (throwing on new or grown files) and reports nothing.
 */
export function checkHarnessRatchet(counts: Record<string, number>, allowlistPath: string): { grown: string[]; stale: string[] } {
  const allowlist = JSON.parse(readFileSync(allowlistPath, 'utf8')) as RatchetAllowlist
  if (process.env.UPDATE_HARNESS_RATCHET) {
    const next = Object.fromEntries(Object.keys(counts).sort().map((file) => {
      const allowed = allowlist[file]
      // A new owning-feature file is admitted by hand, with the reason it owns the branch.
      if (!allowed) throw new Error(`${file}: new harness branches; move them into the harness modules`)
      if (counts[file] > allowed.count) throw new Error(`${file}: ${counts[file]} > ${allowed.count}; remove the new branch instead`)
      return [file, { count: counts[file], reason: allowed.reason }]
    }))
    writeFileSync(allowlistPath, `${JSON.stringify(next, null, 2)}\n`)
    return { grown: [], stale: [] }
  }
  const grown = Object.entries(counts)
    .filter(([file, count]) => count > (allowlist[file]?.count ?? 0))
    .map(([file, count]) => `${file}: ${count} (allowed ${allowlist[file]?.count ?? 0})`)
  const stale = Object.entries(allowlist)
    .filter(([file, entry]) => (counts[file] ?? 0) < entry.count)
    .map(([file, entry]) => `${file}: ${counts[file] ?? 0} (allowed ${entry.count})`)
  return { grown, stale }
}

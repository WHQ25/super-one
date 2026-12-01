const FRONTMATTER_RE = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*\n?([\s\S]*)$/

/**
 * The text without a leading UTF-8 byte order mark. Windows editors and
 * PowerShell 5 write one, and it hides the opening `---` of a frontmatter block.
 */
export function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

export interface ParsedMarkdown {
  frontmatter: string | null
  body: string
}

/** A leading `---` YAML block, split from the body. A mid-document `---` is a rule, not frontmatter. */
export function splitFrontmatter(source: string): ParsedMarkdown {
  const text = stripBom(source)
  const m = text.match(FRONTMATTER_RE)
  if (!m) return { frontmatter: null, body: text }
  return { frontmatter: m[1], body: m[2] }
}

/**
 * The document with its frontmatter shown as a YAML code block, the way the
 * desktop's Markdown editor presents it. Rendered as plain Markdown instead,
 * `title: x` above the closing `---` would read as a setext heading.
 */
export function frontmatterAsCodeBlock(source: string): string {
  const { frontmatter, body } = splitFrontmatter(source)
  if (frontmatter === null) return source
  const longestRun = Math.max(2, ...(frontmatter.match(/`+/g) ?? []).map((run) => run.length))
  const fence = '`'.repeat(longestRun + 1)
  return `${fence}yaml\n${frontmatter}\n${fence}\n\n${body}`
}

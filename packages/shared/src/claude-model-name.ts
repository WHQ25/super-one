/** `fable` → `Fable`. */
function family(name: string): string {
  return name.charAt(0).toUpperCase() + name.slice(1)
}

/**
 * Display name of a concrete Claude model id, as the model picker words it:
 * `claude-fable-5-2` → `Fable 5.2`, `claude-sonnet-4-5-20250929` → `Sonnet 4.5`,
 * `claude-3-5-haiku-20241022` → `Haiku 3.5`. Other ids come back unchanged.
 */
export function formatClaudeModelId(id: string): string {
  const current = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?(\[1m\])?$/i.exec(id)
  if (current) return `${family(current[1]!)} ${current[2]}${current[3] ? `.${current[3]}` : ''}`
  const legacy = /^claude-(\d+)(?:-(\d{1,2}))?-([a-z]+)(?:-\d{8})?$/i.exec(id)
  if (legacy) return `${family(legacy[3]!)} ${legacy[1]}${legacy[2] ? `.${legacy[2]}` : ''}`
  return id
}

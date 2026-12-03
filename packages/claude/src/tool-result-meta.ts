/**
 * The tool calls of one SDK `user` frame whose result a plugin's
 * `session.append` hook rewrote before the model read it
 * (`tool_result_meta[].rewritten_by_plugin`, undeclared in `sdk.d.ts`; 0.3.332+).
 */
export function rewrittenToolResultIds(frame: unknown): ReadonlySet<string> {
  const meta = (frame as { tool_result_meta?: unknown } | null)?.tool_result_meta
  if (!Array.isArray(meta)) return EMPTY
  const ids = new Set<string>()
  for (const entry of meta) {
    const { id, rewritten_by_plugin: rewritten } = (entry ?? {}) as { id?: unknown; rewritten_by_plugin?: unknown }
    if (typeof id === 'string' && rewritten === true) ids.add(id)
  }
  return ids
}

const EMPTY: ReadonlySet<string> = new Set()

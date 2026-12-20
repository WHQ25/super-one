import { useCallback, useMemo, useState } from 'react'
import { extractOriginFromUri, sanitizeAllowedOrigins } from '@superone/shared/generative-ui/cdn-allowlist'
import { sanitizeWidgetState, widgetThemeVars } from '@superone/shared/generative-ui/widget-srcdoc'
import { useTranscriptState } from '@superone/ui/lib/chat/transcript-state'

export interface WidgetCspViolation {
  directive: string
  blockedUri: string
}

export function readHostWidgetTheme(node: HTMLElement | null): Record<string, string> {
  if (!node) return {}
  const styles = getComputedStyle(node)
  return widgetThemeVars((token) => styles.getPropertyValue(token))
}

export function useHostWidgetTheme(
  node: HTMLElement | null,
  signal: string | number,
): Record<string, string> {
  return useMemo(() => {
    void signal
    return readHostWidgetTheme(node)
  }, [node, signal])
}

export function useWidgetPersistedState(stateKey: string) {
  const [savedState, setSavedState] = useTranscriptState<unknown>(stateKey, undefined)
  const [initialState] = useState<unknown>(() => savedState)

  const persistState = useCallback((raw: unknown) => {
    const checked = sanitizeWidgetState(raw)
    if (!checked.ok) return
    setSavedState(checked.value)
  }, [setSavedState])

  return { initialState, savedState, persistState }
}

export function useWidgetCspViolations() {
  const [violations, setViolations] = useState<WidgetCspViolation[]>([])

  const recordViolation = useCallback((directive: unknown, blockedUri: unknown) => {
    const dir = typeof directive === 'string' ? directive : ''
    const uri = typeof blockedUri === 'string' && blockedUri ? blockedUri : 'inline'
    setViolations((prev) => {
      if (prev.length >= 16) return prev
      if (prev.some((v) => v.directive === dir && v.blockedUri === uri)) return prev
      return [...prev, { directive: dir, blockedUri: uri }]
    })
  }, [])

  const removeOrigins = useCallback((origins: readonly string[]) => {
    const allowed = new Set(origins)
    setViolations((prev) => prev.filter((v) => {
      const origin = extractOriginFromUri(v.blockedUri)
      return !origin || !allowed.has(origin)
    }))
  }, [])

  const resetViolations = useCallback(() => setViolations([]), [])

  return { violations, recordViolation, removeOrigins, resetViolations }
}

export function useWidgetAllowedOrigins(stateKey: string, templateAllowedOrigins?: readonly string[]) {
  const [userAllowedOrigins, setUserAllowedOrigins] = useTranscriptState<string[]>(`widget-allowed-origins-${stateKey}`, [])

  const effectiveAllowedOrigins = useMemo(
    () => sanitizeAllowedOrigins([...(templateAllowedOrigins ?? []), ...userAllowedOrigins]),
    [templateAllowedOrigins, userAllowedOrigins],
  )

  const allowOrigins = useCallback((origins: readonly string[]) => {
    const clean = sanitizeAllowedOrigins(origins)
    if (clean.length === 0) return
    setUserAllowedOrigins((prev) => sanitizeAllowedOrigins([...prev, ...clean]))
  }, [setUserAllowedOrigins])

  const revokeOrigin = useCallback((origin: string) => {
    setUserAllowedOrigins((prev) => prev.filter((item) => item !== origin))
  }, [setUserAllowedOrigins])

  return { userAllowedOrigins, effectiveAllowedOrigins, allowOrigins, revokeOrigin }
}

export function formatCspViolationsTooltip(violations: readonly WidgetCspViolation[]): string {
  const uris = [...new Set(violations.map((v) => v.blockedUri))]
  const preview = uris.slice(0, 3).join(', ')
  const extra = uris.length > 3 ? ` (+${uris.length - 3})` : ''
  return `Blocked by sandbox CSP: ${preview}${extra}`
}

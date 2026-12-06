import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { useThemeOverrides } from '@superone/client-kernel/react'
import type { ResolvedThemeOverrides } from '@superone/client-kernel'
import { useAppStore } from '@/stores/app'
import { useActiveSession, useSessionScope } from '@/stores/chat'
import type { HarnessId } from '@superone/shared/session-types'
import {
  DESIGN_TOKENS,
  HARNESS_DEFAULT_BRAND_HUE,
  LCH_CHANNELS,
  inkForFill,
  lchToCss,
  resolveDarkPrimary,
  resolveTokenLCH,
  type DesignToken,
  type LCH,
  type TokenOverrides,
} from '@superone/shared/harness-brand'
import { shouldApplyLiquidGlassClass } from '@/lib/liquid-glass-platform'

function readDarkClass(): boolean {
  return document.documentElement.classList.contains('dark')
}

export function useDarkClass(): boolean {
  const [dark, setDark] = useState<boolean>(readDarkClass)
  useEffect(() => {
    const observer = new MutationObserver(() => setDark(readDarkClass()))
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
    return () => observer.disconnect()
  }, [])
  return dark
}

export function useActiveHarness(): HarnessId {
  return useActiveSession((s) => s.sessionProvider ?? s.preferredProvider ?? 'claude')
}

/** Fills whose readable ink is derived, not authored. Value = the ink's token. */
const DERIVED_INK: ReadonlyArray<readonly [DesignToken, string]> = [
  ['--primary', '--primary-foreground'],
  ['--sidebar-primary', '--sidebar-primary-foreground'],
]

interface AppliedSnapshot {
  /** Every custom property this element currently owns, keyed by property name. */
  props: Map<string, string>
}

const EMPTY_SNAPSHOT: AppliedSnapshot = { props: new Map() }

/**
 * The light palette this element should render, as flat custom properties.
 *
 * Every token is stamped, not just the ones the user overrode. The CSS fallbacks
 * in `theme.css` cannot express `maxChromaInSRGB(l, hue)` — they have to pick one
 * constant chroma, which silently clips on narrow hues and leaves wide ones (like
 * claude's orange) visibly washed out. Resolving here is what actually delivers
 * per-hue chroma to the DOM, and it makes `theme.css` and `buildHarnessDefaults`
 * agree by construction rather than by two hand-maintained copies.
 */
function lightPaletteProps(harness: HarnessId, hue: number | null, overrides: TokenOverrides): Map<string, string> {
  const props = new Map<string, string>()
  const effectiveHue = hue ?? HARNESS_DEFAULT_BRAND_HUE[harness]
  props.set('--brand-hue', String(effectiveHue))

  const resolved = {} as Record<DesignToken, LCH>
  for (const token of DESIGN_TOKENS) {
    const lch = resolveTokenLCH(harness, token, overrides[token], effectiveHue)
    resolved[token] = lch
    for (const ch of LCH_CHANNELS) props.set(`${token}-${ch}`, String(lch[ch]))
  }
  for (const [fill, ink] of DERIVED_INK) {
    const lch = inkForFill(resolved[fill])
    props.set(ink, `oklch(${lch.l} ${lch.c} ${lch.h})`)
  }
  return props
}

function mergeTokenOverrides(
  base: TokenOverrides,
  extra?: ResolvedThemeOverrides['lightTokens'],
): TokenOverrides {
  if (!extra) return base
  const entries = Object.entries(extra)
  if (entries.length === 0) return base
  const merged: TokenOverrides = { ...base }
  for (const [token, patch] of entries) {
    const key = token as DesignToken
    merged[key] = { ...merged[key], ...patch }
  }
  return merged
}

function syncBrandProps(
  el: HTMLElement,
  harness: HarnessId,
  hue: number | null,
  overrides: TokenOverrides,
  dark: boolean,
  prev: AppliedSnapshot,
  kernelOverrides?: ResolvedThemeOverrides | null,
): AppliedSnapshot {
  const effectiveHue = kernelOverrides?.brandHue !== undefined ? kernelOverrides.brandHue : hue
  const effectiveOverrides = mergeTokenOverrides(
    overrides,
    dark ? kernelOverrides?.darkTokens : kernelOverrides?.lightTokens,
  )
  const next = dark
    ? darkPaletteProps(effectiveHue, effectiveOverrides)
    : lightPaletteProps(harness, effectiveHue, effectiveOverrides)

  if (kernelOverrides?.cssVars) {
    for (const [name, value] of Object.entries(kernelOverrides.cssVars)) {
      if (name.startsWith('--')) next.set(name, value)
    }
  }

  for (const name of prev.props.keys()) {
    if (!next.has(name)) el.style.removeProperty(name)
  }
  for (const [name, value] of next) {
    if (prev.props.get(name) !== value) el.style.setProperty(name, value)
  }
  return { props: next }
}

function darkPaletteProps(hue: number | null, overrides: TokenOverrides): Map<string, string> {
  const fill = lchToCss(resolveDarkPrimary(hue, overrides['--primary']))
  // Preserve the original foregrounds and neutral dark/glass tokens in CSS.
  return new Map(DERIVED_INK.map(([token]) => [token, fill]))
}

export function usePaneHarnessTheme(ref: RefObject<HTMLElement | null>): void {
  const dark = useDarkClass()
  const harness = useActiveHarness()
  const scope = useSessionScope()
  const projectPath = scope?.projectPath
  const sessionId = scope?.sessionId
  const brandHue = useAppStore((s) => (dark ? s.darkBrandHues : s.brandHues)[harness])
  const overrides = useAppStore((s) => (dark ? s.darkTokenOverrides : s.tokenOverrides)[harness])
  const themeScope = useMemo(
    () => (projectPath !== undefined && sessionId !== undefined ? { projectPath, sessionId, harness } : { harness }),
    [projectPath, sessionId, harness],
  )
  const kernelOverrides = useThemeOverrides(themeScope)

  const appliedRef = useRef<AppliedSnapshot>(EMPTY_SNAPSHOT)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.dataset.harness = harness
    el.classList.toggle('brand-scope', !dark)
    let raf: number | null = requestAnimationFrame(() => {
      raf = null
      appliedRef.current = syncBrandProps(el, harness, brandHue, overrides, dark, appliedRef.current, kernelOverrides)
    })
    return () => {
      if (raf !== null) cancelAnimationFrame(raf)
    }
  }, [ref, harness, dark, brandHue, overrides, kernelOverrides])
}

export function useHarnessTheme(): void {
  const dark = useDarkClass()
  const harness = useActiveHarness()
  const brandHue = useAppStore((s) => (dark ? s.darkBrandHues : s.brandHues)[harness])
  const overrides = useAppStore((s) => (dark ? s.darkTokenOverrides : s.tokenOverrides)[harness])
  const kernelOverrides = useThemeOverrides()
  const terminalLightPalette = useAppStore((s) => s.terminalLightPalette)
  const terminalDarkPalette = useAppStore((s) => s.terminalDarkPalette)
  const terminalFontSize = useAppStore((s) => s.terminalFontSize)
  const terminalFontFamily = useAppStore((s) => s.terminalFontFamily)
  const uiFontFamily = useAppStore((s) => s.uiFontFamily)
  const liquidGlass = useAppStore((s) => s.liquidGlass)

  const appliedRef = useRef<AppliedSnapshot>(EMPTY_SNAPSHOT)

  useEffect(() => {
    const root = document.documentElement
    root.dataset.harness = harness
    root.classList.toggle('liquid-glass', shouldApplyLiquidGlassClass(liquidGlass, window.app))
    if (terminalLightPalette) root.dataset.terminalPaletteLight = terminalLightPalette
    else delete root.dataset.terminalPaletteLight
    if (terminalDarkPalette) root.dataset.terminalPaletteDark = terminalDarkPalette
    else delete root.dataset.terminalPaletteDark
    root.dataset.terminalFontSize = String(terminalFontSize)
    if (terminalFontFamily) root.dataset.terminalFontFamily = terminalFontFamily
    else delete root.dataset.terminalFontFamily
    if (uiFontFamily) {
      root.style.setProperty('--app-font-sans', `"${uiFontFamily}", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`)
    } else {
      root.style.removeProperty('--app-font-sans')
    }

    let raf: number | null = requestAnimationFrame(() => {
      raf = null
      appliedRef.current = syncBrandProps(root, harness, brandHue, overrides, dark, appliedRef.current, kernelOverrides)
    })
    return () => {
      if (raf !== null) cancelAnimationFrame(raf)
    }
  }, [harness, dark, brandHue, overrides, kernelOverrides, terminalLightPalette, terminalDarkPalette, terminalFontSize, terminalFontFamily, uiFontFamily, liquidGlass])
}

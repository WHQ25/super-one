export function FinderGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" className={className} aria-hidden>
      <rect width="16" height="16" rx="3.5" fill="#5AC8FA" />
      <path d="M8 0v16" stroke="#fff" strokeOpacity="0.35" />
      <circle cx="5.2" cy="6.2" r="1" fill="#1d1d1f" />
      <circle cx="10.8" cy="6.2" r="1" fill="#1d1d1f" />
      <path
        d="M5.2 10.4c.8 1.2 4.8 1.2 5.6 0"
        fill="none"
        stroke="#1d1d1f"
        strokeWidth="1.1"
        strokeLinecap="round"
      />
    </svg>
  )
}

export function FileExplorerGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" className={className} aria-hidden>
      <rect width="16" height="16" rx="3" fill="#0078D4" />
      <rect x="2" y="4.2" width="5.2" height="3.6" rx="0.6" fill="#FDE047" />
      <rect x="8.6" y="4.2" width="5.4" height="7.6" rx="0.6" fill="#FACC15" />
      <rect x="2" y="8.4" width="5.2" height="3.4" rx="0.6" fill="#FDE68A" />
    </svg>
  )
}

export function NativeBrowseControl({
  label,
  ariaLabel,
  disabled,
  onClick,
}: {
  label: string
  ariaLabel: string
  disabled: boolean
  onClick: () => void
}) {
  const isWindows = window.app?.platform === 'win32'
  const Glyph = isWindows ? FileExplorerGlyph : FinderGlyph
  return (
    <button
      type="button"
      tabIndex={-1}
      disabled={disabled}
      aria-label={ariaLabel}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
    >
      {label}
      <Glyph className="size-3.5" />
    </button>
  )
}

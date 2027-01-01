const SECRET_PATTERNS = [
  /sk-[A-Za-z0-9_-]{12,}/g,
  /ghp_[A-Za-z0-9]{16,}/g,
  /Bearer\s+[A-Za-z0-9._-]{12,}/gi,
  /(?:api[_-]?key|token|secret|password)\s*[:=]\s*['"]?[A-Za-z0-9._-]{8,}['"]?/gi,
]

export function redactSecrets(input: string): string {
  let out = input
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, '[REDACTED]')
  }
  return out
}

export function redactText(input: string): string {
  return redactSecrets(input).slice(0, 2000)
}

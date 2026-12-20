export type NativeViewPrimitive = string | number | boolean | null
export type NativeViewState = Record<string, string | number | boolean>

type TokenKind = 'number' | 'string' | 'ident' | 'op' | 'punct' | 'eof'
interface Token {
  kind: TokenKind
  value: string
}

const MAX_TOKENS = 256
const MAX_DEPTH = 32
const BLOCKED_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

function tokenize(source: string): Token[] | null {
  const tokens: Token[] = []
  let i = 0
  while (i < source.length) {
    if (tokens.length >= MAX_TOKENS) return null
    const ch = source[i]
    if (/\s/.test(ch)) {
      i += 1
      continue
    }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(source[i + 1] ?? ''))) {
      const start = i
      let seenDot = false
      while (i < source.length && (/[0-9]/.test(source[i]) || (!seenDot && source[i] === '.'))) {
        if (source[i] === '.') seenDot = true
        i += 1
      }
      tokens.push({ kind: 'number', value: source.slice(start, i) })
      continue
    }
    if (ch === '"' || ch === "'") {
      const quote = ch
      i += 1
      let str = ''
      while (i < source.length && source[i] !== quote) {
        if (source[i] === '\\' && i + 1 < source.length) {
          i += 1
          str += source[i]
        } else {
          str += source[i]
        }
        i += 1
      }
      if (source[i] !== quote) return null
      i += 1
      tokens.push({ kind: 'string', value: str })
      continue
    }
    if (/[a-zA-Z_$]/.test(ch)) {
      const start = i
      while (i < source.length && /[a-zA-Z0-9_$]/.test(source[i])) i += 1
      tokens.push({ kind: 'ident', value: source.slice(start, i) })
      continue
    }
    const two = source.slice(i, i + 2)
    if (['**', '==', '!=', '<=', '>=', '&&', '||'].includes(two)) {
      tokens.push({ kind: 'op', value: two })
      i += 2
      continue
    }
    if ('+-*/%<>!?:'.includes(ch)) {
      tokens.push({ kind: 'op', value: ch })
      i += 1
      continue
    }
    if ('(),'.includes(ch)) {
      tokens.push({ kind: 'punct', value: ch })
      i += 1
      continue
    }
    return null
  }
  tokens.push({ kind: 'eof', value: '' })
  return tokens
}

function toNum(value: NativeViewPrimitive): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0
  if (typeof value === 'boolean') return value ? 1 : 0
  if (typeof value === 'string') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : 0
  }
  return 0
}

function toBool(value: NativeViewPrimitive): boolean {
  return Boolean(value)
}

function formatNum(value: number, decimals?: number): string {
  if (!Number.isFinite(value)) return '0'
  if (decimals === undefined) return new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(value)
  const digits = Math.max(0, Math.min(6, Math.trunc(decimals)))
  return new Intl.NumberFormat('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value)
}

function callBuiltin(name: string, args: NativeViewPrimitive[]): NativeViewPrimitive {
  switch (name) {
    case 'round': {
      const n = toNum(args[0] ?? 0)
      const digits = args[1] !== undefined ? Math.max(0, Math.min(6, Math.trunc(toNum(args[1])))) : 0
      const factor = 10 ** digits
      return Math.round(n * factor) / factor
    }
    case 'floor': return Math.floor(toNum(args[0] ?? 0))
    case 'ceil': return Math.ceil(toNum(args[0] ?? 0))
    case 'abs': return Math.abs(toNum(args[0] ?? 0))
    case 'min': return args.length ? Math.min(...args.map(toNum)) : 0
    case 'max': return args.length ? Math.max(...args.map(toNum)) : 0
    case 'pow': return Math.pow(toNum(args[0] ?? 0), toNum(args[1] ?? 1))
    case 'clamp': {
      const v = toNum(args[0] ?? 0)
      const lo = toNum(args[1] ?? 0)
      const hi = toNum(args[2] ?? 1)
      return Math.min(Math.max(v, lo), hi)
    }
    case 'if': return toBool(args[0] ?? false) ? (args[1] ?? '') : (args[2] ?? '')
    case 'formatNumber':
      return formatNum(toNum(args[0] ?? 0), args[1] !== undefined ? toNum(args[1]) : undefined)
    case 'formatCurrency': {
      const n = toNum(args[0] ?? 0)
      const currency = typeof args[1] === 'string' && /^[A-Z]{3}$/.test(args[1]) ? args[1] : 'USD'
      const digits = args[2] !== undefined ? Math.max(0, Math.min(4, Math.trunc(toNum(args[2])))) : 0
      try {
        return new Intl.NumberFormat('en-US', {
          style: 'currency',
          currency,
          minimumFractionDigits: digits,
          maximumFractionDigits: digits,
        }).format(n)
      } catch {
        return formatNum(n, digits)
      }
    }
    case 'formatPercent': {
      const n = toNum(args[0] ?? 0)
      const digits = args[1] !== undefined ? Math.max(0, Math.min(4, Math.trunc(toNum(args[1])))) : 1
      return `${formatNum(n * 100, digits)}%`
    }
    default:
      return null
  }
}

class Parser {
  private index = 0
  private depth = 0

  constructor(
    private readonly tokens: Token[],
    private readonly state: NativeViewState,
  ) {}

  parse(): NativeViewPrimitive | undefined {
    try {
      const value = this.parseTernary()
      if (this.peek().kind !== 'eof') return undefined
      return value
    } catch {
      return undefined
    }
  }

  private peek(): Token {
    return this.tokens[this.index] ?? { kind: 'eof', value: '' }
  }

  private consume(): Token {
    const token = this.peek()
    this.index += 1
    return token
  }

  private enter<T>(fn: () => T): T {
    this.depth += 1
    if (this.depth > MAX_DEPTH) throw new Error('depth')
    try {
      return fn()
    } finally {
      this.depth -= 1
    }
  }

  private parseTernary(): NativeViewPrimitive {
    return this.enter(() => {
      const cond = this.parseOr()
      if (this.peek().kind === 'op' && this.peek().value === '?') {
        this.consume()
        const whenTrue = this.parseTernary()
        if (this.peek().kind !== 'op' || this.peek().value !== ':') throw new Error('expected :')
        this.consume()
        const whenFalse = this.parseTernary()
        return toBool(cond) ? whenTrue : whenFalse
      }
      return cond
    })
  }

  private parseOr(): NativeViewPrimitive {
    let left = this.parseAnd()
    while (this.peek().kind === 'op' && this.peek().value === '||') {
      this.consume()
      const right = this.parseAnd()
      left = toBool(left) ? left : right
    }
    return left
  }

  private parseAnd(): NativeViewPrimitive {
    let left = this.parseEquality()
    while (this.peek().kind === 'op' && this.peek().value === '&&') {
      this.consume()
      const right = this.parseEquality()
      left = toBool(left) ? right : left
    }
    return left
  }

  private parseEquality(): NativeViewPrimitive {
    let left = this.parseCompare()
    while (this.peek().kind === 'op' && (this.peek().value === '==' || this.peek().value === '!=')) {
      const op = this.consume().value
      const right = this.parseCompare()
      left = op === '==' ? left === right : left !== right
    }
    return left
  }

  private parseCompare(): NativeViewPrimitive {
    let left = this.parseAdd()
    while (this.peek().kind === 'op' && ['<', '<=', '>', '>='].includes(this.peek().value)) {
      const op = this.consume().value
      const right = this.parseAdd()
      const l = toNum(left)
      const r = toNum(right)
      if (op === '<') left = l < r
      else if (op === '<=') left = l <= r
      else if (op === '>') left = l > r
      else left = l >= r
    }
    return left
  }

  private parseAdd(): NativeViewPrimitive {
    let left = this.parseMul()
    while (this.peek().kind === 'op' && (this.peek().value === '+' || this.peek().value === '-')) {
      const op = this.consume().value
      const right = this.parseMul()
      if (op === '+') {
        left = typeof left === 'string' || typeof right === 'string'
          ? `${left ?? ''}${right ?? ''}`
          : toNum(left) + toNum(right)
      } else {
        left = toNum(left) - toNum(right)
      }
    }
    return left
  }

  private parseMul(): NativeViewPrimitive {
    let left = this.parsePow()
    while (this.peek().kind === 'op' && ['*', '/', '%'].includes(this.peek().value)) {
      const op = this.consume().value
      const right = this.parsePow()
      const l = toNum(left)
      const r = toNum(right)
      if (op === '*') left = l * r
      else if (op === '/') left = r === 0 ? 0 : l / r
      else left = r === 0 ? 0 : l % r
    }
    return left
  }

  private parsePow(): NativeViewPrimitive {
    const left = this.parseUnary()
    if (this.peek().kind === 'op' && this.peek().value === '**') {
      this.consume()
      const right = this.parsePow()
      return Math.pow(toNum(left), toNum(right))
    }
    return left
  }

  private parseUnary(): NativeViewPrimitive {
    if (this.peek().kind === 'op' && (this.peek().value === '-' || this.peek().value === '!' || this.peek().value === '+')) {
      const op = this.consume().value
      const value = this.parseUnary()
      if (op === '-') return -toNum(value)
      if (op === '+') return toNum(value)
      return !toBool(value)
    }
    return this.parsePrimary()
  }

  private parsePrimary(): NativeViewPrimitive {
    const token = this.peek()
    if (token.kind === 'number') {
      this.consume()
      return Number(token.value)
    }
    if (token.kind === 'string') {
      this.consume()
      return token.value
    }
    if (token.kind === 'ident') {
      this.consume()
      if (token.value === 'true') return true
      if (token.value === 'false') return false
      if (token.value === 'null') return null
      if (this.peek().kind === 'punct' && this.peek().value === '(') {
        this.consume()
        const args: NativeViewPrimitive[] = []
        if (!(this.peek().kind === 'punct' && this.peek().value === ')')) {
          while (true) {
            args.push(this.parseTernary())
            if (this.peek().kind === 'punct' && this.peek().value === ',') {
              this.consume()
              continue
            }
            break
          }
        }
        if (this.peek().kind !== 'punct' || this.peek().value !== ')') throw new Error('expected )')
        this.consume()
        return callBuiltin(token.value, args)
      }
      if (BLOCKED_KEYS.has(token.value) || !Object.prototype.hasOwnProperty.call(this.state, token.value)) {
        return null
      }
      return this.state[token.value]
    }
    if (token.kind === 'punct' && token.value === '(') {
      this.consume()
      const inner = this.parseTernary()
      if (this.peek().kind !== 'punct' || this.peek().value !== ')') throw new Error('expected )')
      this.consume()
      return inner
    }
    throw new Error('unexpected token')
  }
}

export function evaluateNativeExpr(expr: string, state: NativeViewState): NativeViewPrimitive | undefined {
  const tokens = tokenize(expr.trim())
  if (!tokens) return undefined
  return new Parser(tokens, state).parse()
}

export function interpolateNativeText(template: string, state: NativeViewState): string {
  if (!template.includes('{{')) return template
  return template.replace(/\{\{([\s\S]*?)\}\}/g, (raw, expr: string) => {
    const evaluated = evaluateNativeExpr(expr, state)
    if (evaluated === undefined || evaluated === null) return ''
    if (typeof evaluated === 'number') {
      return Number.isInteger(evaluated) ? String(evaluated) : String(Math.round(evaluated * 100) / 100)
    }
    return String(evaluated)
  })
}

export function evaluateNativeNumber(value: number | string, state: NativeViewState): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0
  const trimmed = value.trim()
  const unwrapped = trimmed.startsWith('{{') && trimmed.endsWith('}}') ? trimmed.slice(2, -2) : trimmed
  const evaluated = evaluateNativeExpr(unwrapped, state)
  return evaluated === undefined ? 0 : toNum(evaluated)
}

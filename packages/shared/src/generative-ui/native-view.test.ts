import { describe, expect, it } from 'vitest'
import { evaluateNativeExpr, evaluateNativeNumber, interpolateNativeText } from './native-view-expr'
import { parseNativeViewSpec, parsePartialNativeViewInput, validateNativeViewSpec } from './native-view'

describe('native-view expression evaluator', () => {
  it('evaluates arithmetic, ternaries, and formatting builtins safely', () => {
    const state = { principal: 1000, rate: 10, years: 2, pro: true }
    expect(evaluateNativeExpr('principal * pow(1 + rate / 100, years)', state)).toBeCloseTo(1210, 6)
    expect(evaluateNativeExpr('pro ? "Pro" : "Free"', state)).toBe('Pro')
    expect(interpolateNativeText('Total: {{ formatCurrency(principal * pow(1 + rate / 100, years)) }}', state)).toBe('Total: $1,210')
    expect(interpolateNativeText('Rate: {{ formatPercent(rate / 100, 1) }}', state)).toBe('Rate: 10.0%')
    expect(evaluateNativeNumber('{{ clamp(rate, 0, 5) }}', state)).toBe(5)
  })

  it('blocks prototype traversal and handles invalid syntax gracefully', () => {
    expect(evaluateNativeExpr('constructor', {})).toBeNull()
    expect(evaluateNativeExpr('__proto__', {})).toBeNull()
    expect(evaluateNativeExpr('1 +', {})).toBeUndefined()
    expect(interpolateNativeText('Bad: {{ 1 / 0 }}', {})).toBe('Bad: 0')
  })
})

describe('native-view schema validation and partial streaming parse', () => {
  it('validates a declarative interactive spec and rejects empty or invalid specs', () => {
    const valid = validateNativeViewSpec({
      state: { years: 10, annual: true },
      children: [
        { type: 'metric', label: 'Years', value: '{{ years }}' },
        { type: 'slider', label: 'Years', bind: 'years', min: 1, max: 30 },
        { type: 'button', label: 'Ask', action: { type: 'sendPrompt', text: 'Compare {{ years }} years' } },
      ],
    })
    expect(valid.error).toBeUndefined()
    expect(valid.spec?.children).toHaveLength(3)

    expect(validateNativeViewSpec({}).error).toMatch(/children/)
    expect(validateNativeViewSpec({ children: [{ type: 'unknown' }] }).error).toMatch(/no valid nodes/)
  })

  it('ignores unknown node types during lenient parse without crashing', () => {
    const parsed = parseNativeViewSpec({
      children: [
        { type: 'future_widget', foo: 1 },
        { type: 'text', value: 'Visible' },
      ],
    })
    expect(parsed?.children).toEqual([{ type: 'text', value: 'Visible' }])
  })

  it('extracts completed nodes and state from a partially streamed tool input', () => {
    const partial = '{"title":"loan_calc","template":"@native/ui/view","data":{"state":{"years":15},"children":[{"type":"metric","label":"Years","value":"{{ years }}"},{"type":"slider","label":"Years","bind":"years","min":1,"max":30},{"type":"text","value":"trun'
    const extracted = parsePartialNativeViewInput(partial)
    expect(extracted?.title).toBe('loan_calc')
    expect(extracted?.view.state).toEqual({ years: 15 })
    expect(extracted?.view.children).toHaveLength(2)
  })
})

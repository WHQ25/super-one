export interface InputValidationIssue {
  path: string
  message: string
}

export interface InputValidationResult {
  ok: boolean
  issues: InputValidationIssue[]
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function matchesType(value: unknown, expected: string): boolean {
  switch (expected) {
    case 'string':
      return typeof value === 'string'
    case 'number':
      return typeof value === 'number' && Number.isFinite(value)
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value)
    case 'boolean':
      return typeof value === 'boolean'
    case 'array':
      return Array.isArray(value)
    case 'object':
      return isPlainObject(value)
    case 'null':
      return value === null
    default:
      return true
  }
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (typeof a !== typeof b || a === null || b === null) return false
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, idx) => deepEqual(item, b[idx]))
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keysA = Object.keys(a)
    const keysB = Object.keys(b)
    return keysA.length === keysB.length && keysA.every((key) => key in b && deepEqual(a[key], b[key]))
  }
  return false
}

function validateValue(
  value: unknown,
  schema: Record<string, unknown>,
  path: string,
  issues: InputValidationIssue[],
): void {
  if (Array.isArray(schema.enum)) {
    if (!schema.enum.some((candidate) => deepEqual(value, candidate))) {
      issues.push({ path: path || '$', message: `must be one of ${JSON.stringify(schema.enum)}` })
      return
    }
  }

  const schemaType = schema.type
  if (typeof schemaType === 'string') {
    if (!matchesType(value, schemaType)) {
      issues.push({ path: path || '$', message: `expected ${schemaType}` })
      return
    }
  } else if (Array.isArray(schemaType)) {
    const allowed = schemaType.filter((item): item is string => typeof item === 'string')
    if (allowed.length > 0 && !allowed.some((candidate) => matchesType(value, candidate))) {
      issues.push({ path: path || '$', message: `expected one of ${allowed.join(' | ')}` })
      return
    }
  }

  if (isPlainObject(value)) {
    const properties = isPlainObject(schema.properties) ? schema.properties : undefined
    if (Array.isArray(schema.required)) {
      for (const req of schema.required) {
        if (typeof req === 'string' && !(req in value)) {
          issues.push({ path: path ? `${path}.${req}` : req, message: 'required field is missing' })
        }
      }
    }
    if (properties) {
      for (const [key, propSchema] of Object.entries(properties)) {
        if (!(key in value)) continue
        if (isPlainObject(propSchema)) {
          validateValue(value[key], propSchema, path ? `${path}.${key}` : key, issues)
        }
      }
    }
  }

  if (Array.isArray(value) && isPlainObject(schema.items)) {
    value.forEach((item, index) => {
      validateValue(item, schema.items as Record<string, unknown>, `${path}[${index}]`, issues)
    })
  }
}

export function validateToolInput(
  schema: Record<string, unknown>,
  input: Record<string, unknown>,
): InputValidationResult {
  const issues: InputValidationIssue[] = []
  validateValue(input, schema, '', issues)
  return { ok: issues.length === 0, issues }
}

export function formatValidationIssues(issues: readonly InputValidationIssue[]): string {
  return issues.map((issue) => `${issue.path}: ${issue.message}`).join('; ')
}

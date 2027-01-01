import semver from 'semver'
import type {
  BotBehaviorDependencySpec,
  BotBehaviorForkProvenance,
  BotBehaviorResolutionError,
  BotBehaviorVersionSelector,
  BotPipelineDeclaration,
  BotPipelineEventEdit,
  BotPipelineEventOverride,
  BotPipelineEventType,
  BotPipelineManifest,
  BotPipelineStep,
} from '@superone/shared/bot-program'
import {
  BOT_PIPELINE_EVENT_TYPES,
  flattenPipelineNodes,
  isBotPipelineEventType,
  isPipelineParallel,
  normalizePipelineNode,
} from '@superone/shared/bot-program'
import { canonicalJson } from './behavior-catalog'

const BEHAVIOR_ID_RE = /^[\p{L}\p{N}_-][\p{L}\p{N}_.-]*$/u
const EXACT_VERSION_RE = /^(\d+)\.(\d+)\.(\d+)$/
const CARET_VERSION_RE = /^\^(\d+)\.(\d+)\.(\d+)$/

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function isValidBehaviorId(id: string): boolean {
  if (!id || id === '.' || id === '..' || id.startsWith('.') || id.includes('/') || id.includes('\\')) return false
  return BEHAVIOR_ID_RE.test(id)
}

export function parseVersionSelector(
  raw: unknown,
): { ok: true; kind: 'latest' | 'caret' | 'exact'; normalized: BotBehaviorVersionSelector } | { ok: false; error: string } {
  if (typeof raw !== 'string') return { ok: false, error: 'Version selector must be a string.' }
  const trimmed = raw.trim()
  if (trimmed === 'latest') return { ok: true, kind: 'latest', normalized: 'latest' }
  const caret = CARET_VERSION_RE.exec(trimmed)
  if (caret && semver.valid(`${caret[1]}.${caret[2]}.${caret[3]}`)) {
    return { ok: true, kind: 'caret', normalized: trimmed }
  }
  const exact = EXACT_VERSION_RE.exec(trimmed)
  if (exact && semver.valid(trimmed)) {
    return { ok: true, kind: 'exact', normalized: trimmed }
  }
  return { ok: false, error: `Unsupported version selector "${raw}". Use "latest", "^x.y.z", or "x.y.z".` }
}

export function matchesVersionSelector(version: string, selector: BotBehaviorVersionSelector): boolean {
  if (!semver.valid(version) || semver.prerelease(version)) return false
  const parsed = parseVersionSelector(selector)
  if (!parsed.ok) return false
  if (parsed.kind === 'latest') return true
  if (parsed.kind === 'exact') return version === parsed.normalized
  return semver.satisfies(version, parsed.normalized, { includePrerelease: false })
}

export function clonePipelineSteps(steps: BotPipelineStep[]): BotPipelineStep[] {
  return steps.map((step) => {
    if (isPipelineParallel(step)) {
      return { parallel: step.parallel.map((branch) => clonePipelineSteps(branch)) }
    }
    if (typeof step === 'string') return step
    return { ...step }
  })
}

export function validatePipelineStepList(
  rawList: unknown,
  eventType: BotPipelineEventType,
  seenIds: Set<string>,
  depth = 0,
): { ok: true; value: BotPipelineStep[] } | { ok: false; error: BotBehaviorResolutionError } {
  if (!Array.isArray(rawList)) {
    return {
      ok: false,
      error: {
        code: 'invalid_pipeline',
        eventType,
        message: `pipeline.json "${eventType}" must be an array.`,
      },
    }
  }
  if (depth > 16) {
    return {
      ok: false,
      error: {
        code: 'invalid_pipeline',
        eventType,
        message: `pipeline.json "${eventType}" exceeds maximum nesting depth.`,
      },
    }
  }
  const out: BotPipelineStep[] = []
  for (let i = 0; i < rawList.length; i += 1) {
    const item = rawList[i]
    if (typeof item === 'string') {
      const id = item.trim()
      if (!isValidBehaviorId(id)) {
        return {
          ok: false,
          error: {
            code: 'invalid_path',
            eventType,
            behaviorId: id || String(item),
            message: `pipeline.json "${eventType}" step ids must be non-empty.`,
          },
        }
      }
      if (seenIds.has(id)) {
        return {
          ok: false,
          error: {
            code: 'invalid_pipeline',
            eventType,
            behaviorId: id,
            message: `Duplicate behavior id "${id}" in "${eventType}".`,
          },
        }
      }
      seenIds.add(id)
      out.push(id)
      continue
    }
    if (!isPlainRecord(item)) {
      return {
        ok: false,
        error: {
          code: 'invalid_pipeline',
          eventType,
          message: `pipeline.json "${eventType}" steps must be strings or objects.`,
        },
      }
    }
    if ('parallel' in item) {
      if (i !== rawList.length - 1) {
        return {
          ok: false,
          error: {
            code: 'invalid_pipeline',
            eventType,
            message: `pipeline.json "${eventType}" parallel block must be the last item in its array.`,
          },
        }
      }
      if (!Array.isArray(item.parallel) || item.parallel.length === 0) {
        return {
          ok: false,
          error: {
            code: 'invalid_pipeline',
            eventType,
            message: `pipeline.json "${eventType}" parallel must be a non-empty array of branch arrays.`,
          },
        }
      }
      const branches: BotPipelineStep[][] = []
      for (const rawBranch of item.parallel) {
        const parsed = validatePipelineStepList(rawBranch, eventType, seenIds, depth + 1)
        if (!parsed.ok) return parsed
        if (parsed.value.length > 0) branches.push(parsed.value)
      }
      if (branches.length > 0) out.push({ parallel: branches })
      continue
    }
    const id = typeof item.id === 'string' ? item.id.trim() : ''
    if (!isValidBehaviorId(id)) {
      return {
        ok: false,
        error: {
          code: 'invalid_path',
          eventType,
          behaviorId: id || String(item.id ?? ''),
          message: `pipeline.json "${eventType}" step objects require non-empty id.`,
        },
      }
    }
    if (seenIds.has(id)) {
      return {
        ok: false,
        error: {
          code: 'invalid_pipeline',
          eventType,
          behaviorId: id,
          message: `Duplicate behavior id "${id}" in "${eventType}".`,
        },
      }
    }
    if (item.enabled !== undefined && typeof item.enabled !== 'boolean') {
      return {
        ok: false,
        error: {
          code: 'invalid_pipeline',
          eventType,
          behaviorId: id,
          message: `pipeline.json node "${id}" enabled must be a boolean.`,
        },
      }
    }
    seenIds.add(id)
    out.push(item.enabled === false ? { id, enabled: false } : id)
  }
  return { ok: true, value: out }
}

function validateProvenance(
  raw: unknown,
  behaviorId: string,
): { ok: true; value: BotBehaviorForkProvenance } | { ok: false; error: BotBehaviorResolutionError } {
  if (!isPlainRecord(raw)) {
    return {
      ok: false,
      error: {
        code: 'invalid_declaration',
        behaviorId,
        message: `Dependency "${behaviorId}" provenance must be an object.`,
      },
    }
  }
  const upstreamId = typeof raw.upstreamId === 'string' ? raw.upstreamId.trim() : ''
  const upstreamVersion = typeof raw.upstreamVersion === 'string' ? raw.upstreamVersion.trim() : ''
  const upstreamDigest = typeof raw.upstreamDigest === 'string' ? raw.upstreamDigest.trim() : ''
  if (!upstreamId || !semver.valid(upstreamVersion) || !/^[a-f0-9]{64}$/i.test(upstreamDigest)) {
    return {
      ok: false,
      error: {
        code: 'invalid_declaration',
        behaviorId,
        message: `Dependency "${behaviorId}" provenance requires valid upstreamId, upstreamVersion, and sha256 upstreamDigest.`,
      },
    }
  }
  const forkedAt = typeof raw.forkedAt === 'string' && raw.forkedAt.trim() ? raw.forkedAt.trim() : undefined
  return {
    ok: true,
    value: {
      upstreamId,
      upstreamVersion,
      upstreamDigest: upstreamDigest.toLowerCase(),
      ...(forkedAt ? { forkedAt } : {}),
    },
  }
}

export function validatePipelineDeclaration(
  raw: unknown,
): { ok: true; value: BotPipelineDeclaration } | { ok: false; error: BotBehaviorResolutionError } {
  if (!isPlainRecord(raw)) {
    return { ok: false, error: { code: 'invalid_declaration', message: 'pipeline.json must be a JSON object.' } }
  }
  if (raw.schemaVersion !== 2) {
    return { ok: false, error: { code: 'invalid_declaration', message: 'Declaration requires schemaVersion: 2.' } }
  }
  const allowedTopKeys = new Set(['schemaVersion', 'extends', 'dependencies', 'events'])
  for (const key of Object.keys(raw)) {
    if (!allowedTopKeys.has(key)) {
      return { ok: false, error: { code: 'invalid_declaration', message: `Unknown top-level declaration key "${key}".` } }
    }
  }

  let extendsRef: BotPipelineDeclaration['extends'] = null
  if (raw.extends !== null && raw.extends !== undefined) {
    if (!isPlainRecord(raw.extends)) {
      return { ok: false, error: { code: 'invalid_declaration', message: 'Declaration "extends" must be an object or null.' } }
    }
    const baseId = typeof raw.extends.id === 'string' ? raw.extends.id.trim() : ''
    if (!baseId) {
      return { ok: false, error: { code: 'invalid_declaration', message: 'Declaration "extends.id" must be a non-empty string.' } }
    }
    const parsedSel = parseVersionSelector(raw.extends.version)
    if (!parsedSel.ok) {
      return {
        ok: false,
        error: {
          code: 'invalid_selector',
          behaviorId: baseId,
          requirement: String(raw.extends.version ?? ''),
          message: `Base "${baseId}": ${parsedSel.error}`,
        },
      }
    }
    extendsRef = { id: baseId, version: parsedSel.normalized }
  }

  const dependencies: Record<string, BotBehaviorDependencySpec> = {}
  if (raw.dependencies !== undefined) {
    if (!isPlainRecord(raw.dependencies)) {
      return { ok: false, error: { code: 'invalid_declaration', message: 'Declaration "dependencies" must be an object.' } }
    }
    for (const [id, spec] of Object.entries(raw.dependencies)) {
      if (!isValidBehaviorId(id)) {
        return { ok: false, error: { code: 'invalid_path', behaviorId: id, message: `Invalid dependency behavior id "${id}".` } }
      }
      if (!isPlainRecord(spec)) {
        return { ok: false, error: { code: 'invalid_declaration', behaviorId: id, message: `Dependency "${id}" must be an object.` } }
      }
      if (spec.source === 'builtin') {
        const parsedSel = parseVersionSelector(spec.version)
        if (!parsedSel.ok) {
          return {
            ok: false,
            error: {
              code: 'invalid_selector',
              behaviorId: id,
              requirement: String(spec.version ?? ''),
              message: `Dependency "${id}": ${parsedSel.error}`,
            },
          }
        }
        const catalogId = typeof spec.catalogId === 'string' && spec.catalogId.trim() ? spec.catalogId.trim() : undefined
        if (catalogId !== undefined && !isValidBehaviorId(catalogId)) {
          return { ok: false, error: { code: 'invalid_path', behaviorId: id, message: `Dependency "${id}" has invalid catalogId "${catalogId}".` } }
        }
        dependencies[id] = { source: 'builtin', version: parsedSel.normalized, ...(catalogId ? { catalogId } : {}) }
      } else if (spec.source === 'local') {
        if (spec.provenance !== undefined) {
          const prov = validateProvenance(spec.provenance, id)
          if (!prov.ok) return prov
          dependencies[id] = { source: 'local', provenance: prov.value }
        } else {
          dependencies[id] = { source: 'local' }
        }
      } else {
        return { ok: false, error: { code: 'invalid_declaration', behaviorId: id, message: `Dependency "${id}" source must be "builtin" or "local".` } }
      }
    }
  }

  const events: Partial<Record<BotPipelineEventType, BotPipelineEventOverride>> = {}
  if (raw.events !== undefined) {
    if (!isPlainRecord(raw.events)) {
      return { ok: false, error: { code: 'invalid_declaration', message: 'Declaration "events" must be an object.' } }
    }
    for (const [key, override] of Object.entries(raw.events)) {
      if (key === 'message') {
        return {
          ok: false,
          error: {
            code: 'invalid_declaration',
            message: 'pipeline.json uses unsupported legacy event key "message". Replace it with "message_received".',
          },
        }
      }
      if (!isBotPipelineEventType(key)) {
        return { ok: false, error: { code: 'invalid_declaration', message: `pipeline.json contains unknown event key "${key}".` } }
      }
      if (!isPlainRecord(override)) {
        return {
          ok: false,
          error: {
            code: 'invalid_declaration',
            eventType: key,
            message: `Event override "${key}" must be an object with "edits" or "replace".`,
          },
        }
      }
      const hasEdits = 'edits' in override
      const hasReplace = 'replace' in override
      if (hasEdits === hasReplace) {
        return {
          ok: false,
          error: {
            code: 'ambiguous_edit',
            eventType: key,
            message: `Event override "${key}" must specify exactly one of "edits" or "replace".`,
          },
        }
      }
      if (hasReplace) {
        const parsedSteps = validatePipelineStepList(override.replace, key, new Set<string>())
        if (!parsedSteps.ok) return parsedSteps
        events[key] = { replace: parsedSteps.value }
      } else {
        if (!Array.isArray(override.edits)) {
          return { ok: false, error: { code: 'invalid_declaration', eventType: key, message: `Event override "${key}.edits" must be an array.` } }
        }
        const parsedEdits: BotPipelineEventEdit[] = []
        for (const rawEdit of override.edits) {
          if (!isPlainRecord(rawEdit)) {
            return { ok: false, error: { code: 'ambiguous_edit', eventType: key, message: `Each edit in "${key}.edits" must be an object.` } }
          }
          const hasBefore = 'before' in rawEdit
          const hasAfter = 'after' in rawEdit
          const hasSetEnabled = 'setEnabled' in rawEdit
          if (Number(hasBefore) + Number(hasAfter) + Number(hasSetEnabled) !== 1) {
            return {
              ok: false,
              error: {
                code: 'ambiguous_edit',
                eventType: key,
                message: `Each edit in "${key}.edits" must specify exactly one of "before", "after", or "setEnabled".`,
              },
            }
          }
          if (hasBefore || hasAfter) {
            const anchorRaw = hasBefore ? rawEdit.before : rawEdit.after
            const anchor = typeof anchorRaw === 'string' ? anchorRaw.trim() : ''
            if (!isValidBehaviorId(anchor)) {
              return { ok: false, error: { code: 'invalid_path', eventType: key, behaviorId: anchor, message: `Edit anchor in "${key}" must be a valid behavior id.` } }
            }
            if (!('insert' in rawEdit)) {
              return { ok: false, error: { code: 'ambiguous_edit', eventType: key, behaviorId: anchor, message: `Edit in "${key}" for anchor "${anchor}" requires "insert".` } }
            }
            const parsedInsert = validatePipelineStepList([rawEdit.insert], key, new Set<string>())
            if (!parsedInsert.ok) return parsedInsert
            parsedEdits.push(hasBefore ? { before: anchor, insert: parsedInsert.value[0]! } : { after: anchor, insert: parsedInsert.value[0]! })
          } else {
            const target = typeof rawEdit.setEnabled === 'string' ? rawEdit.setEnabled.trim() : ''
            if (!isValidBehaviorId(target)) {
              return { ok: false, error: { code: 'invalid_path', eventType: key, behaviorId: target, message: `setEnabled target in "${key}" must be a valid behavior id.` } }
            }
            if (typeof rawEdit.enabled !== 'boolean') {
              return { ok: false, error: { code: 'ambiguous_edit', eventType: key, behaviorId: target, message: `setEnabled edit for "${target}" in "${key}" requires a boolean "enabled".` } }
            }
            parsedEdits.push({ setEnabled: target, enabled: rawEdit.enabled })
          }
        }
        events[key] = { edits: parsedEdits }
      }
    }
  }

  return {
    ok: true,
    value: {
      schemaVersion: 2,
      extends: extendsRef,
      ...(Object.keys(dependencies).length > 0 ? { dependencies } : {}),
      ...(Object.keys(events).length > 0 ? { events } : {}),
    },
  }
}

function applySingleEdit(
  steps: BotPipelineStep[],
  edit: BotPipelineEventEdit,
  eventType: BotPipelineEventType,
): { ok: true; value: BotPipelineStep[] } | { ok: false; error: BotBehaviorResolutionError } {
  const anchor = 'before' in edit ? edit.before : 'after' in edit ? edit.after : edit.setEnabled
  let matches = 0
  const visit = (list: BotPipelineStep[]): BotPipelineStep[] => {
    const out: BotPipelineStep[] = []
    for (const step of list) {
      if (isPipelineParallel(step)) {
        out.push({ parallel: step.parallel.map((branch) => visit(branch)) })
        continue
      }
      const node = normalizePipelineNode(step)
      if (node.id === anchor) {
        matches += 1
        if ('before' in edit) {
          out.push(clonePipelineSteps([edit.insert])[0]!)
          out.push(step)
        } else if ('after' in edit) {
          out.push(step)
          out.push(clonePipelineSteps([edit.insert])[0]!)
        } else {
          out.push(edit.enabled ? node.id : { id: node.id, enabled: false })
        }
      } else {
        out.push(step)
      }
    }
    return out
  }
  const next = visit(steps)
  if (matches === 0) {
    return {
      ok: false,
      error: {
        code: 'missing_anchor',
        eventType,
        behaviorId: anchor,
        requirement: 'before' in edit ? `before:${anchor}` : 'after' in edit ? `after:${anchor}` : `setEnabled:${anchor}`,
        message: `Anchor behavior "${anchor}" was not found in event "${eventType}".`,
      },
    }
  }
  if (matches > 1) {
    return {
      ok: false,
      error: {
        code: 'ambiguous_edit',
        eventType,
        behaviorId: anchor,
        message: `Anchor behavior "${anchor}" matched multiple nodes in event "${eventType}".`,
      },
    }
  }
  const validated = validatePipelineStepList(next, eventType, new Set<string>())
  if (!validated.ok) return validated
  return { ok: true, value: validated.value }
}

export function applyPipelineEventEdits(
  baseSteps: BotPipelineStep[],
  edits: BotPipelineEventEdit[],
  eventType: BotPipelineEventType,
): { ok: true; value: BotPipelineStep[] } | { ok: false; error: BotBehaviorResolutionError } {
  let current = clonePipelineSteps(baseSteps)
  for (const edit of edits) {
    const applied = applySingleEdit(current, edit, eventType)
    if (!applied.ok) return applied
    current = applied.value
  }
  return { ok: true, value: current }
}

export function normalizeEffectivePipelineSemantics(manifest: BotPipelineManifest): Record<BotPipelineEventType, BotPipelineStep[]> {
  const out = {} as Record<BotPipelineEventType, BotPipelineStep[]>
  for (const eventType of BOT_PIPELINE_EVENT_TYPES) {
    out[eventType] = manifest[eventType] ?? []
  }
  return out
}

export function effectivePipelinesSemanticallyEqual(a: BotPipelineManifest, b: BotPipelineManifest): boolean {
  return canonicalJson(normalizeEffectivePipelineSemantics(a)) === canonicalJson(normalizeEffectivePipelineSemantics(b))
}

export function inferPipelineEventOverride(
  eventType: BotPipelineEventType,
  baselineSteps: BotPipelineStep[] | undefined,
  targetSteps: BotPipelineStep[] | undefined,
): { kind: 'inherit' } | { kind: 'edits'; override: BotPipelineEventOverride } | { kind: 'replace'; override: BotPipelineEventOverride } {
  const base = baselineSteps ?? []
  const target = targetSteps ?? []
  if (canonicalJson(base) === canonicalJson(target)) return { kind: 'inherit' }
  if (target.length === 0) return { kind: 'replace', override: { replace: [] } }

  if (base.some(isPipelineParallel) || target.some(isPipelineParallel)) {
    const baseFlat = flattenPipelineNodes(base)
    const targetFlat = flattenPipelineNodes(target)
    if (baseFlat.length === targetFlat.length && baseFlat.every((node, idx) => node.id === targetFlat[idx]!.id)) {
      const edits: BotPipelineEventEdit[] = []
      for (let i = 0; i < baseFlat.length; i += 1) {
        const bEnabled = baseFlat[i]!.enabled !== false
        const tEnabled = targetFlat[i]!.enabled !== false
        if (bEnabled !== tEnabled) edits.push({ setEnabled: baseFlat[i]!.id, enabled: tEnabled })
      }
      if (edits.length > 0) {
        const check = applyPipelineEventEdits(base, edits, eventType)
        if (check.ok && canonicalJson(check.value) === canonicalJson(target)) {
          return { kind: 'edits', override: { edits } }
        }
      }
    }
    return { kind: 'replace', override: { replace: target } }
  }

  const baseNodes = base.map((s) => normalizePipelineNode(s as string | { id: string; enabled?: boolean }))
  const targetNodes = target.map((s) => normalizePipelineNode(s as string | { id: string; enabled?: boolean }))
  const baseIds = baseNodes.map((n) => n.id)
  const targetIds = targetNodes.map((n) => n.id)

  let bIdx = 0
  for (const tid of targetIds) {
    if (bIdx < baseIds.length && baseIds[bIdx] === tid) bIdx += 1
  }
  if (!(bIdx === baseIds.length && baseIds.length > 0)) {
    return { kind: 'replace', override: { replace: target } }
  }

  const baseSet = new Set(baseIds)
  const edits: BotPipelineEventEdit[] = []
  let prevAnchor: string | null = null
  const pendingBeforeFirst: BotPipelineStep[] = []
  for (const node of targetNodes) {
    if (baseSet.has(node.id)) {
      for (const step of pendingBeforeFirst) edits.push({ before: node.id, insert: step })
      pendingBeforeFirst.length = 0
      const orig = baseNodes.find((b) => b.id === node.id)!
      if ((orig.enabled !== false) !== (node.enabled !== false)) {
        edits.push({ setEnabled: node.id, enabled: node.enabled !== false })
      }
      prevAnchor = node.id
    } else {
      const step: BotPipelineStep = node.enabled === false ? { id: node.id, enabled: false } : node.id
      if (prevAnchor === null) pendingBeforeFirst.push(step)
      else {
        edits.push({ after: prevAnchor, insert: step })
        prevAnchor = node.id
      }
    }
  }
  if (pendingBeforeFirst.length > 0) return { kind: 'replace', override: { replace: target } }

  const verified = applyPipelineEventEdits(base, edits, eventType)
  if (verified.ok && canonicalJson(verified.value) === canonicalJson(target)) {
    return { kind: 'edits', override: { edits } }
  }
  return { kind: 'replace', override: { replace: target } }
}

import semver from 'semver'
import type {
  BotBehaviorBlockedUpgrade,
  BotBehaviorCatalog,
  BotBehaviorCatalogEntry,
  BotBehaviorDependencySpec,
  BotBehaviorForkProvenance,
  BotBehaviorLockedDependency,
  BotBehaviorReleaseLock,
  BotBehaviorResolutionError,
  BotBehaviorUserConstraint,
  BotBehaviorVersionSelector,
  BotPipelineBaseCatalogEntry,
  BotPipelineDeclaration,
  BotPipelineEventType,
  BotPipelineInput,
  BotPipelineManifest,
  BotPipelineStep,
} from '@superone/shared/bot-program'
import {
  BOT_PIPELINE_EVENT_TYPES,
  flattenPipelineNodes,
  isBotPipelineEventType,
  isPipelineDeclaration,
  isPipelineParallel,
  normalizePipelineNode,
} from '@superone/shared/bot-program'
import {
  BOT_DECLARATION_FILE,
  BOT_LOCK_FILE,
  compareCodeUnits,
  computeBaseDigest,
  computeCatalogDigest,
  computeFilesDigest,
  computePipelineDigest,
  isValidCatalogRelativePath,
  verifyCatalogIntegrity,
} from './behavior-catalog'
import {
  applyPipelineEventEdits,
  clonePipelineSteps,
  isValidBehaviorId,
  matchesVersionSelector,
  validatePipelineDeclaration,
  validatePipelineStepList,
} from './behavior-declaration'

export {
  applyPipelineEventEdits,
  isValidBehaviorId,
  matchesVersionSelector,
  parseVersionSelector,
  validatePipelineDeclaration,
} from './behavior-declaration'

function collectEnabledOrderedPairs(steps: BotPipelineStep[]): Array<[string, string]> {
  const pairs: Array<[string, string]> = []
  const walk = (list: BotPipelineStep[], upstream: string[]): void => {
    const current = [...upstream]
    for (const step of list) {
      if (isPipelineParallel(step)) {
        for (const branch of step.parallel) walk(branch, current)
        return
      }
      const node = normalizePipelineNode(step)
      if (node.enabled === false) continue
      for (const prev of current) pairs.push([prev, node.id])
      current.push(node.id)
    }
  }
  walk(steps, [])
  return pairs
}

function mergeCatalogs(
  primary: BotBehaviorCatalog,
  retained?: Partial<BotBehaviorCatalog>,
): { ok: true; catalog: BotBehaviorCatalog } | { ok: false; error: BotBehaviorResolutionError } {
  const primaryCheck = verifyCatalogIntegrity(primary)
  if (!primaryCheck.ok) {
    return {
      ok: false,
      error: {
        code: 'integrity_mismatch',
        message: primaryCheck.errors.join(' '),
      },
    }
  }

  if (retained) {
    const retainedCatalog: BotBehaviorCatalog = {
      hostApiVersion: retained.hostApiVersion ?? primary.hostApiVersion,
      bases: retained.bases ?? [],
      behaviors: retained.behaviors ?? [],
    }
    const retainedCheck = verifyCatalogIntegrity(retainedCatalog)
    if (!retainedCheck.ok) {
      return {
        ok: false,
        error: {
          code: 'integrity_mismatch',
          message: retainedCheck.errors.join(' '),
        },
      }
    }
  }

  const bases = new Map<string, BotPipelineBaseCatalogEntry>()
  const behaviors = new Map<string, BotBehaviorCatalogEntry>()
  for (const base of primary.bases) bases.set(`${base.id}@${base.version}`, base)
  for (const behavior of primary.behaviors) behaviors.set(`${behavior.id}@${behavior.version}`, behavior)

  for (const base of retained?.bases ?? []) {
    const key = `${base.id}@${base.version}`
    const existing = bases.get(key)
    if (existing && existing.digest !== base.digest) {
      return {
        ok: false,
        error: {
          code: 'integrity_mismatch',
          behaviorId: base.id,
          requirement: base.version,
          message: `Retained base "${key}" digest disagrees with bundled catalog.`,
        },
      }
    }
    if (!existing) bases.set(key, base)
  }
  for (const behavior of retained?.behaviors ?? []) {
    const key = `${behavior.id}@${behavior.version}`
    const existing = behaviors.get(key)
    if (existing && existing.digest !== behavior.digest) {
      return {
        ok: false,
        error: {
          code: 'integrity_mismatch',
          behaviorId: behavior.id,
          requirement: behavior.version,
          message: `Retained behavior "${key}" digest disagrees with bundled catalog.`,
        },
      }
    }
    if (!existing) behaviors.set(key, behavior)
  }

  const merged: BotBehaviorCatalog = {
    hostApiVersion: primary.hostApiVersion,
    bases: [...bases.values()],
    behaviors: [...behaviors.values()],
  }
  const integrity = verifyCatalogIntegrity(merged)
  if (!integrity.ok) {
    return { ok: false, error: { code: 'integrity_mismatch', message: integrity.errors.join(' ') } }
  }
  return { ok: true, catalog: merged }
}

function validateLocalFiles(
  localFiles: Record<string, Record<string, string>>,
): { ok: true } | { ok: false; error: BotBehaviorResolutionError } {
  for (const id of Object.keys(localFiles).sort(compareCodeUnits)) {
    const files = localFiles[id]!
    if (!isValidBehaviorId(id)) {
      return { ok: false, error: { code: 'invalid_path', behaviorId: id, message: `Invalid local behavior directory id "${id}".` } }
    }
    for (const relPath of Object.keys(files).sort(compareCodeUnits)) {
      if (!isValidCatalogRelativePath(relPath)) {
        return { ok: false, error: { code: 'invalid_path', behaviorId: id, message: `Invalid local behavior file path "${id}/${relPath}".` } }
      }
    }
  }
  return { ok: true }
}

type SelectedChoice =
  | { kind: 'builtin'; entry: BotBehaviorCatalogEntry; selector: BotBehaviorVersionSelector }
  | { kind: 'local' }

function checkConstraintCompatibility(
  effectivePipeline: BotPipelineManifest,
  base: BotPipelineBaseCatalogEntry | null,
  selected: Map<string, SelectedChoice>,
  constraints: BotBehaviorUserConstraint[] | undefined,
): BotBehaviorResolutionError | null {
  if (!constraints || constraints.length === 0) return null
  for (const constraint of constraints) {
    if (constraint.supersededAt) continue
    if (constraint.scope === 'event_node' && constraint.eventType && constraint.behaviorId && typeof constraint.enabled === 'boolean') {
      const nodes = flattenPipelineNodes(effectivePipeline[constraint.eventType] ?? [])
      const found = nodes.find((node) => node.id === constraint.behaviorId)
      const actuallyEnabled = found ? found.enabled !== false : false
      if (actuallyEnabled !== constraint.enabled) {
        return {
          code: 'constraint_conflict',
          eventType: constraint.eventType,
          behaviorId: constraint.behaviorId,
          requirement: `enabled=${String(constraint.enabled)}`,
          message: `User constraint requires behavior "${constraint.behaviorId}" on "${constraint.eventType}" to be ${constraint.enabled ? 'enabled' : 'disabled'}.`,
        }
      }
    } else if (constraint.scope === 'behavior_version' && constraint.behaviorId && constraint.selector) {
      const resolved = selected.get(constraint.behaviorId)
      if (!resolved || resolved.kind !== 'builtin' || !matchesVersionSelector(resolved.entry.version, constraint.selector)) {
        return {
          code: 'constraint_conflict',
          behaviorId: constraint.behaviorId,
          requirement: constraint.selector,
          message: `User constraint requires behavior "${constraint.behaviorId}" to satisfy "${constraint.selector}".`,
        }
      }
    } else if (constraint.scope === 'base_version' && constraint.selector) {
      if (!base || !matchesVersionSelector(base.version, constraint.selector)) {
        return {
          code: 'constraint_conflict',
          behaviorId: base?.id,
          requirement: constraint.selector,
          message: `User constraint requires base pipeline to satisfy "${constraint.selector}".`,
        }
      }
    }
  }
  return null
}

function checkSelectionCompatibility(
  effectivePipeline: BotPipelineManifest,
  selected: Map<string, SelectedChoice>,
): BotBehaviorResolutionError | null {
  for (const id of [...selected.keys()].sort(compareCodeUnits)) {
    const item = selected.get(id)!
    if (item.kind !== 'builtin') continue
    for (const peer of item.entry.peerRequirements ?? []) {
      const peerResolved = selected.get(peer.behaviorId)
      if (!peerResolved || peerResolved.kind !== 'builtin') continue
      if (!matchesVersionSelector(peerResolved.entry.version, peer.range)) {
        return {
          code: 'incompatible_peer',
          behaviorId: id,
          requirement: `${peer.behaviorId}@${peer.range}`,
          message: `Behavior "${id}@${item.entry.version}" requires peer "${peer.behaviorId}" matching "${peer.range}", but "${peerResolved.entry.version}" was selected.`,
        }
      }
    }
  }

  for (const eventType of BOT_PIPELINE_EVENT_TYPES) {
    const steps = effectivePipeline[eventType]
    if (!steps || steps.length === 0) continue
    for (const [producerId, consumerId] of collectEnabledOrderedPairs(steps)) {
      const producer = selected.get(producerId)
      const consumer = selected.get(consumerId)
      if (!producer || producer.kind !== 'builtin' || !consumer || consumer.kind !== 'builtin') continue
      const producerContract = producer.entry.stateContract
      const consumerContract = consumer.entry.stateContract
      for (const req of producerContract?.requiresConsumerCapabilities ?? []) {
        if (req.behaviorId !== consumerId && req.behaviorId !== consumer.entry.id) continue
        const consumes = new Set(consumerContract?.consumes ?? [])
        const missing = req.capabilities.filter((cap) => !consumes.has(cap))
        if (missing.length > 0) {
          return {
            code: 'incompatible_state_contract',
            eventType,
            behaviorId: producerId,
            requirement: `${consumerId} consumes [${missing.join(', ')}]`,
            message: `State contract mismatch in "${eventType}": "${producerId}@${producer.entry.version}" requires "${consumerId}@${consumer.entry.version}" to support [${missing.join(', ')}].`,
          }
        }
      }
      for (const req of consumerContract?.requiresProducerCapabilities ?? []) {
        if (req.behaviorId !== producerId && req.behaviorId !== producer.entry.id) continue
        const produces = new Set(producerContract?.produces ?? [])
        const missing = req.capabilities.filter((cap) => !produces.has(cap))
        if (missing.length > 0) {
          return {
            code: 'incompatible_state_contract',
            eventType,
            behaviorId: consumerId,
            requirement: `${producerId} produces [${missing.join(', ')}]`,
            message: `State contract mismatch in "${eventType}": "${consumerId}@${consumer.entry.version}" requires "${producerId}@${producer.entry.version}" to produce [${missing.join(', ')}].`,
          }
        }
      }
    }
  }
  return null
}

function composePipelineForBase(
  declaration: BotPipelineDeclaration,
  base: BotPipelineBaseCatalogEntry | null,
  requireMessageReceived: boolean,
): { ok: true; value: BotPipelineManifest } | { ok: false; error: BotBehaviorResolutionError } {
  const effective: BotPipelineManifest = {}
  if (base) {
    for (const eventType of BOT_PIPELINE_EVENT_TYPES) {
      if (base.events[eventType] !== undefined) {
        effective[eventType] = clonePipelineSteps(base.events[eventType]!)
      }
    }
  }
  for (const eventType of BOT_PIPELINE_EVENT_TYPES) {
    const override = declaration.events?.[eventType]
    if (!override) continue
    if ('replace' in override) {
      effective[eventType] = clonePipelineSteps(override.replace)
    } else {
      const applied = applyPipelineEventEdits(effective[eventType] ?? [], override.edits, eventType)
      if (!applied.ok) return applied
      effective[eventType] = applied.value
    }
  }
  if (requireMessageReceived) {
    const messageNodes = flattenPipelineNodes(effective.message_received ?? []).filter((node) => node.enabled !== false)
    if (messageNodes.length === 0) {
      return {
        ok: false,
        error: {
          code: 'invalid_pipeline',
          eventType: 'message_received',
          message: 'Effective pipeline must have at least one enabled behavior on "message_received".',
        },
      }
    }
  }
  return { ok: true, value: effective }
}

export interface ResolveBotPipelineOptions {
  declaration: BotPipelineInput
  catalog: BotBehaviorCatalog
  retainedCatalog?: Partial<BotBehaviorCatalog>
  localFiles?: Record<string, Record<string, string>>
  hostApiVersion?: string
  requireMessageReceived?: boolean
  constraints?: BotBehaviorUserConstraint[]
}

export interface ResolvedBotPipelineResult {
  declaration: BotPipelineInput
  effectivePipeline: BotPipelineManifest
  lock: BotBehaviorReleaseLock
  files: Record<string, string>
}

export type ResolveBotPipelineResult =
  | { ok: true; value: ResolvedBotPipelineResult }
  | { ok: false; error: BotBehaviorResolutionError }

function materializeResolvedFiles(declaration: BotPipelineInput, lock: BotBehaviorReleaseLock): Record<string, string> {
  const files: Record<string, string> = {
    'pipeline.json': `${JSON.stringify(lock.effectivePipeline, null, 2)}\n`,
    [BOT_DECLARATION_FILE]: `${JSON.stringify(declaration, null, 2)}\n`,
    [BOT_LOCK_FILE]: `${JSON.stringify(lock, null, 2)}\n`,
  }
  for (const id of Object.keys(lock.dependencies).sort(compareCodeUnits)) {
    const dep = lock.dependencies[id]!
    for (const relPath of Object.keys(dep.files).sort(compareCodeUnits)) {
      files[`${id}/${relPath}`] = dep.files[relPath]!
    }
  }
  return files
}

function resolveLegacyManifest(
  manifest: BotPipelineManifest,
  catalog: BotBehaviorCatalog,
  localFiles: Record<string, Record<string, string>>,
  hostApiVersion: string,
  requireMessageReceived: boolean,
  constraints?: BotBehaviorUserConstraint[],
): ResolveBotPipelineResult {
  const normalized: BotPipelineManifest = {}
  for (const key of Object.keys(manifest)) {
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
  }
  for (const eventType of BOT_PIPELINE_EVENT_TYPES) {
    const raw = manifest[eventType]
    if (raw === undefined) continue
    const parsed = validatePipelineStepList(raw, eventType, new Set<string>())
    if (!parsed.ok) return parsed
    normalized[eventType] = parsed.value
  }
  if (requireMessageReceived) {
    const messageNodes = flattenPipelineNodes(normalized.message_received ?? []).filter((node) => node.enabled !== false)
    if (messageNodes.length === 0) {
      return {
        ok: false,
        error: {
          code: 'invalid_pipeline',
          eventType: 'message_received',
          message: 'Effective pipeline must have at least one enabled behavior on "message_received".',
        },
      }
    }
  }

  const referenced = new Set<string>()
  for (const eventType of BOT_PIPELINE_EVENT_TYPES) {
    for (const node of flattenPipelineNodes(normalized[eventType] ?? [])) referenced.add(node.id)
  }
  const allIds = new Set<string>([...referenced, ...Object.keys(localFiles)])
  const dependencies: Record<string, BotBehaviorLockedDependency> = {}
  const selected = new Map<string, SelectedChoice>()
  for (const id of [...allIds].sort(compareCodeUnits)) {
    const files = localFiles[id]
    if (!files || !('index.ts' in files)) {
      if (referenced.has(id)) {
        return { ok: false, error: { code: 'unknown_behavior', behaviorId: id, message: `Local behavior "${id}" not found: behaviors/${id}/index.ts.` } }
      }
      continue
    }
    const sortedFiles: Record<string, string> = {}
    for (const key of Object.keys(files).sort(compareCodeUnits)) sortedFiles[key] = files[key]!
    dependencies[id] = { id, source: 'local', digest: computeFilesDigest(sortedFiles), files: sortedFiles }
    selected.set(id, { kind: 'local' })
  }

  const constraintErr = checkConstraintCompatibility(normalized, null, selected, constraints)
  if (constraintErr) return { ok: false, error: constraintErr }

  const lock: BotBehaviorReleaseLock = {
    lockVersion: 1,
    hostApiVersion,
    catalogDigest: computeCatalogDigest(catalog),
    base: null,
    dependencies,
    effectivePipeline: normalized,
    effectivePipelineDigest: computePipelineDigest(normalized),
  }
  return { ok: true, value: { declaration: normalized, effectivePipeline: normalized, lock, files: materializeResolvedFiles(normalized, lock) } }
}

let resolveBotPipelineCallCount = 0

export function getResolveBotPipelineCallCount(): number {
  return resolveBotPipelineCallCount
}

export function resolveBotPipeline(options: ResolveBotPipelineOptions): ResolveBotPipelineResult {
  resolveBotPipelineCallCount += 1
  const localFiles = options.localFiles ?? {}
  const localCheck = validateLocalFiles(localFiles)
  if (!localCheck.ok) return localCheck

  const mergedResult = mergeCatalogs(options.catalog, options.retainedCatalog)
  if (!mergedResult.ok) return mergedResult
  const catalog = mergedResult.catalog
  const hostApiVersion = options.hostApiVersion ?? catalog.hostApiVersion
  const requireMessageReceived = options.requireMessageReceived ?? true

  if (!isPipelineDeclaration(options.declaration)) {
    return resolveLegacyManifest(options.declaration, catalog, localFiles, hostApiVersion, requireMessageReceived, options.constraints)
  }

  const validated = validatePipelineDeclaration(options.declaration)
  if (!validated.ok) return validated
  const declaration = validated.value

  const blockedBaseUpgrades: BotBehaviorBlockedUpgrade[] = []
  let baseCandidates: Array<BotPipelineBaseCatalogEntry | null> = [null]
  if (declaration.extends !== null) {
    const ext = declaration.extends
    const matching = catalog.bases
      .filter((base) => base.id === ext.id && matchesVersionSelector(base.version, ext.version))
      .sort((a, b) => semver.rcompare(a.version, b.version))
    if (matching.length === 0) {
      return {
        ok: false,
        error: {
          code: 'unavailable_version',
          behaviorId: ext.id,
          requirement: ext.version,
          message: `Base pipeline "${ext.id}" has no available version matching "${ext.version}".`,
        },
      }
    }
    const hostCompatible: BotPipelineBaseCatalogEntry[] = []
    for (const candidate of matching) {
      if (!semver.satisfies(hostApiVersion, candidate.hostApiVersion, { includePrerelease: false })) {
        blockedBaseUpgrades.push({
          kind: 'base',
          id: candidate.id,
          selector: ext.version,
          candidateVersion: candidate.version,
          code: 'incompatible_host',
          requirement: `host ${candidate.hostApiVersion}`,
          reason: `Base "${candidate.id}@${candidate.version}" requires host API "${candidate.hostApiVersion}" (current host "${hostApiVersion}").`,
        })
        continue
      }
      hostCompatible.push(candidate)
    }
    if (hostCompatible.length === 0) {
      const top = matching[0]!
      return {
        ok: false,
        error: {
          code: 'incompatible_host',
          behaviorId: top.id,
          requirement: top.hostApiVersion,
          message: `Base "${top.id}@${top.version}" requires host API "${top.hostApiVersion}" (current host "${hostApiVersion}").`,
        },
      }
    }
    baseCandidates = hostCompatible
  }

  let firstFailure: BotBehaviorResolutionError | null = null

  for (const baseCandidate of baseCandidates) {
    const composed = composePipelineForBase(declaration, baseCandidate, requireMessageReceived)
    if (!composed.ok) {
      firstFailure ??= composed.error
      if (baseCandidate && declaration.extends) {
        blockedBaseUpgrades.push({
          kind: 'base',
          id: baseCandidate.id,
          selector: declaration.extends.version,
          candidateVersion: baseCandidate.version,
          code: composed.error.code,
          reason: composed.error.message,
          ...(composed.error.eventType ? { eventType: composed.error.eventType } : {}),
          ...(composed.error.requirement ? { requirement: composed.error.requirement } : {}),
        })
      }
      continue
    }
    const effectivePipeline = composed.value

    const mergedDeps = new Map<string, BotBehaviorDependencySpec>()
    if (baseCandidate) {
      for (const [id, spec] of Object.entries(baseCandidate.defaultDependencies)) {
        mergedDeps.set(id, { source: 'builtin', version: spec.version, ...(spec.catalogId ? { catalogId: spec.catalogId } : {}) })
      }
    }
    for (const [id, spec] of Object.entries(declaration.dependencies ?? {})) mergedDeps.set(id, spec)

    let collisionError: BotBehaviorResolutionError | null = null
    for (const localId of Object.keys(localFiles).sort(compareCodeUnits)) {
      const explicitSpec = declaration.dependencies?.[localId]
      const baseDefault = baseCandidate?.defaultDependencies[localId]
      if (!explicitSpec && baseDefault) {
        collisionError = {
          code: 'source_collision',
          behaviorId: localId,
          message: `Base dependency "${localId}" collides with local behavior directory "behaviors/${localId}/". Declare "${localId}" explicitly in dependencies.`,
        }
        break
      }
      if (explicitSpec?.source === 'builtin') {
        collisionError = {
          code: 'source_collision',
          behaviorId: localId,
          message: `Builtin dependency "${localId}" collides with local behavior directory "behaviors/${localId}/". Remove the local directory or declare it as local.`,
        }
        break
      }
    }
    if (collisionError) {
      firstFailure ??= collisionError
      if (baseCandidate && declaration.extends) {
        blockedBaseUpgrades.push({
          kind: 'base',
          id: baseCandidate.id,
          selector: declaration.extends.version,
          candidateVersion: baseCandidate.version,
          code: collisionError.code,
          reason: collisionError.message,
        })
      }
      continue
    }

    const enabledEventsByBehavior = new Map<string, Set<BotPipelineEventType>>()
    const referencedIds = new Set<string>(Object.keys(declaration.dependencies ?? {}))
    for (const eventType of BOT_PIPELINE_EVENT_TYPES) {
      for (const node of flattenPipelineNodes(effectivePipeline[eventType] ?? [])) {
        referencedIds.add(node.id)
        if (node.enabled !== false) {
          let set = enabledEventsByBehavior.get(node.id)
          if (!set) {
            set = new Set<BotPipelineEventType>()
            enabledEventsByBehavior.set(node.id, set)
          }
          set.add(eventType)
        }
      }
    }

    const depIds = [...referencedIds].sort(compareCodeUnits)
    let depPrepError: BotBehaviorResolutionError | null = null
    type CandidateChoice =
      | { kind: 'builtin'; entry: BotBehaviorCatalogEntry; selector: BotBehaviorVersionSelector }
      | { kind: 'local'; files: Record<string, string>; provenance?: BotBehaviorForkProvenance }
    const candidatesById = new Map<string, CandidateChoice[]>()
    const skippedPerId = new Map<string, BotBehaviorBlockedUpgrade[]>()

    for (const id of depIds) {
      const spec = mergedDeps.get(id)
      if (!spec) {
        const eventType = [...(enabledEventsByBehavior.get(id) ?? [])].sort(compareCodeUnits)[0]
        depPrepError = {
          code: 'unknown_behavior',
          ...(eventType ? { eventType } : {}),
          behaviorId: id,
          message: `Behavior "${id}" is referenced in the pipeline but not declared in dependencies or the base.`,
        }
        break
      }
      if (spec.source === 'local') {
        const files = localFiles[id]
        if (!files || !('index.ts' in files)) {
          depPrepError = { code: 'unknown_behavior', behaviorId: id, message: `Local behavior "${id}" not found: behaviors/${id}/index.ts.` }
          break
        }
        const sortedFiles: Record<string, string> = {}
        for (const key of Object.keys(files).sort(compareCodeUnits)) sortedFiles[key] = files[key]!
        candidatesById.set(id, [{ kind: 'local', files: sortedFiles, ...(spec.provenance ? { provenance: spec.provenance } : {}) }])
        continue
      }

      const catalogId = spec.catalogId ?? id
      const matching = catalog.behaviors
        .filter((entry) => entry.id === catalogId && matchesVersionSelector(entry.version, spec.version))
        .sort((a, b) => semver.rcompare(a.version, b.version))
      if (matching.length === 0) {
        depPrepError = {
          code: 'unavailable_version',
          behaviorId: id,
          requirement: `${catalogId}@${spec.version}`,
          message: `Behavior "${id}" (${catalogId}) has no available version matching "${spec.version}".`,
        }
        break
      }

      const requiredEvents = [...(enabledEventsByBehavior.get(id) ?? [])].sort(compareCodeUnits)
      const eligible: CandidateChoice[] = []
      const skipped: BotBehaviorBlockedUpgrade[] = []
      let firstCandidateErr: BotBehaviorResolutionError | null = null

      for (const entry of matching) {
        if (!semver.satisfies(hostApiVersion, entry.hostApiVersion, { includePrerelease: false })) {
          const err: BotBehaviorResolutionError = {
            code: 'incompatible_host',
            behaviorId: id,
            requirement: `host ${entry.hostApiVersion}`,
            message: `Behavior "${id}@${entry.version}" requires host API "${entry.hostApiVersion}" (current host "${hostApiVersion}").`,
          }
          firstCandidateErr ??= err
          skipped.push({ kind: 'behavior', id, selector: spec.version, candidateVersion: entry.version, code: err.code, reason: err.message, requirement: err.requirement })
          continue
        }
        const unsupported = requiredEvents.find((evt) => !entry.supportedEvents.includes(evt))
        if (unsupported) {
          const err: BotBehaviorResolutionError = {
            code: 'unsupported_event',
            eventType: unsupported,
            behaviorId: id,
            requirement: `supports ${unsupported}`,
            message: `Behavior "${id}@${entry.version}" does not support event "${unsupported}".`,
          }
          firstCandidateErr ??= err
          skipped.push({ kind: 'behavior', id, selector: spec.version, candidateVersion: entry.version, code: err.code, eventType: unsupported, requirement: err.requirement, reason: err.message })
          continue
        }
        eligible.push({ kind: 'builtin', entry, selector: spec.version })
      }

      if (eligible.length === 0) {
        depPrepError = firstCandidateErr!
        break
      }
      candidatesById.set(id, eligible)
      skippedPerId.set(id, skipped)
    }

    if (depPrepError) {
      firstFailure ??= depPrepError
      if (baseCandidate && declaration.extends) {
        blockedBaseUpgrades.push({
          kind: 'base',
          id: baseCandidate.id,
          selector: declaration.extends.version,
          candidateVersion: baseCandidate.version,
          code: depPrepError.code,
          reason: depPrepError.message,
          ...(depPrepError.eventType ? { eventType: depPrepError.eventType } : {}),
          ...(depPrepError.requirement ? { requirement: depPrepError.requirement } : {}),
        })
      }
      continue
    }

    const chosen = new Map<string, CandidateChoice>()
    let searchFailure: BotBehaviorResolutionError | null = null

    const search = (index: number): boolean => {
      if (index === depIds.length) {
        const compatErr = checkSelectionCompatibility(effectivePipeline, chosen)
        if (compatErr) {
          searchFailure ??= compatErr
          return false
        }
        const constraintErr = checkConstraintCompatibility(effectivePipeline, baseCandidate, chosen, options.constraints)
        if (constraintErr) {
          searchFailure ??= constraintErr
          return false
        }
        return true
      }
      const id = depIds[index]!
      for (const candidate of candidatesById.get(id)!) {
        chosen.set(id, candidate)
        if (search(index + 1)) return true
      }
      chosen.delete(id)
      return false
    }

    if (!search(0)) {
      const err: BotBehaviorResolutionError = searchFailure ?? {
        code: 'incompatible_peer',
        message: 'No compatible combination of behavior versions satisfies the declaration.',
      }
      firstFailure ??= err
      if (baseCandidate && declaration.extends) {
        blockedBaseUpgrades.push({
          kind: 'base',
          id: baseCandidate.id,
          selector: declaration.extends.version,
          candidateVersion: baseCandidate.version,
          code: err.code,
          reason: err.message,
          ...(err.eventType ? { eventType: err.eventType } : {}),
          ...(err.requirement ? { requirement: err.requirement } : {}),
        })
      }
      continue
    }

    const blockedUpgrades: BotBehaviorBlockedUpgrade[] = blockedBaseUpgrades.map((item) => ({
      ...item,
      ...(baseCandidate ? { currentVersion: baseCandidate.version } : {}),
    }))

    for (const id of depIds) {
      const selectedChoice = chosen.get(id)!
      if (selectedChoice.kind !== 'builtin') continue
      for (const skipped of skippedPerId.get(id) ?? []) {
        if (semver.gt(skipped.candidateVersion, selectedChoice.entry.version)) {
          blockedUpgrades.push({ ...skipped, currentVersion: selectedChoice.entry.version })
        }
      }
      for (const candidate of candidatesById.get(id)!) {
        if (candidate.kind !== 'builtin' || !semver.gt(candidate.entry.version, selectedChoice.entry.version)) continue
        const probe = new Map(chosen)
        probe.set(id, candidate)
        const probeErr =
          checkSelectionCompatibility(effectivePipeline, probe) ??
          checkConstraintCompatibility(effectivePipeline, baseCandidate, probe, options.constraints)
        blockedUpgrades.push({
          kind: 'behavior',
          id,
          selector: candidate.selector,
          currentVersion: selectedChoice.entry.version,
          candidateVersion: candidate.entry.version,
          code: probeErr?.code ?? 'incompatible_peer',
          reason: probeErr?.message ?? `Behavior "${id}@${candidate.entry.version}" cannot compose with the locked dependency set.`,
          ...(probeErr?.eventType ? { eventType: probeErr.eventType } : {}),
          ...(probeErr?.requirement ? { requirement: probeErr.requirement } : {}),
        })
      }
    }

    blockedUpgrades.sort(
      (a, b) =>
        compareCodeUnits(a.kind, b.kind) ||
        compareCodeUnits(a.id, b.id) ||
        semver.rcompare(a.candidateVersion, b.candidateVersion),
    )

    const lockedDependencies: Record<string, BotBehaviorLockedDependency> = {}
    for (const id of depIds) {
      const choice = chosen.get(id)!
      if (choice.kind === 'local') {
        lockedDependencies[id] = {
          id,
          source: 'local',
          digest: computeFilesDigest(choice.files),
          ...(choice.provenance ? { provenance: choice.provenance } : {}),
          files: choice.files,
        }
      } else {
        lockedDependencies[id] = {
          id,
          source: 'builtin',
          catalogId: choice.entry.id,
          selector: choice.selector,
          version: choice.entry.version,
          digest: choice.entry.digest,
          hostApiVersion: choice.entry.hostApiVersion,
          supportedEvents: [...choice.entry.supportedEvents],
          ...(choice.entry.peerRequirements ? { peerRequirements: choice.entry.peerRequirements } : {}),
          ...(choice.entry.stateContract ? { stateContract: choice.entry.stateContract } : {}),
          files: choice.entry.files,
        }
      }
    }

    const lock: BotBehaviorReleaseLock = {
      lockVersion: 1,
      hostApiVersion,
      catalogDigest: computeCatalogDigest(catalog),
      base:
        baseCandidate && declaration.extends
          ? {
              id: baseCandidate.id,
              selector: declaration.extends.version,
              version: baseCandidate.version,
              digest: baseCandidate.digest,
              hostApiVersion: baseCandidate.hostApiVersion,
              events: baseCandidate.events,
              defaultDependencies: baseCandidate.defaultDependencies,
            }
          : null,
      dependencies: lockedDependencies,
      effectivePipeline,
      effectivePipelineDigest: computePipelineDigest(effectivePipeline),
      ...(blockedUpgrades.length > 0 ? { blockedUpgrades } : {}),
    }

    return { ok: true, value: { declaration, effectivePipeline, lock, files: materializeResolvedFiles(declaration, lock) } }
  }

  return { ok: false, error: firstFailure ?? { code: 'unavailable_version', message: 'Failed to resolve Bot behavior pipeline.' } }
}

export function extractRetainedCatalogFromLock(lock: BotBehaviorReleaseLock | null | undefined): Partial<BotBehaviorCatalog> {
  if (!lock || lock.lockVersion !== 1) return {}
  const bases: BotPipelineBaseCatalogEntry[] = []
  const behaviors: BotBehaviorCatalogEntry[] = []
  if (lock.base && lock.base.events && lock.base.defaultDependencies) {
    const candidate: BotPipelineBaseCatalogEntry = {
      id: lock.base.id,
      version: lock.base.version,
      digest: lock.base.digest,
      hostApiVersion: lock.base.hostApiVersion,
      events: lock.base.events,
      defaultDependencies: lock.base.defaultDependencies,
    }
    if (computeBaseDigest(candidate) === candidate.digest) bases.push(candidate)
  }
  for (const dep of Object.values(lock.dependencies ?? {})) {
    if (dep.source !== 'builtin' || !dep.version || !dep.hostApiVersion || !dep.supportedEvents) continue
    if (computeFilesDigest(dep.files) !== dep.digest) continue
    behaviors.push({
      id: dep.catalogId ?? dep.id,
      version: dep.version,
      digest: dep.digest,
      hostApiVersion: dep.hostApiVersion,
      supportedEvents: [...dep.supportedEvents],
      ...(dep.peerRequirements ? { peerRequirements: dep.peerRequirements } : {}),
      ...(dep.stateContract ? { stateContract: dep.stateContract } : {}),
      files: dep.files,
    })
  }
  return { ...(bases.length > 0 ? { bases } : {}), ...(behaviors.length > 0 ? { behaviors } : {}) }
}

export function checkLockConstraints(
  effectivePipeline: BotPipelineManifest,
  lock: BotBehaviorReleaseLock | null | undefined,
  constraints: BotBehaviorUserConstraint[] | undefined,
): BotBehaviorResolutionError | null {
  if (!constraints || constraints.length === 0) return null
  const selected = new Map<string, SelectedChoice>()
  for (const [id, dep] of Object.entries(lock?.dependencies ?? {})) {
    if (dep.source === 'builtin' && dep.version) {
      selected.set(id, {
        kind: 'builtin',
        selector: dep.selector ?? dep.version,
        entry: {
          id: dep.catalogId ?? id,
          version: dep.version,
          digest: dep.digest,
          hostApiVersion: dep.hostApiVersion ?? '^1.0.0',
          supportedEvents: dep.supportedEvents ?? [],
          files: dep.files,
        },
      })
    } else {
      selected.set(id, { kind: 'local' })
    }
  }
  const baseEntry: BotPipelineBaseCatalogEntry | null = lock?.base
    ? {
        id: lock.base.id,
        version: lock.base.version,
        digest: lock.base.digest,
        hostApiVersion: lock.base.hostApiVersion,
        events: lock.base.events ?? effectivePipeline,
        defaultDependencies: lock.base.defaultDependencies ?? {},
      }
    : null
  return checkConstraintCompatibility(effectivePipeline, baseEntry, selected, constraints)
}

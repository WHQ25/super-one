import { OPERATION_SCOPES } from '@superone/shared/environment'
import { SESSION_OPERATION_METHODS, SESSION_OPERATION_READS, SESSION_LIST_OPERATION_METHODS } from '@superone/shared/environment/session-operations'
import { listSessionWorkflowAgents, readSessionWorkflowScript } from '../workspace/workflow-artifacts'
import { attachmentOriginal } from './session-attachments'
import { asRecord, mapThrown, requireScopes } from './rpc-helpers'
import { meshHarnessFilterActive, meshSessionVisible } from './mesh-visibility'
import type { RpcContext, RpcResult } from './rpc-context'

function requiredText(input: Record<string, unknown>, field: string): string {
  const value = input[field]
  if (typeof value !== 'string' || !value.trim()) throw Object.assign(new Error(`${field} required`), { code: 'invalid_argument' })
  return value
}

async function callOperation(payload: unknown, ctx: RpcContext, method: string): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, SESSION_OPERATION_READS.has(method) ? OPERATION_SCOPES.readSession : OPERATION_SCOPES.operateSession)
  if (denied) return denied
  const p = asRecord(payload)
  try {
    const sessionId = requiredText(p, 'sessionId')
    if (method === 'session.answerAsyncQuestion') {
      requiredText(p, 'messageId')
      requiredText(p, 'itemId')
      if (!Array.isArray(p.answers) || p.answers.some(answer => typeof answer !== 'string')) {
        throw Object.assign(new Error('answers must be a string array'), { code: 'invalid_argument' })
      }
    }
    if (method === 'session.dequeue' || method === 'session.steer') requiredText(p, 'clientMessageId')
    if (method === 'session.rewind' || method === 'session.previewRewind' || method === 'session.truncateAtCheckpoint') requiredText(p, 'checkpointId')
    if (method === 'session.mcpAuthenticate') requiredText(p, 'serverName')
    if (method === 'session.inbox.cancel' || method === 'session.inbox.update') requiredText(p, 'inboxId')
    if (method === 'session.inbox.update' && p.delivery !== 'steer' && p.delivery !== 'queue') {
      throw Object.assign(new Error('invalid inbox delivery'), { code: 'invalid_argument' })
    }
    if (method === 'session.stopTask') requiredText(p, 'taskId')
    if (method === 'session.backgroundTasks' && p.toolUseId !== undefined) requiredText(p, 'toolUseId')
    if (method === 'session.forceRecover' && p.message !== undefined && typeof p.message !== 'string') throw Object.assign(new Error('message must be a string'), { code: 'invalid_argument' })
    if (method === 'session.scheduledSend.set') {
      const patch = asRecord(p.patch)
      if (p.patch === null || typeof p.patch !== 'object' || Array.isArray(p.patch)
        || (patch.sendAt !== undefined && (typeof patch.sendAt !== 'number' || !Number.isFinite(patch.sendAt)))
        || (patch.message !== undefined && patch.message !== null && typeof patch.message !== 'string')
        || (patch.armed !== undefined && typeof patch.armed !== 'boolean')
        || (patch.attachments !== undefined && patch.attachments !== null && !Array.isArray(patch.attachments))
        || (patch.source !== undefined && !['manual', 'rate_limit'].includes(String(patch.source)))) {
        throw Object.assign(new Error('invalid scheduled send patch'), { code: 'invalid_argument' })
      }
      if (Array.isArray(patch.attachments)) {
        if (patch.attachments.length > 8) throw Object.assign(new Error('too many scheduled attachments'), { code: 'invalid_argument' })
        for (const value of patch.attachments) {
          const image = asRecord(value)
          if (typeof image.name !== 'string' || typeof image.mimeType !== 'string' || !image.mimeType
            || typeof image.base64 !== 'string' || !image.base64 || image.base64.length > 5_500_000) {
            throw Object.assign(new Error('invalid scheduled attachment'), { code: 'invalid_argument' })
          }
          if (image.originalPath !== undefined) {
            const original = attachmentOriginal(ctx, sessionId, image.originalPath)
            if (!original) throw Object.assign(new Error('invalid scheduled attachment original'), { code: 'invalid_argument' })
            image.originalPath = original
          }
        }
      }
    }
    if (method === 'session.reset' && p.newSessionId !== undefined) {
      requiredText(p, 'newSessionId')
      if (p.newSessionId === sessionId) throw Object.assign(new Error('reset needs a new session id'), { code: 'invalid_argument' })
    }
    if (method === 'session.rewind' && !['files', 'conversation', 'code+chat'].includes(String(p.mode))) {
      throw Object.assign(new Error('invalid rewind mode'), { code: 'invalid_argument' })
    }
    // A parked draft keeps its origin id after that session row is gone. The
    // queued-send record is keyed by the id and can answer on its own.
    const record = ctx.sessions?.get(sessionId)
    if (method !== 'session.scheduledSend.get' && !record) {
      throw Object.assign(new Error('session not found'), { code: 'not_found' })
    }
    // Host files of a run, read the same way on every host. A finished or
    // closed session still shows its runs, so these never reach the runner.
    if (method === 'session.workflowAgents') {
      const have = Array.isArray(p.have) ? p.have.filter((id): id is string => typeof id === 'string') : []
      return { result: await listSessionWorkflowAgents(requiredText(p, 'transcriptDir'), have) }
    }
    if (method === 'session.workflowScript') {
      const cwd = record?.cwd ?? (record ? ctx.projects?.get(record.projectId)?.path : null)
      return { result: await readSessionWorkflowScript(requiredText(p, 'path'), cwd) }
    }
    // Capture the exact proof before async native work; never read a newer UI lease.
    const leaseId = SESSION_OPERATION_READS.has(method) ? undefined : requiredText(p, 'leaseId')
    const generation = SESSION_OPERATION_READS.has(method) ? undefined : requiredText(p, 'generation')
    const assertControl = () => {
      if (leaseId && generation) ctx.leases.assertValid({ resource: { environmentId: ctx.identity.environmentId, sessionId },
        leaseId, generation, holderClientId: ctx.client.clientSessionId })
    }
    assertControl()
    if (!ctx.sessions?.callOperation) throw Object.assign(new Error(`Unsupported session operation: ${method}`), { code: 'unsupported' })
    const result = await ctx.sessions.callOperation(sessionId, method, p, assertControl)
    return { result: result ?? null }
  } catch (error) { return mapThrown(error) }
}

async function callListOperation(payload: unknown, ctx: RpcContext, method: string): Promise<RpcResult> {
  const denied = requireScopes(ctx.client, method === 'sessionList.deleteOlderThan' ? OPERATION_SCOPES.operateSession : OPERATION_SCOPES.readSession)
  if (denied) return denied
  const p = asRecord(payload)
  try {
    if (method === 'sessionList.deleteOlderThan') {
      requiredText(p, 'projectId')
      if (!Number.isFinite(Date.parse(requiredText(p, 'cutoffDate')))) throw Object.assign(new Error('invalid cutoff date'), { code: 'invalid_argument' })
      if (!Array.isArray(p.controls)) throw Object.assign(new Error('session controls required'), { code: 'invalid_argument' })
      for (const input of p.controls) {
        const control = asRecord(input)
        ctx.leases.assertValid({ resource: { environmentId: ctx.identity.environmentId, sessionId: requiredText(control, 'sessionId') },
          leaseId: requiredText(control, 'leaseId'), generation: requiredText(control, 'generation'), holderClientId: ctx.client.clientSessionId })
      }
    }
    const raw = await ctx.sessions!.callListOperation!(method, p, ctx.client.clientSessionId)
    if (method === 'sessionList.scheduledSends' && Array.isArray(raw) && meshHarnessFilterActive(ctx.client)) {
      return {
        result: raw.filter((item) => {
          const sessionId = item && typeof item === 'object' ? (item as { sessionId?: unknown }).sessionId : undefined
          const harnessId = typeof sessionId === 'string' ? ctx.sessions?.get(sessionId)?.harnessId : undefined
          return meshSessionVisible(ctx.client, harnessId)
        }),
      }
    }
    return { result: raw }
  } catch (error) { return mapThrown(error) }
}

export const SESSION_OPERATION_HANDLERS = Object.fromEntries([
  ...[...SESSION_OPERATION_METHODS].map(method => [method, callOperation]),
  ...[...SESSION_LIST_OPERATION_METHODS].map(method => [method, callListOperation]),
])

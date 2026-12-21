import type { MiniappToolInterceptOutcome } from '../miniapp/mcp-tools'

export interface PendingMiniAppIntercept {
  sessionId: string
  callId: string
  environmentId: string
  projectId: string | null
  appId: string
  toolName: string
  agentInput: Record<string, unknown>
  template: string
  templatePath: string
  createdAt: number
}

interface InterceptWaiter {
  record: PendingMiniAppIntercept
  settle(outcome: MiniappToolInterceptOutcome): void
}

export class MiniAppInterceptRegistry {
  private readonly waiters = new Map<string, InterceptWaiter>()
  private readonly onOpen: (record: PendingMiniAppIntercept) => void
  private readonly onClear: (sessionId: string, callId: string, reason?: string) => void

  constructor(opts: {
    onOpen: (record: PendingMiniAppIntercept) => void
    onClear: (sessionId: string, callId: string, reason?: string) => void
  }) {
    this.onOpen = opts.onOpen
    this.onClear = opts.onClear
  }

  private key(sessionId: string, callId: string): string {
    return `${sessionId}:${callId}`
  }

  await(
    request: Omit<PendingMiniAppIntercept, 'createdAt'> & { timeoutMs?: number; signal?: AbortSignal },
  ): Promise<MiniappToolInterceptOutcome> {
    const key = this.key(request.sessionId, request.callId)
    if (request.signal?.aborted) {
      return Promise.resolve({ status: 'cancelled', reason: 'aborted' })
    }
    const record: PendingMiniAppIntercept = {
      sessionId: request.sessionId,
      callId: request.callId,
      environmentId: request.environmentId,
      projectId: request.projectId,
      appId: request.appId,
      toolName: request.toolName,
      agentInput: request.agentInput,
      template: request.template,
      templatePath: request.templatePath,
      createdAt: Date.now(),
    }
    return new Promise<MiniappToolInterceptOutcome>((resolve) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const onAbort = (): void => settle({ status: 'cancelled', reason: 'aborted' })
      const settle = (outcome: MiniappToolInterceptOutcome): void => {
        if (settled) return
        settled = true
        if (timer !== undefined) clearTimeout(timer)
        request.signal?.removeEventListener('abort', onAbort)
        this.waiters.delete(key)
        this.onClear(record.sessionId, record.callId, outcome.status === 'cancelled' ? outcome.reason : undefined)
        resolve(outcome)
      }
      this.waiters.set(key, { record, settle })
      this.onOpen(record)
      request.signal?.addEventListener('abort', onAbort, { once: true })
      if (request.timeoutMs !== undefined && request.timeoutMs > 0) {
        timer = setTimeout(() => settle({ status: 'cancelled', reason: 'timeout' }), request.timeoutMs)
      }
    })
  }

  submit(sessionId: string, callId: string, userInput: Record<string, unknown>): boolean {
    const waiter = this.waiters.get(this.key(sessionId, callId))
    if (!waiter) return false
    waiter.settle({ status: 'submitted', userInput })
    return true
  }

  cancel(sessionId: string, callId: string, reason?: string): boolean {
    const waiter = this.waiters.get(this.key(sessionId, callId))
    if (!waiter) return false
    waiter.settle({ status: 'cancelled', reason: reason ?? 'cancelled' })
    return true
  }

  cancelSession(sessionId: string, reason = 'interrupted'): void {
    for (const waiter of [...this.waiters.values()]) {
      if (waiter.record.sessionId === sessionId) {
        waiter.settle({ status: 'cancelled', reason })
      }
    }
  }

  list(sessionId: string): PendingMiniAppIntercept[] {
    return [...this.waiters.values()]
      .filter((waiter) => waiter.record.sessionId === sessionId)
      .map((waiter) => waiter.record)
  }

  dispose(): void {
    for (const waiter of [...this.waiters.values()]) {
      waiter.settle({ status: 'cancelled', reason: 'disposed' })
    }
  }
}

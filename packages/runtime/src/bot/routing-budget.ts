import type { BotTaskBudget, BotUsageSnapshot } from '@superone/shared/bot-program'

export interface BudgetReservation {
  reservationId: string
  estimatedCostUsd: number
  estimatedTokens: number
  // Keep a running call reserved until it finishes, including usage already reported by the provider.
  updateUsage: (tokens: number, costUsd: number) => void
  release: (actual?: Partial<BotUsageSnapshot>) => void
}

export class TaskBudgetController {
  private activeCalls = 0
  private reservedCostUsd = 0
  private reservedTokens = 0
  private totalInputTokens = 0
  private totalOutputTokens = 0
  private totalCachedInputTokens = 0
  private totalCostUsd = 0
  private pricingKnown = true
  private totalCalls = 0
  private totalRetries = 0
  private readonly startedAt = Date.now()
  private readonly abortController = new AbortController()
  private readonly children = new Set<TaskBudgetController>()

  private timer?: ReturnType<typeof setTimeout>

  constructor(private readonly budget: BotTaskBudget = {}) {
    const limit = budget.maxDurationMs
    if (limit === undefined) return
    const check = () => {
      const remaining = limit - (Date.now() - this.startedAt)
      if (remaining <= 0) return this.cancel('Duration limit reached')
      this.timer = setTimeout(check, Math.min(remaining, 2 ** 31 - 1))
      this.timer.unref?.()
    }
    check()
  }

  dispose(): void {
    clearTimeout(this.timer)
    for (const child of this.children) child.dispose()
  }

  // Revalidate already admitted calls against current policy, without reserving another call.
  assertWithinLimits(limits: BotTaskBudget = this.budget): void {
    this.assertActive(limits.maxDurationMs)
    if (limits.maxCalls !== undefined && this.totalCalls + this.activeCalls > limits.maxCalls)
      throw new Error('Call limit exceeded')
    if (limits.maxConcurrency !== undefined && this.activeCalls > limits.maxConcurrency)
      throw new Error('Concurrency limit exceeded')
    if (
      limits.maxTokens !== undefined &&
      this.totalInputTokens + this.totalOutputTokens + this.reservedTokens > limits.maxTokens
    )
      throw new Error('Token limit exceeded')
    if (
      limits.maxCostUsd !== undefined &&
      (limits.maxCostUsd === 0 || this.totalCostUsd + this.reservedCostUsd > limits.maxCostUsd)
    )
      throw new Error('Cost limit exceeded')
  }

  assertActive(maxDurationMs = this.budget.maxDurationMs): void {
    if (maxDurationMs !== undefined && Date.now() - this.startedAt >= maxDurationMs)
      this.cancel('Duration limit reached')
    this.signal.throwIfAborted()
  }

  get signal(): AbortSignal {
    return this.abortController.signal
  }

  cancel(reason = 'cancelled'): void {
    clearTimeout(this.timer)
    if (!this.abortController.signal.aborted) {
      this.abortController.abort(new Error(reason))
    }
    for (const child of this.children) {
      child.cancel(reason)
    }
  }

  createChild(childBudget?: BotTaskBudget): TaskBudgetController {
    const child = new TaskBudgetController(childBudget ?? this.budget)
    this.children.add(child)
    if (this.abortController.signal.aborted) {
      child.cancel('parent_cancelled')
    }
    return child
  }

  reserve(input?: {
    estimatedCostUsd?: number | null
    estimatedTokens?: number
    pricingKnown?: boolean
    isRetry?: boolean
  }):
    | { ok: true; reservation: BudgetReservation }
    | { ok: false; code: 'budget_exceeded' | 'budget_unavailable'; reason: string } {
    if (this.abortController.signal.aborted) {
      return { ok: false, code: 'budget_exceeded', reason: 'Task budget cancelled' }
    }
    const elapsed = Date.now() - this.startedAt
    if (this.budget.maxDurationMs !== undefined && elapsed >= this.budget.maxDurationMs) {
      return { ok: false, code: 'budget_exceeded', reason: `Duration limit reached (${this.budget.maxDurationMs}ms)` }
    }
    if (this.budget.maxConcurrency !== undefined && this.activeCalls >= this.budget.maxConcurrency) {
      return { ok: false, code: 'budget_exceeded', reason: `Concurrency limit reached (${this.budget.maxConcurrency})` }
    }
    if (this.budget.maxCalls !== undefined && this.totalCalls + this.activeCalls >= this.budget.maxCalls) {
      return { ok: false, code: 'budget_exceeded', reason: `Call limit reached (${this.budget.maxCalls})` }
    }

    const callPricingKnown = input?.pricingKnown !== false && input?.estimatedCostUsd !== null
    if (this.budget.maxCostUsd !== undefined && !callPricingKnown && this.budget.requireKnownPricing) {
      return { ok: false, code: 'budget_unavailable', reason: 'Pricing data unavailable for hard cost limit' }
    }
    const estCost =
      typeof input?.estimatedCostUsd === 'number' && Number.isFinite(input.estimatedCostUsd)
        ? Math.max(0, input.estimatedCostUsd)
        : 0
    if (
      this.budget.maxCostUsd !== undefined &&
      (this.budget.maxCostUsd === 0 || this.totalCostUsd + this.reservedCostUsd + estCost > this.budget.maxCostUsd)
    ) {
      return { ok: false, code: 'budget_exceeded', reason: `Cost limit exceeded (${this.budget.maxCostUsd})` }
    }

    const estTokens =
      typeof input?.estimatedTokens === 'number' && Number.isFinite(input.estimatedTokens)
        ? Math.max(0, input.estimatedTokens)
        : 0
    const usedTokens = this.totalInputTokens + this.totalOutputTokens
    if (
      this.budget.maxTokens !== undefined &&
      (this.budget.maxTokens === 0 || usedTokens + this.reservedTokens + estTokens > this.budget.maxTokens)
    ) {
      return { ok: false, code: 'budget_exceeded', reason: `Token limit exceeded (${this.budget.maxTokens})` }
    }

    this.activeCalls += 1
    this.reservedCostUsd += estCost
    this.reservedTokens += estTokens
    let heldTokens = estTokens
    let heldCost = estCost
    let released = false
    const reservationId = `res_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    return {
      ok: true,
      reservation: {
        reservationId,
        estimatedCostUsd: estCost,
        estimatedTokens: estTokens,
        updateUsage: (tokens, costUsd) => {
          if (released) return
          if (Number.isFinite(tokens) && tokens > heldTokens) {
            this.reservedTokens += tokens - heldTokens
            heldTokens = tokens
          }
          if (Number.isFinite(costUsd) && costUsd > heldCost) {
            this.reservedCostUsd += costUsd - heldCost
            heldCost = costUsd
          }
        },
        release: (actual) => {
          if (released) return
          released = true
          this.activeCalls = Math.max(0, this.activeCalls - 1)
          this.reservedCostUsd = Math.max(0, this.reservedCostUsd - heldCost)
          this.reservedTokens = Math.max(0, this.reservedTokens - heldTokens)
          this.totalCalls += 1
          if (input?.isRetry) this.totalRetries += 1
          if (actual) {
            if (typeof actual.inputTokens === 'number') this.totalInputTokens += actual.inputTokens
            if (typeof actual.outputTokens === 'number') this.totalOutputTokens += actual.outputTokens
            if (typeof actual.cachedInputTokens === 'number') this.totalCachedInputTokens += actual.cachedInputTokens
            if (actual.pricingKnown === false || actual.costUsd === null) {
              this.pricingKnown = false
            } else if (typeof actual.costUsd === 'number') {
              this.totalCostUsd += actual.costUsd
            }
          } else if (!callPricingKnown) {
            this.pricingKnown = false
          }
        },
      },
    }
  }

  snapshot(): BotUsageSnapshot {
    return {
      inputTokens: this.totalInputTokens,
      outputTokens: this.totalOutputTokens,
      cachedInputTokens: this.totalCachedInputTokens,
      costUsd: this.pricingKnown ? this.totalCostUsd : null,
      pricingKnown: this.pricingKnown,
      calls: this.totalCalls,
      retries: this.totalRetries,
      durationMs: Date.now() - this.startedAt,
    }
  }
}

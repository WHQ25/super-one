import { describe, expect, it, vi } from 'vitest'
import type { SessionRuntime } from '../session/session-runtime'
import { AutomationService } from './service'
import type { AutomationRecord, AutomationStore } from './store'

describe('AutomationService.triggerFromWebhook', () => {
  it('returns the created sessionId and forwards sessionKey in webhookTrigger metadata', async () => {
    const automation: AutomationRecord = {
      id: 'auto_1',
      projectId: 'p_1',
      projectPath: '/tmp/repo',
      name: 'Issue Triage',
      prompt: 'Investigate the issue.',
      schedule: { type: 'manual', summary: 'Manual' },
      agentConfig: { type: 'claude' },
      enabled: true,
      createdAt: '2026-12-20T00:00:00.000Z',
      updatedAt: '2026-12-20T00:00:00.000Z',
    }
    const store = {
      get: (id: string) => (id === 'auto_1' ? automation : undefined),
      listDue: () => [],
      updateRunStatus: vi.fn(() => {}),
      update: vi.fn(() => automation),
      nextRunAfter: () => undefined,
      onChange: () => () => {},
    } as unknown as AutomationStore

    const sentInputs: Array<Record<string, unknown>> = []
    const sessions = {
      create: vi.fn(() => ({ sessionId: 's_issue_42' })),
      sendWithoutLease: vi.fn(async (req: Record<string, unknown>) => {
        sentInputs.push(req)
      }),
      get: () => ({ sessionId: 's_issue_42', status: 'idle' }),
      list: () => [],
    } as unknown as SessionRuntime

    const service = new AutomationService({
      store,
      sessions,
      resolveProjectPath: () => '/tmp/repo',
      log: { info: () => {}, error: () => {} },
    })
    service.start()
    try {
      const res = await service.triggerFromWebhook({
        automationId: 'auto_1',
        webhookId: 'wh_1',
        webhookName: 'GitHub',
        sessionKey: 'org/repo#42',
        deliveryId: 'd_1',
        hookId: 'hk_1',
        receivedAt: '2026-12-20T02:00:00.000Z',
        summary: 'Issue #42 opened',
        payload: { number: 42 },
      })
      expect(res).toEqual({ status: 'started', sessionId: 's_issue_42' })
      expect(sentInputs).toHaveLength(1)
      expect(sentInputs[0]?.webhookTrigger).toMatchObject({
        automationId: 'auto_1',
        automationName: 'Issue Triage',
        webhookId: 'wh_1',
        webhookName: 'GitHub',
        sessionKey: 'org/repo#42',
        deliveryId: 'd_1',
        summary: 'Issue #42 opened',
      })
    } finally {
      service.stop()
    }
  })
})

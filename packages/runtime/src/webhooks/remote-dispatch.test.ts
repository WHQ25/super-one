import { describe, expect, it, vi } from 'vitest'
import { createRemoteWebhookDispatch, isRemoteWebhookEnvironment } from './remote-dispatch'

describe('remote webhook dispatch', () => {
  it('distinguishes local and self environments from remote targets', () => {
    expect(isRemoteWebhookEnvironment(undefined, 'env_self')).toBe(false)
    expect(isRemoteWebhookEnvironment('', 'env_self')).toBe(false)
    expect(isRemoteWebhookEnvironment('local', 'env_self')).toBe(false)
    expect(isRemoteWebhookEnvironment('env_self', 'env_self')).toBe(false)
    expect(isRemoteWebhookEnvironment('env_gpu', 'env_self')).toBe(true)
  })

  it('forwards trigger, send, and active checks over the member link and surfaces permission errors', async () => {
    const calls: Array<{ method: string; envId?: string }> = []
    const dispatch = createRemoteWebhookDispatch(async (envId) => {
      if (envId === 'env_offline') return null
      return {
        rpc: vi.fn(async (method: string, _payload: unknown, target?: string) => {
          calls.push({ method, envId: target })
          if (envId === 'env_denied') {
            throw Object.assign(new Error('not granted: automation.triggerFromWebhook'), { code: 'forbidden' })
          }
          if (method === 'webhook.isSessionActive') return { active: false }
          return { status: 'started', sessionId: 's_remote' }
        }) as <T = unknown>(method: string, payload?: unknown, environmentId?: string) => Promise<T>,
      }
    })

    const baseTrigger = {
      automationId: 'auto_gpu',
      webhookId: 'wh_1',
      webhookName: 'Central',
      deliveryId: 'd_1',
      hookId: 'hk_1',
      receivedAt: '2026-12-20T03:00:00.000Z',
    }
    expect(await dispatch.triggerAutomation('env_gpu', baseTrigger)).toEqual({ status: 'started', sessionId: 's_remote' })
    expect(await dispatch.sendToSession('env_gpu', { ...baseTrigger, sessionId: 's_remote' })).toEqual({ status: 'started', sessionId: 's_remote' })
    expect(await dispatch.isSessionActive('env_gpu', 's_remote')).toBe(false)
    expect(calls.map((c) => c.method)).toEqual([
      'automation.triggerFromWebhook',
      'webhook.sendToSession',
      'webhook.isSessionActive',
    ])

    expect(await dispatch.triggerAutomation('env_offline', baseTrigger)).toEqual({
      status: 'error',
      reason: 'unreachable_environment: env_offline',
    })
    expect(await dispatch.triggerAutomation('env_denied', baseTrigger)).toEqual({
      status: 'error',
      reason: 'forbidden: not granted: automation.triggerFromWebhook',
    })
  })
})

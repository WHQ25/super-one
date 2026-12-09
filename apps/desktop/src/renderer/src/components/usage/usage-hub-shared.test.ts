import { describe, expect, it } from 'vitest'
import type { SubscriptionUsage } from '@superone/shared/environment'
import { subscriptionBrand, subscriptionHubKey } from './usage-hub-shared'

describe('node subscription rows', () => {
  it('keys and brands Antigravity like the local hub', () => {
    const row: SubscriptionUsage = { harness: 'antigravity', account: null, planType: null, windows: [] }
    expect(subscriptionHubKey(row)).toBe('acp:antigravity')
    expect(subscriptionBrand('antigravity')).toEqual({ brandKey: 'antigravity', title: 'Antigravity' })
  })

  it('tolerates a kind a newer node lists', () => {
    const row = { harness: 'future', account: null, planType: null, windows: [] } as unknown as SubscriptionUsage
    expect(subscriptionHubKey(row)).toBe('future')
    expect(subscriptionBrand('future')).toEqual({ title: 'future' })
  })
})

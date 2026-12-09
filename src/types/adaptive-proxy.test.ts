import { describe, expect, it } from 'vitest'

import { isLoadBalanceType, isValidAdaptiveMbps } from './adaptive-proxy'

describe('adaptive proxy groups', () => {
  it('recognizes load balance without classifying a selector as automatic', () => {
    expect(isLoadBalanceType('LoadBalance')).toBe(true)
    expect(isLoadBalanceType('load-balance')).toBe(true)
    expect(isLoadBalanceType('URLTest')).toBe(false)
  })

  it('keeps an invalid controller rate distinct from an actual zero', () => {
    for (const invalid of [null, Number.NaN, Number.POSITIVE_INFINITY, -1]) {
      expect(isValidAdaptiveMbps(invalid)).toBe(false)
    }
    expect(isValidAdaptiveMbps(0)).toBe(true)
    expect(isValidAdaptiveMbps(18.5)).toBe(true)
  })
})

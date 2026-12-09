import { describe, expect, it } from 'vitest'

import type { AdaptiveProxyMember } from './adaptive-proxy'
import {
  adaptiveGroupColorScale,
  adaptiveSchedulingOpacity,
  adaptiveSchedulingReference,
  adaptiveSchedulingShare,
  compareAdaptiveShare,
} from './adaptive-scheduling'

const node: AdaptiveProxyMember = {
  name: 'Route A',
  weight: 5,
  available: true,
  share: 0.25,
  udpAvailable: true,
  udpShare: 0.81,
  cooldownRemainingMs: 0,
}

describe('adaptive scheduling display', () => {
  it('uses fixed 90/10 current fractions; same configured weight can have different tint', () => {
    const reference = adaptiveSchedulingReference(node)
    expect(reference.tcp).toEqual({ kind: 'share', value: 0.25 })
    expect(reference.udp).toEqual({ kind: 'share', value: 0.81 })
    expect(reference.value).toBeCloseTo(0.306)
    expect(adaptiveSchedulingReference({ ...node, weight: 99 })).toEqual(
      reference,
    )
    const other = adaptiveSchedulingReference({
      ...node,
      name: 'Route B',
      share: 0.75,
      udpShare: 0.19,
    })
    expect(other.value).toBeCloseTo(0.694)
    expect(adaptiveSchedulingOpacity(other.value, false)).toBeGreaterThan(
      adaptiveSchedulingOpacity(reference.value, false),
    )
    expect(adaptiveSchedulingOpacity(1, false)).toBe(0.22)
    expect(adaptiveSchedulingOpacity(1, true)).toBe(0.38)
  })

  it('normalizes against all reported group members, including the hidden leader', () => {
    const same = (name: string, ratio: number): AdaptiveProxyMember => ({
      ...node,
      name,
      share: ratio,
      udpShare: ratio,
    })
    const group = [same('NB', 0.398), same('HY', 0.409), same('Trojan', 0.193)]
    const colors = adaptiveGroupColorScale(group)
    expect(colors.get('HY')).toBe(1)
    expect(colors.get('NB')).toBeCloseTo(0.398 / 0.409)
    expect(colors.get('Trojan')).toBeCloseTo(0.193 / 0.409)
    const visibleAfterFiltering = ['Trojan', 'NB'].map((name) =>
      colors.get(name),
    )
    expect(visibleAfterFiltering[0]).toBeCloseTo(0.193 / 0.409)
    expect(visibleAfterFiltering[1]).toBeCloseTo(0.398 / 0.409)
    expect(adaptiveGroupColorScale([same('Trojan', 0.193)]).get('Trojan')).toBe(
      1,
    )
    expect(adaptiveGroupColorScale([same('A', 0.5), same('B', 0.5)])).toEqual(
      new Map([
        ['A', 1],
        ['B', 1],
      ]),
    )
    expect(
      adaptiveGroupColorScale([
        same('zero', 0),
        {
          ...node,
          name: 'unknown',
          share: null,
        },
      ]),
    ).toEqual(new Map([['zero', 0]]))
  })
  it('uses zero only for explicitly unsupported or confirmed unavailable-and-zero telemetry', () => {
    const udp = { ...node, udpAvailable: false, udpShare: 0 }
    const unsupported = adaptiveSchedulingReference(udp, false)
    const unavailable = adaptiveSchedulingReference(udp, true)
    expect(unsupported.udp).toEqual({ kind: 'unsupported' })
    expect(unavailable.udp).toEqual({
      kind: 'unavailable',
      zeroConfirmed: true,
    })
    expect(unavailable.value).toBeCloseTo(0.225)
    expect(unsupported.value).toBeCloseTo(0.225)
    expect(
      adaptiveSchedulingReference({ ...udp, udpShare: null }, true).value,
    ).toBeUndefined()
    expect(
      adaptiveSchedulingReference({ ...udp, udpShare: 0.02 }, true).value,
    ).toBeUndefined()
  })

  it('distinguishes a true zero from missing, invalid or unavailable telemetry', () => {
    const observedZero = adaptiveSchedulingReference({
      ...node,
      share: 0,
      udpShare: 0,
    })
    expect(observedZero.value).toBe(0)
    expect(observedZero.tcp).toEqual({ kind: 'share', value: 0 })
    expect(observedZero.udp).toEqual({ kind: 'share', value: 0 })
    expect(
      adaptiveSchedulingReference({ ...node, share: null }).value,
    ).toBeUndefined()
    expect(
      adaptiveSchedulingReference({ ...node, udpShare: 1.01 }).value,
    ).toBeUndefined()
    expect(adaptiveSchedulingShare(undefined, 'tcp')).toEqual({
      kind: 'unknown',
    })
    expect(adaptiveSchedulingReference(undefined, false).value).toBeUndefined()
    expect(adaptiveSchedulingOpacity(undefined, false)).toBe(0)
    expect(adaptiveSchedulingOpacity(observedZero.value, false)).toBe(0)
  })
  it('sorts live TCP and UDP shares separately, real zero above unavailable and ties in source order', () => {
    const local = [
      { ...node, name: 'zero', share: 0, udpShare: 0 },
      { ...node, name: 'a', share: 0.2, udpShare: 0.9 },
      { ...node, name: 'missing', share: null, udpShare: null },
      { ...node, name: 'b', share: 0.8, udpShare: 0.1 },
      { ...node, name: 'equal-a', share: 0.2, udpShare: 0.9 },
      {
        ...node,
        name: 'unavailable',
        available: false,
        udpAvailable: false,
        share: 0,
        udpShare: 0,
      },
    ]
    const sort = (transport: 'tcp' | 'udp') =>
      local
        .map((member, index) => ({
          member,
          index,
          share: adaptiveSchedulingShare(member, transport),
        }))
        .sort((a, b) =>
          compareAdaptiveShare(a.share, b.share, a.index - b.index),
        )
        .map(({ member }) => member.name)
    expect(sort('tcp')).toEqual([
      'b',
      'a',
      'equal-a',
      'zero',
      'missing',
      'unavailable',
    ])
    expect(sort('udp')).toEqual([
      'a',
      'equal-a',
      'b',
      'zero',
      'missing',
      'unavailable',
    ])
  })
})

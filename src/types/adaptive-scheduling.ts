import type { AdaptiveProxyMember } from './adaptive-proxy'

export type AdaptiveTransport = 'tcp' | 'udp'
export type AdaptiveSchedulingShare =
  | { kind: 'unknown' | 'unsupported' }
  | { kind: 'unavailable'; zeroConfirmed: boolean }
  | { kind: 'share'; value: number }

// The core normalizes these two scores against distinct eligible pools.
// The other transport, configured member weight and group maxima do not
// enter the display calculation.
export function adaptiveSchedulingShare(
  member: AdaptiveProxyMember | undefined,
  transport: AdaptiveTransport,
  udpSupported?: boolean,
): AdaptiveSchedulingShare {
  if (transport === 'udp' && udpSupported === false)
    return { kind: 'unsupported' }
  if (!member) return { kind: 'unknown' }
  const available = transport === 'tcp' ? member.available : member.udpAvailable
  const value = transport === 'tcp' ? member.share : member.udpShare
  if (available === false)
    return { kind: 'unavailable', zeroConfirmed: value === 0 }
  if (
    available !== true ||
    value === null ||
    !Number.isFinite(value) ||
    value < 0 ||
    value > 1
  ) {
    return { kind: 'unknown' }
  }
  return { kind: 'share', value }
}

export type AdaptiveSchedulingReference = {
  tcp: AdaptiveSchedulingShare
  udp: AdaptiveSchedulingShare
  value: number | undefined
}

function visualContribution(
  share: AdaptiveSchedulingShare,
): number | undefined {
  if (share.kind === 'share') return share.value
  if (
    share.kind === 'unsupported' ||
    (share.kind === 'unavailable' && share.zeroConfirmed)
  )
    return 0
}

export function adaptiveSchedulingReference(
  member: AdaptiveProxyMember | undefined,
  udpSupported?: boolean,
): AdaptiveSchedulingReference {
  const tcp = adaptiveSchedulingShare(member, 'tcp')
  const udp = adaptiveSchedulingShare(member, 'udp', udpSupported)
  const tcpValue = visualContribution(tcp)
  const udpValue = visualContribution(udp)
  return {
    tcp,
    udp,
    value:
      tcpValue === undefined || udpValue === undefined
        ? undefined
        : 0.9 * tcpValue + 0.1 * udpValue,
  }
}

const groupColorCache = new WeakMap<
  readonly AdaptiveProxyMember[],
  ReadonlyMap<string, number>
>()

// Derive color from the full group status snapshot, never a visible/sorted
// projection. Values remain 0–1 and do not alter displayed scheduler shares.
export function adaptiveGroupColorScale(
  members: readonly AdaptiveProxyMember[],
): ReadonlyMap<string, number> {
  const cached = groupColorCache.get(members)
  if (cached) return cached
  const scores = new Map<string, number>()
  let maximum = 0
  for (const member of members) {
    const { value } = adaptiveSchedulingReference(member)
    if (value === undefined) continue
    scores.set(member.name, value)
    maximum = Math.max(maximum, value)
  }
  if (maximum > 0) {
    for (const [name, score] of scores) scores.set(name, score / maximum)
  }
  groupColorCache.set(members, scores)
  return scores
}

export function adaptiveSchedulingOpacity(
  relative: number | undefined,
  dark: boolean,
): number {
  return (relative ?? 0) * (dark ? 0.38 : 0.22)
}

export function compareAdaptiveShare(
  left: AdaptiveSchedulingShare,
  right: AdaptiveSchedulingShare,
  sourceOrderDifference: number,
): number {
  if (left.kind === 'share' && right.kind === 'share') {
    return right.value - left.value || sourceOrderDifference
  }
  if (left.kind === 'share') return -1
  if (right.kind === 'share') return 1
  return sourceOrderDifference
}

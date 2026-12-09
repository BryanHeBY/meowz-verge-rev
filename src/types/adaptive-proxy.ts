import type { AdaptiveMemberStatus } from '@/services/bindings'

export type AdaptiveProxyMember = AdaptiveMemberStatus

export function isLoadBalanceType(type: string): boolean {
  return type === 'LoadBalance' || type === 'load-balance'
}

export function isValidAdaptiveMbps(value: number | null): value is number {
  return value !== null && Number.isFinite(value) && value >= 0
}

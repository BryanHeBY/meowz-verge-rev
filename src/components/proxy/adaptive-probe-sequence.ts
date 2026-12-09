import type { AdaptiveProbeResult } from '@/services/bindings'
import { isValidAdaptiveMbps } from '@/types/adaptive-proxy'

export type ProbeDirection = 'download' | 'upload'
export type ProbeTargets = Record<ProbeDirection, string>
export type ProbeStep = { direction: ProbeDirection; url: string }
export type GroupProbeStep = ProbeStep & { member: string }
export type MemberProbeStates = Partial<Record<ProbeDirection, ProbeState>>
export type GroupProbeStates = ReadonlyMap<string, MemberProbeStates>
export type ProbeState =
  | { kind: 'pending' | 'running' | 'failed' | 'cancelled' | 'skipped' }
  | { kind: 'complete'; result: AdaptiveProbeResult & { mbps: number } }

export const probeDirections: readonly ProbeDirection[] = ['download', 'upload']

// Sample size matches the core's 1 MiB limit. An override is never copied
// between directions; clearing a field restores only its own default.
export const defaultProbeSite = 'https://speed.cloudflare.com'
export const defaultProbeTargets: ProbeTargets = {
  download: `${defaultProbeSite}/__down?bytes=1048576`,
  upload: `${defaultProbeSite}/__up`,
}

function validSpeedUrl(value: string): boolean {
  if (value.length > 2048) return false
  try {
    const url = new URL(value)
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      url.hostname !== '' &&
      !url.username &&
      !url.password
    )
  } catch {
    return false
  }
}

export function planAdaptiveProbe(
  enabled: Record<ProbeDirection, boolean>,
  targets: ProbeTargets,
): ProbeStep[] {
  const steps = probeDirections
    .filter((direction) => enabled[direction])
    .map((direction) => ({
      direction,
      url: targets[direction].trim() || defaultProbeTargets[direction],
    }))
  if (!steps.every(({ url }) => validSpeedUrl(url))) return []
  if (new Set(steps.map(({ url }) => new URL(url).origin)).size > 1) return []
  return steps
}

export function planAdaptiveGroupProbe(
  members: readonly string[],
  steps: readonly ProbeStep[],
): GroupProbeStep[] {
  return [
    ...new Set(members.filter((member) => member.trim().length > 0)),
  ].flatMap((member) => steps.map((step) => ({ member, ...step })))
}

export function pendingGroupProbe(
  steps: readonly GroupProbeStep[],
): GroupProbeStates {
  const pending = new Map<string, MemberProbeStates>()
  for (const { member, direction } of steps) {
    const state = pending.get(member) ?? {}
    state[direction] = { kind: 'pending' }
    pending.set(member, state)
  }
  return pending
}

export function markUnfinishedGroupProbe(
  states: GroupProbeStates,
  kind: 'cancelled' | 'skipped',
): GroupProbeStates {
  const next = new Map<string, MemberProbeStates>()
  for (const [member, directions] of states) {
    const copy = { ...directions }
    for (const direction of probeDirections) {
      const state = directions[direction]
      if (state?.kind === 'pending' || state?.kind === 'running')
        copy[direction] = { kind }
    }
    next.set(member, copy)
  }
  return next
}

export async function runAdaptiveProbeSequence(
  steps: readonly GroupProbeStep[],
  measure: (
    step: GroupProbeStep,
  ) => Promise<{ ok: boolean; value: AdaptiveProbeResult }>,
  publish: (step: GroupProbeStep, state: ProbeState) => void,
  stopped: () => boolean,
): Promise<'complete' | 'stopped' | 'blocked'> {
  for (const step of steps) {
    if (stopped()) return 'stopped'
    publish(step, { kind: 'running' })
    let state: ProbeState = { kind: 'failed' }
    let blocked = false
    try {
      const measurement = await measure(step)
      if (measurement.ok && isValidAdaptiveMbps(measurement.value.mbps)) {
        state = {
          kind: 'complete',
          result: { ...measurement.value, mbps: measurement.value.mbps },
        }
      }
    } catch (error) {
      const code =
        typeof error === 'object' && error !== null && 'code' in error
          ? error.code
          : undefined
      blocked =
        code === 'adaptive_test_busy' ||
        code === 'adaptive_controller_unavailable'
    }
    if (stopped()) return 'stopped'
    publish(step, state)
    if (blocked) return 'blocked'
  }
  return 'complete'
}

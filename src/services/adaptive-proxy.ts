import {
  cancelAdaptiveProbe,
  getAdaptiveGroup,
  measureAdaptiveProxy,
} from '@/services/cmds'
import { mutate } from '@/services/mutate'
import { setCacheData, useQuery } from '@/services/query-client'
import { isLoadBalanceType } from '@/types/adaptive-proxy'

const adaptiveGroupKey = (group: string) =>
  ['adaptive-proxy-group', group] as const

export function useAdaptiveGroup(group: string, type: string, poll = false) {
  return useQuery({
    queryKey: adaptiveGroupKey(group),
    queryFn: () => getAdaptiveGroup(group),
    enabled: isLoadBalanceType(type) && group !== '',
    staleTime: 5_000,
    retry: false,
    refetchInterval: poll ? 5_000 : false,
  })
}

// Poll only groups whose visible member order explicitly follows a live share.
export function useAdaptiveSortGroups(
  groups: readonly string[],
  poll: boolean,
) {
  return useQuery({
    queryKey: ['adaptive-share-sort-groups', ...groups],
    queryFn: async () =>
      new Map(
        await Promise.all(
          groups.map(async (group) => {
            try {
              const snapshot = await getAdaptiveGroup(group)
              await setCacheData(adaptiveGroupKey(group), snapshot)
              return [group, snapshot] as const
            } catch {
              return [group, null] as const
            }
          }),
        ),
      ),
    enabled: groups.length > 0,
    staleTime: 5_000,
    retry: false,
    refetchInterval: poll ? 5_000 : false,
  })
}

export function measureAdaptiveNode(
  group: string,
  member: string,
  url: string,
  direction: 'download' | 'upload',
  apply: boolean,
) {
  return mutate(
    () => measureAdaptiveProxy(group, member, url, direction, apply),
    {
      id: 'adaptive-proxy-speed',
      revalidate: [adaptiveGroupKey(group)],
      errorNotice: false,
    },
  )
}

export function cancelAdaptiveNode(group: string) {
  return mutate(() => cancelAdaptiveProbe(group), {
    // Cancellation must not be serialized behind the test it interrupts.
    id: 'adaptive-proxy-speed-cancel',
    errorNotice: false,
  })
}

// One UI batch owns the exact native one-permit scheduler until its in-flight
// request and any explicit cancellation have both settled.
let batchActive = false
export function reserveAdaptiveProbeBatch(): (() => void) | undefined {
  if (batchActive) return undefined
  batchActive = true
  let released = false
  return () => {
    if (released) return
    released = true
    batchActive = false
  }
}

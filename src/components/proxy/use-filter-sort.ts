import delayManager from '@/services/delay'
import type { AdaptiveProxyMember } from '@/types/adaptive-proxy'
import {
  adaptiveSchedulingShare,
  compareAdaptiveShare,
} from '@/types/adaptive-scheduling'
import { memberDetails } from '@/types/proxy-view'
import { compareByDelay, DEFAULT_DELAY_TIMEOUT } from '@/utils/delay'
import { compileStringMatcher } from '@/utils/search-matcher'

import type { ResolvedMemberOccurrence } from './use-render-list'

export type ProxySortType = 0 | 1 | 2 | 3 | 4

export const isAdaptiveShareSort = (type: ProxySortType): type is 3 | 4 =>
  type === 3 || type === 4

export type ProxySearchState = {
  matchCase?: boolean
  matchWholeWord?: boolean
  useRegularExpression?: boolean
}

export function filterSort(
  proxies: ResolvedMemberOccurrence[],
  groupName: string,
  filterText: string,
  sortType: ProxySortType,
  latencyTimeout?: number,
  searchState?: ProxySearchState,
  adaptive?: readonly AdaptiveProxyMember[],
) {
  const fp = filterProxies(proxies, groupName, filterText, searchState)
  const sp = sortProxies(fp, groupName, sortType, latencyTimeout, adaptive)
  return sp
}

const regex1 = /delay([=<>])(\d+|timeout|error)/i
const regex2 = /type=(.*)/i

export const isDelayFilter = (filterText: string) =>
  regex1.test(filterText.trim())

function filterProxies(
  proxies: ResolvedMemberOccurrence[],
  groupName: string,
  filterText: string,
  searchState?: ProxySearchState,
) {
  const query = filterText.trim()
  if (!query) return proxies

  const res1 = regex1.exec(query)
  if (res1) {
    const symbol = res1[1]
    const symbol2 = res1[2].toLowerCase()
    const value =
      symbol2 === 'error' ? 1e5 : symbol2 === 'timeout' ? 3000 : +symbol2

    return proxies.filter(({ member }) => {
      const delay = delayManager.getDelayFix(member, groupName)

      if (delay < 0) return false
      if (symbol === '=' && symbol2 === 'error') return delay >= 1e5
      if (symbol === '=' && symbol2 === 'timeout')
        return delay < 1e5 && delay >= 3000
      if (symbol === '=') return delay == value
      if (symbol === '<') return delay <= value
      if (symbol === '>') return delay >= value
      return false
    })
  }

  const res2 = regex2.exec(query)
  if (res2) {
    const type = res2[1].toLowerCase()
    return proxies.filter(({ member }) =>
      (memberDetails(member)?.type ?? '').toLowerCase().includes(type),
    )
  }

  const {
    matchCase = false,
    matchWholeWord = false,
    useRegularExpression = false,
  } = searchState ?? {}
  const compiled = compileStringMatcher(query, {
    matchCase,
    matchWholeWord,
    useRegularExpression,
  })

  if (!compiled.isValid) return []
  return proxies.filter(({ member }) => compiled.matcher(member.ref.name))
}

function sortProxies(
  proxies: ResolvedMemberOccurrence[],
  groupName: string,
  sortType: ProxySortType,
  latencyTimeout?: number,
  adaptive?: readonly AdaptiveProxyMember[],
) {
  if (!proxies) return []
  if (sortType === 0) return proxies
  if (isAdaptiveShareSort(sortType)) {
    if (!adaptive) return proxies
    const transport = sortType === 3 ? 'tcp' : 'udp'
    const members = new Map(adaptive.map((member) => [member.name, member]))
    return proxies
      .map((proxy) => ({
        proxy,
        share: adaptiveSchedulingShare(
          members.get(proxy.member.ref.name),
          transport,
          memberDetails(proxy.member)?.udp,
        ),
      }))
      .sort((a, b) =>
        compareAdaptiveShare(
          a.share,
          b.share,
          a.proxy.memberIndex - b.proxy.memberIndex,
        ),
      )
      .map(({ proxy }) => proxy)
  }

  const effectiveTimeout =
    typeof latencyTimeout === 'number' && latencyTimeout > 0
      ? latencyTimeout
      : DEFAULT_DELAY_TIMEOUT

  if (sortType === 1 && proxies.length > 1) {
    return proxies
      .map((proxy) => ({
        proxy,
        delay: delayManager.getDelayFix(proxy.member, groupName),
      }))
      .sort((a, b) => compareByDelay(a.delay, b.delay, effectiveTimeout))
      .map(({ proxy }) => proxy)
  }
  const list = proxies.slice()
  if (sortType !== 1) {
    list.sort((a, b) => a.member.ref.name.localeCompare(b.member.ref.name))
  }

  return list
}

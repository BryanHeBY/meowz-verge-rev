import { describe, expect, it, vi } from 'vitest'

import {
  defaultProbeTargets,
  markUnfinishedGroupProbe,
  pendingGroupProbe,
  planAdaptiveGroupProbe,
  planAdaptiveProbe,
  runAdaptiveProbeSequence,
} from './adaptive-probe-sequence'

const targets = {
  download: 'https://fixture.test/get',
  upload: 'https://fixture.test/post',
}
const both = { download: true, upload: true }
const good = {
  ok: true,
  value: {
    bytes: 1024,
    mbps: 1,
    elapsedMs: 8,
    setupMs: null,
    timeLimited: false,
    applied: false,
  },
}

describe('Adaptive deep-test direction selection', () => {
  it('resolves blank and whitespace fields to independent Cloudflare defaults', () => {
    const blank = { download: '', upload: '  ' }
    expect(
      planAdaptiveProbe({ download: false, upload: false }, blank),
    ).toEqual([])
    expect(planAdaptiveProbe(both, blank)).toEqual([
      {
        direction: 'download',
        url: 'https://speed.cloudflare.com/__down?bytes=1048576',
      },
      { direction: 'upload', url: 'https://speed.cloudflare.com/__up' },
    ])
    expect(planAdaptiveProbe({ download: false, upload: true }, blank)).toEqual(
      [{ direction: 'upload', url: defaultProbeTargets.upload }],
    )
  })

  it('requires one origin for dual speed tests without deriving URLs or evaluating disabled inputs', () => {
    expect(
      planAdaptiveProbe(both, { download: targets.download, upload: '' }),
    ).toEqual([])
    expect(
      planAdaptiveProbe(both, {
        ...targets,
        upload: 'http://fixture.test/post',
      }),
    ).toEqual([])
    expect(
      planAdaptiveProbe(both, {
        ...targets,
        upload: 'https://fixture.test:9999/post',
      }),
    ).toEqual([])
    expect(
      planAdaptiveProbe(
        { download: true, upload: false },
        { download: targets.download, upload: 'file:///tmp/disabled' },
      ),
    ).toEqual([{ direction: 'download', url: targets.download }])
  })

  it('validates every selected endpoint, preserving each direction and stripping only surrounding spaces', () => {
    expect(
      planAdaptiveProbe(both, {
        ...targets,
        upload: 'https://user@fixture.test/post',
      }),
    ).toEqual([])
    expect(
      planAdaptiveProbe(both, { ...targets, upload: 'file:///tmp/fixture' }),
    ).toEqual([])
    expect(
      planAdaptiveProbe(both, {
        ...targets,
        upload: `https://fixture.test/${'a'.repeat(2048)}`,
      }),
    ).toEqual([])
    expect(
      planAdaptiveProbe(both, { ...targets, upload: ` ${targets.upload}  ` }),
    ).toEqual([
      { direction: 'download', url: targets.download },
      { direction: 'upload', url: targets.upload },
    ])
  })
})

describe('Adaptive group deep-test execution', () => {
  const plan = planAdaptiveGroupProbe(
    ['A', 'B', 'A'],
    planAdaptiveProbe(both, targets),
  )
  const aDown = { member: 'A', direction: 'download', url: targets.download }
  const aUp = { member: 'A', direction: 'upload', url: targets.upload }
  const bDown = { member: 'B', direction: 'download', url: targets.download }
  const bUp = { member: 'B', direction: 'upload', url: targets.upload }

  it('visits each node once in order, runs download then upload with no concurrency and keeps per-step outcomes', async () => {
    expect(plan).toEqual([aDown, aUp, bDown, bUp])
    let finish!: (value: typeof good) => void
    const first = new Promise<typeof good>((resolve) => {
      finish = resolve
    })
    const measure = vi
      .fn()
      .mockReturnValueOnce(first)
      .mockRejectedValueOnce(new Error('ordinary failure'))
      .mockResolvedValue(good)
    const publish = vi.fn()
    const run = runAdaptiveProbeSequence(plan, measure, publish, () => false)
    expect(measure.mock.calls).toEqual([[aDown]])
    finish(good)
    expect(await run).toBe('complete')
    expect(measure.mock.calls).toEqual([[aDown], [aUp], [bDown], [bUp]])
    expect(publish.mock.calls).toContainEqual([
      aDown,
      { kind: 'complete', result: good.value },
    ])
    expect(publish.mock.calls).toContainEqual([aUp, { kind: 'failed' }])
    expect(publish.mock.calls).toContainEqual([
      bUp,
      { kind: 'complete', result: good.value },
    ])
  })

  it('uses the same task sequence for a single member without adding its peers', async () => {
    const measure = vi.fn().mockResolvedValue(good)
    await runAdaptiveProbeSequence(
      planAdaptiveGroupProbe(['B'], planAdaptiveProbe(both, targets)),
      measure,
      vi.fn(),
      () => false,
    )
    expect(measure.mock.calls).toEqual([[bDown], [bUp]])
  })

  it('stops all remaining phases after cancellation and ignores late responses', async () => {
    let stop = false
    let finish!: (value: typeof good) => void
    const measure = vi.fn(
      () =>
        new Promise<typeof good>((resolve) => {
          finish = resolve
        }),
    )
    const publish = vi.fn()
    const run = runAdaptiveProbeSequence(plan, measure, publish, () => stop)
    stop = true
    finish(good)
    expect(await run).toBe('stopped')
    expect(measure).toHaveBeenCalledTimes(1)
    expect(publish.mock.calls).toEqual([[aDown, { kind: 'running' }]])
  })

  it.each(['adaptive_test_busy', 'adaptive_controller_unavailable'])(
    'does not start more work after global failure %s',
    async (code) => {
      const measure = vi.fn().mockRejectedValueOnce({ code })
      const publish = vi.fn()
      expect(
        await runAdaptiveProbeSequence(plan, measure, publish, () => false),
      ).toBe('blocked')
      expect(measure.mock.calls).toEqual([[aDown]])
      expect(publish.mock.calls).toEqual([
        [aDown, { kind: 'running' }],
        [aDown, { kind: 'failed' }],
      ])
    },
  )

  it('marks unperformed phases without erasing a completed result', () => {
    const pending = new Map(pendingGroupProbe(plan))
    pending.set('A', {
      download: { kind: 'complete', result: good.value },
      upload: { kind: 'running' },
    })
    expect([...markUnfinishedGroupProbe(pending, 'cancelled')]).toEqual([
      [
        'A',
        {
          download: { kind: 'complete', result: good.value },
          upload: { kind: 'cancelled' },
        },
      ],
      ['B', { download: { kind: 'cancelled' }, upload: { kind: 'cancelled' } }],
    ])
    expect(markUnfinishedGroupProbe(pending, 'skipped').get('B')).toEqual({
      download: { kind: 'skipped' },
      upload: { kind: 'skipped' },
    })
  })
})

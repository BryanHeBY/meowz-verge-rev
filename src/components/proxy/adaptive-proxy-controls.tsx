import { NetworkCheckRounded, SwapVertRounded } from '@mui/icons-material'
import {
  Alert,
  alpha,
  Box,
  Button,
  Checkbox,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  IconButton,
  MenuItem,
  Switch,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import {
  cancelAdaptiveNode,
  measureAdaptiveNode,
  reserveAdaptiveProbeBatch,
} from '@/services/adaptive-proxy'
import delayManager from '@/services/delay'
import {
  adaptiveSchedulingOpacity,
  type AdaptiveSchedulingReference,
} from '@/types/adaptive-scheduling'

import {
  defaultProbeTargets,
  markUnfinishedGroupProbe,
  pendingGroupProbe,
  planAdaptiveGroupProbe,
  planAdaptiveProbe,
  probeDirections,
  runAdaptiveProbeSequence,
  type GroupProbeStates,
} from './adaptive-probe-sequence'

type ActiveProbe = { stopped: boolean; cancel?: Promise<void> }

interface DialogProps {
  group: string
  members: readonly string[]
  memberName?: string
  onClose: () => void
}

function AdaptiveProbeDialog({
  group,
  members,
  memberName,
  onClose,
}: DialogProps) {
  const { t } = useTranslation()
  const [enabled, setEnabled] = useState({ download: true, upload: true })
  const [apply, setApply] = useState(true)
  const [busy, setBusy] = useState(false)
  const [cancelError, setCancelError] = useState(false)
  const [states, setStates] = useState<GroupProbeStates>(() => new Map())
  const [blocked, setBlocked] = useState(false)
  const activeRef = useRef<ActiveProbe | null>(null)
  const steps = planAdaptiveGroupProbe(
    members,
    planAdaptiveProbe(enabled, defaultProbeTargets),
  )

  useEffect(
    () => () => {
      if (activeRef.current) activeRef.current.stopped = true
      activeRef.current = null
    },
    [],
  )

  const run = async () => {
    if (activeRef.current || !steps.length) return
    const release = reserveAdaptiveProbeBatch()
    if (!release) {
      setBlocked(true)
      return
    }
    const job: ActiveProbe = { stopped: false }
    activeRef.current = job
    setBusy(true)
    setBlocked(false)
    setCancelError(false)
    setStates(pendingGroupProbe(steps))
    try {
      const outcome = await runAdaptiveProbeSequence(
        steps,
        ({ member, direction, url }) =>
          measureAdaptiveNode(group, member, url, direction, apply),
        ({ member, direction }, state) =>
          setStates((current) =>
            new Map(current).set(member, {
              ...current.get(member),
              [direction]: state,
            }),
          ),
        () => job.stopped || activeRef.current !== job,
      )
      if (outcome === 'blocked' && activeRef.current === job) {
        setBlocked(true)
        setStates((current) => markUnfinishedGroupProbe(current, 'skipped'))
      }
      await job.cancel
    } finally {
      release()
      if (activeRef.current === job) {
        activeRef.current = null
        setBusy(false)
      }
    }
  }

  const cancel = () => {
    const job = activeRef.current
    if (!job || job.stopped) return
    job.stopped = true
    setStates((current) => markUnfinishedGroupProbe(current, 'cancelled'))
    job.cancel = Promise.resolve()
      .then(() => cancelAdaptiveNode(group))
      .then(
        (result) => {
          if (!result.ok && activeRef.current === job) setCancelError(true)
        },
        () => {
          if (activeRef.current === job) setCancelError(true)
        },
      )
  }

  return (
    <Dialog
      open
      onClose={busy ? undefined : onClose}
      fullWidth
      maxWidth="sm"
      onClick={(event) => event.stopPropagation()}
    >
      <DialogTitle>
        {memberName
          ? t('proxies.page.adaptive.memberThroughput')
          : t('proxies.page.adaptive.groupDeepTest')}{' '}
        · {memberName ?? group}
      </DialogTitle>
      <DialogContent sx={{ display: 'grid', gap: 2 }}>
        <Typography color="text.secondary" variant="body2">
          {t('proxies.page.adaptive.groupBatchHint', {
            count: new Set(members).size,
          })}
        </Typography>
        <Box
          role="group"
          aria-label={t('proxies.page.adaptive.direction')}
          sx={{ display: 'flex', flexWrap: 'wrap' }}
        >
          {probeDirections.map((direction) => (
            <FormControlLabel
              key={direction}
              label={t(`proxies.page.adaptive.${direction}`)}
              control={
                <Switch
                  checked={enabled[direction]}
                  disabled={busy}
                  onChange={(event) => {
                    const checked = event.target.checked
                    setEnabled((current) => ({
                      ...current,
                      [direction]: checked,
                    }))
                  }}
                />
              }
            />
          ))}
        </Box>
        <TextField
          select
          label={t('proxies.page.adaptive.testSite', {
            defaultValue: 'Speed-test website',
          })}
          value="cloudflare"
          disabled={busy}
          fullWidth
        >
          <MenuItem value="cloudflare">
            Cloudflare · speed.cloudflare.com
          </MenuItem>
        </TextField>
        <FormControlLabel
          control={
            <Checkbox
              checked={apply}
              disabled={busy}
              onChange={(event) => setApply(event.target.checked)}
            />
          }
          label={t('proxies.page.adaptive.apply')}
        />
        {cancelError && (
          <Alert severity="warning">{t('proxies.page.adaptive.failed')}</Alert>
        )}
        {blocked && (
          <Alert severity="warning">
            {t('proxies.page.adaptive.groupBatchBlocked')}
          </Alert>
        )}
        <Box aria-live="polite" sx={{ display: 'grid', gap: 1.5 }}>
          {[...states].map(([member, directions]) => (
            <Box key={member} data-adaptive-probe-member={member}>
              <Typography variant="subtitle2" sx={{ overflowWrap: 'anywhere' }}>
                {member}
              </Typography>
              {probeDirections.map((direction) => {
                const state = directions[direction]
                if (!state) return null
                const label = t(`proxies.page.adaptive.${direction}`)
                const key =
                  state.kind === 'pending'
                    ? 'pending'
                    : state.kind === 'running'
                      ? 'running'
                      : state.kind === 'cancelled'
                        ? 'cancelled'
                        : state.kind === 'skipped'
                          ? 'skipped'
                          : 'failed'
                return state.kind === 'complete' ? (
                  <Box key={direction}>
                    <Typography sx={{ fontWeight: 600 }}>
                      {label} · {state.result.mbps.toFixed(2)} Mbps ·{' '}
                      {(state.result.bytes / 1024).toFixed(0)} KiB
                    </Typography>
                    <Typography variant="body2" color="text.secondary">
                      {state.result.applied
                        ? t('proxies.page.adaptive.applied')
                        : t('proxies.page.adaptive.notApplied')}
                    </Typography>
                  </Box>
                ) : (
                  <Typography
                    key={direction}
                    variant="body2"
                    color={
                      state.kind === 'failed' ? 'error.main' : 'text.secondary'
                    }
                  >
                    {label} · {t(`proxies.page.adaptive.${key}`)}
                  </Typography>
                )
              })}
            </Box>
          ))}
        </Box>
      </DialogContent>
      <DialogActions>
        {busy ? (
          <Button onClick={cancel}>{t('proxies.page.adaptive.cancel')}</Button>
        ) : (
          <Button onClick={onClose}>{t('proxies.page.adaptive.close')}</Button>
        )}
        <Button
          variant="contained"
          disabled={busy || !steps.length}
          onClick={() => void run()}
        >
          {busy
            ? t('proxies.page.adaptive.running')
            : t('proxies.page.adaptive.start')}
        </Button>
      </DialogActions>
    </Dialog>
  )
}

export function AdaptiveGroupProbeControl({
  group,
  members,
}: {
  group: string
  members: readonly string[]
}) {
  return <AdaptiveProbeControl group={group} members={members} />
}

function AdaptiveProbeControl({
  group,
  members,
  memberName,
}: {
  group: string
  members: readonly string[]
  memberName?: string
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const label = t(
    memberName
      ? 'proxies.page.adaptive.memberThroughput'
      : 'proxies.page.adaptive.groupThroughput',
  )
  if (!members.length) return null
  return (
    <>
      <Tooltip title={label}>
        <IconButton
          size="small"
          aria-label={`${label}: ${memberName ?? group}`}
          data-adaptive-group-probe={memberName ? undefined : group}
          data-adaptive-member-probe={memberName}
          sx={{ gap: 0.5 }}
          onClick={(event) => {
            event.stopPropagation()
            setOpen(true)
          }}
        >
          <SwapVertRounded fontSize="small" />
        </IconButton>
      </Tooltip>
      {open && (
        <AdaptiveProbeDialog
          group={group}
          members={members}
          memberName={memberName}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  )
}

interface ControlsProps {
  group: string
  canTest: boolean
  delay: number
  timeout: number
  onDelay: () => Promise<unknown>
  name: string
  reference: AdaptiveSchedulingReference
  colorScale: number | undefined
}

export function AdaptiveMemberControls({
  group,
  canTest,
  delay,
  timeout,
  onDelay,
  name,
  reference,
  colorScale,
}: ControlsProps) {
  const { t } = useTranslation()
  const percentage = (value: number) =>
    `${(value * 100).toFixed(1).replace(/\.0$/, '')}%`
  const value = reference.value
  const shareDisplay = (transport: 'tcp' | 'udp') => {
    const share = reference[transport]
    if (share.kind === 'share') return percentage(share.value)
    return t(
      share.kind === 'unsupported'
        ? 'proxies.page.adaptive.unsupported'
        : share.kind === 'unavailable'
          ? 'proxies.page.adaptive.unavailable'
          : 'proxies.page.adaptive.noData',
    )
  }

  return (
    <Box
      sx={{
        display: 'inline-flex',
        flexShrink: 0,
        whiteSpace: 'nowrap',
        alignItems: 'center',
        gap: 0.5,
      }}
    >
      {(['tcp', 'udp'] as const).map((transport) => {
        const fullLabel = `${transport.toUpperCase()} ${shareDisplay(transport)}`
        const label =
          reference[transport].kind === 'unknown'
            ? `${transport.toUpperCase()} –`
            : fullLabel
        return (
          <Tooltip key={transport} title={fullLabel}>
            <Chip
              size="small"
              label={label}
              aria-label={`${name} · ${fullLabel}`}
              data-adaptive-reference={
                transport === 'tcp' ? (value ?? 'unknown') : undefined
              }
              data-adaptive-visible-protocol={transport}
              sx={(theme) => ({
                height: 21,
                color:
                  colorScale === undefined ? 'text.secondary' : 'text.primary',
                bgcolor:
                  colorScale !== undefined && colorScale > 0
                    ? alpha(
                        theme.palette.primary.main,
                        adaptiveSchedulingOpacity(
                          colorScale,
                          theme.palette.mode === 'dark',
                        ),
                      )
                    : 'action.hover',
                '& .MuiChip-label': {
                  px: 0.5,
                  fontVariantNumeric: 'tabular-nums',
                },
              })}
            />
          </Tooltip>
        )
      })}
      {canTest && (
        <Box
          data-adaptive-member-tests={name}
          sx={{ display: 'inline-flex', flexShrink: 0, alignItems: 'center' }}
        >
          <IconButton
            size="small"
            color="inherit"
            title={t('proxies.page.adaptive.quickLatency')}
            aria-label={t('proxies.page.adaptive.memberLatency', {
              defaultValue: 'Measure node latency: {{name}}',
              name,
            })}
            aria-busy={delay === -2}
            disabled={delay === -2}
            onClick={(event) => {
              event.preventDefault()
              event.stopPropagation()
              void onDelay()
            }}
            sx={{ gap: 0.5 }}
          >
            {delay === -2 ? (
              <CircularProgress size={16} color="inherit" />
            ) : (
              <NetworkCheckRounded fontSize="small" />
            )}
            {delay > 0 && (
              <Box
                component="span"
                sx={{
                  fontSize: '0.75rem',
                  color: delayManager.formatDelayColor(delay, timeout),
                }}
              >
                {delayManager.formatDelay(delay, timeout)}
              </Box>
            )}
          </IconButton>
          <AdaptiveProbeControl
            group={group}
            members={[name]}
            memberName={name}
          />
        </Box>
      )}
    </Box>
  )
}

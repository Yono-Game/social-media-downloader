'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from '@/components/IntentLink'
import { Surface } from '@/components/Surface'
import type { ApiKeyStatus, ApiPlan } from '@/lib/apiProvider'

function CopyIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg className={className} viewBox='0 0 24 24' fill='none' stroke='currentColor' strokeWidth={1.8} strokeLinecap='round' strokeLinejoin='round'>
      <rect x='9' y='9' width='13' height='13' rx='2' />
      <path d='M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1' />
    </svg>
  )
}

function RefreshIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg className={className} viewBox='0 0 24 24' fill='none' stroke='currentColor' strokeWidth={1.8} strokeLinecap='round' strokeLinejoin='round'>
      <path d='M21 12a9 9 0 1 1-2.64-6.36' />
      <path d='M21 3v6h-6' />
    </svg>
  )
}

interface BucketStats {
  total: number
  success: number
  failed: number
  cacheHits: number
}

interface AdminKeyRow {
  id: string
  name: string
  email: string
  appName: string
  appUrl: string | null
  useCase: string | null
  plan: ApiPlan
  status: ApiKeyStatus
  keyPrefix: string | null
  rateLimitRpm: number
  monthlyLimit: number | null
  monthlyUsed: number
  totalRequests: number
  totalSuccess: number
  totalFailed: number
  lastHour: BucketStats
  today: BucketStats
  lastUsedAt: number | null
  approvedAt: number | null
  expiresAt: number | null
  declinedReason: string | null
  adminNotes: string | null
  allowedOrigins: string | null
  createdAt: number
  updatedAt: number
}

interface MinutePoint {
  minuteBucket: number
  label: string
  total: number
  success: number
  failed: number
  cacheHits: number
}

interface DayPoint {
  day: string
  total: number
  success: number
  failed: number
  cacheHits: number
}

interface OverviewPayload {
  success: boolean
  serverTime: number
  summary: {
    totalKeys: number
    pendingKeys: number
    approvedKeys: number
    declinedKeys: number
    suspendedKeys: number
    proKeys: number
    unlimitedKeys: number
    lastHour: BucketStats
    today: BucketStats
    allTime: { total: number; success: number; failed: number }
  }
  minutelySeries: MinutePoint[]
  dailySeries: DayPoint[]
  keys: AdminKeyRow[]
}

interface LogEntry {
  id: string
  apiKeyId?: string
  appName?: string
  email?: string
  keyPrefix?: string | null
  plan?: ApiPlan
  targetUrl: string
  platform: string
  mediaType: string
  quality: string
  status: 'success' | 'failed'
  httpStatus: number
  cacheStatus: string | null
  errorMessage: string | null
  durationMs: number | null
  country: string | null
  createdAt: number
}

interface KeyDetailPayload {
  success: boolean
  key: AdminKeyRow & { apiKey: string | null }
  minutelySeries: MinutePoint[]
  lastHour: BucketStats
  today: BucketStats
  daily: DayPoint[]
  recentLogs: LogEntry[]
}

function fmtNum(n: number | undefined | null): string {
  return (n ?? 0).toLocaleString()
}

function fmtDate(ms: number | null | undefined): string {
  if (!ms) return '—'
  return new Date(ms).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  })
}

function fmtDateTime(ms: number | null | undefined): string {
  if (!ms) return '—'
  return new Date(ms).toLocaleString()
}

function StatusPill({ status }: { status: ApiKeyStatus }) {
  const cls: Record<ApiKeyStatus, string> = {
    approved: 'border-emerald-400/30 bg-emerald-400/10 text-emerald-300',
    pending: 'border-amber-400/30 bg-amber-400/10 text-amber-300',
    declined: 'border-rose-400/30 bg-rose-400/10 text-rose-300',
    suspended: 'border-orange-400/30 bg-orange-400/10 text-orange-300',
    expired: 'border-white/20 bg-white/5 text-white/60',
  }
  return (
    <span
      className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-semibold capitalize ${cls[status]}`}
    >
      {status}
    </span>
  )
}

interface BarPoint {
  label?: string
  day?: string
  total: number
  success: number
  failed: number
  cacheHits: number
}

function MiniBarChart({
  points,
  labelKey,
  height = 96,
}: {
  points: BarPoint[]
  labelKey: 'label' | 'day'
  height?: number
}) {
  const maxTotal = Math.max(1, ...points.map((p) => p.total))
  return (
    <div className='flex items-end gap-[3px]' style={{ height }}>
      {points.map((p, idx) => {
        const totalPct = Math.max(p.total > 0 ? 6 : 2, Math.round((p.total / maxTotal) * 100))
        const failRatio = p.total > 0 ? p.failed / p.total : 0
        const failPct = Math.round(totalPct * failRatio)
        const okPct = Math.max(0, totalPct - failPct)
        const label = labelKey === 'label' ? (p.label ?? '') : (p.day ?? '')
        const title = `${label}: ${p.total} total (${p.success} ok, ${p.failed} fail, ${p.cacheHits} cache)`
        return (
          <div
            key={`${label}-${idx}`}
            title={title}
            className='group flex h-full flex-1 flex-col justify-end'
          >
            {failPct > 0 && (
              <div
                className='w-full rounded-t-[2px] bg-rose-400/85 transition-opacity group-hover:opacity-100'
                style={{ height: `${failPct}%` }}
              />
            )}
            <div
              className={`w-full transition-opacity group-hover:opacity-100 ${
                p.total > 0 ? 'bg-cyan-400/85' : 'bg-white/10'
              } ${failPct === 0 ? 'rounded-t-[2px]' : ''}`}
              style={{ height: `${okPct}%` }}
            />
          </div>
        )
      })}
    </div>
  )
}

export function AdminDashboard() {
  const [authChecked, setAuthChecked] = useState(false)
  const [authenticated, setAuthenticated] = useState(false)
  const [configured, setConfigured] = useState(true)
  const [secretInput, setSecretInput] = useState('')
  const [authError, setAuthError] = useState<string | null>(null)
  const [loggingIn, setLoggingIn] = useState(false)

  const [overview, setOverview] = useState<OverviewPayload | null>(null)
  const [loadingOverview, setLoadingOverview] = useState(false)
  const [pollMs, setPollMs] = useState<number>(3000)
  const [banner, setBanner] = useState<{ text: string; key?: string } | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)

  // Filters
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<string>('all')
  const [planFilter, setPlanFilter] = useState<string>('all')

  // Selected Key Detail drawer
  const [selectedKeyId, setSelectedKeyId] = useState<string | null>(null)
  const [keyDetail, setKeyDetail] = useState<KeyDetailPayload | null>(null)
  const [loadingDetail, setLoadingDetail] = useState(false)

  // Key edit form state inside drawer
  const [editPlan, setEditPlan] = useState<ApiPlan>('pro')
  const [editRpm, setEditRpm] = useState('120')
  const [editMonthlyLimit, setEditMonthlyLimit] = useState('100000')
  const [editOrigins, setEditOrigins] = useState('')
  const [editNotes, setEditNotes] = useState('')
  const [savingAction, setSavingAction] = useState(false)

  // Create key modal
  const [showCreate, setShowCreate] = useState(false)
  const [newName, setNewName] = useState('')
  const [newEmail, setNewEmail] = useState('')
  const [newAppName, setNewAppName] = useState('')
  const [newPlan, setNewPlan] = useState<ApiPlan>('pro')
  const [newDays, setNewDays] = useState('30')
  const [newRpm, setNewRpm] = useState('120')
  const [newMonthly, setNewMonthly] = useState('100000')

  // Global logs explorer
  const [logs, setLogs] = useState<LogEntry[]>([])
  const [logStatusFilter, setLogStatusFilter] = useState('')
  const [logPlatformFilter, setLogPlatformFilter] = useState('')
  const [logQuery, setLogQuery] = useState('')

  const copyText = useCallback(async (text: string, id: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedId(id)
      setTimeout(() => setCopiedId((c) => (c === id ? null : c)), 1800)
    } catch {
      // Ignore clipboard error
    }
  }, [])

  const fetchOverview = useCallback(async () => {
    if (!authenticated) return
    try {
      const res = await fetch('/api/admin/overview', { cache: 'no-store' })
      if (res.status === 401) {
        setAuthenticated(false)
        return
      }
      const data = (await res.json()) as OverviewPayload
      if (res.ok && data.success) {
        setOverview(data)
      }
    } finally {
      setLoadingOverview(false)
    }
  }, [authenticated])

  const fetchLogs = useCallback(async () => {
    if (!authenticated) return
    const params = new URLSearchParams()
    if (logStatusFilter) params.set('status', logStatusFilter)
    if (logPlatformFilter) params.set('platform', logPlatformFilter)
    if (logQuery.trim()) params.set('q', logQuery.trim())
    params.set('limit', '60')
    const res = await fetch(`/api/admin/logs?${params.toString()}`, { cache: 'no-store' })
    if (res.ok) {
      const data = (await res.json()) as { success?: boolean; logs?: LogEntry[] }
      if (data.success && data.logs) setLogs(data.logs)
    }
  }, [authenticated, logPlatformFilter, logQuery, logStatusFilter])

  const fetchKeyDetail = useCallback(async (id: string) => {
    setLoadingDetail(true)
    try {
      const res = await fetch(`/api/admin/key-detail?id=${encodeURIComponent(id)}`, {
        cache: 'no-store',
      })
      const data = (await res.json()) as KeyDetailPayload
      if (res.ok && data.success) {
        setKeyDetail(data)
        setEditPlan(data.key.plan)
        setEditRpm(String(data.key.rateLimitRpm))
        setEditMonthlyLimit(
          data.key.monthlyLimit === null ? '' : String(data.key.monthlyLimit),
        )
        setEditOrigins(data.key.allowedOrigins ?? '')
        setEditNotes(data.key.adminNotes ?? '')
      }
    } finally {
      setLoadingDetail(false)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const res = await fetch('/api/admin/auth', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'session' }),
        })
        const data = (await res.json()) as {
          authenticated?: boolean
          configured?: boolean
          error?: string
        }
        if (cancelled) return
        setConfigured(data.configured !== false && res.status !== 503)
        setAuthenticated(Boolean(data.authenticated))
        if (res.status === 503 && data.error) setAuthError(data.error)
      } catch {
        if (!cancelled) setAuthError('Could not connect to admin auth endpoint.')
      } finally {
        if (!cancelled) setAuthChecked(true)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (!authenticated) return
    let cancelled = false
    void (async () => {
      await Promise.all([fetchOverview(), fetchLogs()])
      if (cancelled) return
    })()
    return () => {
      cancelled = true
    }
  }, [authenticated, fetchLogs, fetchOverview])

  useEffect(() => {
    if (!authenticated || pollMs <= 0) return
    const timer = setInterval(() => {
      void fetchOverview()
      void fetchLogs()
      if (selectedKeyId) void fetchKeyDetail(selectedKeyId)
    }, pollMs)
    return () => clearInterval(timer)
  }, [authenticated, fetchKeyDetail, fetchLogs, fetchOverview, pollMs, selectedKeyId])

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault()
    setLoggingIn(true)
    setAuthError(null)
    try {
      const res = await fetch('/api/admin/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'login', secret: secretInput }),
      })
      const data = (await res.json()) as {
        success?: boolean
        authenticated?: boolean
        error?: string
      }
      if (!res.ok || !data.authenticated) {
        setAuthError(data.error ?? 'Invalid admin secret.')
        return
      }
      setAuthenticated(true)
      setSecretInput('')
    } catch {
      setAuthError('Network error during login.')
    } finally {
      setLoggingIn(false)
    }
  }

  async function handleLogout() {
    await fetch('/api/admin/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'logout' }),
    })
    setAuthenticated(false)
    setOverview(null)
  }

  async function runKeyAction(payload: Record<string, unknown>, successMsg: string) {
    setSavingAction(true)
    try {
      const res = await fetch('/api/admin/keys/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const data = (await res.json()) as {
        success?: boolean
        error?: string
        rawKey?: string | null
      }
      if (!res.ok || !data.success) {
        setBanner({ text: data.error ?? 'Action failed.' })
        return false
      }
      setBanner({ text: successMsg, ...(data.rawKey ? { key: data.rawKey } : {}) })
      await fetchOverview()
      if (selectedKeyId) await fetchKeyDetail(selectedKeyId)
      return true
    } finally {
      setSavingAction(false)
    }
  }

  async function handleCreateKey(e: React.FormEvent) {
    e.preventDefault()
    const ok = await runKeyAction(
      {
        action: 'create',
        name: newName,
        email: newEmail,
        appName: newAppName,
        plan: newPlan,
        durationDays: newDays === '0' ? null : Number(newDays || 30),
        rateLimitRpm: Number(newRpm || 0),
        monthlyLimit: newMonthly.trim() === '' ? null : Number(newMonthly),
      },
      `Created & approved ${newPlan.toUpperCase()} API key for ${newEmail}.`,
    )
    if (ok) {
      setShowCreate(false)
      setNewName('')
      setNewEmail('')
      setNewAppName('')
    }
  }

  const filteredKeys = useMemo(() => {
    const all = overview?.keys ?? []
    const q = search.trim().toLowerCase()
    return all.filter((k) => {
      if (statusFilter !== 'all' && k.status !== statusFilter) return false
      if (planFilter !== 'all' && k.plan !== planFilter) return false
      if (!q) return true
      return (
        k.name.toLowerCase().includes(q) ||
        k.email.toLowerCase().includes(q) ||
        k.appName.toLowerCase().includes(q) ||
        (k.keyPrefix ?? '').toLowerCase().includes(q)
      )
    })
  }, [overview?.keys, planFilter, search, statusFilter])

  const pendingList = useMemo(
    () => (overview?.keys ?? []).filter((k) => k.status === 'pending'),
    [overview?.keys],
  )

  if (!authChecked) {
    return (
      <Surface className='mx-auto max-w-md p-8 text-center text-sm text-white/60'>
        Checking admin session...
      </Surface>
    )
  }

  if (!authenticated) {
    return (
      <Surface glow radius='3xl' className='mx-auto max-w-md p-6 sm:p-8'>
        <h2 className='text-xl font-bold text-white'>Admin Control Sign-In</h2>
        <p className='mt-1 text-xs text-white/60'>
          Enter your Worker <code>ADMIN_SECRET</code> (or sign in via Google if your email is in{' '}
          <code>ADMIN_EMAILS</code>).
        </p>

        {!configured && (
          <div className='mt-4 rounded-xl border border-amber-400/30 bg-amber-400/10 p-3 text-xs text-amber-200'>
            <code>ADMIN_SECRET</code> / <code>DB</code> is not configured on this runtime yet. Set{' '}
            <code>ADMIN_SECRET</code> in <code>.env</code> / Cloudflare Worker secrets and apply D1
            migrations.
          </div>
        )}

        <form onSubmit={handleLogin} className='mt-5 space-y-3'>
          <input
            type='password'
            required
            value={secretInput}
            onChange={(e) => setSecretInput(e.target.value)}
            placeholder='Admin secret password'
            className='w-full rounded-xl border border-white/15 bg-black/40 px-3.5 py-2.5 text-sm text-white placeholder:text-white/40 focus:border-cyan-400/60 focus:outline-none'
          />
          {authError && (
            <p className='rounded-xl border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200'>
              {authError}
            </p>
          )}
          <button
            type='submit'
            disabled={loggingIn}
            className='btn-grad btn-press w-full rounded-xl py-2.5 text-sm font-semibold disabled:opacity-50'
          >
            {loggingIn ? 'Verifying...' : 'Unlock Admin Dashboard'}
          </button>
        </form>
      </Surface>
    )
  }

  const summary = overview?.summary

  return (
    <div className='space-y-6'>
      {/* Control Toolbar */}
      <Surface radius='2xl' className='flex flex-wrap items-center justify-between gap-3 p-4'>
        <div className='flex flex-wrap items-center gap-3'>
          <div className='flex items-center gap-2 text-xs font-medium text-white'>
            <span
              className={`h-2 w-2 rounded-full ${
                pollMs > 0 ? 'animate-pulse bg-emerald-400' : 'bg-white/30'
              }`}
            />
            <span>{pollMs > 0 ? 'Real-Time Live' : 'Paused'}</span>
          </div>
          <select
            value={pollMs}
            onChange={(e) => setPollMs(Number(e.target.value))}
            className='rounded-lg border border-white/15 bg-black/50 px-2.5 py-1.5 text-xs text-white'
          >
            <option value={3000}>Auto-refresh: 3s</option>
            <option value={5000}>Auto-refresh: 5s</option>
            <option value={15000}>Auto-refresh: 15s</option>
            <option value={0}>Auto-refresh: Off</option>
          </select>
          <button
            type='button'
            onClick={() => {
              void fetchOverview()
              void fetchLogs()
            }}
            className='inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-xs text-white/80 hover:text-white'
          >
            <RefreshIcon className={`h-3.5 w-3.5 ${loadingOverview ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          {overview?.serverTime && (
            <span className='text-[11px] text-white/45'>
              Updated {new Date(overview.serverTime).toLocaleTimeString()}
            </span>
          )}
        </div>

        <div className='flex flex-wrap items-center gap-2'>
          <button
            type='button'
            onClick={() => setShowCreate(true)}
            className='btn-grad btn-press rounded-lg px-3.5 py-1.5 text-xs font-semibold'
          >
            + Create Key
          </button>
          <button
            type='button'
            disabled={savingAction}
            onClick={() =>
              void runKeyAction(
                { action: 'prune_logs', keepDays: 30 },
                'Pruned download logs older than 30 days.',
              )
            }
            className='rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-xs text-white/75 hover:text-white'
          >
            Prune &gt;30d Logs
          </button>
          <Link
            href='/docs'
            className='rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-xs text-white/75 hover:text-white'
          >
            API Docs
          </Link>
          <button
            type='button'
            onClick={() => void handleLogout()}
            className='rounded-lg border border-rose-400/25 bg-rose-500/10 px-3 py-1.5 text-xs text-rose-200 hover:bg-rose-500/20'
          >
            Sign Out
          </button>
        </div>
      </Surface>

      {/* Action Feedback Banner */}
      {banner && (
        <div className='flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-cyan-400/35 bg-cyan-400/10 px-4 py-3 text-xs text-cyan-100'>
          <div className='space-y-1'>
            <div className='font-semibold text-white'>{banner.text}</div>
            {banner.key && (
              <div className='flex flex-wrap items-center gap-2'>
                <code className='rounded-lg bg-black/50 px-2.5 py-1 font-mono text-xs text-cyan-300'>
                  {banner.key}
                </code>
                <button
                  type='button'
                  onClick={() => void copyText(banner.key!, 'banner-key')}
                  className='inline-flex items-center gap-1 rounded-md bg-cyan-400 px-2.5 py-1 text-[11px] font-semibold text-[#04171b]'
                >
                  <CopyIcon className='h-3 w-3' />
                  {copiedId === 'banner-key' ? 'Copied!' : 'Copy Key'}
                </button>
              </div>
            )}
          </div>
          <button
            type='button'
            onClick={() => setBanner(null)}
            className='text-white/60 hover:text-white'
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Global KPI Cards */}
      <div className='grid gap-4 sm:grid-cols-2 lg:grid-cols-4'>
        <Surface radius='2xl' className='p-5'>
          <div className='text-xs font-medium text-white/55'>Last 1 Hour (Real-Time)</div>
          <div className='mt-2 text-2xl font-bold text-white'>
            {fmtNum(summary?.lastHour.total)}
          </div>
          <div className='mt-1.5 flex flex-wrap gap-3 text-xs'>
            <span className='text-emerald-300'>✓ {fmtNum(summary?.lastHour.success)} ok</span>
            <span className='text-rose-300'>✕ {fmtNum(summary?.lastHour.failed)} fail</span>
            <span className='text-cyan-300'>⚡ {fmtNum(summary?.lastHour.cacheHits)} cached</span>
          </div>
        </Surface>

        <Surface radius='2xl' className='p-5'>
          <div className='text-xs font-medium text-white/55'>Today (UTC)</div>
          <div className='mt-2 text-2xl font-bold text-white'>
            {fmtNum(summary?.today.total)}
          </div>
          <div className='mt-1.5 flex flex-wrap gap-3 text-xs'>
            <span className='text-emerald-300'>✓ {fmtNum(summary?.today.success)} ok</span>
            <span className='text-rose-300'>✕ {fmtNum(summary?.today.failed)} fail</span>
            <span className='text-cyan-300'>⚡ {fmtNum(summary?.today.cacheHits)} cached</span>
          </div>
        </Surface>

        <Surface radius='2xl' className='p-5'>
          <div className='text-xs font-medium text-white/55'>All-Time Downloads</div>
          <div className='mt-2 text-2xl font-bold text-white'>
            {fmtNum(summary?.allTime.total)}
          </div>
          <div className='mt-1.5 flex flex-wrap gap-3 text-xs'>
            <span className='text-emerald-300'>✓ {fmtNum(summary?.allTime.success)} ok</span>
            <span className='text-rose-300'>✕ {fmtNum(summary?.allTime.failed)} fail</span>
          </div>
        </Surface>

        <Surface radius='2xl' className='p-5'>
          <div className='text-xs font-medium text-white/55'>API Keys & Plans</div>
          <div className='mt-2 flex items-baseline gap-2'>
            <span className='text-2xl font-bold text-white'>
              {fmtNum(summary?.approvedKeys)}
            </span>
            <span className='text-xs text-white/55'>active / {fmtNum(summary?.totalKeys)} total</span>
          </div>
          <div className='mt-1.5 flex flex-wrap gap-2 text-xs'>
            <span className='text-amber-300'>{fmtNum(summary?.pendingKeys)} pending</span>
            <span className='text-white/55'>·</span>
            <span className='text-cyan-300'>{fmtNum(summary?.proKeys)} Pro</span>
            <span className='text-teal-300'>{fmtNum(summary?.unlimitedKeys)} Unlimited</span>
          </div>
        </Surface>
      </div>

      {/* Real-Time Charts: Last 60 Minutes & Daily Breakdown */}
      <div className='grid gap-5 lg:grid-cols-2'>
        <Surface radius='2xl' className='p-5'>
          <div className='mb-3 flex items-center justify-between'>
            <div>
              <h3 className='text-sm font-bold text-white'>Last 60 Minutes (Minute-by-Minute)</h3>
              <p className='text-[11px] text-white/50'>
                Cyan = Success · Rose = Failed (hover any bar for exact minute stats)
              </p>
            </div>
            <span className='text-xs font-semibold text-cyan-300'>
              {fmtNum(summary?.lastHour.total)} req/hr
            </span>
          </div>
          {overview?.minutelySeries ? (
            <MiniBarChart points={overview.minutelySeries} labelKey='label' height={110} />
          ) : null}
          <div className='mt-2 flex justify-between text-[10px] text-white/40'>
            <span>60m ago</span>
            <span>30m ago</span>
            <span>Now (UTC)</span>
          </div>
        </Surface>

        <Surface radius='2xl' className='p-5'>
          <div className='mb-3 flex items-center justify-between'>
            <div>
              <h3 className='text-sm font-bold text-white'>Every Day Downloads (Last 30 Days)</h3>
              <p className='text-[11px] text-white/50'>
                Daily success vs failed traffic across all API keys
              </p>
            </div>
            <span className='text-xs font-semibold text-white/75'>
              {overview?.dailySeries.length ?? 0} days
            </span>
          </div>
          {overview?.dailySeries && overview.dailySeries.length > 0 ? (
            <MiniBarChart points={overview.dailySeries} labelKey='day' height={110} />
          ) : (
            <div className='flex h-[110px] items-center justify-center text-xs text-white/40'>
              No daily traffic recorded yet
            </div>
          )}
          <div className='mt-2 flex justify-between text-[10px] text-white/40'>
            <span>{overview?.dailySeries[0]?.day ?? '—'}</span>
            <span>{overview?.dailySeries[overview.dailySeries.length - 1]?.day ?? '—'}</span>
          </div>
        </Surface>
      </div>

      {/* Pending Approvals Queue */}
      {pendingList.length > 0 && (
        <Surface glow radius='2xl' className='p-5'>
          <div className='mb-3 flex items-center justify-between'>
            <h3 className='text-base font-bold text-amber-200'>
              Pending API Key Approvals ({pendingList.length})
            </h3>
            <span className='text-xs text-white/55'>
              Keys cannot call the API until approved
            </span>
          </div>
          <div className='grid gap-3 md:grid-cols-2'>
            {pendingList.map((req) => (
              <div
                key={req.id}
                className='flex flex-col justify-between gap-3 rounded-xl border border-amber-400/25 bg-black/40 p-4'
              >
                <div>
                  <div className='flex items-center justify-between gap-2'>
                    <div className='font-semibold text-white'>{req.appName}</div>
                    <span className='rounded-full border border-cyan-400/30 bg-cyan-400/10 px-2.5 py-0.5 text-[11px] font-semibold uppercase text-cyan-300'>
                      Requested: {req.plan}
                    </span>
                  </div>
                  <div className='mt-1 text-xs text-white/70'>
                    {req.name} · {req.email}
                  </div>
                  {req.appUrl && (
                    <div className='mt-0.5 truncate text-xs text-cyan-300'>{req.appUrl}</div>
                  )}
                  {req.useCase && (
                    <p className='mt-1.5 text-xs text-white/55'>{req.useCase}</p>
                  )}
                  <div className='mt-1 text-[11px] text-white/40'>
                    Requested {fmtDateTime(req.createdAt)}
                  </div>
                </div>

                <div className='flex flex-wrap gap-2'>
                  <button
                    type='button'
                    disabled={savingAction}
                    onClick={() =>
                      void runKeyAction(
                        { action: 'approve', id: req.id, plan: 'pro', durationDays: 30 },
                        `Approved ${req.appName} on Pro Monthly (30d).`,
                      )
                    }
                    className='rounded-lg bg-emerald-400 px-3 py-1.5 text-xs font-semibold text-[#04171b] hover:bg-emerald-300'
                  >
                    Approve Pro (30d)
                  </button>
                  <button
                    type='button'
                    disabled={savingAction}
                    onClick={() =>
                      void runKeyAction(
                        { action: 'approve', id: req.id, plan: 'unlimited', durationDays: 30 },
                        `Approved ${req.appName} on Unlimited Monthly (30d).`,
                      )
                    }
                    className='btn-grad rounded-lg px-3 py-1.5 text-xs font-semibold'
                  >
                    Approve Unlimited (30d)
                  </button>
                  <button
                    type='button'
                    disabled={savingAction}
                    onClick={() => {
                      const reason = window.prompt(
                        'Decline reason (shown to developer):',
                        'Application did not meet API requirements.',
                      )
                      if (reason === null) return
                      void runKeyAction(
                        { action: 'decline', id: req.id, reason },
                        `Declined request from ${req.appName}.`,
                      )
                    }}
                    className='rounded-lg border border-rose-400/30 bg-rose-500/10 px-3 py-1.5 text-xs font-semibold text-rose-200 hover:bg-rose-500/20'
                  >
                    Decline
                  </button>
                </div>
              </div>
            ))}
          </div>
        </Surface>
      )}

      {/* All API Keys Table */}
      <Surface radius='2xl' className='p-5'>
        <div className='mb-4 flex flex-wrap items-center justify-between gap-3'>
          <div>
            <h3 className='text-base font-bold text-white'>
              All Developer API Keys ({filteredKeys.length})
            </h3>
            <p className='text-xs text-white/55'>
              Real-time Last 1h &amp; Today success/failed counts per key. Click Inspect for full history &amp; controls.
            </p>
          </div>
          <div className='flex flex-wrap items-center gap-2'>
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder='Search name, email, app, key...'
              className='rounded-xl border border-white/15 bg-black/40 px-3 py-1.5 text-xs text-white placeholder:text-white/40 focus:border-cyan-400/60 focus:outline-none'
            />
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className='rounded-xl border border-white/15 bg-black/50 px-2.5 py-1.5 text-xs text-white'
            >
              <option value='all'>All Status</option>
              <option value='approved'>Approved</option>
              <option value='pending'>Pending</option>
              <option value='declined'>Declined</option>
              <option value='suspended'>Suspended</option>
              <option value='expired'>Expired</option>
            </select>
            <select
              value={planFilter}
              onChange={(e) => setPlanFilter(e.target.value)}
              className='rounded-xl border border-white/15 bg-black/50 px-2.5 py-1.5 text-xs text-white'
            >
              <option value='all'>All Plans</option>
              <option value='pro'>Pro</option>
              <option value='unlimited'>Unlimited</option>
            </select>
          </div>
        </div>

        <div className='overflow-x-auto'>
          <table className='w-full text-left text-xs'>
            <thead className='border-b border-white/10 text-white/50'>
              <tr>
                <th className='py-2.5 pr-3'>Developer / App</th>
                <th className='py-2.5 pr-3'>Plan &amp; Status</th>
                <th className='py-2.5 pr-3'>Last 1 Hour</th>
                <th className='py-2.5 pr-3'>Today (UTC)</th>
                <th className='py-2.5 pr-3'>Monthly Quota</th>
                <th className='py-2.5 pr-3'>Expires</th>
                <th className='py-2.5 text-right'>Manage</th>
              </tr>
            </thead>
            <tbody className='divide-y divide-white/5 text-white/80'>
              {filteredKeys.map((k) => (
                <tr key={k.id} className='card-hover'>
                  <td className='py-3 pr-3'>
                    <div className='font-semibold text-white'>{k.appName}</div>
                    <div className='text-[11px] text-white/55'>
                      {k.name} · {k.email}
                    </div>
                    {k.keyPrefix && (
                      <code className='mt-0.5 inline-block font-mono text-[11px] text-cyan-300/80'>
                        {k.keyPrefix}
                      </code>
                    )}
                  </td>
                  <td className='py-3 pr-3'>
                    <div className='flex flex-col items-start gap-1'>
                      <StatusPill status={k.status} />
                      <span className='text-[11px] font-semibold uppercase text-cyan-300'>
                        {k.plan} · {k.rateLimitRpm > 0 ? `${k.rateLimitRpm} RPM` : '∞ RPM'}
                      </span>
                    </div>
                  </td>
                  <td className='whitespace-nowrap py-3 pr-3'>
                    <div className='font-semibold text-white'>{fmtNum(k.lastHour.total)}</div>
                    <div className='text-[11px]'>
                      <span className='text-emerald-300'>{fmtNum(k.lastHour.success)} ok</span> ·{' '}
                      <span className='text-rose-300'>{fmtNum(k.lastHour.failed)} fail</span>
                    </div>
                  </td>
                  <td className='whitespace-nowrap py-3 pr-3'>
                    <div className='font-semibold text-white'>{fmtNum(k.today.total)}</div>
                    <div className='text-[11px]'>
                      <span className='text-emerald-300'>{fmtNum(k.today.success)} ok</span> ·{' '}
                      <span className='text-rose-300'>{fmtNum(k.today.failed)} fail</span>
                    </div>
                  </td>
                  <td className='whitespace-nowrap py-3 pr-3'>
                    <div className='text-white'>
                      {fmtNum(k.monthlyUsed)} /{' '}
                      {k.monthlyLimit ? fmtNum(k.monthlyLimit) : 'Unlimited'}
                    </div>
                    <div className='text-[11px] text-white/45'>
                      All-time: {fmtNum(k.totalRequests)}
                    </div>
                  </td>
                  <td className='whitespace-nowrap py-3 pr-3 text-white/65'>
                    <div>{k.expiresAt ? fmtDate(k.expiresAt) : 'Never'}</div>
                    <div className='text-[10px] text-white/40'>
                      Last: {k.lastUsedAt ? new Date(k.lastUsedAt).toLocaleTimeString() : '—'}
                    </div>
                  </td>
                  <td className='whitespace-nowrap py-3 text-right'>
                    <div className='inline-flex items-center gap-1.5'>
                      <button
                        type='button'
                        onClick={() => {
                          setSelectedKeyId(k.id)
                          void fetchKeyDetail(k.id)
                        }}
                        className='rounded-lg border border-cyan-400/30 bg-cyan-400/10 px-2.5 py-1 text-[11px] font-semibold text-cyan-200 hover:bg-cyan-400/20'
                      >
                        Inspect / Edit
                      </button>
                      {k.status === 'approved' ? (
                        <button
                          type='button'
                          disabled={savingAction}
                          onClick={() =>
                            void runKeyAction(
                              { action: 'suspend', id: k.id },
                              `Suspended key for ${k.appName}.`,
                            )
                          }
                          className='rounded-lg border border-orange-400/30 bg-orange-500/10 px-2 py-1 text-[11px] text-orange-200 hover:bg-orange-500/20'
                        >
                          Suspend
                        </button>
                      ) : k.status !== 'pending' ? (
                        <button
                          type='button'
                          disabled={savingAction}
                          onClick={() =>
                            void runKeyAction(
                              { action: 'activate', id: k.id },
                              `Activated key for ${k.appName}.`,
                            )
                          }
                          className='rounded-lg border border-emerald-400/30 bg-emerald-500/10 px-2 py-1 text-[11px] text-emerald-200 hover:bg-emerald-500/20'
                        >
                          Activate
                        </button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
              {filteredKeys.length === 0 && (
                <tr>
                  <td colSpan={7} className='py-8 text-center text-white/45'>
                    No API keys match the current filters.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Surface>

      {/* Per-Key Inspection & Management Panel */}
      {selectedKeyId && (
        <Surface glow radius='3xl' className='p-5 sm:p-7'>
          <div className='flex flex-wrap items-start justify-between gap-3 border-b border-white/10 pb-4'>
            <div>
              <div className='flex items-center gap-2'>
                <h3 className='text-lg font-bold text-white'>
                  {keyDetail?.key.appName ?? 'Loading key details...'}
                </h3>
                {keyDetail && <StatusPill status={keyDetail.key.status} />}
              </div>
              {keyDetail && (
                <p className='mt-1 text-xs text-white/60'>
                  {keyDetail.key.name} · {keyDetail.key.email} · Created{' '}
                  {fmtDateTime(keyDetail.key.createdAt)}
                </p>
              )}
            </div>
            <button
              type='button'
              onClick={() => {
                setSelectedKeyId(null)
                setKeyDetail(null)
              }}
              className='rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-xs text-white/75 hover:text-white'
            >
              Close Inspector
            </button>
          </div>

          {loadingDetail && !keyDetail ? (
            <div className='py-8 text-center text-xs text-white/55'>Loading key telemetry...</div>
          ) : keyDetail ? (
            <div className='mt-5 space-y-6'>
              {/* Raw API Key & Quick Actions */}
              <div className='flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/10 bg-black/35 p-4'>
                <div>
                  <div className='text-[11px] font-semibold uppercase text-cyan-300'>
                    Unique API Key
                  </div>
                  {keyDetail.key.apiKey ? (
                    <div className='mt-1 flex flex-wrap items-center gap-2'>
                      <code className='rounded-lg bg-black/60 px-3 py-1 font-mono text-xs text-white'>
                        {keyDetail.key.apiKey}
                      </code>
                      <button
                        type='button'
                        onClick={() => void copyText(keyDetail.key.apiKey!, 'detail-key')}
                        className='inline-flex items-center gap-1 rounded-lg bg-cyan-400 px-2.5 py-1 text-xs font-semibold text-[#04171b]'
                      >
                        <CopyIcon className='h-3.5 w-3.5' />
                        {copiedId === 'detail-key' ? 'Copied!' : 'Copy'}
                      </button>
                    </div>
                  ) : (
                    <div className='mt-1 text-xs text-white/50'>
                      {keyDetail.key.keyPrefix ?? 'Not issued yet'}
                    </div>
                  )}
                </div>

                <div className='flex flex-wrap gap-2'>
                  <button
                    type='button'
                    disabled={savingAction}
                    onClick={() =>
                      void runKeyAction(
                        { action: 'rotate', id: keyDetail.key.id },
                        `Rotated API key for ${keyDetail.key.appName}.`,
                      )
                    }
                    className='rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-xs text-white hover:bg-white/10'
                  >
                    Rotate Key
                  </button>
                  <button
                    type='button'
                    disabled={savingAction}
                    onClick={() =>
                      void runKeyAction(
                        { action: 'update', id: keyDetail.key.id, addDays: 30 },
                        `Extended expiry by +30 days for ${keyDetail.key.appName}.`,
                      )
                    }
                    className='rounded-lg border border-cyan-400/30 bg-cyan-400/10 px-3 py-1.5 text-xs text-cyan-200 hover:bg-cyan-400/20'
                  >
                    +30 Days
                  </button>
                  <button
                    type='button'
                    disabled={savingAction}
                    onClick={() => {
                      if (
                        !window.confirm(
                          `Permanently delete ${keyDetail.key.appName} and its logs?`,
                        )
                      ) {
                        return
                      }
                      void runKeyAction(
                        { action: 'delete', id: keyDetail.key.id },
                        `Deleted API key ${keyDetail.key.appName}.`,
                      ).then((ok) => {
                        if (ok) {
                          setSelectedKeyId(null)
                          setKeyDetail(null)
                        }
                      })
                    }}
                    className='rounded-lg border border-rose-400/30 bg-rose-500/10 px-3 py-1.5 text-xs text-rose-200 hover:bg-rose-500/20'
                  >
                    Delete Key
                  </button>
                </div>
              </div>

              {/* Edit Plan & Limits Form */}
              <div className='grid gap-3 rounded-2xl border border-white/10 bg-white/[0.02] p-4 sm:grid-cols-2 lg:grid-cols-5'>
                <div>
                  <label htmlFor='edit-plan' className='mb-1 block text-[11px] text-white/60'>Plan</label>
                  <select
                    id='edit-plan'
                    value={editPlan}
                    onChange={(e) => {
                      const p = e.target.value === 'unlimited' ? 'unlimited' : 'pro'
                      setEditPlan(p)
                      if (p === 'unlimited') {
                        setEditRpm('1200')
                        setEditMonthlyLimit('')
                      } else {
                        setEditRpm('120')
                        setEditMonthlyLimit('100000')
                      }
                    }}
                    className='w-full rounded-lg border border-white/15 bg-black/50 px-2.5 py-2 text-xs text-white'
                  >
                    <option value='pro'>Pro Monthly</option>
                    <option value='unlimited'>Unlimited Monthly</option>
                  </select>
                </div>
                <div>
                  <label htmlFor='edit-rpm' className='mb-1 block text-[11px] text-white/60'>
                    Rate Limit RPM (0 = ∞)
                  </label>
                  <input
                    id='edit-rpm'
                    type='number'
                    value={editRpm}
                    onChange={(e) => setEditRpm(e.target.value)}
                    className='w-full rounded-lg border border-white/15 bg-black/50 px-2.5 py-2 text-xs text-white'
                  />
                </div>
                <div>
                  <label htmlFor='edit-monthly' className='mb-1 block text-[11px] text-white/60'>
                    Monthly Quota (blank = ∞)
                  </label>
                  <input
                    id='edit-monthly'
                    type='number'
                    value={editMonthlyLimit}
                    onChange={(e) => setEditMonthlyLimit(e.target.value)}
                    placeholder='Unlimited'
                    className='w-full rounded-lg border border-white/15 bg-black/50 px-2.5 py-2 text-xs text-white'
                  />
                </div>
                <div>
                  <label htmlFor='edit-origins' className='mb-1 block text-[11px] text-white/60'>
                    Allowed Origins (optional)
                  </label>
                  <input
                    id='edit-origins'
                    value={editOrigins}
                    onChange={(e) => setEditOrigins(e.target.value)}
                    placeholder='example.com, *.app.com'
                    className='w-full rounded-lg border border-white/15 bg-black/50 px-2.5 py-2 text-xs text-white'
                  />
                </div>
                <div>
                  <label htmlFor='edit-notes' className='mb-1 block text-[11px] text-white/60'>Admin Notes</label>
                  <input
                    id='edit-notes'
                    value={editNotes}
                    onChange={(e) => setEditNotes(e.target.value)}
                    placeholder='Manual payment ref...'
                    className='w-full rounded-lg border border-white/15 bg-black/50 px-2.5 py-2 text-xs text-white'
                  />
                </div>
                <div className='flex flex-wrap items-center gap-2 sm:col-span-2 lg:col-span-5'>
                  <button
                    type='button'
                    disabled={savingAction}
                    onClick={() =>
                      void runKeyAction(
                        {
                          action: 'update',
                          id: keyDetail.key.id,
                          plan: editPlan,
                          rateLimitRpm: Number(editRpm || 0),
                          monthlyLimit:
                            editMonthlyLimit.trim() === '' ? null : Number(editMonthlyLimit),
                          allowedOrigins: editOrigins,
                          adminNotes: editNotes,
                        },
                        `Saved updated settings for ${keyDetail.key.appName}.`,
                      )
                    }
                    className='btn-grad rounded-lg px-4 py-1.5 text-xs font-semibold'
                  >
                    Save Plan &amp; Limits
                  </button>
                  <button
                    type='button'
                    disabled={savingAction}
                    onClick={() =>
                      void runKeyAction(
                        {
                          action: 'update',
                          id: keyDetail.key.id,
                          resetMonthlyUsage: true,
                        },
                        `Reset monthly usage counter for ${keyDetail.key.appName}.`,
                      )
                    }
                    className='rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-xs text-white/80 hover:text-white'
                  >
                    Reset Monthly Usage
                  </button>
                  <button
                    type='button'
                    disabled={savingAction}
                    onClick={() =>
                      void runKeyAction(
                        { action: 'update', id: keyDetail.key.id, expiresAt: null },
                        `Removed expiry date for ${keyDetail.key.appName}.`,
                      )
                    }
                    className='rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-xs text-white/80 hover:text-white'
                  >
                    Set No Expiry
                  </button>
                </div>
              </div>

              {/* Per-Key Last 1h Chart + Daily Table */}
              <div className='grid gap-5 lg:grid-cols-2'>
                <div className='rounded-2xl border border-white/10 bg-black/30 p-4'>
                  <div className='mb-2 flex items-center justify-between text-xs'>
                    <span className='font-semibold text-white'>
                      This Key — Last 1 Hour ({fmtNum(keyDetail.lastHour.total)} total)
                    </span>
                    <span className='text-emerald-300'>
                      {fmtNum(keyDetail.lastHour.success)} ok ·{' '}
                      <span className='text-rose-300'>{fmtNum(keyDetail.lastHour.failed)} fail</span>
                    </span>
                  </div>
                  <MiniBarChart points={keyDetail.minutelySeries} labelKey='label' height={86} />
                </div>

                <div className='rounded-2xl border border-white/10 bg-black/30 p-4'>
                  <div className='mb-2 text-xs font-semibold text-white'>
                    This Key — Daily History (Last 14 Days)
                  </div>
                  <div className='max-h-36 overflow-y-auto'>
                    <table className='w-full text-left text-xs'>
                      <thead className='text-white/50'>
                        <tr>
                          <th className='py-1'>Day</th>
                          <th className='py-1'>Total</th>
                          <th className='py-1'>Success</th>
                          <th className='py-1'>Failed</th>
                          <th className='py-1'>Cached</th>
                        </tr>
                      </thead>
                      <tbody className='divide-y divide-white/5 text-white/75'>
                        {keyDetail.daily.map((d) => (
                          <tr key={d.day}>
                            <td className='py-1 font-mono text-[11px]'>{d.day}</td>
                            <td className='py-1 font-semibold'>{fmtNum(d.total)}</td>
                            <td className='py-1 text-emerald-300'>{fmtNum(d.success)}</td>
                            <td className='py-1 text-rose-300'>{fmtNum(d.failed)}</td>
                            <td className='py-1 text-cyan-300'>{fmtNum(d.cacheHits)}</td>
                          </tr>
                        ))}
                        {keyDetail.daily.length === 0 && (
                          <tr>
                            <td colSpan={5} className='py-4 text-center text-white/40'>
                              No daily activity yet
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>

              {/* Per-Key Download History */}
              <div>
                <h4 className='mb-2 text-sm font-bold text-white'>
                  Key Download History (Latest {keyDetail.recentLogs.length})
                </h4>
                <div className='max-h-72 overflow-auto rounded-2xl border border-white/10 bg-black/30'>
                  <table className='w-full text-left text-xs'>
                    <thead className='sticky top-0 border-b border-white/10 bg-[#101014] text-white/50'>
                      <tr>
                        <th className='px-3 py-2'>Time</th>
                        <th className='px-3 py-2'>Platform</th>
                        <th className='px-3 py-2'>URL</th>
                        <th className='px-3 py-2'>Status</th>
                        <th className='px-3 py-2'>Cache / ms</th>
                        <th className='px-3 py-2'>Error</th>
                      </tr>
                    </thead>
                    <tbody className='divide-y divide-white/5 text-white/75'>
                      {keyDetail.recentLogs.map((l) => (
                        <tr key={l.id}>
                          <td className='whitespace-nowrap px-3 py-2 text-white/50'>
                            {new Date(l.createdAt).toLocaleTimeString()}
                          </td>
                          <td className='px-3 py-2 capitalize'>
                            {l.platform} ({l.mediaType}/{l.quality})
                          </td>
                          <td className='max-w-[260px] truncate px-3 py-2 font-mono text-[11px]'>
                            {l.targetUrl}
                          </td>
                          <td className='whitespace-nowrap px-3 py-2'>
                            <span
                              className={
                                l.status === 'success' ? 'text-emerald-300' : 'text-rose-300'
                              }
                            >
                              {l.status} ({l.httpStatus})
                            </span>
                          </td>
                          <td className='whitespace-nowrap px-3 py-2 text-white/55'>
                            {l.cacheStatus ?? '—'} · {l.durationMs ?? 0}ms
                          </td>
                          <td className='max-w-[200px] truncate px-3 py-2 text-rose-300/80'>
                            {l.errorMessage ?? '—'}
                          </td>
                        </tr>
                      ))}
                      {keyDetail.recentLogs.length === 0 && (
                        <tr>
                          <td colSpan={6} className='py-6 text-center text-white/40'>
                            No downloads recorded for this key yet.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          ) : null}
        </Surface>
      )}

      {/* Global Live Download History Feed */}
      <Surface radius='2xl' className='p-5'>
        <div className='mb-4 flex flex-wrap items-center justify-between gap-3'>
          <div>
            <h3 className='text-base font-bold text-white'>
              Live Global Download History Feed
            </h3>
            <p className='text-xs text-white/55'>
              Every API download across all keys with status, latency, cache tier, and error diagnostics.
            </p>
          </div>
          <div className='flex flex-wrap items-center gap-2'>
            <input
              value={logQuery}
              onChange={(e) => setLogQuery(e.target.value)}
              placeholder='Filter URL, app, email...'
              className='rounded-xl border border-white/15 bg-black/40 px-3 py-1.5 text-xs text-white placeholder:text-white/40 focus:border-cyan-400/60 focus:outline-none'
            />
            <select
              value={logStatusFilter}
              onChange={(e) => setLogStatusFilter(e.target.value)}
              className='rounded-xl border border-white/15 bg-black/50 px-2.5 py-1.5 text-xs text-white'
            >
              <option value=''>All Results</option>
              <option value='success'>Success Only</option>
              <option value='failed'>Failed Only</option>
            </select>
            <input
              value={logPlatformFilter}
              onChange={(e) => setLogPlatformFilter(e.target.value)}
              placeholder='Platform (e.g. tiktok)'
              className='w-36 rounded-xl border border-white/15 bg-black/40 px-3 py-1.5 text-xs text-white placeholder:text-white/40 focus:border-cyan-400/60 focus:outline-none'
            />
          </div>
        </div>

        <div className='max-h-96 overflow-auto'>
          <table className='w-full text-left text-xs'>
            <thead className='sticky top-0 border-b border-white/10 bg-[#101014] text-white/50'>
              <tr>
                <th className='py-2 pr-3'>Time</th>
                <th className='py-2 pr-3'>App / Key</th>
                <th className='py-2 pr-3'>Platform</th>
                <th className='py-2 pr-3'>Target URL</th>
                <th className='py-2 pr-3'>Result</th>
                <th className='py-2 pr-3'>Cache / Speed</th>
                <th className='py-2'>Country / Error</th>
              </tr>
            </thead>
            <tbody className='divide-y divide-white/5 text-white/75'>
              {logs.map((l) => (
                <tr key={l.id} className='card-hover'>
                  <td className='whitespace-nowrap py-2 pr-3 text-white/50'>
                    {new Date(l.createdAt).toLocaleTimeString()}
                  </td>
                  <td className='py-2 pr-3'>
                    <div className='font-medium text-white'>{l.appName}</div>
                    <div className='text-[10px] text-white/45'>{l.plan?.toUpperCase()}</div>
                  </td>
                  <td className='whitespace-nowrap py-2 pr-3 capitalize'>{l.platform}</td>
                  <td className='max-w-[240px] truncate py-2 pr-3 font-mono text-[11px]'>
                    {l.targetUrl}
                  </td>
                  <td className='whitespace-nowrap py-2 pr-3'>
                    <span
                      className={
                        l.status === 'success' ? 'text-emerald-300' : 'text-rose-300'
                      }
                    >
                      {l.status} ({l.httpStatus})
                    </span>
                  </td>
                  <td className='whitespace-nowrap py-2 pr-3 text-white/60'>
                    {l.cacheStatus ?? '—'} · {l.durationMs ?? 0}ms
                  </td>
                  <td className='max-w-[200px] truncate py-2 text-white/55'>
                    {l.errorMessage ? (
                      <span className='text-rose-300'>{l.errorMessage}</span>
                    ) : (
                      <span>{l.country ?? '—'}</span>
                    )}
                  </td>
                </tr>
              ))}
              {logs.length === 0 && (
                <tr>
                  <td colSpan={7} className='py-8 text-center text-white/40'>
                    No download history logs yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Surface>

      {/* Manual Create Key Modal */}
      {showCreate && (
        <div className='fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm'>
          <Surface glow radius='2xl' className='w-full max-w-md p-6'>
            <h3 className='text-lg font-bold text-white'>Create Approved API Key</h3>
            <p className='mt-1 text-xs text-white/60'>
              Instantly issue an approved Pro or Unlimited API key manually.
            </p>
            <form onSubmit={handleCreateKey} className='mt-4 space-y-3'>
              <input
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder='Developer / Client Name'
                className='w-full rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white'
              />
              <input
                required
                type='email'
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
                placeholder='Email address'
                className='w-full rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white'
              />
              <input
                required
                value={newAppName}
                onChange={(e) => setNewAppName(e.target.value)}
                placeholder='Website / App Name'
                className='w-full rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white'
              />
              <div className='grid grid-cols-2 gap-2'>
                <div>
                  <label htmlFor='create-plan' className='mb-1 block text-[11px] text-white/60'>Plan</label>
                  <select
                    id='create-plan'
                    value={newPlan}
                    onChange={(e) => {
                      const p = e.target.value === 'unlimited' ? 'unlimited' : 'pro'
                      setNewPlan(p)
                      if (p === 'unlimited') {
                        setNewRpm('1200')
                        setNewMonthly('')
                      } else {
                        setNewRpm('120')
                        setNewMonthly('100000')
                      }
                    }}
                    className='w-full rounded-xl border border-white/15 bg-black/50 px-2.5 py-2 text-xs text-white'
                  >
                    <option value='pro'>Pro Monthly</option>
                    <option value='unlimited'>Unlimited Monthly</option>
                  </select>
                </div>
                <div>
                  <label htmlFor='create-days' className='mb-1 block text-[11px] text-white/60'>
                    Duration Days (0 = ∞)
                  </label>
                  <input
                    id='create-days'
                    type='number'
                    value={newDays}
                    onChange={(e) => setNewDays(e.target.value)}
                    className='w-full rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white'
                  />
                </div>
                <div>
                  <label htmlFor='create-rpm' className='mb-1 block text-[11px] text-white/60'>RPM Limit (0 = ∞)</label>
                  <input
                    id='create-rpm'
                    type='number'
                    value={newRpm}
                    onChange={(e) => setNewRpm(e.target.value)}
                    className='w-full rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white'
                  />
                </div>
                <div>
                  <label htmlFor='create-monthly' className='mb-1 block text-[11px] text-white/60'>
                    Monthly Quota (blank = ∞)
                  </label>
                  <input
                    id='create-monthly'
                    type='number'
                    value={newMonthly}
                    onChange={(e) => setNewMonthly(e.target.value)}
                    placeholder='Unlimited'
                    className='w-full rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white'
                  />
                </div>
              </div>
              <div className='flex justify-end gap-2 pt-2'>
                <button
                  type='button'
                  onClick={() => setShowCreate(false)}
                  className='rounded-xl border border-white/15 px-4 py-2 text-xs text-white/70 hover:text-white'
                >
                  Cancel
                </button>
                <button
                  type='submit'
                  disabled={savingAction}
                  className='btn-grad rounded-xl px-4 py-2 text-xs font-semibold'
                >
                  {savingAction ? 'Creating...' : 'Create & Issue Key'}
                </button>
              </div>
            </form>
          </Surface>
        </div>
      )}
    </div>
  )
}

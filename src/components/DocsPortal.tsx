'use client'

import { useCallback, useState } from 'react'
import Link from '@/components/IntentLink'
import { Surface } from '@/components/Surface'
import { CheckIcon } from '@/components/icons'
import { useHydrated } from '@/lib/clientEnv'
import { API_PLANS } from '@/config/apiPlans'
import type { ApiPlan } from '@/lib/apiProvider'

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

function SparklesIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg className={className} viewBox='0 0 24 24' fill='none' stroke='currentColor' strokeWidth={1.8} strokeLinecap='round' strokeLinejoin='round'>
      <path d='m12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3Z' />
    </svg>
  )
}

const CLAIM_STORAGE_KEY = 'smd_api_claim_token'

interface KeyUsageBucket {
  total: number
  success: number
  failed: number
  cacheHits: number
}

interface DeveloperKeySummary {
  id: string
  name: string
  email: string
  appName: string
  appUrl: string | null
  plan: ApiPlan
  status: string
  keyPrefix: string | null
  apiKey: string | null
  rateLimitRpm: number
  monthlyLimit: number | null
  monthlyUsed: number
  monthlyRemaining: number | null
  totalRequests: number
  totalSuccess: number
  totalFailed: number
  lastUsedAt: number | null
  approvedAt: number | null
  expiresAt: number | null
  declinedReason: string | null
  createdAt: number
  lastHour: KeyUsageBucket
  today: KeyUsageBucket
  daily: Array<{
    day: string
    total: number
    success: number
    failed: number
    cacheHits: number
  }>
  recentLogs: Array<{
    id: string
    targetUrl: string
    platform: string
    mediaType: string
    quality: string
    status: string
    httpStatus: number
    cacheStatus: string | null
    errorMessage: string | null
    durationMs: number | null
    createdAt: number
  }>
}

type CodeLang = 'curl' | 'javascript' | 'python' | 'php'

function formatTime(ms: number | null): string {
  if (!ms) return '—'
  return new Date(ms).toLocaleString()
}

function StatusBadge({ status }: { status: string }) {
  const styles: Record<string, string> = {
    approved: 'border-emerald-400/30 bg-emerald-400/10 text-emerald-300',
    pending: 'border-amber-400/30 bg-amber-400/10 text-amber-300',
    declined: 'border-rose-400/30 bg-rose-400/10 text-rose-300',
    suspended: 'border-orange-400/30 bg-orange-400/10 text-orange-300',
    expired: 'border-white/20 bg-white/5 text-white/60',
  }
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold capitalize ${
        styles[status] ?? styles.expired
      }`}
    >
      {status}
    </span>
  )
}

function buildCodeExample(lang: CodeLang, origin: string, sampleKey: string): string {
  const key = sampleKey || 'smd_live_YOUR_API_KEY'
  const endpoint = `${origin}/api/v1/download`

  switch (lang) {
    case 'curl':
      return `curl -X POST "${endpoint}" \\
  -H "Content-Type: application/json" \\
  -H "X-API-Key: ${key}" \\
  -d '{
    "url": "https://www.tiktok.com/@user/video/71234567890",
    "quality": "hd",
    "format": "video"
  }'`

    case 'javascript':
      return `const response = await fetch("${endpoint}", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "X-API-Key": "${key}",
  },
  body: JSON.stringify({
    url: "https://www.instagram.com/reel/ABC123/",
    quality: "hd",
    format: "video",
  }),
});

const data = await response.json();
if (!data.success) throw new Error(data.error);

// Use directVideoUrl when present, or downloadUrl (CDN proxy)
console.log(data.downloadUrl, data.metadata);`

    case 'python':
      return `import requests

res = requests.post(
    "${endpoint}",
    headers={
        "Content-Type": "application/json",
        "X-API-Key": "${key}",
    },
    json={
        "url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        "quality": "hd",
        "format": "video",
    },
    timeout=20,
)
data = res.json()
print(data["downloadUrl"], data["metadata"]["title"])`

    case 'php':
      return `<?php
$ch = curl_init("${endpoint}");
curl_setopt_array($ch, [
  CURLOPT_RETURNTRANSFER => true,
  CURLOPT_POST => true,
  CURLOPT_HTTPHEADER => [
    "Content-Type: application/json",
    "X-API-Key: ${key}",
  ],
  CURLOPT_POSTFIELDS => json_encode([
    "url" => "https://x.com/user/status/123456789",
    "quality" => "hd",
    "format" => "video",
  ]),
]);
$result = json_decode(curl_exec($ch), true);
print_r($result);`
  }
}

export function DocsPortal({ defaultBaseUrl }: { defaultBaseUrl: string }) {
  const hydrated = useHydrated()
  const origin = hydrated ? window.location.origin : defaultBaseUrl
  const [activeTab, setActiveTab] = useState<'request' | 'portal'>('request')

  // Key request form
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [appName, setAppName] = useState('')
  const [appUrl, setAppUrl] = useState('')
  const [useCase, setUseCase] = useState('')
  const [selectedPlan, setSelectedPlan] = useState<ApiPlan>('pro')
  const [submitting, setSubmitting] = useState(false)
  const [requestError, setRequestError] = useState<string | null>(null)
  const [createdToken, setCreatedToken] = useState<string | null>(null)

  // Key status / portal
  const [claimInput, setClaimInput] = useState(() => {
    if (typeof window === 'undefined') return ''
    try {
      return window.localStorage.getItem(CLAIM_STORAGE_KEY) ?? ''
    } catch {
      return ''
    }
  })
  const [portalLoading, setPortalLoading] = useState(false)
  const [portalError, setPortalError] = useState<string | null>(null)
  const [myKeys, setMyKeys] = useState<DeveloperKeySummary[]>([])
  const [revealedKeyIds, setRevealedKeyIds] = useState<Record<string, boolean>>({})
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [rotatingId, setRotatingId] = useState<string | null>(null)

  // Docs code language
  const [codeLang, setCodeLang] = useState<CodeLang>('curl')

  // Live API playground
  const [testKey, setTestKey] = useState('')
  const [testUrl, setTestUrl] = useState('https://www.tiktok.com/@tiktok/video/7106594312292453675')
  const [testQuality, setTestQuality] = useState<'hd' | 'sd'>('hd')
  const [testFormat, setTestFormat] = useState<'video' | 'audio'>('video')
  const [testing, setTesting] = useState(false)
  const [testMeta, setTestMeta] = useState<string | null>(null)
  const [testOutput, setTestOutput] = useState<string | null>(null)

  const copyText = useCallback(async (text: string, id: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedId(id)
      setTimeout(() => setCopiedId((curr) => (curr === id ? null : curr)), 1800)
    } catch {
      // Ignore clipboard failures
    }
  }, [])

  const fetchKeyStatus = useCallback(async (tokenOverride?: string) => {
    setPortalLoading(true)
    setPortalError(null)
    try {
      const tokenToUse = (tokenOverride ?? claimInput).trim()
      const res = await fetch('/api/keys/status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(tokenToUse ? { claimToken: tokenToUse } : {}),
      })
      const data = (await res.json()) as {
        success?: boolean
        error?: string
        keys?: DeveloperKeySummary[]
      }
      if (!res.ok || !data.success) {
        setMyKeys([])
        setPortalError(data.error ?? 'Could not load API key status.')
        return
      }
      const list = data.keys ?? []
      setMyKeys(list)
      const firstLive = list.find((k) => k.apiKey)?.apiKey
      if (firstLive && !testKey) setTestKey(firstLive)
    } catch {
      setPortalError('Network error while checking key status.')
    } finally {
      setPortalLoading(false)
    }
  }, [claimInput, testKey])

  async function handleRequestSubmit(e: React.FormEvent) {
    e.preventDefault()
    setSubmitting(true)
    setRequestError(null)
    try {
      const res = await fetch('/api/keys/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name,
          email,
          appName,
          appUrl,
          useCase,
          plan: selectedPlan,
        }),
      })
      const data = (await res.json()) as {
        success?: boolean
        error?: string
        claimToken?: string
      }
      if (!res.ok || !data.success || !data.claimToken) {
        setRequestError(data.error ?? 'Failed to submit API key request.')
        return
      }
      setCreatedToken(data.claimToken)
      setClaimInput(data.claimToken)
      try {
        window.localStorage.setItem(CLAIM_STORAGE_KEY, data.claimToken)
      } catch {
        // Ignore storage error
      }
      await fetchKeyStatus(data.claimToken)
    } catch {
      setRequestError('Network error while submitting request.')
    } finally {
      setSubmitting(false)
    }
  }

  async function handleRotateOwnKey(keyId: string) {
    if (!window.confirm('Rotate this API key? Your old key will stop working within seconds.')) {
      return
    }
    setRotatingId(keyId)
    try {
      const res = await fetch('/api/keys/status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          claimToken: claimInput.trim() || undefined,
          action: 'rotate',
          keyId,
        }),
      })
      const data = (await res.json()) as {
        success?: boolean
        error?: string
        keys?: DeveloperKeySummary[]
      }
      if (res.ok && data.success && data.keys) {
        setMyKeys(data.keys)
        setRevealedKeyIds((prev) => ({ ...prev, [keyId]: true }))
      } else {
        setPortalError(data.error ?? 'Could not rotate key.')
      }
    } finally {
      setRotatingId(null)
    }
  }

  async function runPlaygroundTest(e: React.FormEvent) {
    e.preventDefault()
    setTesting(true)
    setTestMeta(null)
    setTestOutput(null)
    const started = performance.now()
    try {
      const res = await fetch('/api/v1/download', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(testKey.trim() ? { 'X-API-Key': testKey.trim() } : {}),
        },
        body: JSON.stringify({
          url: testUrl.trim(),
          quality: testQuality,
          format: testFormat,
        }),
      })
      const elapsed = Math.round(performance.now() - started)
      const cache = res.headers.get('X-Cache') ?? '—'
      const rem = res.headers.get('X-RateLimit-Remaining') ?? '—'
      const plan = res.headers.get('X-Plan') ?? '—'
      setTestMeta(
        `HTTP ${res.status} · ${elapsed}ms · Plan: ${plan} · X-Cache: ${cache} · RPM Remaining: ${rem}`,
      )
      const json = await res.json().catch(() => ({ error: 'Non-JSON response' }))
      setTestOutput(JSON.stringify(json, null, 2))
    } catch (err) {
      setTestMeta('Request failed')
      setTestOutput(String(err))
    } finally {
      setTesting(false)
    }
  }

  function pickPlanAndScroll(plan: ApiPlan) {
    setSelectedPlan(plan)
    setActiveTab('request')
    document.getElementById('api-key-access')?.scrollIntoView({ behavior: 'smooth' })
  }

  const sampleKey = myKeys.find((k) => k.apiKey)?.apiKey ?? testKey

  return (
    <div className='space-y-10'>
      {/* Top nav strip */}
      <div className='flex flex-wrap items-center justify-between gap-3'>
        <div className='flex flex-wrap items-center gap-2 text-xs text-white/60'>
          <a
            href='#plans'
            className='rounded-full border border-white/10 bg-white/[0.04] px-3 py-1.5 transition-colors hover:border-white/30 hover:text-white'
          >
            Monthly Plans
          </a>
          <a
            href='#api-key-access'
            className='rounded-full border border-white/10 bg-white/[0.04] px-3 py-1.5 transition-colors hover:border-white/30 hover:text-white'
          >
            Request / Manage Key
          </a>
          <a
            href='#integration'
            className='rounded-full border border-white/10 bg-white/[0.04] px-3 py-1.5 transition-colors hover:border-white/30 hover:text-white'
          >
            API Reference
          </a>
          <a
            href='#playground'
            className='rounded-full border border-white/10 bg-white/[0.04] px-3 py-1.5 transition-colors hover:border-white/30 hover:text-white'
          >
            Live Playground
          </a>
        </div>
        <div className='flex items-center gap-2'>
          <Link
            href='/admin'
            className='rounded-full border border-white/15 bg-white/[0.04] px-3.5 py-1.5 text-xs font-medium text-white/75 transition-colors hover:border-white/30 hover:text-white'
          >
            Admin Dashboard →
          </Link>
        </div>
      </div>

      {/* Plans Section */}
      <section id='plans' className='scroll-mt-8'>
        <div className='mb-5 flex flex-wrap items-end justify-between gap-2'>
          <div>
            <h2 className='text-xl font-bold text-white sm:text-2xl'>
              Developer Monthly Plans
            </h2>
            <p className='mt-1 text-sm text-white/60'>
              Manual approval system — request your unique API key below and start calling endpoints once approved by Admin.
            </p>
          </div>
          <span className='rounded-full border border-cyan-400/25 bg-cyan-400/10 px-3 py-1 text-xs font-medium text-cyan-300'>
            Cloudflare Edge · Million-Request Scale
          </span>
        </div>

        <div className='grid gap-5 md:grid-cols-2'>
          {(['pro', 'unlimited'] as const).map((planKey) => {
            const plan = API_PLANS[planKey]
            const isUnlimited = planKey === 'unlimited'
            const isSelected = selectedPlan === planKey
            return (
              <Surface
                key={plan.id}
                glow={isUnlimited}
                radius='2xl'
                className={`p-6 transition-colors ${
                  isSelected ? 'ring-1 ring-cyan-400/50' : ''
                }`}
              >
                <div className='flex items-start justify-between gap-3'>
                  <div>
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide ${
                        isUnlimited
                          ? 'bg-cyan-400/20 text-cyan-200'
                          : 'bg-white/10 text-white/80'
                      }`}
                    >
                      {isUnlimited && <SparklesIcon className='h-3 w-3' />}
                      {plan.id}
                    </span>
                    <h3 className='mt-2 text-lg font-bold text-white'>{plan.name}</h3>
                    <p className='mt-0.5 text-xs text-white/60'>{plan.tagline}</p>
                  </div>
                  <div className='text-right'>
                    <div className='text-base font-bold text-cyan-300'>{plan.priceLabel}</div>
                    <div className='text-[11px] text-white/50'>30-day cycle</div>
                  </div>
                </div>

                <ul className='mt-5 space-y-2 text-sm text-white/75'>
                  {plan.features.map((feat) => (
                    <li key={feat} className='flex items-start gap-2'>
                      <CheckIcon className='mt-0.5 h-4 w-4 shrink-0 text-cyan-300' />
                      <span>{feat}</span>
                    </li>
                  ))}
                </ul>

                <button
                  type='button'
                  onClick={() => pickPlanAndScroll(plan.id)}
                  className={`mt-6 w-full rounded-xl px-4 py-2.5 text-sm font-semibold transition-all ${
                    isUnlimited
                      ? 'btn-grad btn-press'
                      : 'border border-white/15 bg-white/5 text-white hover:border-white/30 hover:bg-white/10'
                  }`}
                >
                  Request {plan.name} Key →
                </button>
              </Surface>
            )
          })}
        </div>
      </section>

      {/* Request & Key Status Portal */}
      <section id='api-key-access' className='scroll-mt-8'>
        <Surface glow radius='3xl' className='p-5 sm:p-8'>
          <div className='flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-4'>
            <div>
              <h2 className='text-xl font-bold text-white'>API Key Request & Developer Portal</h2>
              <p className='mt-1 text-xs text-white/60'>
                Submit your website/app details to request a key, or check approval status & live metrics.
              </p>
            </div>
            <div className='inline-flex rounded-full border border-white/10 bg-white/[0.03] p-1'>
              <button
                type='button'
                onClick={() => setActiveTab('request')}
                className={`rounded-full px-4 py-1.5 text-xs font-semibold transition-colors ${
                  activeTab === 'request'
                    ? 'bg-cyan-400 text-[#04171b]'
                    : 'text-white/70 hover:text-white'
                }`}
              >
                Request API Key
              </button>
              <button
                type='button'
                onClick={() => {
                  setActiveTab('portal')
                  void fetchKeyStatus()
                }}
                className={`rounded-full px-4 py-1.5 text-xs font-semibold transition-colors ${
                  activeTab === 'portal'
                    ? 'bg-cyan-400 text-[#04171b]'
                    : 'text-white/70 hover:text-white'
                }`}
              >
                My Key & Usage
              </button>
            </div>
          </div>

          {activeTab === 'request' ? (
            <form onSubmit={handleRequestSubmit} className='mt-6 space-y-4'>
              <div className='grid gap-4 sm:grid-cols-2'>
                <div>
                  <label htmlFor='req-name' className='mb-1.5 block text-xs font-medium text-white/75'>
                    Your Name / Company *
                  </label>
                  <input
                    id='req-name'
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder='e.g. Alex Rahman / MediaFlow'
                    className='w-full rounded-xl border border-white/15 bg-black/40 px-3.5 py-2.5 text-sm text-white placeholder:text-white/35 focus:border-cyan-400/60 focus:outline-none'
                  />
                </div>
                <div>
                  <label htmlFor='req-email' className='mb-1.5 block text-xs font-medium text-white/75'>
                    Developer Email *
                  </label>
                  <input
                    id='req-email'
                    required
                    type='email'
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder='dev@yourapp.com'
                    className='w-full rounded-xl border border-white/15 bg-black/40 px-3.5 py-2.5 text-sm text-white placeholder:text-white/35 focus:border-cyan-400/60 focus:outline-none'
                  />
                </div>
                <div>
                  <label htmlFor='req-app-name' className='mb-1.5 block text-xs font-medium text-white/75'>
                    Website / App Name *
                  </label>
                  <input
                    id='req-app-name'
                    required
                    value={appName}
                    onChange={(e) => setAppName(e.target.value)}
                    placeholder='e.g. FastSave Web / Telegram Bot'
                    className='w-full rounded-xl border border-white/15 bg-black/40 px-3.5 py-2.5 text-sm text-white placeholder:text-white/35 focus:border-cyan-400/60 focus:outline-none'
                  />
                </div>
                <div>
                  <label htmlFor='req-app-url' className='mb-1.5 block text-xs font-medium text-white/75'>
                    Website / App URL
                  </label>
                  <input
                    id='req-app-url'
                    value={appUrl}
                    onChange={(e) => setAppUrl(e.target.value)}
                    placeholder='https://yourwebsite.com'
                    className='w-full rounded-xl border border-white/15 bg-black/40 px-3.5 py-2.5 text-sm text-white placeholder:text-white/35 focus:border-cyan-400/60 focus:outline-none'
                  />
                </div>
              </div>

              <div className='grid gap-4 sm:grid-cols-2'>
                <div>
                  <span className='mb-1.5 block text-xs font-medium text-white/75'>
                    Monthly Plan *
                  </span>
                  <div className='grid grid-cols-2 gap-2'>
                    {(['pro', 'unlimited'] as const).map((p) => (
                      <button
                        key={p}
                        type='button'
                        onClick={() => setSelectedPlan(p)}
                        className={`rounded-xl border px-3 py-2.5 text-left text-xs transition-colors ${
                          selectedPlan === p
                            ? 'border-cyan-400 bg-cyan-400/15 text-white'
                            : 'border-white/15 bg-black/30 text-white/70 hover:border-white/30'
                        }`}
                      >
                        <div className='font-semibold capitalize'>{p} Monthly</div>
                        <div className='mt-0.5 text-[11px] text-white/55'>
                          {p === 'pro' ? '100k req / 120 RPM' : 'Unlimited / 1200+ RPM'}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <label htmlFor='req-use-case' className='mb-1.5 block text-xs font-medium text-white/75'>
                    Use Case &amp; Expected Traffic
                  </label>
                  <input
                    id='req-use-case'
                    value={useCase}
                    onChange={(e) => setUseCase(e.target.value)}
                    placeholder='e.g. Video downloader website, ~500k requests/month'
                    className='w-full rounded-xl border border-white/15 bg-black/40 px-3.5 py-2.5 text-sm text-white placeholder:text-white/35 focus:border-cyan-400/60 focus:outline-none'
                  />
                </div>
              </div>

              {requestError && (
                <p className='rounded-xl border border-rose-400/30 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-200'>
                  {requestError}
                </p>
              )}

              {createdToken && (
                <div className='rounded-xl border border-emerald-400/30 bg-emerald-500/10 p-4 text-xs text-emerald-100'>
                  <p className='font-semibold text-emerald-200'>
                    Request submitted! Save your Request Tracking Token:
                  </p>
                  <div className='mt-2 flex flex-wrap items-center gap-2'>
                    <code className='rounded-lg bg-black/50 px-3 py-1.5 font-mono text-xs text-cyan-300'>
                      {createdToken}
                    </code>
                    <button
                      type='button'
                      onClick={() => void copyText(createdToken, 'claim')}
                      className='inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/10 px-2.5 py-1.5 text-xs text-white hover:bg-white/20'
                    >
                      <CopyIcon className='h-3.5 w-3.5' />
                      {copiedId === 'claim' ? 'Copied!' : 'Copy Token'}
                    </button>
                    <button
                      type='button'
                      onClick={() => setActiveTab('portal')}
                      className='rounded-lg bg-cyan-400 px-3 py-1.5 text-xs font-semibold text-[#04171b]'
                    >
                      View Status →
                    </button>
                  </div>
                </div>
              )}

              <button
                type='submit'
                disabled={submitting}
                className='btn-grad btn-press inline-flex items-center justify-center rounded-xl px-6 py-3 text-sm font-semibold disabled:opacity-50'
              >
                {submitting ? 'Submitting Request...' : 'Submit API Key Request'}
              </button>
            </form>
          ) : (
            <div className='mt-6 space-y-5'>
              <div className='flex flex-wrap gap-2'>
                <input
                  value={claimInput}
                  onChange={(e) => setClaimInput(e.target.value)}
                  placeholder='Paste your Request Tracking Token (smd_req_...) or leave blank if signed in'
                  className='min-w-[240px] flex-1 rounded-xl border border-white/15 bg-black/40 px-3.5 py-2.5 font-mono text-xs text-white placeholder:font-sans placeholder:text-white/40 focus:border-cyan-400/60 focus:outline-none'
                />
                <button
                  type='button'
                  disabled={portalLoading}
                  onClick={() => void fetchKeyStatus()}
                  className='btn-grad btn-press inline-flex items-center gap-1.5 rounded-xl px-4 py-2.5 text-xs font-semibold disabled:opacity-50'
                >
                  <RefreshIcon className={`h-3.5 w-3.5 ${portalLoading ? 'animate-spin' : ''}`} />
                  {portalLoading ? 'Checking...' : 'Check Status'}
                </button>
              </div>

              {portalError && (
                <p className='rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3 text-xs text-white/70'>
                  {portalError}
                </p>
              )}

              {myKeys.map((k) => {
                const revealed = Boolean(revealedKeyIds[k.id])
                return (
                  <div
                    key={k.id}
                    className='space-y-4 rounded-2xl border border-white/10 bg-black/30 p-5'
                  >
                    <div className='flex flex-wrap items-start justify-between gap-3'>
                      <div>
                        <div className='flex items-center gap-2'>
                          <h3 className='text-base font-bold text-white'>{k.appName}</h3>
                          <StatusBadge status={k.status} />
                          <span className='rounded-full border border-cyan-400/30 bg-cyan-400/10 px-2.5 py-0.5 text-[11px] font-semibold uppercase text-cyan-300'>
                            {k.plan}
                          </span>
                        </div>
                        <p className='mt-1 text-xs text-white/55'>
                          {k.name} · {k.email} · Expires: {k.expiresAt ? formatTime(k.expiresAt) : 'Never'}
                        </p>
                      </div>
                      {k.status === 'approved' && (
                        <button
                          type='button'
                          disabled={rotatingId === k.id}
                          onClick={() => void handleRotateOwnKey(k.id)}
                          className='rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-xs text-white/75 hover:border-white/30 hover:text-white'
                        >
                          {rotatingId === k.id ? 'Rotating...' : 'Rotate Key'}
                        </button>
                      )}
                    </div>

                    {k.status === 'pending' && (
                      <p className='rounded-xl border border-amber-400/25 bg-amber-400/10 px-4 py-2.5 text-xs text-amber-200'>
                        Your request is pending admin approval. Once approved, your unique API key will appear right here.
                      </p>
                    )}

                    {k.status === 'declined' && (
                      <p className='rounded-xl border border-rose-400/25 bg-rose-400/10 px-4 py-2.5 text-xs text-rose-200'>
                        Request declined: {k.declinedReason || 'Contact admin for details.'}
                      </p>
                    )}

                    {k.status === 'approved' && k.apiKey && (
                      <div className='rounded-xl border border-cyan-400/25 bg-cyan-400/5 p-3.5'>
                        <div className='text-[11px] font-semibold uppercase tracking-wide text-cyan-300'>
                          Your Unique API Key
                        </div>
                        <div className='mt-1.5 flex flex-wrap items-center gap-2'>
                          <code className='rounded-lg bg-black/60 px-3 py-1.5 font-mono text-xs text-white'>
                            {revealed ? k.apiKey : `${k.apiKey.slice(0, 15)}••••••••••••••••••••`}
                          </code>
                          <button
                            type='button'
                            onClick={() =>
                              setRevealedKeyIds((prev) => ({ ...prev, [k.id]: !revealed }))
                            }
                            className='rounded-lg border border-white/15 bg-white/5 px-2.5 py-1.5 text-xs text-white/80 hover:text-white'
                          >
                            {revealed ? 'Hide' : 'Reveal'}
                          </button>
                          <button
                            type='button'
                            onClick={() => void copyText(k.apiKey!, `key-${k.id}`)}
                            className='inline-flex items-center gap-1 rounded-lg bg-cyan-400 px-3 py-1.5 text-xs font-semibold text-[#04171b]'
                          >
                            <CopyIcon className='h-3.5 w-3.5' />
                            {copiedId === `key-${k.id}` ? 'Copied!' : 'Copy Key'}
                          </button>
                          <button
                            type='button'
                            onClick={() => {
                              setTestKey(k.apiKey!)
                              document
                                .getElementById('playground')
                                ?.scrollIntoView({ behavior: 'smooth' })
                            }}
                            className='rounded-lg border border-cyan-400/30 px-2.5 py-1.5 text-xs text-cyan-300 hover:bg-cyan-400/10'
                          >
                            Test in Playground
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Live Usage Stats for Developer */}
                    <div className='grid grid-cols-2 gap-3 sm:grid-cols-4'>
                      <div className='rounded-xl border border-white/10 bg-white/[0.02] p-3'>
                        <div className='text-[11px] text-white/50'>Last 1 Hour</div>
                        <div className='mt-1 text-lg font-bold text-white'>{k.lastHour.total}</div>
                        <div className='text-[11px] text-emerald-300'>
                          {k.lastHour.success} ok · <span className='text-rose-300'>{k.lastHour.failed} fail</span>
                        </div>
                      </div>
                      <div className='rounded-xl border border-white/10 bg-white/[0.02] p-3'>
                        <div className='text-[11px] text-white/50'>Today (UTC)</div>
                        <div className='mt-1 text-lg font-bold text-white'>{k.today.total}</div>
                        <div className='text-[11px] text-emerald-300'>
                          {k.today.success} ok · <span className='text-rose-300'>{k.today.failed} fail</span>
                        </div>
                      </div>
                      <div className='rounded-xl border border-white/10 bg-white/[0.02] p-3'>
                        <div className='text-[11px] text-white/50'>Monthly Quota</div>
                        <div className='mt-1 text-lg font-bold text-white'>
                          {k.monthlyUsed.toLocaleString()}
                        </div>
                        <div className='text-[11px] text-white/55'>
                          of {k.monthlyLimit ? k.monthlyLimit.toLocaleString() : 'Unlimited'}
                        </div>
                      </div>
                      <div className='rounded-xl border border-white/10 bg-white/[0.02] p-3'>
                        <div className='text-[11px] text-white/50'>Rate Limit</div>
                        <div className='mt-1 text-lg font-bold text-white'>
                          {k.rateLimitRpm > 0 ? `${k.rateLimitRpm}/m` : 'Unlimited'}
                        </div>
                        <div className='text-[11px] text-white/55'>
                          All-time: {k.totalRequests.toLocaleString()}
                        </div>
                      </div>
                    </div>

                    {k.recentLogs.length > 0 && (
                      <div className='overflow-x-auto'>
                        <table className='w-full text-left text-xs'>
                          <thead className='border-b border-white/10 text-white/50'>
                            <tr>
                              <th className='py-2 pr-3'>Time</th>
                              <th className='py-2 pr-3'>Platform</th>
                              <th className='py-2 pr-3'>URL</th>
                              <th className='py-2 pr-3'>Status</th>
                              <th className='py-2'>Cache / Speed</th>
                            </tr>
                          </thead>
                          <tbody className='divide-y divide-white/5 text-white/75'>
                            {k.recentLogs.slice(0, 8).map((log) => (
                              <tr key={log.id}>
                                <td className='whitespace-nowrap py-2 pr-3 text-white/50'>
                                  {new Date(log.createdAt).toLocaleTimeString()}
                                </td>
                                <td className='py-2 pr-3 capitalize'>{log.platform}</td>
                                <td className='max-w-[220px] truncate py-2 pr-3 font-mono text-[11px]'>
                                  {log.targetUrl}
                                </td>
                                <td className='py-2 pr-3'>
                                  <span
                                    className={
                                      log.status === 'success'
                                        ? 'text-emerald-300'
                                        : 'text-rose-300'
                                    }
                                  >
                                    {log.status} ({log.httpStatus})
                                  </span>
                                </td>
                                <td className='whitespace-nowrap py-2 text-white/55'>
                                  {log.cacheStatus ?? '—'} · {log.durationMs ?? 0}ms
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </Surface>
      </section>

      {/* Integration Documentation */}
      <section id='integration' className='scroll-mt-8 space-y-6'>
        <Surface radius='3xl' className='p-5 sm:p-8'>
          <h2 className='text-xl font-bold text-white sm:text-2xl'>
            API Integration Documentation
          </h2>
          <p className='mt-1 text-sm text-white/60'>
            Works from any backend server (Node.js, Python, PHP, Go) or frontend web app with full CORS support.
          </p>

          <div className='mt-6 grid gap-4 sm:grid-cols-2'>
            <div className='rounded-2xl border border-white/10 bg-black/35 p-4'>
              <div className='text-xs font-semibold uppercase tracking-wide text-cyan-300'>
                Base URL
              </div>
              <code className='mt-1.5 block font-mono text-sm text-white'>{origin}/api/v1</code>
            </div>
            <div className='rounded-2xl border border-white/10 bg-black/35 p-4'>
              <div className='text-xs font-semibold uppercase tracking-wide text-cyan-300'>
                Authentication Header
              </div>
              <code className='mt-1.5 block font-mono text-sm text-white'>
                X-API-Key: smd_live_xxxxxxxxxxxx
              </code>
              <p className='mt-1 text-[11px] text-white/50'>
                Also supports <code>Authorization: Bearer &lt;key&gt;</code>
              </p>
            </div>
          </div>

          {/* Code Examples */}
          <div className='mt-6'>
            <div className='flex flex-wrap items-center justify-between gap-2'>
              <div className='inline-flex rounded-full border border-white/10 bg-white/[0.03] p-1'>
                {(
                  [
                    ['curl', 'cURL'],
                    ['javascript', 'JavaScript / Fetch'],
                    ['python', 'Python'],
                    ['php', 'PHP'],
                  ] as const
                ).map(([lang, label]) => (
                  <button
                    key={lang}
                    type='button'
                    onClick={() => setCodeLang(lang)}
                    className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                      codeLang === lang
                        ? 'bg-cyan-400 text-[#04171b]'
                        : 'text-white/65 hover:text-white'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <button
                type='button'
                onClick={() =>
                  void copyText(buildCodeExample(codeLang, origin, sampleKey), 'code-sample')
                }
                className='inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-xs text-white/80 hover:text-white'
              >
                <CopyIcon className='h-3.5 w-3.5' />
                {copiedId === 'code-sample' ? 'Copied!' : 'Copy Code'}
              </button>
            </div>
            <pre className='mt-3 overflow-x-auto rounded-2xl border border-white/10 bg-[#050507] p-4 font-mono text-xs leading-relaxed text-cyan-100'>
              <code>{buildCodeExample(codeLang, origin, sampleKey)}</code>
            </pre>
          </div>

          {/* Endpoints Reference */}
          <div className='mt-8 space-y-4'>
            <h3 className='text-base font-bold text-white'>Endpoints</h3>
            <div className='grid gap-3'>
              {[
                {
                  method: 'POST / GET',
                  path: '/api/v1/download',
                  desc: 'Resolve any TikTok, Instagram, YouTube, X/Twitter, Facebook, Pinterest, Reddit, Threads, Snapchat, Twitch, Vimeo, Dailymotion, LinkedIn, Telegram, SoundCloud, or generic public media URL.',
                  body: '{"url": "https://...", "quality": "hd" | "sd", "format": "video" | "audio"}',
                },
                {
                  method: 'POST',
                  path: '/api/v1/playlist',
                  desc: 'Expand a YouTube playlist, Reddit subreddit/user, Pinterest board, or Vimeo channel into individual downloadable URLs.',
                  body: '{"url": "https://www.youtube.com/playlist?list=..."}',
                },
                {
                  method: 'POST',
                  path: '/api/v1/subtitles',
                  desc: 'List available YouTube caption tracks or download a specific track in SRT or WebVTT format.',
                  body: '{"url": "https://youtu.be/...", "list": true}  or  {"url": "...", "lang": "en", "fmt": "srt"}',
                },
                {
                  method: 'GET',
                  path: '/api/v1/usage',
                  desc: 'Fetch your key’s real-time plan, expiry, monthly quota, last 1 hour stats, daily breakdown, and recent download logs.',
                  body: 'Headers: X-API-Key: <your-key>',
                },
                {
                  method: 'GET',
                  path: '/api/v1/platforms',
                  desc: 'Returns all supported platforms and their supported media types.',
                  body: 'No auth required',
                },
              ].map((ep) => (
                <div
                  key={ep.path}
                  className='rounded-2xl border border-white/10 bg-black/30 p-4'
                >
                  <div className='flex flex-wrap items-center gap-2'>
                    <span className='rounded-md bg-cyan-400/15 px-2 py-0.5 font-mono text-[11px] font-semibold text-cyan-300'>
                      {ep.method}
                    </span>
                    <code className='font-mono text-sm font-semibold text-white'>{ep.path}</code>
                  </div>
                  <p className='mt-1.5 text-xs text-white/65'>{ep.desc}</p>
                  <code className='mt-2 block rounded-lg bg-black/50 px-3 py-1.5 font-mono text-[11px] text-white/75'>
                    {ep.body}
                  </code>
                </div>
              ))}
            </div>
          </div>

          {/* Sample JSON & Headers */}
          <div className='mt-8 grid gap-5 lg:grid-cols-2'>
            <div>
              <h3 className='text-sm font-bold text-white'>Example JSON Response (200 OK)</h3>
              <pre className='mt-2 overflow-x-auto rounded-2xl border border-white/10 bg-[#050507] p-4 font-mono text-[11px] leading-relaxed text-emerald-200'>
                {`{
  "success": true,
  "downloadUrl": "${origin}/api/video?url=...",
  "audioUrl": "${origin}/api/audio?url=...",
  "metadata": {
    "title": "Sample Video Title",
    "author": "creator",
    "duration": 24,
    "thumbnail": "https://...",
    "platform": "tiktok",
    "isPhotoCarousel": false,
    "directVideoUrl": "https://cdn.example/clip.mp4",
    "images": []
  }
}`}
              </pre>
            </div>
            <div>
              <h3 className='text-sm font-bold text-white'>Response Headers & Status Codes</h3>
              <div className='mt-2 space-y-2 rounded-2xl border border-white/10 bg-black/30 p-4 text-xs text-white/70'>
                <div>
                  <strong className='text-white'>X-Cache:</strong> <code>HIT</code> (isolate RAM),{' '}
                  <code>EDGE</code> (Cloudflare colo cache), or <code>MISS</code>
                </div>
                <div>
                  <strong className='text-white'>X-RateLimit-Remaining:</strong> Remaining requests in current minute
                </div>
                <div>
                  <strong className='text-white'>X-Quota-Remaining:</strong> Remaining monthly calls (Pro)
                </div>
                <div className='border-t border-white/10 pt-2 text-[11px] leading-relaxed'>
                  <span className='text-cyan-300'>400</span> Invalid URL ·{' '}
                  <span className='text-cyan-300'>401</span> Missing/Invalid key ·{' '}
                  <span className='text-cyan-300'>403</span> Pending/Declined/Suspended/Expired ·{' '}
                  <span className='text-cyan-300'>422</span> Private/Unavailable post ·{' '}
                  <span className='text-cyan-300'>429</span> RPM or Monthly quota exceeded ·{' '}
                  <span className='text-cyan-300'>504</span> Upstream timeout
                </div>
              </div>
            </div>
          </div>
        </Surface>
      </section>

      {/* Live API Playground */}
      <section id='playground' className='scroll-mt-8'>
        <Surface radius='3xl' className='p-5 sm:p-8'>
          <h2 className='text-xl font-bold text-white'>Live API Playground</h2>
          <p className='mt-1 text-xs text-white/60'>
            Test your approved API key right from the browser against <code>POST /api/v1/download</code>.
          </p>

          <form onSubmit={runPlaygroundTest} className='mt-4 space-y-3'>
            <div className='grid gap-3 sm:grid-cols-2'>
              <input
                value={testKey}
                onChange={(e) => setTestKey(e.target.value)}
                placeholder='X-API-Key (smd_live_...)'
                className='rounded-xl border border-white/15 bg-black/40 px-3.5 py-2.5 font-mono text-xs text-white placeholder:text-white/40 focus:border-cyan-400/60 focus:outline-none'
              />
              <input
                value={testUrl}
                onChange={(e) => setTestUrl(e.target.value)}
                placeholder='Public video/post URL'
                className='rounded-xl border border-white/15 bg-black/40 px-3.5 py-2.5 text-xs text-white placeholder:text-white/40 focus:border-cyan-400/60 focus:outline-none'
              />
            </div>

            <div className='flex flex-wrap items-center gap-3'>
              <select
                value={testQuality}
                onChange={(e) => setTestQuality(e.target.value === 'sd' ? 'sd' : 'hd')}
                className='rounded-xl border border-white/15 bg-black/50 px-3 py-2 text-xs text-white'
              >
                <option value='hd'>Quality: HD</option>
                <option value='sd'>Quality: SD</option>
              </select>
              <select
                value={testFormat}
                onChange={(e) => setTestFormat(e.target.value === 'audio' ? 'audio' : 'video')}
                className='rounded-xl border border-white/15 bg-black/50 px-3 py-2 text-xs text-white'
              >
                <option value='video'>Format: Video / Auto</option>
                <option value='audio'>Format: MP3 Audio</option>
              </select>
              <button
                type='submit'
                disabled={testing}
                className='btn-grad btn-press rounded-xl px-5 py-2 text-xs font-semibold disabled:opacity-50'
              >
                {testing ? 'Testing...' : 'Send API Request'}
              </button>
            </div>
          </form>

          {testMeta && (
            <div className='mt-4 rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-2 font-mono text-xs text-cyan-300'>
              {testMeta}
            </div>
          )}
          {testOutput && (
            <pre className='mt-2 max-h-96 overflow-auto rounded-2xl border border-white/10 bg-[#050507] p-4 font-mono text-xs text-white/85'>
              {testOutput}
            </pre>
          )}
        </Surface>
      </section>
    </div>
  )
}

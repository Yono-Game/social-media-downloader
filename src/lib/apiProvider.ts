/**
 * Core Developer API Provider engine: plans, API keys, high-speed edge auth &
 * rate limiting, encrypted key storage, non-blocking D1 telemetry batches, and
 * admin authentication.
 *
 * Kept free of imports from apiRoutes.ts / auth/routes.ts so the Worker
 * bundle stays cycle-free (see importCycles.test.ts).
 */

import type { D1Database } from '@cloudflare/workers-types'
import {
  ACCESS_TOKEN_TTL_MS,
  base64UrlDecode,
  base64UrlEncode,
  sha256Hex,
} from './proToken'
import { envVar, type WorkerEnv } from './workerEnv'
import type { WaitUntilContext } from './edgeCache'

export type ApiPlan = 'pro' | 'unlimited'
export type ApiKeyStatus = 'pending' | 'approved' | 'declined' | 'suspended' | 'expired'

export const PLAN_DEFAULTS: Record<
  ApiPlan,
  { defaultRateLimitRpm: number; defaultMonthlyLimit: number | null; defaultDurationDays: number }
> = {
  pro: { defaultRateLimitRpm: 120, defaultMonthlyLimit: 100_000, defaultDurationDays: 30 },
  unlimited: { defaultRateLimitRpm: 1200, defaultMonthlyLimit: null, defaultDurationDays: 30 },
}

export interface ApiKeyRecord {
  id: string
  user_id: string | null
  name: string
  email: string
  app_name: string
  app_url: string | null
  use_case: string | null
  plan: ApiPlan
  status: ApiKeyStatus
  key_prefix: string | null
  key_hash: string | null
  key_ciphertext: string | null
  rate_limit_rpm: number
  monthly_limit: number | null
  monthly_used: number
  usage_month: string | null
  total_requests: number
  total_success: number
  total_failed: number
  last_used_at: number | null
  approved_at: number | null
  expires_at: number | null
  declined_reason: string | null
  admin_notes: string | null
  allowed_origins: string | null
  created_at: number
  updated_at: number
}

export type AuthenticatedKey = Pick<
  ApiKeyRecord,
  | 'id'
  | 'user_id'
  | 'name'
  | 'email'
  | 'app_name'
  | 'plan'
  | 'status'
  | 'key_prefix'
  | 'rate_limit_rpm'
  | 'monthly_limit'
  | 'monthly_used'
  | 'usage_month'
  | 'expires_at'
  | 'allowed_origins'
>

export interface RateLimitInfo {
  limit: number
  remaining: number
  resetSeconds: number
  monthlyLimit: number | null
  monthlyRemaining: number | null
}

export type ApiKeyAuthResult =
  | { ok: true; key: AuthenticatedKey; rateLimit: RateLimitInfo }
  | { ok: false; status: number; error: string; headers?: Record<string, string> }

const encoder = new TextEncoder()
const decoder = new TextDecoder()

export const ADMIN_COOKIE = 'smd_admin'
export const ADMIN_SESSION_TTL_MS = 12 * 60 * 60 * 1000

const KEY_CACHE_TTL_MS = 10_000
const NEGATIVE_CACHE_TTL_MS = 3_000
const MAX_KEY_CACHE_ENTRIES = 2_000

interface KeyCacheEntry {
  key: AuthenticatedKey | null
  expiresAt: number
}

// Per-isolate caches to keep million-traffic API authentication sub-millisecond
// and protect D1 from repeated identical lookups on hot keys.
const keyCache = new Map<string, KeyCacheEntry>()
const rpmBuckets = new Map<string, { minute: number; count: number }>()
const monthlyDeltaCache = new Map<string, { month: string; count: number }>()

export function resetApiProviderCaches(): void {
  keyCache.clear()
  rpmBuckets.clear()
  monthlyDeltaCache.clear()
}

export function invalidateApiKeyCache(keyHash?: string | null): void {
  if (keyHash) {
    keyCache.delete(keyHash)
    return
  }
  keyCache.clear()
}

export function utcMonth(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 7)
}

export function utcDay(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10)
}

export function minuteBucket(nowMs: number): number {
  return Math.floor(nowMs / 60_000)
}

/** Generate a fresh API key (`smd_live_...`) and its lookup hash + display prefix. */
export async function generateApiKeyPair(): Promise<{
  rawKey: string
  prefix: string
  keyHash: string
}> {
  const bytes = new Uint8Array(24)
  crypto.getRandomValues(bytes)
  const rawKey = `smd_live_${base64UrlEncode(bytes)}`
  const prefix = `${rawKey.slice(0, 15)}...${rawKey.slice(-4)}`
  const keyHash = await sha256Hex(rawKey)
  return { rawKey, prefix, keyHash }
}

/** Generate a claim token (`smd_req_...`) so unauthenticated requesters can track approval. */
export async function generateClaimToken(): Promise<{
  claimToken: string
  claimTokenHash: string
}> {
  const bytes = new Uint8Array(18)
  crypto.getRandomValues(bytes)
  const claimToken = `smd_req_${base64UrlEncode(bytes)}`
  const claimTokenHash = await sha256Hex(claimToken)
  return { claimToken, claimTokenHash }
}

function keyEncryptionSecret(env?: WorkerEnv): string {
  return envVar(env, 'PRO_TOKEN_SECRET') || envVar(env, 'ADMIN_SECRET')
}

async function deriveAesKey(secret: string, usage: KeyUsage[]): Promise<CryptoKey> {
  const rawHash = await crypto.subtle.digest('SHA-256', encoder.encode(`smd-key-wrap:${secret}`))
  return crypto.subtle.importKey('raw', rawHash, { name: 'AES-GCM' }, false, usage)
}

/** Encrypt a raw API key with AES-256-GCM so approved owners can retrieve it safely. */
export async function encryptApiKey(
  rawKey: string,
  env?: WorkerEnv,
): Promise<string | null> {
  const secret = keyEncryptionSecret(env)
  if (!secret) return null
  const iv = new Uint8Array(12)
  crypto.getRandomValues(iv)
  const key = await deriveAesKey(secret, ['encrypt'])
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    encoder.encode(rawKey),
  )
  return `${base64UrlEncode(iv)}.${base64UrlEncode(new Uint8Array(encrypted))}`
}

export async function decryptApiKey(
  ciphertext: string | null | undefined,
  env?: WorkerEnv,
): Promise<string | null> {
  if (!ciphertext) return null
  const secret = keyEncryptionSecret(env)
  if (!secret) return null
  const [ivPart, dataPart] = ciphertext.split('.')
  if (!ivPart || !dataPart) return null
  try {
    const key = await deriveAesKey(secret, ['decrypt'])
    const decrypted = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: base64UrlDecode(ivPart) },
      key,
      base64UrlDecode(dataPart),
    )
    return decoder.decode(decrypted)
  } catch {
    return null
  }
}

/** Extract API key from X-API-Key, Authorization: Bearer, or ?api_key=. */
export function extractApiKey(request: Request): string | null {
  const headerKey = request.headers.get('X-API-Key')?.trim()
  if (headerKey) return headerKey

  const auth = request.headers.get('Authorization')?.trim()
  if (auth && /^Bearer\s+/i.test(auth)) {
    const token = auth.replace(/^Bearer\s+/i, '').trim()
    if (token) return token
  }

  try {
    const url = new URL(request.url)
    const queryKey = url.searchParams.get('api_key')?.trim()
    if (queryKey) return queryKey
  } catch {
    // Ignore malformed URL
  }
  return null
}

function getCachedKey(keyHash: string, now: number): KeyCacheEntry | undefined {
  const hit = keyCache.get(keyHash)
  if (!hit) return undefined
  if (hit.expiresAt <= now) {
    keyCache.delete(keyHash)
    return undefined
  }
  // Touch LRU
  keyCache.delete(keyHash)
  keyCache.set(keyHash, hit)
  return hit
}

function setCachedKey(keyHash: string, key: AuthenticatedKey | null, now: number): void {
  if (keyCache.has(keyHash)) keyCache.delete(keyHash)
  keyCache.set(keyHash, {
    key,
    expiresAt: now + (key ? KEY_CACHE_TTL_MS : NEGATIVE_CACHE_TTL_MS),
  })
  while (keyCache.size > MAX_KEY_CACHE_ENTRIES) {
    const oldest = keyCache.keys().next().value
    if (oldest === undefined) break
    keyCache.delete(oldest)
  }
}

function matchesAllowedOrigin(allowedRaw: string | null, originHeader: string | null): boolean {
  if (!allowedRaw || !allowedRaw.trim()) return true
  if (!originHeader) return true
  let hostname = ''
  try {
    hostname = new URL(originHeader).hostname.toLowerCase()
  } catch {
    return false
  }
  const rules = allowedRaw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
  if (rules.length === 0) return true
  return rules.some((rule) => {
    const normalized = rule.replace(/^https?:\/\//, '').replace(/\/.*$/, '')
    if (normalized.startsWith('*.')) {
      const base = normalized.slice(2)
      return hostname === base || hostname.endsWith(`.${base}`)
    }
    return hostname === normalized
  })
}

function consumeRateLimit(keyId: string, rpmLimit: number, now: number): {
  allowed: boolean
  remaining: number
  resetSeconds: number
} {
  const minute = minuteBucket(now)
  const resetSeconds = Math.max(1, 60 - (Math.floor(now / 1000) % 60))
  if (rpmLimit <= 0) {
    return { allowed: true, remaining: 999_999, resetSeconds }
  }

  // Opportunistic sweep so old minute counters never accumulate in warm isolates.
  if (rpmBuckets.size > 500) {
    for (const [id, entry] of rpmBuckets) {
      if (entry.minute < minute) rpmBuckets.delete(id)
    }
  }

  const bucket = rpmBuckets.get(keyId)
  const current = bucket && bucket.minute === minute ? bucket.count : 0
  if (current >= rpmLimit) {
    return { allowed: false, remaining: 0, resetSeconds }
  }
  rpmBuckets.set(keyId, { minute, count: current + 1 })
  return {
    allowed: true,
    remaining: Math.max(0, rpmLimit - (current + 1)),
    resetSeconds,
  }
}

function getAndBumpMonthlyDelta(keyId: string, month: string): number {
  if (monthlyDeltaCache.size > 5000) {
    for (const [id, entry] of monthlyDeltaCache) {
      if (entry.month !== month) monthlyDeltaCache.delete(id)
    }
    if (monthlyDeltaCache.size > 5000) monthlyDeltaCache.clear()
  }
  const existing = monthlyDeltaCache.get(keyId)
  if (!existing || existing.month !== month) {
    monthlyDeltaCache.set(keyId, { month, count: 1 })
    return 0
  }
  const prev = existing.count
  existing.count = prev + 1
  return prev
}

function peekMonthlyDelta(keyId: string, month: string): number {
  const existing = monthlyDeltaCache.get(keyId)
  if (!existing || existing.month !== month) return 0
  return existing.count
}

/**
 * Authenticate an incoming developer API request, enforce plan approval,
 * expiration, origin allowlist, monthly quota, and per-minute rate limit.
 */
export async function authenticateApiKey(
  request: Request,
  db: D1Database,
  now = Date.now(),
): Promise<ApiKeyAuthResult> {
  const rawKey = extractApiKey(request)
  if (!rawKey) {
    return {
      ok: false,
      status: 401,
      error: 'API key is required. Pass your key in the X-API-Key header.',
    }
  }

  if (rawKey.length > 160 || !rawKey.startsWith('smd_')) {
    return { ok: false, status: 401, error: 'Invalid API key format.' }
  }

  const keyHash = await sha256Hex(rawKey)
  let record: AuthenticatedKey | null
  const cached = getCachedKey(keyHash, now)

  if (cached !== undefined) {
    record = cached.key
  } else {
    const row = await db
      .prepare(
        `SELECT id, user_id, name, email, app_name, plan, status, key_prefix,
                rate_limit_rpm, monthly_limit, monthly_used, usage_month,
                expires_at, allowed_origins
         FROM api_keys
         WHERE key_hash = ?`,
      )
      .bind(keyHash)
      .first<AuthenticatedKey>()
    record = row ?? null
    setCachedKey(keyHash, record, now)
  }

  if (!record) {
    return { ok: false, status: 401, error: 'Invalid API key.' }
  }

  if (record.status === 'pending') {
    return { ok: false, status: 403, error: 'API key is awaiting admin approval.' }
  }
  if (record.status === 'declined') {
    return { ok: false, status: 403, error: 'API key request was declined by admin.' }
  }
  if (record.status === 'suspended') {
    return { ok: false, status: 403, error: 'API key is currently suspended.' }
  }
  if (record.status === 'expired' || (record.expires_at !== null && record.expires_at <= now)) {
    return {
      ok: false,
      status: 403,
      error: 'Your monthly API plan has expired. Contact admin to renew.',
    }
  }
  if (record.status !== 'approved') {
    return { ok: false, status: 403, error: 'API key is not active.' }
  }

  const originHeader = request.headers.get('Origin')
  if (!matchesAllowedOrigin(record.allowed_origins, originHeader)) {
    return {
      ok: false,
      status: 403,
      error: 'Origin is not in this API key allowlist.',
    }
  }

  const month = utcMonth(now)
  const baseUsed = record.usage_month === month ? record.monthly_used : 0
  if (record.monthly_limit !== null) {
    const projectedUsed = baseUsed + peekMonthlyDelta(record.id, month)
    if (projectedUsed >= record.monthly_limit) {
      return {
        ok: false,
        status: 429,
        error: `Monthly quota (${record.monthly_limit.toLocaleString()} requests) exceeded for your ${record.plan} plan.`,
      }
    }
  }

  const rpm = consumeRateLimit(record.id, record.rate_limit_rpm, now)
  if (!rpm.allowed) {
    return {
      ok: false,
      status: 429,
      error: `Rate limit exceeded (${record.rate_limit_rpm} requests/minute). Retry in ${rpm.resetSeconds}s.`,
      headers: {
        'Retry-After': String(rpm.resetSeconds),
        'X-RateLimit-Limit': String(record.rate_limit_rpm),
        'X-RateLimit-Remaining': '0',
        'X-RateLimit-Reset': String(rpm.resetSeconds),
      },
    }
  }

  const delta = getAndBumpMonthlyDelta(record.id, month)
  const monthlyRemaining =
    record.monthly_limit === null
      ? null
      : Math.max(0, record.monthly_limit - (baseUsed + delta + 1))

  return {
    ok: true,
    key: record,
    rateLimit: {
      limit: record.rate_limit_rpm,
      remaining: rpm.remaining,
      resetSeconds: rpm.resetSeconds,
      monthlyLimit: record.monthly_limit,
      monthlyRemaining,
    },
  }
}

export function rateLimitHeaders(
  key: Pick<AuthenticatedKey, 'plan'>,
  rateLimit: RateLimitInfo,
  durationMs?: number,
): Record<string, string> {
  return {
    'X-Plan': key.plan,
    'X-RateLimit-Limit': String(rateLimit.limit),
    'X-RateLimit-Remaining': String(rateLimit.remaining),
    'X-RateLimit-Reset': String(rateLimit.resetSeconds),
    ...(rateLimit.monthlyLimit !== null
      ? {
          'X-Quota-Limit': String(rateLimit.monthlyLimit),
          'X-Quota-Remaining': String(rateLimit.monthlyRemaining ?? 0),
        }
      : { 'X-Quota-Limit': 'unlimited' }),
    ...(durationMs !== undefined ? { 'X-Response-Time': `${durationMs}ms` } : {}),
  }
}

export interface DownloadTelemetryInput {
  db: D1Database
  keyId: string
  targetUrl: string
  platform: string
  mediaType: 'video' | 'audio' | 'image' | 'playlist' | 'subtitles'
  quality: 'hd' | 'sd'
  success: boolean
  httpStatus: number
  cacheStatus: 'HIT' | 'EDGE' | 'MISS' | 'NONE'
  errorMessage?: string
  durationMs: number
  request: Request
  now?: number
  ctx?: WaitUntilContext
}

/**
 * Flush minutely rollup, daily rollup, key counters, and download history in a
 * single D1 batch off the critical response path via `ctx.waitUntil`.
 */
export function recordApiDownload(input: DownloadTelemetryInput): void {
  const now = input.now ?? Date.now()
  const min = minuteBucket(now)
  const day = utcDay(now)
  const month = utcMonth(now)
  const okInt = input.success ? 1 : 0
  const failInt = input.success ? 0 : 1
  const cacheInt = input.cacheStatus === 'HIT' || input.cacheStatus === 'EDGE' ? 1 : 0
  const country =
    (input.request as Request & { cf?: { country?: string } }).cf?.country ?? null

  const work = (async () => {
    try {
      const rawIp =
        input.request.headers.get('CF-Connecting-IP') ??
        input.request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() ??
        ''
      const ipHash = rawIp ? (await sha256Hex(rawIp)).slice(0, 16) : null

      const statements = [
        input.db
          .prepare(
            `INSERT INTO api_usage_minutely
               (api_key_id, minute_bucket, total_count, success_count, failed_count, cache_hits)
             VALUES (?, ?, 1, ?, ?, ?)
             ON CONFLICT(api_key_id, minute_bucket) DO UPDATE SET
               total_count = total_count + 1,
               success_count = success_count + excluded.success_count,
               failed_count = failed_count + excluded.failed_count,
               cache_hits = cache_hits + excluded.cache_hits`,
          )
          .bind(input.keyId, min, okInt, failInt, cacheInt),

        input.db
          .prepare(
            `INSERT INTO api_usage_daily
               (api_key_id, day_bucket, total_count, success_count, failed_count, cache_hits)
             VALUES (?, ?, 1, ?, ?, ?)
             ON CONFLICT(api_key_id, day_bucket) DO UPDATE SET
               total_count = total_count + 1,
               success_count = success_count + excluded.success_count,
               failed_count = failed_count + excluded.failed_count,
               cache_hits = cache_hits + excluded.cache_hits`,
          )
          .bind(input.keyId, day, okInt, failInt, cacheInt),

        input.db
          .prepare(
            `UPDATE api_keys SET
               monthly_used = CASE WHEN usage_month = ? THEN monthly_used + 1 ELSE 1 END,
               usage_month = ?,
               total_requests = total_requests + 1,
               total_success = total_success + ?,
               total_failed = total_failed + ?,
               last_used_at = ?,
               updated_at = ?
             WHERE id = ?`,
          )
          .bind(month, month, okInt, failInt, now, now, input.keyId),

        input.db
          .prepare(
            `INSERT INTO api_download_logs
               (id, api_key_id, target_url, platform, media_type, quality, status,
                http_status, cache_status, error_message, duration_ms, country, ip_hash, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            crypto.randomUUID(),
            input.keyId,
            input.targetUrl.slice(0, 512),
            input.platform.slice(0, 32),
            input.mediaType,
            input.quality,
            input.success ? 'success' : 'failed',
            input.httpStatus,
            input.cacheStatus,
            input.errorMessage ? input.errorMessage.slice(0, 240) : null,
            Math.max(0, Math.round(input.durationMs)),
            country,
            ipHash,
            now,
          ),
      ]

      // Keep minutely buckets bounded to 48 hours without an external cron.
      if (Math.random() < 0.01) {
        statements.push(
          input.db
            .prepare('DELETE FROM api_usage_minutely WHERE minute_bucket < ?')
            .bind(min - 2880),
        )
      }

      await input.db.batch(statements)
    } catch (error) {
      console.error('apiProvider telemetry write failed:', String(error))
    }
  })()

  if (input.ctx) {
    input.ctx.waitUntil(work)
  } else {
    void work
  }
}

/** Constant-time string equality using SHA-256 digests so secret length/bytes never leak. */
async function timingSafeStringEqual(a: string, b: string): Promise<boolean> {
  const [da, db] = await Promise.all([sha256Hex(a), sha256Hex(b)])
  let diff = 0
  for (let i = 0; i < da.length; i++) {
    diff |= da.charCodeAt(i) ^ db.charCodeAt(i)
  }
  return diff === 0
}

function adminSigningSecret(env?: WorkerEnv): string {
  return envVar(env, 'ADMIN_SECRET') || envVar(env, 'PRO_TOKEN_SECRET')
}

export async function signAdminCookieValue(env?: WorkerEnv, now = Date.now()): Promise<string | null> {
  const secret = adminSigningSecret(env)
  if (!secret) return null
  const payload = base64UrlEncode(
    encoder.encode(JSON.stringify({ role: 'admin', exp: now + ADMIN_SESSION_TTL_MS })),
  )
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(`admin-cookie:${secret}`),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(payload))
  return `${payload}.${base64UrlEncode(new Uint8Array(sig))}`
}

export async function verifyAdminCookieValue(
  cookieVal: string | null,
  env?: WorkerEnv,
  now = Date.now(),
): Promise<boolean> {
  if (!cookieVal) return false
  const secret = adminSigningSecret(env)
  if (!secret) return false
  const parts = cookieVal.split('.')
  if (parts.length !== 2) return false
  const [payload, sig] = parts
  if (!payload || !sig) return false
  try {
    const key = await crypto.subtle.importKey(
      'raw',
      encoder.encode(`admin-cookie:${secret}`),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['verify'],
    )
    const valid = await crypto.subtle.verify(
      'HMAC',
      key,
      base64UrlDecode(sig),
      encoder.encode(payload),
    )
    if (!valid) return false
    const parsed = JSON.parse(decoder.decode(base64UrlDecode(payload))) as {
      role?: unknown
      exp?: unknown
    }
    return (
      parsed.role === 'admin' &&
      typeof parsed.exp === 'number' &&
      parsed.exp > now &&
      parsed.exp - now <= ADMIN_SESSION_TTL_MS
    )
  } catch {
    return false
  }
}

export function adminCookieHeader(value: string, maxAgeSeconds: number): string {
  return `${ADMIN_COOKIE}=${value}; Path=/; Max-Age=${maxAgeSeconds}; HttpOnly; Secure; SameSite=Lax`
}

export function readCookieValue(header: string | null, name: string): string | null {
  if (!header) return null
  for (const part of header.split(';')) {
    const eq = part.indexOf('=')
    if (eq === -1) continue
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim()
  }
  return null
}

/**
 * Authorize an admin request via:
 *   1. `X-Admin-Secret` or `Authorization: Bearer <ADMIN_SECRET>`
 *   2. Signed `smd_admin` HttpOnly cookie
 *   3. Google session email listed in `ADMIN_EMAILS`
 */
export async function authorizeAdmin(
  request: Request,
  db: D1Database | undefined,
  env?: WorkerEnv,
  now = Date.now(),
): Promise<
  | { ok: true; via: 'secret' | 'cookie' | 'oauth'; adminEmail?: string }
  | { ok: false; status: number; error: string }
> {
  const configuredSecret = envVar(env, 'ADMIN_SECRET')
  const configuredEmails = envVar(env, 'ADMIN_EMAILS')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)

  if (!configuredSecret && configuredEmails.length === 0) {
    return {
      ok: false,
      status: 503,
      error: 'Admin access is not configured. Set ADMIN_SECRET or ADMIN_EMAILS in Worker secrets.',
    }
  }

  const headerSecret =
    request.headers.get('X-Admin-Secret')?.trim() ??
    (request.headers.get('Authorization')?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() ?? '')

  if (configuredSecret && headerSecret) {
    if (await timingSafeStringEqual(headerSecret, configuredSecret)) {
      return { ok: true, via: 'secret' }
    }
    return { ok: false, status: 401, error: 'Invalid admin secret.' }
  }

  const adminCookie = readCookieValue(request.headers.get('Cookie'), ADMIN_COOKIE)
  if (await verifyAdminCookieValue(adminCookie, env, now)) {
    return { ok: true, via: 'cookie' }
  }

  if (db && configuredEmails.length > 0) {
    const sessionRaw = readCookieValue(request.headers.get('Cookie'), 'smd_session')
    if (sessionRaw) {
      const row = await db
        .prepare(
          `SELECT users.email FROM users
           JOIN sessions ON sessions.user_id = users.id
           WHERE sessions.id = ? AND sessions.expires_at > ?`,
        )
        .bind(await sha256Hex(sessionRaw), now)
        .first<{ email: string }>()
      if (row && configuredEmails.includes(row.email.toLowerCase())) {
        return { ok: true, via: 'oauth', adminEmail: row.email }
      }
    }
  }

  return { ok: false, status: 401, error: 'Admin authentication required.' }
}

export function isValidEmail(email: unknown): email is string {
  if (typeof email !== 'string') return false
  const trimmed = email.trim()
  return trimmed.length >= 5 && trimmed.length <= 160 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)
}

export const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-API-Key, Authorization, X-Admin-Secret',
  'Access-Control-Max-Age': '86400',
}

export function withCors(response: Response): Response {
  const headers = new Headers(response.headers)
  for (const [k, v] of Object.entries(CORS_HEADERS)) {
    if (!headers.has(k)) headers.set(k, v)
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

export const ACCESS_TTL_NOTE = ACCESS_TOKEN_TTL_MS

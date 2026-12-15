/**
 * Developer API (/api/v1/*), Key Request & Developer Portal (/api/keys/*),
 * and Real-Time Admin Control Dashboard (/api/admin/*) handlers.
 *
 * Shared between Next.js App Router route handlers and cloudflare/worker.js so
 * production runs inside single-digit milliseconds without loading Next.
 */

import type { D1Database } from '@cloudflare/workers-types'
import {
  ADMIN_COOKIE,
  ADMIN_SESSION_TTL_MS,
  PLAN_DEFAULTS,
  adminCookieHeader,
  authenticateApiKey,
  authorizeAdmin,
  decryptApiKey,
  encryptApiKey,
  generateApiKeyPair,
  generateClaimToken,
  invalidateApiKeyCache,
  isValidEmail,
  minuteBucket,
  rateLimitHeaders,
  recordApiDownload,
  signAdminCookieValue,
  utcDay,
  utcMonth,
  withCors,
  type ApiKeyRecord,
  type ApiKeyStatus,
  type ApiPlan,
} from './apiProvider'
import { loadSession, sessionCookieOf } from './auth/session'
import type { WaitUntilContext } from './edgeCache'
import { sha256Hex } from './proToken'
import {
  badBody,
  executePlaylist,
  executeSubtitles,
  readJsonObject,
  resolveMedia,
} from './resolveCore'
import { detectPlatform, extractLink, validateUrl } from './validator'
import { requireDb, type WorkerEnv } from './workerEnv'

type RouteHandler = (
  request: Request,
  ctx?: WaitUntilContext,
  env?: WorkerEnv,
) => Promise<Response> | Response

const V1_PLATFORMS = [
  { id: 'tiktok', name: 'TikTok', media: ['video', 'audio', 'carousel'] },
  { id: 'instagram', name: 'Instagram', media: ['video', 'audio', 'image', 'carousel'] },
  { id: 'youtube', name: 'YouTube & Shorts', media: ['video', 'audio', 'subtitles', 'playlist'] },
  { id: 'twitter', name: 'Twitter / X', media: ['video', 'audio', 'gif', 'image'] },
  { id: 'facebook', name: 'Facebook', media: ['video', 'audio', 'image'] },
  { id: 'pinterest', name: 'Pinterest', media: ['video', 'image', 'board'] },
  { id: 'reddit', name: 'Reddit', media: ['video', 'audio', 'subreddit'] },
  { id: 'threads', name: 'Threads', media: ['video', 'image', 'carousel'] },
  { id: 'snapchat', name: 'Snapchat', media: ['video', 'image'] },
  { id: 'twitch', name: 'Twitch Clips', media: ['video'] },
  { id: 'vimeo', name: 'Vimeo', media: ['video', 'channel'] },
  { id: 'dailymotion', name: 'Dailymotion', media: ['video'] },
  { id: 'linkedin', name: 'LinkedIn', media: ['video'] },
  { id: 'telegram', name: 'Telegram Public Posts', media: ['video', 'image'] },
  { id: 'soundcloud', name: 'SoundCloud', media: ['audio'] },
  { id: 'generic', name: 'Any Public Media URL', media: ['video', 'audio', 'image'] },
]

function absolutizeMediaUrls(body: string, origin: string): string {
  const payload = JSON.parse(body) as {
    downloadUrl?: string
    audioUrl?: string
    metadata?: {
      thumbnail?: string
      images?: Array<{ url: string; thumbnail?: string; [k: string]: unknown }>
      [k: string]: unknown
    }
    [k: string]: unknown
  }
  const abs = (u?: string) => (u && u.startsWith('/') ? `${origin}${u}` : u)
  if (payload.downloadUrl) payload.downloadUrl = abs(payload.downloadUrl)
  if (payload.audioUrl) payload.audioUrl = abs(payload.audioUrl)
  if (payload.metadata) {
    if (payload.metadata.thumbnail) {
      payload.metadata.thumbnail = abs(payload.metadata.thumbnail)
    }
    if (Array.isArray(payload.metadata.images)) {
      payload.metadata.images = payload.metadata.images.map((img) => ({
        ...img,
        url: abs(img.url) ?? img.url,
        ...(img.thumbnail ? { thumbnail: abs(img.thumbnail) } : {}),
      }))
    }
  }
  return JSON.stringify(payload)
}

function jsonWithHeaders(
  data: unknown,
  status: number,
  extraHeaders?: Record<string, string>,
): Response {
  return withCors(
    new Response(JSON.stringify(data), {
      status,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        ...extraHeaders,
      },
    }),
  )
}

// ---------------------------------------------------------------------------
// 1. Public Developer API (/api/v1/*)
// ---------------------------------------------------------------------------

export function handleV1Health(): Response {
  return jsonWithHeaders(
    {
      status: 'ok',
      version: 'v1',
      plans: ['pro', 'unlimited'],
      timestamp: Date.now(),
    },
    200,
  )
}

export function handleV1Platforms(): Response {
  return jsonWithHeaders(
    {
      success: true,
      count: V1_PLATFORMS.length,
      platforms: V1_PLATFORMS,
    },
    200,
  )
}

/** POST or GET /api/v1/download */
export async function handleV1Download(
  request: Request,
  ctx?: WaitUntilContext,
  env?: WorkerEnv,
): Promise<Response> {
  const startedAt = Date.now()
  const db = requireDb(env)
  if (db instanceof Response) return withCors(db)

  const auth = await authenticateApiKey(request, db, startedAt)
  if (!auth.ok) {
    return jsonWithHeaders({ success: false, error: auth.error }, auth.status, auth.headers)
  }

  let rawUrl = ''
  let type = 'video'
  let quality: 'hd' | 'sd' = 'hd'
  let mode: 'auto' | 'audio' = 'auto'
  let secondTry = false

  if (request.method === 'GET') {
    const sp = new URL(request.url).searchParams
    rawUrl = sp.get('url') ?? ''
    type = sp.get('type') ?? 'video'
    quality = sp.get('quality') === 'sd' ? 'sd' : 'hd'
    mode = sp.get('format') === 'audio' ? 'audio' : 'auto'
    secondTry = sp.get('attempt') === '2'
  } else {
    const input = await readJsonObject(request)
    if (!input) {
      return withCors(badBody())
    }
    rawUrl = typeof input.url === 'string' ? input.url : ''
    if (typeof input.type === 'string') type = input.type
    quality = input.quality === 'sd' ? 'sd' : 'hd'
    mode = input.format === 'audio' ? 'audio' : 'auto'
    secondTry = input.attempt === 2
  }

  const url = extractLink(rawUrl) ?? rawUrl.trim()
  const mediaType: 'video' | 'audio' = mode === 'audio' ? 'audio' : 'video'

  if (!url) {
    const durationMs = Date.now() - startedAt
    recordApiDownload({
      db,
      keyId: auth.key.id,
      targetUrl: '(empty)',
      platform: 'unknown',
      mediaType,
      quality,
      success: false,
      httpStatus: 400,
      cacheStatus: 'NONE',
      errorMessage: 'URL is required',
      durationMs,
      request,
      ctx,
    })
    return jsonWithHeaders(
      { success: false, error: 'URL is required' },
      400,
      rateLimitHeaders(auth.key, auth.rateLimit, durationMs),
    )
  }

  if (!validateUrl(url)) {
    const durationMs = Date.now() - startedAt
    recordApiDownload({
      db,
      keyId: auth.key.id,
      targetUrl: url,
      platform: detectPlatform(url),
      mediaType,
      quality,
      success: false,
      httpStatus: 400,
      cacheStatus: 'NONE',
      errorMessage: 'Invalid or unsupported URL',
      durationMs,
      request,
      ctx,
    })
    return jsonWithHeaders(
      {
        success: false,
        error: 'Invalid URL. Provide a valid public http(s) post or video link.',
      },
      400,
      rateLimitHeaders(auth.key, auth.rateLimit, durationMs),
    )
  }

  const origin = new URL(request.url).origin
  const outcome = await resolveMedia({
    url,
    type,
    quality,
    mode,
    priority: true,
    credentialed: false,
    secondTry,
    origin,
    ctx,
  })

  const durationMs = Date.now() - startedAt

  if (!outcome.ok) {
    recordApiDownload({
      db,
      keyId: auth.key.id,
      targetUrl: url,
      platform: outcome.platform,
      mediaType,
      quality,
      success: false,
      httpStatus: outcome.status,
      cacheStatus: 'NONE',
      errorMessage: outcome.error,
      durationMs,
      request,
      ctx,
    })
    return jsonWithHeaders(
      {
        success: false,
        error: outcome.error,
        ...(outcome.landed ? { landed: outcome.landed } : {}),
      },
      outcome.status,
      rateLimitHeaders(auth.key, auth.rateLimit, durationMs),
    )
  }

  const absoluteBody = absolutizeMediaUrls(outcome.body, origin)
  recordApiDownload({
    db,
    keyId: auth.key.id,
    targetUrl: url,
    platform: outcome.platform,
    mediaType,
    quality,
    success: true,
    httpStatus: 200,
    cacheStatus: outcome.cacheStatus,
    durationMs,
    request,
    ctx,
  })

  return withCors(
    new Response(absoluteBody, {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        'X-Cache': outcome.cacheStatus,
        ...rateLimitHeaders(auth.key, auth.rateLimit, durationMs),
      },
    }),
  )
}

/** POST /api/v1/playlist */
export async function handleV1Playlist(
  request: Request,
  ctx?: WaitUntilContext,
  env?: WorkerEnv,
): Promise<Response> {
  const startedAt = Date.now()
  const db = requireDb(env)
  if (db instanceof Response) return withCors(db)

  const auth = await authenticateApiKey(request, db, startedAt)
  if (!auth.ok) {
    return jsonWithHeaders({ success: false, error: auth.error }, auth.status, auth.headers)
  }

  const input = await readJsonObject(request)
  if (!input) return withCors(badBody())
  const rawUrl = typeof input.url === 'string' ? input.url.trim() : ''
  const result = await executePlaylist(rawUrl)
  const durationMs = Date.now() - startedAt

  recordApiDownload({
    db,
    keyId: auth.key.id,
    targetUrl: rawUrl || '(empty)',
    platform: result.platform,
    mediaType: 'playlist',
    quality: 'hd',
    success: result.success,
    httpStatus: result.response.status,
    cacheStatus: result.success ? 'MISS' : 'NONE',
    errorMessage: result.error,
    durationMs,
    request,
    ctx,
  })

  const headers = new Headers(result.response.headers)
  for (const [k, v] of Object.entries(rateLimitHeaders(auth.key, auth.rateLimit, durationMs))) {
    headers.set(k, v)
  }
  return withCors(new Response(result.response.body, { status: result.response.status, headers }))
}

/** POST /api/v1/subtitles */
export async function handleV1Subtitles(
  request: Request,
  ctx?: WaitUntilContext,
  env?: WorkerEnv,
): Promise<Response> {
  const startedAt = Date.now()
  const db = requireDb(env)
  if (db instanceof Response) return withCors(db)

  const auth = await authenticateApiKey(request, db, startedAt)
  if (!auth.ok) {
    return jsonWithHeaders({ success: false, error: auth.error }, auth.status, auth.headers)
  }

  const input = await readJsonObject(request)
  if (!input) return withCors(badBody())

  const body = input as {
    url?: string
    videoId?: string
    lang?: string
    auto?: boolean
    fmt?: string
    list?: boolean
  }
  const logTarget = body.url || body.videoId || '(missing)'
  const result = await executeSubtitles(body)
  const durationMs = Date.now() - startedAt

  recordApiDownload({
    db,
    keyId: auth.key.id,
    targetUrl: logTarget,
    platform: 'youtube',
    mediaType: 'subtitles',
    quality: 'hd',
    success: result.success,
    httpStatus: result.response.status,
    cacheStatus: result.success ? 'MISS' : 'NONE',
    errorMessage: result.error,
    durationMs,
    request,
    ctx,
  })

  const headers = new Headers(result.response.headers)
  for (const [k, v] of Object.entries(rateLimitHeaders(auth.key, auth.rateLimit, durationMs))) {
    headers.set(k, v)
  }
  return withCors(new Response(result.response.body, { status: result.response.status, headers }))
}

async function fetchKeyUsageSnapshot(db: D1Database, keyId: string, now: number) {
  const minNow = minuteBucket(now)
  const dayNow = utcDay(now)

  const [hourRow, todayRow, dailyRows, recentRows] = await Promise.all([
    db.prepare(
      'SELECT COALESCE(SUM(total_count),0) AS total, COALESCE(SUM(success_count),0) AS success, COALESCE(SUM(failed_count),0) AS failed, COALESCE(SUM(cache_hits),0) AS cacheHits FROM api_usage_minutely WHERE api_key_id=? AND minute_bucket>=?',
    ).bind(keyId, minNow - 59).first<{ total: number; success: number; failed: number; cacheHits: number }>(),

    db.prepare(
      'SELECT COALESCE(total_count,0) AS total, COALESCE(success_count,0) AS success, COALESCE(failed_count,0) AS failed, COALESCE(cache_hits,0) AS cacheHits FROM api_usage_daily WHERE api_key_id=? AND day_bucket=?',
    ).bind(keyId, dayNow).first<{ total: number; success: number; failed: number; cacheHits: number }>(),

    db.prepare(
      'SELECT day_bucket AS day, total_count AS total, success_count AS success, failed_count AS failed, cache_hits AS cacheHits FROM api_usage_daily WHERE api_key_id=? ORDER BY day_bucket DESC LIMIT 14',
    ).bind(keyId).all<{ day: string; total: number; success: number; failed: number; cacheHits: number }>(),

    db.prepare(
      'SELECT id, target_url AS targetUrl, platform, media_type AS mediaType, quality, status, http_status AS httpStatus, cache_status AS cacheStatus, error_message AS errorMessage, duration_ms AS durationMs, country, created_at AS createdAt FROM api_download_logs WHERE api_key_id=? ORDER BY created_at DESC LIMIT 25',
    ).bind(keyId).all(),
  ])

  return {
    lastHour: hourRow ?? { total: 0, success: 0, failed: 0, cacheHits: 0 },
    today: todayRow ?? { total: 0, success: 0, failed: 0, cacheHits: 0 },
    daily: dailyRows.results ?? [],
    recentLogs: recentRows.results ?? [],
  }
}

/** GET /api/v1/usage */
export async function handleV1Usage(
  request: Request,
  _ctx?: WaitUntilContext,
  env?: WorkerEnv,
): Promise<Response> {
  const now = Date.now()
  const db = requireDb(env)
  if (db instanceof Response) return withCors(db)

  const auth = await authenticateApiKey(request, db, now)
  if (!auth.ok) {
    return jsonWithHeaders({ success: false, error: auth.error }, auth.status, auth.headers)
  }

  const row = await db
    .prepare(
      `SELECT id, name, email, app_name, plan, status, key_prefix, rate_limit_rpm,
              monthly_limit, monthly_used, usage_month, total_requests, total_success,
              total_failed, last_used_at, approved_at, expires_at
       FROM api_keys WHERE id = ?`,
    )
    .bind(auth.key.id)
    .first<ApiKeyRecord>()

  if (!row) {
    return jsonWithHeaders({ success: false, error: 'Key not found.' }, 404)
  }

  const month = utcMonth(now)
  const monthlyUsed = row.usage_month === month ? row.monthly_used : 0
  const usage = await fetchKeyUsageSnapshot(db, row.id, now)

  return jsonWithHeaders(
    {
      success: true,
      key: {
        id: row.id,
        name: row.name,
        appName: row.app_name,
        plan: row.plan,
        status: row.status,
        keyPrefix: row.key_prefix,
        rateLimitRpm: row.rate_limit_rpm,
        monthlyLimit: row.monthly_limit,
        monthlyUsed,
        monthlyRemaining:
          row.monthly_limit === null ? null : Math.max(0, row.monthly_limit - monthlyUsed),
        totalRequests: row.total_requests,
        totalSuccess: row.total_success,
        totalFailed: row.total_failed,
        lastUsedAt: row.last_used_at,
        expiresAt: row.expires_at,
      },
      ...usage,
    },
    200,
    rateLimitHeaders(auth.key, auth.rateLimit),
  )
}

// ---------------------------------------------------------------------------
// 2. Developer Key Request & Self-Service Portal (/api/keys/*)
// ---------------------------------------------------------------------------

function cleanText(value: unknown, max: number): string {
  if (typeof value !== 'string') return ''
  return value.trim().slice(0, max)
}

/** POST /api/keys/request */
export async function handleKeyRequest(
  request: Request,
  _ctx?: WaitUntilContext,
  env?: WorkerEnv,
): Promise<Response> {
  const db = requireDb(env)
  if (db instanceof Response) return withCors(db)

  const input = await readJsonObject(request)
  if (!input) return withCors(badBody())

  const name = cleanText(input.name, 80)
  const rawEmail = cleanText(input.email, 160).toLowerCase()
  const appName = cleanText(input.appName, 100)
  const appUrl = cleanText(input.appUrl, 240)
  const useCase = cleanText(input.useCase, 400)
  const plan: ApiPlan = input.plan === 'unlimited' ? 'unlimited' : 'pro'

  if (!name || name.length < 2) {
    return jsonWithHeaders({ success: false, error: 'Developer or company name is required.' }, 400)
  }
  if (!isValidEmail(rawEmail)) {
    return jsonWithHeaders({ success: false, error: 'A valid email address is required.' }, 400)
  }
  if (!appName || appName.length < 2) {
    return jsonWithHeaders({ success: false, error: 'Website or application name is required.' }, 400)
  }

  const now = Date.now()
  const sessionUser = await loadSession(db, sessionCookieOf(request), now).catch(() => null)

  // Avoid duplicate pending requests from the same email + appName
  const existingPending = await db
    .prepare(
      `SELECT id FROM api_keys
       WHERE email = ? AND app_name = ? AND status = 'pending'`,
    )
    .bind(rawEmail, appName)
    .first<{ id: string }>()

  if (existingPending) {
    return jsonWithHeaders(
      {
        success: false,
        error:
          'You already have a pending API key request for this app. Check your status using your Request Tracking Token.',
      },
      409,
    )
  }

  const id = crypto.randomUUID()
  const { claimToken, claimTokenHash } = await generateClaimToken()
  const planDef = PLAN_DEFAULTS[plan]

  await db
    .prepare(
      `INSERT INTO api_keys (
         id, user_id, name, email, app_name, app_url, use_case, plan, status,
         claim_token_hash, rate_limit_rpm, monthly_limit, usage_month, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      sessionUser?.id ?? null,
      name,
      rawEmail,
      appName,
      appUrl || null,
      useCase || null,
      plan,
      claimTokenHash,
      planDef.defaultRateLimitRpm,
      planDef.defaultMonthlyLimit,
      utcMonth(now),
      now,
      now,
    )
    .run()

  return jsonWithHeaders(
    {
      success: true,
      requestId: id,
      claimToken,
      status: 'pending',
      plan,
      message:
        'API key request submitted! Save your Request Tracking Token below — once admin approves, your API key will unlock right here.',
    },
    201,
  )
}

async function serializeDeveloperKey(
  db: D1Database,
  row: ApiKeyRecord,
  env: WorkerEnv | undefined,
  now: number,
) {
  const month = utcMonth(now)
  const monthlyUsed = row.usage_month === month ? row.monthly_used : 0
  const apiKey =
    row.status === 'approved' ? await decryptApiKey(row.key_ciphertext, env) : null
  const usage =
    row.status === 'approved'
      ? await fetchKeyUsageSnapshot(db, row.id, now)
      : {
          lastHour: { total: 0, success: 0, failed: 0, cacheHits: 0 },
          today: { total: 0, success: 0, failed: 0, cacheHits: 0 },
          daily: [],
          recentLogs: [],
        }

  return {
    id: row.id,
    name: row.name,
    email: row.email,
    appName: row.app_name,
    appUrl: row.app_url,
    plan: row.plan,
    status: row.expires_at !== null && row.expires_at <= now && row.status === 'approved'
      ? 'expired'
      : row.status,
    keyPrefix: row.key_prefix,
    apiKey,
    rateLimitRpm: row.rate_limit_rpm,
    monthlyLimit: row.monthly_limit,
    monthlyUsed,
    monthlyRemaining:
      row.monthly_limit === null ? null : Math.max(0, row.monthly_limit - monthlyUsed),
    totalRequests: row.total_requests,
    totalSuccess: row.total_success,
    totalFailed: row.total_failed,
    lastUsedAt: row.last_used_at,
    approvedAt: row.approved_at,
    expiresAt: row.expires_at,
    declinedReason: row.declined_reason,
    createdAt: row.created_at,
    ...usage,
  }
}

/** POST /api/keys/status — check request status / retrieve key / rotate own key */
export async function handleKeyStatus(
  request: Request,
  _ctx?: WaitUntilContext,
  env?: WorkerEnv,
): Promise<Response> {
  const db = requireDb(env)
  if (db instanceof Response) return withCors(db)

  const now = Date.now()
  const input = (await readJsonObject(request)) ?? {}
  const claimToken = cleanText(input.claimToken, 160)
  const action = cleanText(input.action, 20) || 'status'
  const targetKeyId = cleanText(input.keyId, 80)

  const sessionUser = await loadSession(db, sessionCookieOf(request), now).catch(() => null)
  const claimHash = claimToken ? await sha256Hex(claimToken) : null

  if (!sessionUser && !claimHash) {
    return jsonWithHeaders(
      { success: false, error: 'Provide a Request Tracking Token or sign in with Google.' },
      401,
    )
  }

  let rows: ApiKeyRecord[] = []
  if (claimHash) {
    const row = await db
      .prepare('SELECT * FROM api_keys WHERE claim_token_hash = ?')
      .bind(claimHash)
      .first<ApiKeyRecord>()
    if (row) rows = [row]
  }
  if (rows.length === 0 && sessionUser) {
    const res = await db
      .prepare(
        'SELECT * FROM api_keys WHERE user_id = ? OR LOWER(email) = LOWER(?) ORDER BY created_at DESC',
      )
      .bind(sessionUser.id, sessionUser.email)
      .all<ApiKeyRecord>()
    rows = res.results ?? []
  }

  if (rows.length === 0) {
    return jsonWithHeaders({ success: false, error: 'No matching API key request found.' }, 404)
  }

  if (action === 'rotate') {
    const target = targetKeyId ? rows.find((r) => r.id === targetKeyId) : rows[0]
    if (!target || target.status !== 'approved') {
      return jsonWithHeaders(
        { success: false, error: 'Only approved API keys can be rotated.' },
        400,
      )
    }
    const oldHash = target.key_hash
    const { rawKey, prefix, keyHash } = await generateApiKeyPair()
    const ciphertext = await encryptApiKey(rawKey, env)
    await db
      .prepare(
        `UPDATE api_keys
         SET key_prefix = ?, key_hash = ?, key_ciphertext = ?, updated_at = ?
         WHERE id = ?`,
      )
      .bind(prefix, keyHash, ciphertext, now, target.id)
      .run()
    invalidateApiKeyCache(oldHash)
    target.key_prefix = prefix
    target.key_hash = keyHash
    target.key_ciphertext = ciphertext
  }

  const keys = await Promise.all(
    rows.map((r) => serializeDeveloperKey(db, r, env, now)),
  )

  return jsonWithHeaders({ success: true, keys }, 200)
}

// ---------------------------------------------------------------------------
// 3. Real-Time Admin Control API (/api/admin/*)
// ---------------------------------------------------------------------------

/** POST /api/admin/auth */
export async function handleAdminAuth(
  request: Request,
  _ctx?: WaitUntilContext,
  env?: WorkerEnv,
): Promise<Response> {
  const input = (await readJsonObject(request)) ?? {}
  const action = cleanText(input.action, 20) || 'session'
  const db = env?.DB

  if (action === 'logout') {
    return new Response(JSON.stringify({ success: true, authenticated: false }), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Set-Cookie': adminCookieHeader('', 0),
        'Cache-Control': 'no-store',
      },
    })
  }

  if (action === 'login') {
    const secret = cleanText(input.secret, 200)
    const fakeReq = new Request(request.url, {
      headers: { 'X-Admin-Secret': secret },
    })
    const check = await authorizeAdmin(fakeReq, db, env)
    if (!check.ok) {
      return Response.json({ success: false, error: check.error }, { status: check.status })
    }
    const cookieVal = await signAdminCookieValue(env)
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    }
    if (cookieVal) {
      headers['Set-Cookie'] = adminCookieHeader(cookieVal, Math.floor(ADMIN_SESSION_TTL_MS / 1000))
    }
    return new Response(
      JSON.stringify({ success: true, authenticated: true, via: check.via }),
      { status: 200, headers },
    )
  }

  const check = await authorizeAdmin(request, db, env)
  if (!check.ok) {
    return Response.json(
      {
        success: false,
        authenticated: false,
        configured: check.status !== 503,
        error: check.error,
      },
      { status: check.status === 503 ? 503 : 200 },
    )
  }
  return Response.json({
    success: true,
    authenticated: true,
    configured: true,
    via: check.via,
    adminEmail: check.adminEmail ?? null,
    cookieName: ADMIN_COOKIE,
  })
}

/** GET /api/admin/overview */
export async function handleAdminOverview(
  request: Request,
  _ctx?: WaitUntilContext,
  env?: WorkerEnv,
): Promise<Response> {
  const db = requireDb(env)
  if (db instanceof Response) return db

  const auth = await authorizeAdmin(request, db, env)
  if (!auth.ok) {
    return Response.json({ success: false, error: auth.error }, { status: auth.status })
  }

  const now = Date.now()
  const minNow = minuteBucket(now)
  const minStart = minNow - 59
  const dayNow = utcDay(now)
  const monthNow = utcMonth(now)

  const [
    keysResult,
    keyHourlyResult,
    keyDailyResult,
    minuteSeriesResult,
    dailySeriesResult,
  ] = await Promise.all([
    db.prepare('SELECT * FROM api_keys ORDER BY created_at DESC').all<ApiKeyRecord>(),

    db.prepare(
      'SELECT api_key_id AS id, COALESCE(SUM(total_count),0) AS total, COALESCE(SUM(success_count),0) AS success, COALESCE(SUM(failed_count),0) AS failed, COALESCE(SUM(cache_hits),0) AS cacheHits FROM api_usage_minutely WHERE minute_bucket>=? GROUP BY api_key_id',
    ).bind(minStart).all<{ id: string; total: number; success: number; failed: number; cacheHits: number }>(),

    db.prepare(
      'SELECT api_key_id AS id, COALESCE(total_count,0) AS total, COALESCE(success_count,0) AS success, COALESCE(failed_count,0) AS failed, COALESCE(cache_hits,0) AS cacheHits FROM api_usage_daily WHERE day_bucket=?',
    ).bind(dayNow).all<{ id: string; total: number; success: number; failed: number; cacheHits: number }>(),

    db.prepare(
      'SELECT minute_bucket AS minuteBucket, COALESCE(SUM(total_count),0) AS total, COALESCE(SUM(success_count),0) AS success, COALESCE(SUM(failed_count),0) AS failed, COALESCE(SUM(cache_hits),0) AS cacheHits FROM api_usage_minutely WHERE minute_bucket>=? GROUP BY minute_bucket ORDER BY minute_bucket ASC',
    ).bind(minStart).all<{ minuteBucket: number; total: number; success: number; failed: number; cacheHits: number }>(),

    db.prepare(
      'SELECT day_bucket AS day, COALESCE(SUM(total_count),0) AS total, COALESCE(SUM(success_count),0) AS success, COALESCE(SUM(failed_count),0) AS failed, COALESCE(SUM(cache_hits),0) AS cacheHits FROM api_usage_daily GROUP BY day_bucket ORDER BY day_bucket DESC LIMIT 30',
    ).all<{ day: string; total: number; success: number; failed: number; cacheHits: number }>(),
  ])

  const hourlyByKey = new Map(
    (keyHourlyResult.results ?? []).map((r) => [r.id, r]),
  )
  const todayByKey = new Map(
    (keyDailyResult.results ?? []).map((r) => [r.id, r]),
  )

  const rows = keysResult.results ?? []
  let pendingKeys = 0
  let approvedKeys = 0
  let declinedKeys = 0
  let suspendedKeys = 0
  let proKeys = 0
  let unlimitedKeys = 0
  let allTotal = 0
  let allSuccess = 0
  let allFailed = 0

  const keys = rows.map((row) => {
    const expired = row.status === 'approved' && row.expires_at !== null && row.expires_at <= now
    const effectiveStatus: ApiKeyStatus = expired ? 'expired' : row.status
    if (effectiveStatus === 'pending') pendingKeys++
    else if (effectiveStatus === 'approved') approvedKeys++
    else if (effectiveStatus === 'declined') declinedKeys++
    else if (effectiveStatus === 'suspended') suspendedKeys++

    if (row.plan === 'pro') proKeys++
    else unlimitedKeys++

    allTotal += row.total_requests
    allSuccess += row.total_success
    allFailed += row.total_failed

    const h = hourlyByKey.get(row.id) ?? { total: 0, success: 0, failed: 0, cacheHits: 0 }
    const d = todayByKey.get(row.id) ?? { total: 0, success: 0, failed: 0, cacheHits: 0 }
    const monthlyUsed = row.usage_month === monthNow ? row.monthly_used : 0

    return {
      id: row.id,
      name: row.name,
      email: row.email,
      appName: row.app_name,
      appUrl: row.app_url,
      useCase: row.use_case,
      plan: row.plan,
      status: effectiveStatus,
      keyPrefix: row.key_prefix,
      rateLimitRpm: row.rate_limit_rpm,
      monthlyLimit: row.monthly_limit,
      monthlyUsed,
      totalRequests: row.total_requests,
      totalSuccess: row.total_success,
      totalFailed: row.total_failed,
      lastHour: {
        total: h.total,
        success: h.success,
        failed: h.failed,
        cacheHits: h.cacheHits,
      },
      today: {
        total: d.total,
        success: d.success,
        failed: d.failed,
        cacheHits: d.cacheHits,
      },
      lastUsedAt: row.last_used_at,
      approvedAt: row.approved_at,
      expiresAt: row.expires_at,
      declinedReason: row.declined_reason,
      adminNotes: row.admin_notes,
      allowedOrigins: row.allowed_origins,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }
  })

  // Fill all 60 minute buckets so the real-time chart has no gaps
  const minuteMap = new Map(
    (minuteSeriesResult.results ?? []).map((m) => [m.minuteBucket, m]),
  )
  const minutelySeries = []
  let hourTotal = 0
  let hourSuccess = 0
  let hourFailed = 0
  let hourCacheHits = 0

  for (let m = minStart; m <= minNow; m++) {
    const entry = minuteMap.get(m)
    const total = entry?.total ?? 0
    const success = entry?.success ?? 0
    const failed = entry?.failed ?? 0
    const cacheHits = entry?.cacheHits ?? 0
    hourTotal += total
    hourSuccess += success
    hourFailed += failed
    hourCacheHits += cacheHits
    const d = new Date(m * 60_000)
    minutelySeries.push({
      minuteBucket: m,
      label: d.toISOString().slice(11, 16),
      total,
      success,
      failed,
      cacheHits,
    })
  }

  const dailySeries = [...(dailySeriesResult.results ?? [])].reverse()
  const todayEntry = dailySeries.find((d) => d.day === dayNow)

  return Response.json(
    {
      success: true,
      serverTime: now,
      summary: {
        totalKeys: rows.length,
        pendingKeys,
        approvedKeys,
        declinedKeys,
        suspendedKeys,
        proKeys,
        unlimitedKeys,
        lastHour: {
          total: hourTotal,
          success: hourSuccess,
          failed: hourFailed,
          cacheHits: hourCacheHits,
        },
        today: {
          total: todayEntry?.total ?? 0,
          success: todayEntry?.success ?? 0,
          failed: todayEntry?.failed ?? 0,
          cacheHits: todayEntry?.cacheHits ?? 0,
        },
        allTime: {
          total: allTotal,
          success: allSuccess,
          failed: allFailed,
        },
      },
      minutelySeries,
      dailySeries,
      keys,
    },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}

/** GET /api/admin/key-detail?id=... */
export async function handleAdminKeyDetail(
  request: Request,
  _ctx?: WaitUntilContext,
  env?: WorkerEnv,
): Promise<Response> {
  const db = requireDb(env)
  if (db instanceof Response) return db

  const auth = await authorizeAdmin(request, db, env)
  if (!auth.ok) {
    return Response.json({ success: false, error: auth.error }, { status: auth.status })
  }

  const sp = new URL(request.url).searchParams
  const id = sp.get('id')?.trim() ?? ''
  if (!id) {
    return Response.json({ success: false, error: 'Key id is required.' }, { status: 400 })
  }

  const row = await db
    .prepare('SELECT * FROM api_keys WHERE id = ?')
    .bind(id)
    .first<ApiKeyRecord>()
  if (!row) {
    return Response.json({ success: false, error: 'API key not found.' }, { status: 404 })
  }

  const now = Date.now()
  const minNow = minuteBucket(now)
  const minStart = minNow - 59

  const [snapshot, minuteRows, decryptedKey] = await Promise.all([
    fetchKeyUsageSnapshot(db, row.id, now),
    db
      .prepare(
        `SELECT minute_bucket AS minuteBucket, total_count AS total,
                success_count AS success, failed_count AS failed, cache_hits AS cacheHits
         FROM api_usage_minutely
         WHERE api_key_id = ? AND minute_bucket >= ?
         ORDER BY minute_bucket ASC`,
      )
      .bind(row.id, minStart)
      .all<{
        minuteBucket: number
        total: number
        success: number
        failed: number
        cacheHits: number
      }>(),
    decryptApiKey(row.key_ciphertext, env),
  ])

  const minuteMap = new Map((minuteRows.results ?? []).map((m) => [m.minuteBucket, m]))
  const minutelySeries = []
  for (let m = minStart; m <= minNow; m++) {
    const entry = minuteMap.get(m)
    minutelySeries.push({
      minuteBucket: m,
      label: new Date(m * 60_000).toISOString().slice(11, 16),
      total: entry?.total ?? 0,
      success: entry?.success ?? 0,
      failed: entry?.failed ?? 0,
      cacheHits: entry?.cacheHits ?? 0,
    })
  }

  return Response.json(
    {
      success: true,
      key: {
        id: row.id,
        name: row.name,
        email: row.email,
        appName: row.app_name,
        appUrl: row.app_url,
        useCase: row.use_case,
        plan: row.plan,
        status: row.status,
        keyPrefix: row.key_prefix,
        apiKey: decryptedKey,
        rateLimitRpm: row.rate_limit_rpm,
        monthlyLimit: row.monthly_limit,
        monthlyUsed: row.usage_month === utcMonth(now) ? row.monthly_used : 0,
        totalRequests: row.total_requests,
        totalSuccess: row.total_success,
        totalFailed: row.total_failed,
        lastUsedAt: row.last_used_at,
        approvedAt: row.approved_at,
        expiresAt: row.expires_at,
        declinedReason: row.declined_reason,
        adminNotes: row.admin_notes,
        allowedOrigins: row.allowed_origins,
        createdAt: row.created_at,
      },
      minutelySeries,
      ...snapshot,
    },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}

/** GET /api/admin/logs */
export async function handleAdminLogs(
  request: Request,
  _ctx?: WaitUntilContext,
  env?: WorkerEnv,
): Promise<Response> {
  const db = requireDb(env)
  if (db instanceof Response) return db

  const auth = await authorizeAdmin(request, db, env)
  if (!auth.ok) {
    return Response.json({ success: false, error: auth.error }, { status: auth.status })
  }

  const sp = new URL(request.url).searchParams
  const keyId = sp.get('keyId')?.trim() || ''
  const status = sp.get('status')?.trim() || ''
  const platform = sp.get('platform')?.trim() || ''
  const q = sp.get('q')?.trim() || ''
  const limit = Math.min(200, Math.max(10, Number(sp.get('limit') || 60)))
  const offset = Math.max(0, Number(sp.get('offset') || 0))

  const conditions: string[] = []
  const bindings: unknown[] = []

  if (keyId) {
    conditions.push('l.api_key_id = ?')
    bindings.push(keyId)
  }
  if (status === 'success' || status === 'failed') {
    conditions.push('l.status = ?')
    bindings.push(status)
  }
  if (platform) {
    conditions.push('l.platform = ?')
    bindings.push(platform)
  }
  if (q) {
    conditions.push('(l.target_url LIKE ? OR k.app_name LIKE ? OR k.email LIKE ?)')
    const pattern = `%${q}%`
    bindings.push(pattern, pattern, pattern)
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''
  const rows = await db
    .prepare(
      `SELECT l.id, l.api_key_id AS apiKeyId, k.app_name AS appName, k.email,
              k.key_prefix AS keyPrefix, k.plan, l.target_url AS targetUrl,
              l.platform, l.media_type AS mediaType, l.quality, l.status,
              l.http_status AS httpStatus, l.cache_status AS cacheStatus,
              l.error_message AS errorMessage, l.duration_ms AS durationMs,
              l.country, l.created_at AS createdAt
       FROM api_download_logs l
       JOIN api_keys k ON k.id = l.api_key_id
       ${where}
       ORDER BY l.created_at DESC
       LIMIT ? OFFSET ?`,
    )
    .bind(...bindings, limit, offset)
    .all()

  return Response.json(
    { success: true, logs: rows.results ?? [] },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}

/** POST /api/admin/keys/action */
export async function handleAdminKeyAction(
  request: Request,
  _ctx?: WaitUntilContext,
  env?: WorkerEnv,
): Promise<Response> {
  const db = requireDb(env)
  if (db instanceof Response) return db

  const auth = await authorizeAdmin(request, db, env)
  if (!auth.ok) {
    return Response.json({ success: false, error: auth.error }, { status: auth.status })
  }

  const input = await readJsonObject(request)
  if (!input) return badBody()

  const action = cleanText(input.action, 32)
  const id = cleanText(input.id, 80)
  const now = Date.now()

  if (action === 'prune_logs') {
    const keepDays = Math.min(365, Math.max(1, Number(input.keepDays ?? 30)))
    const cutoff = now - keepDays * 24 * 60 * 60 * 1000
    await db
      .prepare('DELETE FROM api_download_logs WHERE created_at < ?')
      .bind(cutoff)
      .run()
    return Response.json({ success: true, prunedBefore: cutoff })
  }

  if (action === 'create') {
    const name = cleanText(input.name, 80)
    const email = cleanText(input.email, 160).toLowerCase()
    const appName = cleanText(input.appName, 100) || `${name}'s App`
    const appUrl = cleanText(input.appUrl, 240)
    const plan: ApiPlan = input.plan === 'unlimited' ? 'unlimited' : 'pro'
    const planDef = PLAN_DEFAULTS[plan]
    if (!name || !isValidEmail(email)) {
      return Response.json(
        { success: false, error: 'Valid name and email are required.' },
        { status: 400 },
      )
    }

    const durationDays =
      input.durationDays === null || input.durationDays === 0
        ? null
        : Math.max(1, Number(input.durationDays ?? planDef.defaultDurationDays))
    const expiresAt = durationDays === null ? null : now + durationDays * 24 * 60 * 60 * 1000
    const rateLimitRpm =
      input.rateLimitRpm !== undefined
        ? Math.max(0, Number(input.rateLimitRpm))
        : planDef.defaultRateLimitRpm
    const monthlyLimit =
      input.monthlyLimit === null
        ? null
        : input.monthlyLimit !== undefined
          ? Math.max(1, Number(input.monthlyLimit))
          : planDef.defaultMonthlyLimit

    const newId = crypto.randomUUID()
    const { rawKey, prefix, keyHash } = await generateApiKeyPair()
    const ciphertext = await encryptApiKey(rawKey, env)
    const { claimToken, claimTokenHash } = await generateClaimToken()

    await db
      .prepare(
        `INSERT INTO api_keys (
           id, name, email, app_name, app_url, plan, status,
           key_prefix, key_hash, key_ciphertext, claim_token_hash,
           rate_limit_rpm, monthly_limit, usage_month,
           approved_at, expires_at, admin_notes, allowed_origins, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, 'approved', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        newId,
        name,
        email,
        appName,
        appUrl || null,
        plan,
        prefix,
        keyHash,
        ciphertext,
        claimTokenHash,
        rateLimitRpm,
        monthlyLimit,
        utcMonth(now),
        now,
        expiresAt,
        cleanText(input.adminNotes, 400) || null,
        cleanText(input.allowedOrigins, 400) || null,
        now,
        now,
      )
      .run()

    return Response.json(
      { success: true, id: newId, rawKey, keyPrefix: prefix, claimToken, plan },
      { status: 201 },
    )
  }

  if (!id) {
    return Response.json({ success: false, error: 'Key id is required.' }, { status: 400 })
  }

  const existing = await db
    .prepare('SELECT * FROM api_keys WHERE id = ?')
    .bind(id)
    .first<ApiKeyRecord>()
  if (!existing) {
    return Response.json({ success: false, error: 'API key record not found.' }, { status: 404 })
  }

  if (action === 'delete') {
    await db.prepare('DELETE FROM api_keys WHERE id = ?').bind(id).run()
    invalidateApiKeyCache(existing.key_hash)
    return Response.json({ success: true })
  }

  if (action === 'approve') {
    const plan: ApiPlan =
      input.plan === 'unlimited' || (input.plan !== 'pro' && existing.plan === 'unlimited')
        ? 'unlimited'
        : 'pro'
    const planDef = PLAN_DEFAULTS[plan]
    const durationDays =
      input.durationDays === null || input.durationDays === 0
        ? null
        : Math.max(1, Number(input.durationDays ?? planDef.defaultDurationDays))
    const expiresAt = durationDays === null ? null : now + durationDays * 24 * 60 * 60 * 1000
    const rateLimitRpm =
      input.rateLimitRpm !== undefined
        ? Math.max(0, Number(input.rateLimitRpm))
        : planDef.defaultRateLimitRpm
    const monthlyLimit =
      input.monthlyLimit === null
        ? null
        : input.monthlyLimit !== undefined
          ? Math.max(1, Number(input.monthlyLimit))
          : planDef.defaultMonthlyLimit

    let rawKey: string | null = null
    let prefix = existing.key_prefix
    let keyHash = existing.key_hash
    let ciphertext = existing.key_ciphertext

    if (!keyHash || !prefix) {
      const generated = await generateApiKeyPair()
      rawKey = generated.rawKey
      prefix = generated.prefix
      keyHash = generated.keyHash
      ciphertext = await encryptApiKey(rawKey, env)
    } else {
      rawKey = await decryptApiKey(ciphertext, env)
    }

    await db
      .prepare(
        `UPDATE api_keys
         SET plan = ?, status = 'approved', key_prefix = ?, key_hash = ?, key_ciphertext = ?,
             rate_limit_rpm = ?, monthly_limit = ?, approved_at = COALESCE(approved_at, ?),
             expires_at = ?, declined_reason = NULL, updated_at = ?
         WHERE id = ?`,
      )
      .bind(
        plan,
        prefix,
        keyHash,
        ciphertext,
        rateLimitRpm,
        monthlyLimit,
        now,
        expiresAt,
        now,
        id,
      )
      .run()

    invalidateApiKeyCache(existing.key_hash)
    invalidateApiKeyCache(keyHash)

    return Response.json({
      success: true,
      id,
      status: 'approved',
      plan,
      keyPrefix: prefix,
      rawKey,
      expiresAt,
    })
  }

  if (action === 'decline') {
    const reason = cleanText(input.reason, 300) || 'Request declined by administrator.'
    await db
      .prepare(
        `UPDATE api_keys
         SET status = 'declined', key_prefix = NULL, key_hash = NULL, key_ciphertext = NULL,
             declined_reason = ?, updated_at = ?
         WHERE id = ?`,
      )
      .bind(reason, now, id)
      .run()
    invalidateApiKeyCache(existing.key_hash)
    return Response.json({ success: true, id, status: 'declined' })
  }

  if (action === 'suspend') {
    await db
      .prepare(`UPDATE api_keys SET status = 'suspended', updated_at = ? WHERE id = ?`)
      .bind(now, id)
      .run()
    invalidateApiKeyCache(existing.key_hash)
    return Response.json({ success: true, id, status: 'suspended' })
  }

  if (action === 'activate') {
    const nextExpiry =
      existing.expires_at !== null && existing.expires_at <= now
        ? now + 30 * 24 * 60 * 60 * 1000
        : existing.expires_at

    let prefix = existing.key_prefix
    let keyHash = existing.key_hash
    let ciphertext = existing.key_ciphertext
    let rawKey: string | null = null
    if (!keyHash || !prefix) {
      const generated = await generateApiKeyPair()
      rawKey = generated.rawKey
      prefix = generated.prefix
      keyHash = generated.keyHash
      ciphertext = await encryptApiKey(rawKey, env)
    }

    await db
      .prepare(
        `UPDATE api_keys
         SET status = 'approved', key_prefix = ?, key_hash = ?, key_ciphertext = ?,
             expires_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .bind(prefix, keyHash, ciphertext, nextExpiry, now, id)
      .run()
    invalidateApiKeyCache(existing.key_hash)
    return Response.json({ success: true, id, status: 'approved', rawKey, expiresAt: nextExpiry })
  }

  if (action === 'rotate') {
    const { rawKey, prefix, keyHash } = await generateApiKeyPair()
    const ciphertext = await encryptApiKey(rawKey, env)
    await db
      .prepare(
        `UPDATE api_keys
         SET key_prefix = ?, key_hash = ?, key_ciphertext = ?, updated_at = ?
         WHERE id = ?`,
      )
      .bind(prefix, keyHash, ciphertext, now, id)
      .run()
    invalidateApiKeyCache(existing.key_hash)
    return Response.json({ success: true, id, keyPrefix: prefix, rawKey })
  }

  if (action === 'update') {
    const nextPlan: ApiPlan =
      input.plan === 'pro' || input.plan === 'unlimited' ? input.plan : existing.plan
    const planChanged = nextPlan !== existing.plan
    const planDef = PLAN_DEFAULTS[nextPlan]

    const nextRpm =
      input.rateLimitRpm !== undefined
        ? Math.max(0, Number(input.rateLimitRpm))
        : planChanged
          ? planDef.defaultRateLimitRpm
          : existing.rate_limit_rpm

    const nextMonthlyLimit =
      input.monthlyLimit === null
        ? null
        : input.monthlyLimit !== undefined
          ? Math.max(1, Number(input.monthlyLimit))
          : planChanged
            ? planDef.defaultMonthlyLimit
            : existing.monthly_limit

    let nextExpiresAt = existing.expires_at
    if (input.expiresAt === null) {
      nextExpiresAt = null
    } else if (typeof input.expiresAt === 'number' && Number.isFinite(input.expiresAt)) {
      nextExpiresAt = input.expiresAt
    } else if (typeof input.addDays === 'number' && Number.isFinite(input.addDays)) {
      const base = existing.expires_at && existing.expires_at > now ? existing.expires_at : now
      nextExpiresAt = base + input.addDays * 24 * 60 * 60 * 1000
    }

    const nextMonthlyUsed = input.resetMonthlyUsage === true ? 0 : existing.monthly_used
    const nextOrigins =
      input.allowedOrigins !== undefined
        ? cleanText(input.allowedOrigins, 400) || null
        : existing.allowed_origins
    const nextNotes =
      input.adminNotes !== undefined
        ? cleanText(input.adminNotes, 400) || null
        : existing.admin_notes

    await db
      .prepare(
        `UPDATE api_keys
         SET plan = ?, rate_limit_rpm = ?, monthly_limit = ?, monthly_used = ?,
             expires_at = ?, allowed_origins = ?, admin_notes = ?, updated_at = ?
         WHERE id = ?`,
      )
      .bind(
        nextPlan,
        nextRpm,
        nextMonthlyLimit,
        nextMonthlyUsed,
        nextExpiresAt,
        nextOrigins,
        nextNotes,
        now,
        id,
      )
      .run()

    invalidateApiKeyCache(existing.key_hash)
    return Response.json({
      success: true,
      id,
      plan: nextPlan,
      rateLimitRpm: nextRpm,
      monthlyLimit: nextMonthlyLimit,
      expiresAt: nextExpiresAt,
    })
  }

  return Response.json({ success: false, error: `Unknown action: ${action}` }, { status: 400 })
}

export const API_PROVIDER_ROUTES: Record<string, { method: string; handler: RouteHandler }> = {
  '/api/v1/health': { method: 'GET', handler: handleV1Health },
  '/api/v1/platforms': { method: 'GET', handler: handleV1Platforms },
  '/api/v1/download': { method: 'GET, POST', handler: handleV1Download },
  '/api/v1/playlist': { method: 'POST', handler: handleV1Playlist },
  '/api/v1/subtitles': { method: 'POST', handler: handleV1Subtitles },
  '/api/v1/usage': { method: 'GET', handler: handleV1Usage },
  '/api/keys/request': { method: 'POST', handler: handleKeyRequest },
  '/api/keys/status': { method: 'POST', handler: handleKeyStatus },
  '/api/admin/auth': { method: 'POST', handler: handleAdminAuth },
  '/api/admin/overview': { method: 'GET', handler: handleAdminOverview },
  '/api/admin/key-detail': { method: 'GET', handler: handleAdminKeyDetail },
  '/api/admin/logs': { method: 'GET', handler: handleAdminLogs },
  '/api/admin/keys/action': { method: 'POST', handler: handleAdminKeyAction },
}

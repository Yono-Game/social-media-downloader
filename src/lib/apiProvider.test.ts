import { beforeEach, describe, expect, it } from 'vitest'
import type { D1Database } from '@cloudflare/workers-types'
import {
  adminCookieHeader,
  ADMIN_COOKIE,
  authenticateApiKey,
  authorizeAdmin,
  decryptApiKey,
  encryptApiKey,
  generateApiKeyPair,
  generateClaimToken,
  resetApiProviderCaches,
  signAdminCookieValue,
  utcMonth,
  type ApiKeyRecord,
} from './apiProvider'
import {
  handleAdminKeyAction,
  handleKeyRequest,
  handleKeyStatus,
  handleV1Download,
  handleV1Health,
  handleV1Platforms,
} from './apiProviderRoutes'
import type { WorkerEnv } from './workerEnv'

class FakeD1 {
  rows = new Map<string, ApiKeyRecord & { claim_token_hash?: string | null }>()
  minutely = new Map<string, { api_key_id: string; minute_bucket: number; total_count: number; success_count: number; failed_count: number; cache_hits: number }>()
  daily = new Map<string, { api_key_id: string; day_bucket: string; total_count: number; success_count: number; failed_count: number; cache_hits: number }>()
  logs: Array<Record<string, unknown>> = []
  selectByKeyHashCount = 0

  prepare(sql: string) {
    let boundArgs: unknown[] = []
    const stmt = {
      bind: (...args: unknown[]) => {
        boundArgs = args
        return stmt
      },
      first: async <T,>() => {
        const args = boundArgs
        if (sql.includes('FROM api_keys') && sql.includes('WHERE key_hash = ?')) {
          this.selectByKeyHashCount++
          const hash = String(args[0])
          for (const row of this.rows.values()) {
            if (row.key_hash === hash) return row as unknown as T
          }
          return null
        }
        if (sql.includes('FROM api_keys') && sql.includes('WHERE claim_token_hash = ?')) {
          const hash = String(args[0])
          for (const row of this.rows.values()) {
            if (row.claim_token_hash === hash) return row as unknown as T
          }
          return null
        }
        if (sql.includes('FROM api_keys') && sql.includes('WHERE id = ?')) {
          return (this.rows.get(String(args[0])) ?? null) as unknown as T
        }
        if (sql.includes('FROM api_keys') && sql.includes("status = 'pending'")) {
          const [email, appName] = args as [string, string]
          for (const row of this.rows.values()) {
            if (row.email === email && row.app_name === appName && row.status === 'pending') {
              return { id: row.id } as unknown as T
            }
          }
          return null
        }
        if (sql.includes('FROM api_usage_minutely')) {
          return { total: 0, success: 0, failed: 0, cacheHits: 0 } as unknown as T
        }
        if (sql.includes('FROM api_usage_daily')) {
          return { total: 0, success: 0, failed: 0, cacheHits: 0 } as unknown as T
        }
        return null
      },
      all: async <T,>() => {
        if (sql.includes('FROM api_usage_daily') || sql.includes('FROM api_download_logs')) {
          return { results: [] as T[] }
        }
        return { results: [] as T[] }
      },
      run: async () => {
        const args = boundArgs
        if (sql.startsWith('INSERT INTO api_keys') && sql.includes("'pending'")) {
          const [
            id,
            user_id,
            name,
            email,
            app_name,
            app_url,
            use_case,
            plan,
            claim_token_hash,
            rate_limit_rpm,
            monthly_limit,
            usage_month,
            created_at,
            updated_at,
          ] = args as [
            string,
            string | null,
            string,
            string,
            string,
            string | null,
            string | null,
            'pro' | 'unlimited',
            string,
            number,
            number | null,
            string,
            number,
            number,
          ]
          this.rows.set(id, {
            id,
            user_id,
            name,
            email,
            app_name,
            app_url,
            use_case,
            plan,
            status: 'pending',
            key_prefix: null,
            key_hash: null,
            key_ciphertext: null,
            claim_token_hash,
            rate_limit_rpm,
            monthly_limit,
            monthly_used: 0,
            usage_month,
            total_requests: 0,
            total_success: 0,
            total_failed: 0,
            last_used_at: null,
            approved_at: null,
            expires_at: null,
            declined_reason: null,
            admin_notes: null,
            allowed_origins: null,
            created_at,
            updated_at,
          })
        } else if (sql.startsWith('UPDATE api_keys') && sql.includes("status = 'approved'") && sql.includes('declined_reason = NULL')) {
          const [plan, prefix, keyHash, ciphertext, rpm, monthlyLimit, approvedAt, expiresAt, updatedAt, id] =
            args as [
              'pro' | 'unlimited',
              string,
              string,
              string | null,
              number,
              number | null,
              number,
              number | null,
              number,
              string,
            ]
          const row = this.rows.get(id)
          if (row) {
            row.plan = plan
            row.status = 'approved'
            row.key_prefix = prefix
            row.key_hash = keyHash
            row.key_ciphertext = ciphertext
            row.rate_limit_rpm = rpm
            row.monthly_limit = monthlyLimit
            row.approved_at = row.approved_at ?? approvedAt
            row.expires_at = expiresAt
            row.declined_reason = null
            row.updated_at = updatedAt
          }
        } else if (sql.startsWith('UPDATE api_keys') && sql.includes("status = 'declined'")) {
          const [reason, updatedAt, id] = args as [string, number, string]
          const row = this.rows.get(id)
          if (row) {
            row.status = 'declined'
            row.key_prefix = null
            row.key_hash = null
            row.key_ciphertext = null
            row.declined_reason = reason
            row.updated_at = updatedAt
          }
        } else if (sql.startsWith('UPDATE api_keys') && sql.includes("status = 'suspended'")) {
          const [updatedAt, id] = args as [number, string]
          const row = this.rows.get(id)
          if (row) {
            row.status = 'suspended'
            row.updated_at = updatedAt
          }
        } else if (sql.startsWith('UPDATE api_keys') && sql.includes('monthly_used = CASE')) {
          const [month, _m2, okInt, failInt, now, _u, id] = args as [
            string,
            string,
            number,
            number,
            number,
            number,
            string,
          ]
          const row = this.rows.get(id)
          if (row) {
            row.monthly_used = row.usage_month === month ? row.monthly_used + 1 : 1
            row.usage_month = month
            row.total_requests += 1
            row.total_success += okInt
            row.total_failed += failInt
            row.last_used_at = now
          }
        } else if (sql.startsWith('INSERT INTO api_download_logs')) {
          this.logs.push({ args })
        }
        return { success: true }
      },
    }
    return stmt
  }

  async batch(stmts: Array<{ run: () => Promise<unknown> }>) {
    for (const s of stmts) await s.run()
    return []
  }
}

const TEST_ENV: WorkerEnv = {
  ADMIN_SECRET: 'super-secret-admin-password-1234',
  PRO_TOKEN_SECRET: 'token-secret-xyz-12345678901234567890',
}

describe('apiProvider core', () => {
  beforeEach(() => {
    resetApiProviderCaches()
  })

  it('generates distinct API keys and claim tokens and encrypts/decrypts keys', async () => {
    const k1 = await generateApiKeyPair()
    const k2 = await generateApiKeyPair()
    expect(k1.rawKey.startsWith('smd_live_')).toBe(true)
    expect(k1.rawKey).not.toBe(k2.rawKey)
    expect(k1.keyHash).not.toBe(k2.keyHash)

    const c = await generateClaimToken()
    expect(c.claimToken.startsWith('smd_req_')).toBe(true)

    const encrypted = await encryptApiKey(k1.rawKey, TEST_ENV)
    expect(encrypted).toBeTruthy()
    const decrypted = await decryptApiKey(encrypted, TEST_ENV)
    expect(decrypted).toBe(k1.rawKey)
  })

  it('enforces auth statuses, origin allowlist, RPM rate limit, monthly quota, and L1 cache', async () => {
    const db = new FakeD1()
    const now = Date.now()
    const { rawKey, prefix, keyHash } = await generateApiKeyPair()

    db.rows.set('k1', {
      id: 'k1',
      user_id: null,
      name: 'Alice',
      email: 'alice@example.com',
      app_name: 'AliceApp',
      app_url: 'https://alice.example.com',
      use_case: 'App',
      plan: 'pro',
      status: 'approved',
      key_prefix: prefix,
      key_hash: keyHash,
      key_ciphertext: null,
      rate_limit_rpm: 2,
      monthly_limit: 6,
      monthly_used: 3,
      usage_month: utcMonth(now),
      total_requests: 3,
      total_success: 3,
      total_failed: 0,
      last_used_at: null,
      approved_at: now,
      expires_at: now + 86_400_000,
      declined_reason: null,
      admin_notes: null,
      allowed_origins: 'alice.example.com, *.trusted.dev',
      created_at: now,
      updated_at: now,
    })

    const asDb = db as unknown as D1Database

    // Missing key -> 401
    const noKey = await authenticateApiKey(new Request('https://api.test/api/v1/download'), asDb, now)
    expect(noKey.ok).toBe(false)
    if (!noKey.ok) expect(noKey.status).toBe(401)

    // Blocked origin -> 403
    const badOrigin = await authenticateApiKey(
      new Request('https://api.test/api/v1/download', {
        headers: { 'X-API-Key': rawKey, Origin: 'https://evil.com' },
      }),
      asDb,
      now,
    )
    expect(badOrigin.ok).toBe(false)
    if (!badOrigin.ok) expect(badOrigin.status).toBe(403)

    // Allowed wildcard origin -> ok (1st RPM used, monthly 4/5)
    const ok1 = await authenticateApiKey(
      new Request('https://api.test/api/v1/download', {
        headers: { 'X-API-Key': rawKey, Origin: 'https://sub.trusted.dev' },
      }),
      asDb,
      now,
    )
    expect(ok1.ok).toBe(true)

    // 2nd RPM used -> ok (uses L1 key cache!)
    const ok2 = await authenticateApiKey(
      new Request('https://api.test/api/v1/download', {
        headers: { Authorization: `Bearer ${rawKey}` },
      }),
      asDb,
      now + 100,
    )
    expect(ok2.ok).toBe(true)
    expect(db.selectByKeyHashCount).toBe(1)

    // 3rd RPM in same minute -> 429
    const rpmHit = await authenticateApiKey(
      new Request('https://api.test/api/v1/download', {
        headers: { 'X-API-Key': rawKey },
      }),
      asDb,
      now + 200,
    )
    expect(rpmHit.ok).toBe(false)
    if (!rpmHit.ok) {
      expect(rpmHit.status).toBe(429)
      expect(rpmHit.headers?.['Retry-After']).toBeTruthy()
    }

    // Next minute: 1 more call succeeds (3 base + 3 delta = 6), then next hits monthly_limit -> 429
    const ok3 = await authenticateApiKey(
      new Request('https://api.test/api/v1/download', {
        headers: { 'X-API-Key': rawKey },
      }),
      asDb,
      now + 65_000,
    )
    expect(ok3.ok).toBe(true)

    const quotaHit = await authenticateApiKey(
      new Request('https://api.test/api/v1/download', {
        headers: { 'X-API-Key': rawKey },
      }),
      asDb,
      now + 65_100,
    )
    expect(quotaHit.ok).toBe(false)
    if (!quotaHit.ok) expect(quotaHit.status).toBe(429)
  })

  it('authorizes admin via secret header or signed admin cookie', async () => {
    const bad = await authorizeAdmin(
      new Request('https://api.test/api/admin/overview', {
        headers: { 'X-Admin-Secret': 'wrong' },
      }),
      undefined,
      TEST_ENV,
    )
    expect(bad.ok).toBe(false)

    const good = await authorizeAdmin(
      new Request('https://api.test/api/admin/overview', {
        headers: { 'X-Admin-Secret': TEST_ENV.ADMIN_SECRET! },
      }),
      undefined,
      TEST_ENV,
    )
    expect(good.ok).toBe(true)

    const cookieVal = await signAdminCookieValue(TEST_ENV)
    expect(cookieVal).toBeTruthy()
    const headerStr = adminCookieHeader(cookieVal!, 3600)
    expect(headerStr).toContain(ADMIN_COOKIE)

    const viaCookie = await authorizeAdmin(
      new Request('https://api.test/api/admin/overview', {
        headers: { Cookie: `${ADMIN_COOKIE}=${cookieVal}` },
      }),
      undefined,
      TEST_ENV,
    )
    expect(viaCookie.ok).toBe(true)
  })

  it('completes request -> admin approve -> status retrieve -> v1 download validation & decline flow', async () => {
    const db = new FakeD1()
    const env: WorkerEnv = { ...TEST_ENV, DB: db as unknown as D1Database }

    // 1. Submit key request from docs
    const reqRes = await handleKeyRequest(
      new Request('https://api.test/api/keys/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Dev User',
          email: 'dev@mysite.com',
          appName: 'MySite Downloader',
          plan: 'unlimited',
        }),
      }),
      undefined,
      env,
    )
    expect(reqRes.status).toBe(201)
    const reqJson = (await reqRes.json()) as {
      success: boolean
      requestId: string
      claimToken: string
      status: string
    }
    expect(reqJson.success).toBe(true)
    expect(reqJson.status).toBe('pending')

    // 2. Admin approves as Unlimited Monthly
    const approveRes = await handleAdminKeyAction(
      new Request('https://api.test/api/admin/keys/action', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Admin-Secret': TEST_ENV.ADMIN_SECRET!,
        },
        body: JSON.stringify({
          action: 'approve',
          id: reqJson.requestId,
          plan: 'unlimited',
          durationDays: 30,
        }),
      }),
      undefined,
      env,
    )
    expect(approveRes.status).toBe(200)
    const approveJson = (await approveRes.json()) as { rawKey: string; status: string }
    expect(approveJson.status).toBe('approved')
    expect(approveJson.rawKey.startsWith('smd_live_')).toBe(true)

    // 3. Developer checks status via claimToken and retrieves their unique API key
    const statusRes = await handleKeyStatus(
      new Request('https://api.test/api/keys/status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ claimToken: reqJson.claimToken }),
      }),
      undefined,
      env,
    )
    expect(statusRes.status).toBe(200)
    const statusJson = (await statusRes.json()) as {
      keys: Array<{ status: string; plan: string; apiKey: string }>
    }
    expect(statusJson.keys[0].status).toBe('approved')
    expect(statusJson.keys[0].plan).toBe('unlimited')
    expect(statusJson.keys[0].apiKey).toBe(approveJson.rawKey)

    // 4. Developer calls /api/v1/download with invalid URL -> 400 + logs failed telemetry
    const dlBad = await handleV1Download(
      new Request('https://api.test/api/v1/download', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-API-Key': approveJson.rawKey,
        },
        body: JSON.stringify({ url: 'not-a-valid-url' }),
      }),
      undefined,
      env,
    )
    expect(dlBad.status).toBe(400)
    expect(dlBad.headers.get('Access-Control-Allow-Origin')).toBe('*')
    expect(dlBad.headers.get('X-Plan')).toBe('unlimited')

    // Give fire-and-forget telemetry promise a tick to settle
    await new Promise((r) => setTimeout(r, 15))
    expect(db.logs.length).toBe(1)

    // 5. Admin declines / revokes key -> immediate block
    const declineRes = await handleAdminKeyAction(
      new Request('https://api.test/api/admin/keys/action', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Admin-Secret': TEST_ENV.ADMIN_SECRET!,
        },
        body: JSON.stringify({
          action: 'decline',
          id: reqJson.requestId,
          reason: 'Abuse',
        }),
      }),
      undefined,
      env,
    )
    expect(declineRes.status).toBe(200)

    const afterDecline = await handleV1Download(
      new Request('https://api.test/api/v1/download', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-API-Key': approveJson.rawKey,
        },
        body: JSON.stringify({ url: 'https://www.tiktok.com/@a/video/123456' }),
      }),
      undefined,
      env,
    )
    expect(afterDecline.status).toBe(401)
  })

  it('serves v1 health and platforms endpoints with CORS headers', async () => {
    const h = handleV1Health()
    expect(h.status).toBe(200)
    expect(h.headers.get('Access-Control-Allow-Origin')).toBe('*')
    const p = handleV1Platforms()
    expect(p.status).toBe(200)
    const pJson = (await p.json()) as { count: number }
    expect(pJson.count).toBeGreaterThanOrEqual(15)
  })
})

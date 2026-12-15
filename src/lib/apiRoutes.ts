/**
 * Every /api/* handler, implemented against plain `Request`/`Response`.
 *
 * The App Router files under src/app/api/ are thin wrappers over these, and the
 * Cloudflare Worker entrypoint dispatches them directly from API_ROUTES so that
 * Next is never initialized for an API call.
 *
 * That indirection exists purely because of the free plan's 10 ms CPU budget.
 * Next's server initializes lazily and bills whichever request triggers it:
 * measured at 129 ms for /api/download and 92 ms for /api/slideshow — and the
 * latter only ever returns "not supported here". Every new isolate pays it
 * again, so it is not a one-off cold-start cost. Dispatched from here, the same
 * handlers run in single-digit milliseconds.
 *
 * Keeping one implementation shared by both paths is what makes this safe:
 * `next dev` and any Node host exercise exactly the code Cloudflare runs.
 */

import { validateUrl, extractLink } from './validator'
import { type WaitUntilContext } from './edgeCache'
import { slugify } from './filename'
import { nativeMediaAvailable, nativeMediaUnavailable } from './nativeMedia'
import { MEDIA_PROXY_HANDLERS } from './mediaProxy'
import { type TokenPayload, verifyToken } from './proToken'
import { handleWebhook } from './billing/webhook'
import { handlePortal } from './billing/portal'
import { handleCheckout } from './billing/checkout'
import { handleCancel } from './billing/cancel'
import {
  handleAccount,
  handleAuthCallback,
  handleAuthStart,
  handleLogout,
  handleRefresh,
} from './auth/routes'
import { handleTelegram, telegramHealth } from './telegram'
import { directSaveUrl } from './directSave'
import { API_PROVIDER_ROUTES } from './apiProviderRoutes'
import {
  badBody,
  executePlaylist,
  executeSubtitles,
  readJsonObject,
  resolveCacheKey,
  resolveFailure,
  resolveMedia,
  toMediaUrl,
} from './resolveCore'

// requireDb and WorkerEnv live in their own leaf module. Importing them from
// here would put apiRoutes back in an import cycle with auth/routes and the
// billing handlers, which esbuild answers by wrapping ~28 KiB of the bundle in
// init closures that V8 then compiles during evaluation instead of at parse —
// 1.8 ms of isolate startup, on a Worker where nearly every request starts an
// isolate. See the header of src/lib/workerEnv.ts.
import type { WorkerEnv } from './workerEnv'

type Handler = (
  request: Request,
  ctx?: WaitUntilContext,
  env?: WorkerEnv,
) => Promise<Response> | Response

/**
 * A resolve served from cache. `X-Cache` distinguishes the two tiers so the
 * smoke test can assert the edge cache is actually live — the Cache API is a
 * silent no-op on workers.dev, and a silent no-op is exactly the kind of thing
 * that looks fine until you check.
 */
function cachedResponse(body: string, tier: 'HIT' | 'EDGE'): Response {
  return new Response(body, {
    headers: { 'Content-Type': 'application/json', 'X-Cache': tier },
  })
}

/**
 * Re-exported helpers for existing tests and App Router wrappers.
 */
export {
  handleTelegram,
  directSaveUrl,
  telegramHealth,
  toMediaUrl,
  resolveCacheKey,
  resolveFailure,
  readJsonObject,
}

/**
 * The verified token, or null for an absent, malformed or expired one.
 *
 * Every consumer reads a specific claim off it and checks that claim, never
 * merely that a signature verified: a signed-in account with no grants carries
 * a perfectly valid token that entitles nothing.
 */
async function readProToken(request: Request): Promise<TokenPayload | null> {
  const token = request.headers.get('X-Pro-Token')
  const secret = process.env.PRO_TOKEN_SECRET?.trim()
  if (!token || !secret) return null
  return verifyToken(token, secret, Date.now())
}

export async function handleDownload(
  request: Request,
  ctx?: WaitUntilContext,
): Promise<Response> {
  try {
    const input = await readJsonObject(request)
    if (!input) return badBody()
    const { type = 'video', quality, format } = input
    // A link inside shared text is still a link (see extractLink).
    const url = extractLink(input.url) ?? input.url
    const preferredQuality: 'hd' | 'sd' = quality === 'sd' ? 'sd' : 'hd'
    const mode: 'auto' | 'audio' = format === 'audio' ? 'audio' : 'auto'

    if (!url) {
      return Response.json({ success: false, error: 'URL is required' }, { status: 400 })
    }

    if (!validateUrl(url)) {
      return Response.json(
        {
          success: false,
          error:
            'Invalid URL. Paste a public post or video link — TikTok, X, Instagram, Facebook, YouTube, Pinterest, Reddit, Threads, Snapchat, Twitch, Vimeo, Dailymotion, LinkedIn, Telegram, or any other site.',
        },
        { status: 400 },
      )
    }

    // An absent or stale token degrades silently to the normal anonymous path;
    // nothing here is gated in a way that errors.
    const claims = await readProToken(request)
    const priority = claims?.p === true
    const credentialed = claims?.c === true
    const origin = new URL(request.url).origin

    const outcome = await resolveMedia({
      url,
      type,
      quality: preferredQuality,
      mode,
      priority,
      credentialed,
      secondTry: input.attempt === 2,
      origin,
      ctx,
    })

    if (!outcome.ok) {
      return Response.json(
        {
          success: false,
          error: outcome.error,
          ...(outcome.landed ? { landed: outcome.landed } : {}),
        },
        { status: outcome.status },
      )
    }

    if (outcome.cacheStatus === 'HIT' || outcome.cacheStatus === 'EDGE') {
      return cachedResponse(outcome.body, outcome.cacheStatus)
    }

    return new Response(outcome.body, {
      headers: { 'Content-Type': 'application/json', 'X-Cache': 'MISS' },
    })
  } catch (error) {
    return resolveFailure(error, 'Failed to process video')
  }
}

export async function handlePlaylist(request: Request): Promise<Response> {
  const claims = await readProToken(request)
  if (claims?.p !== true) {
    return Response.json(
      { success: false, error: 'Playlist import is a supporter feature.' },
      { status: 403 },
    )
  }

  const input = await readJsonObject(request)
  if (!input) return badBody()
  return (await executePlaylist(input.url)).response
}

/**
 * Liveness for uptime monitors (the free-tier ones included). Deliberately
 * dependency-free: no D1 read, no extractor call — this answers "is the
 * Worker serving" in microseconds, which is what a probe needs and all it
 * should cost. Parity with deploy/resolver's /health.
 */
export function handleHealth(): Response {
  return Response.json(
    { status: 'ok' },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}

export async function handleSubtitles(request: Request): Promise<Response> {
  const claims = await readProToken(request)
  if (claims?.p !== true) {
    return Response.json(
      { success: false, error: 'Subtitles are a supporter feature.' },
      { status: 403 },
    )
  }

  const input = await readJsonObject(request)
  if (!input) return badBody()
  return (
    await executeSubtitles(
      input as {
        url?: string
        videoId?: string
        lang?: string
        auto?: boolean
        fmt?: string
        list?: boolean
      },
    )
  ).response
}

/**
 * Gallery URLs may arrive already wrapped in one of our own display proxies —
 * `/api/image?url=<raw>` for stills (Instagram) and `/api/video?url=<raw>` for
 * a carousel's clips. Unwrap back to the raw CDN URL so it can be re-wrapped
 * cleanly rather than double-proxied.
 */
export function toRawMediaUrl(u: string): string {
  if (!u.startsWith('/api/image') && !u.startsWith('/api/video')) return u
  // Parsed, not sliced after `url=`: a proxy URL can carry `&ref=` after it,
  // which a slice would decode into the media URL itself.
  try {
    return new URL(u, 'http://local').searchParams.get('url') ?? u
  } catch {
    return u
  }
}

/**
 * Resolves a carousel's items to same-origin download URLs.
 *
 * Deliberately does no fetching. It used to build the ZIP here — pulling every
 * image into memory and running DEFLATE over already-compressed JPEGs, which a
 * 20-image post could push to ~100 MB inside a 128 MB isolate. Archiving now
 * happens in the browser, where the bytes are headed anyway, leaving this as a
 * pure mapping: no subrequests, constant time in the item count.
 *
 * Takes `items` — `{ url, kind }` — because a carousel can hold clips as well
 * as stills, and the two need different proxies and different extensions. A
 * plain `imageUrls` array still works and means "all stills", which is what
 * every caller meant before carousels could carry video.
 */
export async function handleImages(request: Request): Promise<Response> {
  try {
    const input = await readJsonObject(request)
    if (!input) return badBody()
    const { imageUrls, items, title } = input

    const list: Array<{ url: string; kind?: string }> = Array.isArray(items)
      ? items.filter((i) => typeof i?.url === 'string')
      : Array.isArray(imageUrls)
        ? imageUrls
            .filter((u: unknown) => typeof u === 'string')
            .map((url: string) => ({ url }))
        : []

    if (list.length === 0) {
      return Response.json({ success: false, error: 'No images provided' }, { status: 400 })
    }

    // Slug used for entry names so extracted files stay recognisable.
    const titleSlug = (typeof title === 'string' && slugify(title, 40)) || 'image'
    const pad = Math.max(2, String(list.length).length)

    return Response.json({
      success: true,
      images: list.map((item, index) => {
        const isVideo = item.kind === 'video'
        const ext = isVideo ? 'mp4' : 'jpg'
        // Video bytes go through the video proxy, which sets the referer the
        // CDN demands and forces a type the browser will play.
        const proxy = isVideo ? '/api/video' : '/api/image'
        return {
          url: `${proxy}?url=${encodeURIComponent(toRawMediaUrl(item.url))}`,
          filename: `${titleSlug}_${String(index + 1).padStart(pad, '0')}.${ext}`,
          kind: isVideo ? 'video' : 'image',
          ext,
        }
      }),
    })
  } catch {
    return Response.json(
      { success: false, error: 'Failed to process images' },
      { status: 500 },
    )
  }
}

/**
 * The three routes backed by yt-dlp/ffmpeg. workerd has neither subprocesses
 * nor a writable filesystem, so on Cloudflare they can only ever answer 501 —
 * which the Worker does here without loading Next or the route's own module.
 *
 * The guard is re-checked rather than assumed so the same table stays correct
 * if these are ever dispatched from a host that does have the binaries.
 */
function nativeMediaRoute(feature: string): Handler {
  return () => {
    if (!nativeMediaAvailable()) return nativeMediaUnavailable(feature)
    // Unreachable on Cloudflare. On a capable host the Next route serves it,
    // so this table entry is simply not consulted.
    return new Response(null, { status: 501 })
  }
}

/**
 * Pathname -> { method, handler }, consumed by cloudflare/worker.js.
 *
 * Any /api/* path absent from this table falls through to Next. Adding a route
 * without adding it here is therefore safe but slow — scripts/cf-smoke.mjs
 * asserts the CPU-sensitive ones are actually served from here.
 */
export const API_ROUTES: Record<string, { method: string; handler: Handler }> = {
  '/api/download': { method: 'POST', handler: handleDownload },
  '/api/playlist': { method: 'POST', handler: handlePlaylist },
  '/api/subtitles': { method: 'POST', handler: handleSubtitles },
  '/api/health': { method: 'GET', handler: handleHealth },
  '/api/images': { method: 'POST', handler: handleImages },
  '/api/slideshow': { method: 'POST', handler: nativeMediaRoute('Slideshow rendering') },
  '/api/tiktok': { method: 'GET', handler: nativeMediaRoute('Direct TikTok download') },
  '/api/youtube': { method: 'GET', handler: nativeMediaRoute('Direct YouTube download') },
  '/api/billing/webhook': { method: 'POST', handler: handleWebhook },
  '/api/billing/portal': { method: 'GET', handler: handlePortal },
  '/api/billing/checkout': { method: 'GET', handler: handleCheckout },
  '/api/billing/cancel': { method: 'POST', handler: handleCancel },
  '/api/auth/google': { method: 'GET', handler: handleAuthStart },
  '/api/auth/callback': { method: 'GET', handler: handleAuthCallback },
  '/api/auth/refresh': { method: 'POST', handler: handleRefresh },
  '/api/auth/logout': { method: 'POST', handler: handleLogout },
  '/api/account': { method: 'POST', handler: handleAccount },
  '/api/telegram': { method: 'POST', handler: handleTelegram },
  '/api/telegram/health': { method: 'GET', handler: () =>
    Response.json(telegramHealth()) },
  ...API_PROVIDER_ROUTES,
  ...Object.fromEntries(
    Object.entries(MEDIA_PROXY_HANDLERS).map(([pathname, handler]) => [
      pathname,
      { method: 'GET', handler },
    ]),
  ),
}

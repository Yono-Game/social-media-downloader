/**
 * Shared media-resolution pipeline with 2-tier caching and singleflight
 * coalescing (in-flight deduplication).
 *
 * Extracted as a clean leaf above downloader/cache so both `/api/download` and
 * `/api/v1/download` share one implementation with zero import cycles.
 */

import { Downloader } from './downloader'
import { detectPlatform, parseYouTubeId, type SupportedPlatform } from './validator'
import { getCached, setCached } from './responseCache'
import { worthCaching } from './cacheWorthy'
import { readEdgeCache, writeEdgeCache, type WaitUntilContext } from './edgeCache'
import { slugify } from './filename'
import { getMediaReferer, pageOriginReferer } from './proxyHeaders'
import { asDirectTunnel, directFetch } from './directSave'
import { bodyForCaller, supporterOnlyReason } from './supporterOnly'
import { extractPlaylistItems, PLAYLIST_SCAN_BYTES } from './playlist'
import { detectImportSource, parseRedditListing, parseRssItems } from './importSources'
import {
  eventsToSubtitle,
  extractCaptionTracks,
  findTrackUrl,
  parseJson3,
} from './subtitles'
import { fetchPlayerResponse } from './youtubeInnertube'

export function toMediaUrl(mediaUrl: string, proxyPath: string, pageUrl?: string): string {
  if (mediaUrl.startsWith('/')) return mediaUrl
  const proxied = `${proxyPath}?url=${encodeURIComponent(mediaUrl)}`
  const ref = getMediaReferer(mediaUrl) ? '' : pageOriginReferer(pageUrl)
  return ref ? `${proxied}&ref=${encodeURIComponent(ref)}` : proxied
}

export function resolveCacheKey(
  type: string,
  quality: 'hd' | 'sd',
  mode: 'auto' | 'audio',
  url: string,
): string {
  return `${type}|${quality}|${mode}|${url}`
}

export function resolveFailurePayload(
  error: unknown,
  fallback: string,
): { status: number; body: { success: false; error: string; landed?: string } } {
  const landed = (error as { landed?: unknown } | null)?.landed
  const body = {
    success: false as const,
    error: error instanceof Error ? error.message : fallback,
    ...(typeof landed === 'string' ? { landed } : {}),
  }

  if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
    return { status: 504, body }
  }
  if (
    error instanceof Error &&
    (error.name === 'OriginBlockedError' || error.constructor === Error)
  ) {
    return { status: 422, body }
  }
  return { status: 500, body }
}

export function resolveFailure(error: unknown, fallback: string): Response {
  const { status, body } = resolveFailurePayload(error, fallback)
  return Response.json(body, { status })
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function readJsonObject(request: Request): Promise<Record<string, any> | null> {
  const body: unknown = await request.json().catch(() => null)
  return body !== null && typeof body === 'object' && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : null
}

export function badBody(): Response {
  return Response.json(
    { success: false, error: 'Request body must be a JSON object' },
    { status: 400 },
  )
}

export interface ResolveInput {
  url: string
  type?: string
  quality: 'hd' | 'sd'
  mode: 'auto' | 'audio'
  priority: boolean
  credentialed: boolean
  secondTry: boolean
  origin: string
  ctx?: WaitUntilContext
}

export type ResolveOutcome =
  | {
      ok: true
      body: string
      platform: SupportedPlatform
      cacheStatus: 'HIT' | 'EDGE' | 'MISS'
    }
  | {
      ok: false
      status: number
      error: string
      landed?: string
      platform: SupportedPlatform
      cacheStatus: 'NONE'
    }

// Singleflight coalescing: prevents thundering herds when many high-traffic
// callers request the exact same uncached URL simultaneously on an isolate.
const inFlightResolves = new Map<string, Promise<ResolveOutcome>>()

async function extractAndBuildBody(
  input: ResolveInput,
  platform: SupportedPlatform,
  cacheKey: string,
): Promise<ResolveOutcome> {
  try {
    const downloader = new Downloader({
      quality: input.quality,
      mode: input.mode,
      priority: input.priority,
      credentialed: input.credentialed,
      secondTry: input.secondTry,
    })
    const videoData = await downloader.downloadVideo(input.url)

    const hasImages = (videoData?.images?.length ?? 0) > 0
    if (
      !videoData ||
      (!videoData.downloadUrl &&
        !videoData.musicUrl &&
        !videoData.isPhotoCarousel &&
        !hasImages &&
        !videoData.embedUrl)
    ) {
      return {
        ok: false,
        status: 422,
        error: 'Failed to extract download URL',
        platform,
        cacheStatus: 'NONE',
      }
    }

    const pageUrl = platform === 'generic' ? input.url : undefined
    const videoProxyUrl = videoData.downloadUrl
      ? toMediaUrl(videoData.downloadUrl, '/api/video', pageUrl)
      : undefined

    const audioSourceUrl = videoData.musicUrl || videoData.downloadUrl
    const audioProxyUrl = audioSourceUrl
      ? toMediaUrl(audioSourceUrl, '/api/audio', pageUrl)
      : undefined

    const isInstagram = platform === 'instagram'
    const proxyImage = (u: string) =>
      isInstagram && u ? `/api/image?url=${encodeURIComponent(u)}` : u

    const direct = directFetch(videoData)
    const directAudioUrl = videoData.tunnel
      ? asDirectTunnel(videoData.musicUrl)
      : undefined

    const payload = {
      success: true,
      downloadUrl: videoProxyUrl,
      audioUrl: audioProxyUrl,
      metadata: {
        title: videoData.title,
        author: videoData.author,
        duration: videoData.duration,
        sizeBytes: videoData.sizeBytes,
        thumbnail: proxyImage(videoData.thumbnail),
        platform,
        isPhotoCarousel: videoData.isPhotoCarousel ?? false,
        embedUrl: videoData.embedUrl,
        musicTitle: videoData.musicTitle,
        musicAuthor: videoData.musicAuthor,
        rawMusicUrl: videoData.musicUrl,
        directVideoUrl: direct.url,
        directAudioUrl,
        directIsAttachment: direct.isAttachment,
        images:
          videoData.images?.map((img) => ({
            ...img,
            url:
              img.kind === 'video'
                ? toMediaUrl(img.url, '/api/video', pageUrl)
                : proxyImage(img.url),
            thumbnail: proxyImage(img.thumbnail),
            selected: false,
          })) || [],
      },
    }

    const body = JSON.stringify(payload)
    if (!input.credentialed && worthCaching(input.url, payload)) {
      setCached(cacheKey, body)
      writeEdgeCache(input.origin, cacheKey, body, input.ctx)
    }

    return {
      ok: true,
      body,
      platform,
      cacheStatus: 'MISS',
    }
  } catch (error) {
    const failure = resolveFailurePayload(error, 'Failed to process video')
    return {
      ok: false,
      status: failure.status,
      error: failure.body.error,
      ...(failure.body.landed ? { landed: failure.body.landed } : {}),
      platform,
      cacheStatus: 'NONE',
    }
  }
}

export async function resolveMedia(input: ResolveInput): Promise<ResolveOutcome> {
  const platform = detectPlatform(input.url)
  const refusal = supporterOnlyReason(platform, input.mode, input.priority)
  if (refusal) {
    return {
      ok: false,
      status: 403,
      error: refusal,
      platform,
      cacheStatus: 'NONE',
    }
  }

  const cacheKey = resolveCacheKey(
    input.type ?? 'video',
    input.quality,
    input.mode,
    input.url,
  )

  if (!input.credentialed) {
    const cached = getCached(cacheKey)
    if (cached) {
      return {
        ok: true,
        body: bodyForCaller(cached, platform, input.priority),
        platform,
        cacheStatus: 'HIT',
      }
    }

    const edge = await readEdgeCache(input.origin, cacheKey)
    if (edge) {
      setCached(cacheKey, edge)
      return {
        ok: true,
        body: bodyForCaller(edge, platform, input.priority),
        platform,
        cacheStatus: 'EDGE',
      }
    }

    const existing = inFlightResolves.get(cacheKey)
    if (existing) {
      const shared = await existing
      if (!shared.ok) return shared
      return {
        ok: true,
        body: bodyForCaller(shared.body, platform, input.priority),
        platform,
        cacheStatus: 'HIT',
      }
    }

    const promise = extractAndBuildBody(input, platform, cacheKey)
    inFlightResolves.set(cacheKey, promise)
    try {
      const outcome = await promise
      if (!outcome.ok) return outcome
      return {
        ...outcome,
        body: bodyForCaller(outcome.body, platform, input.priority),
      }
    } finally {
      inFlightResolves.delete(cacheKey)
    }
  }

  const outcome = await extractAndBuildBody(input, platform, cacheKey)
  if (!outcome.ok) return outcome
  return {
    ...outcome,
    body: bodyForCaller(outcome.body, platform, input.priority),
  }
}

const IMPORT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'

async function fetchImportText(
  feedUrl: string,
  timeoutMs = 15_000,
): Promise<{ ok: true; text: string } | { ok: false; status?: number }> {
  try {
    const response = await fetch(feedUrl, {
      headers: { 'User-Agent': IMPORT_UA, 'Accept-Language': 'en-US,en;q=0.9' },
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!response.ok) return { ok: false, status: response.status }
    return { ok: true, text: await response.text() }
  } catch {
    return { ok: false }
  }
}

export async function executePlaylist(url: unknown): Promise<{
  response: Response
  platform: string
  success: boolean
  error?: string
}> {
  const source = typeof url === 'string' ? detectImportSource(url) : null
  if (!source) {
    const error =
      'Paste a YouTube playlist link, a Reddit subreddit or user page, a Pinterest board, or a Vimeo channel or user.'
    return {
      response: Response.json({ success: false, error }, { status: 400 }),
      platform: 'playlist',
      success: false,
      error,
    }
  }

  try {
    let items: Array<{ url: string; title?: string }> = []
    if (source.kind === 'youtube') {
      const page = await fetchImportText(
        `https://www.youtube.com/playlist?list=${source.listId}&hl=en`,
      )
      if (!page.ok) {
        const error = `YouTube answered ${page.status ?? 'with an error'} for that playlist.`
        return {
          response: Response.json({ success: false, error }, { status: 502 }),
          platform: 'youtube',
          success: false,
          error,
        }
      }
      items = extractPlaylistItems(page.text.slice(0, PLAYLIST_SCAN_BYTES))
    } else if (source.kind === 'reddit') {
      let page = await fetchImportText(source.feedUrl)
      if (!page.ok && source.feedUrl.includes('www.reddit.com')) {
        page = await fetchImportText(source.feedUrl.replace('www.reddit.com', 'old.reddit.com'))
      }
      if (!page.ok) {
        const error = 'Reddit refused that listing. It may be private or quarantined.'
        return {
          response: Response.json({ success: false, error }, { status: 502 }),
          platform: 'reddit',
          success: false,
          error,
        }
      }
      items = parseRedditListing(page.text)
    } else {
      const page = await fetchImportText(source.feedUrl)
      if (!page.ok) {
        const error = `That ${source.kind} feed could not be fetched (${page.status ?? 'network error'}).`
        return {
          response: Response.json({ success: false, error }, { status: 502 }),
          platform: source.kind,
          success: false,
          error,
        }
      }
      items = parseRssItems(page.text, {
        linkMustInclude: source.kind === 'pinterest' ? 'pinterest.' : 'vimeo.com/',
      })
    }

    if (items.length === 0) {
      const error =
        'No downloadable posts found there. The collection may be empty, private, or media-free.'
      return {
        response: Response.json({ success: false, error }, { status: 422 }),
        platform: source.kind,
        success: false,
        error,
      }
    }

    return {
      response: Response.json({ success: true, source: source.kind, count: items.length, videos: items }),
      platform: source.kind,
      success: true,
    }
  } catch (error) {
    const failure = resolveFailurePayload(error, 'Failed to expand collection')
    return {
      response: Response.json(failure.body, { status: failure.status }),
      platform: source.kind,
      success: false,
      error: failure.body.error,
    }
  }
}

export async function executeSubtitles(body: {
  url?: string
  videoId?: string
  lang?: string
  auto?: boolean
  fmt?: string
  list?: boolean
}): Promise<{ response: Response; success: boolean; error?: string }> {
  try {
    const videoId =
      typeof body.videoId === 'string' && /^[\w-]{11}$/.test(body.videoId)
        ? body.videoId
        : typeof body.url === 'string'
          ? parseYouTubeId(body.url)
          : null
    if (!videoId) {
      const error = 'A YouTube link or video id is required.'
      return { response: Response.json({ success: false, error }, { status: 400 }), success: false, error }
    }

    const data = await fetchPlayerResponse(videoId)
    if (!data) {
      const error = 'Could not load that video from YouTube. It may be private or unavailable.'
      return { response: Response.json({ success: false, error }, { status: 502 }), success: false, error }
    }

    if (body.list === true) {
      return {
        response: Response.json({
          success: true,
          title: data.videoDetails?.title ?? '',
          tracks: extractCaptionTracks(data),
        }),
        success: true,
      }
    }

    const languageCode =
      typeof body.lang === 'string' && /^[a-zA-Z-]{2,12}$/.test(body.lang)
        ? body.lang
        : null
    if (!languageCode) {
      const error = 'A subtitle language is required.'
      return { response: Response.json({ success: false, error }, { status: 400 }), success: false, error }
    }

    const auto = body.auto === true
    const trackUrl = findTrackUrl(data, languageCode, auto)
    if (!trackUrl) {
      const error = 'That subtitle track does not exist for this video.'
      return { response: Response.json({ success: false, error }, { status: 404 }), success: false, error }
    }

    const response = await fetch(`${trackUrl}&fmt=json3`, {
      headers: { 'User-Agent': IMPORT_UA },
      signal: AbortSignal.timeout(12_000),
    })
    if (!response.ok) {
      const error = `YouTube refused the caption request (${response.status}).`
      return { response: Response.json({ success: false, error }, { status: 502 }), success: false, error }
    }

    const events = parseJson3(await response.text())
    const format = body.fmt === 'vtt' ? 'vtt' : 'srt'
    const content = eventsToSubtitle(events, format)
    const emptyThreshold = format === 'vtt' ? 'WEBVTT'.length + 2 : 0
    if (content.trim().length <= emptyThreshold) {
      const error = 'That track exists but carries no cues.'
      return { response: Response.json({ success: false, error }, { status: 422 }), success: false, error }
    }

    const title = slugify(data.videoDetails?.title ?? '', 60) || videoId
    const filename = `${title}.${languageCode}${auto ? '.auto' : ''}.${format}`
    return {
      response: new Response(content, {
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Content-Disposition': `attachment; filename="${filename}"`,
          'Cache-Control': 'no-store',
        },
      }),
      success: true,
    }
  } catch (error) {
    const failure = resolveFailurePayload(error, 'Failed to fetch subtitles')
    return {
      response: Response.json(failure.body, { status: failure.status }),
      success: false,
      error: failure.body.error,
    }
  }
}

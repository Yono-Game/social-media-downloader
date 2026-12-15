/**
 * Cloudflare Worker entrypoint.
 *
 * Static assets are served directly by Cloudflare.
 * API routes are handled by the shared apiRoutes implementation.
 */

import { API_ROUTES } from '../src/lib/apiRoutes'
import { CORS_HEADERS } from '../src/lib/apiProvider'
import { reportServerFailure } from '../src/lib/serverAnalytics'

const WEBHOOK_PATH = '/api/billing/webhook'

function isWorkersDev(hostname) {
  return hostname.endsWith('.workers.dev')
}

function methodMatches(requestMethod, routeMethod) {
  const allowed = routeMethod.split(',').map((m) => m.trim().toUpperCase())
  if (allowed.includes(requestMethod)) return true
  return allowed.includes('GET') && requestMethod === 'HEAD'
}

function methodNotAllowed(routeMethod) {
  const allow = routeMethod
    .split(',')
    .map((m) => m.trim().toUpperCase())
    .flatMap((m) => (m === 'GET' ? ['GET', 'HEAD'] : [m]))
    .join(', ')

  return Response.json(
    {
      success: false,
      error: `Method not allowed. Use ${allow}.`,
    },
    {
      status: 405,
      headers: { Allow: allow, ...CORS_HEADERS },
    },
  )
}

const worker = {
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    const hostname = url.hostname

    /**
     * Optional workers.dev canonical redirect:
     * Only redirects non-API pages when CANONICAL_ORIGIN is explicitly configured
     * in env/vars so fresh Cloudflare deployments on *.workers.dev work directly.
     */
    const canonicalOrigin = env?.CANONICAL_ORIGIN?.trim()?.replace(/\/+$/, '')
    if (canonicalOrigin && isWorkersDev(hostname) && url.pathname !== WEBHOOK_PATH) {
      if (!url.pathname.startsWith('/api/')) {
        return Response.redirect(
          `${canonicalOrigin}${url.pathname}${url.search}`,
          302,
        )
      }
    }

    /**
     * CORS preflight for all /api/* endpoints (needed for developer web apps)
     */
    if (url.pathname.startsWith('/api/') && request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS })
    }

    /**
     * API routing
     */
    const route = API_ROUTES[url.pathname]

    if (route) {
      if (!methodMatches(request.method, route.method)) {
        return methodNotAllowed(route.method)
      }

      try {
        const response = await route.handler(request, ctx, env)

        if (response.status >= 500) {
          reportServerFailure(request, env, ctx, {
            route: url.pathname,
            status: response.status,
            response: response.clone(),
          })
        }

        return response
      } catch (error) {
        reportServerFailure(request, env, ctx, {
          route: url.pathname,
          status: 500,
          error,
        })

        throw error
      }
    }

    /**
     * Unknown API route
     */
    if (url.pathname.startsWith('/api/')) {
      return Response.json(
        {
          success: false,
          error: 'API route not found',
        },
        { status: 404, headers: CORS_HEADERS },
      )
    }

    /**
     * Static assets
     */
    return env.ASSETS.fetch(request)
  },
}

export default worker

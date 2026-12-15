import { CORS_HEADERS } from '@/lib/apiProvider'
import { handleV1Platforms } from '@/lib/apiProviderRoutes'

export function GET() {
  return handleV1Platforms()
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS })
}

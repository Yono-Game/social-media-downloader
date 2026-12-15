import { CORS_HEADERS } from '@/lib/apiProvider'
import { handleV1Subtitles } from '@/lib/apiProviderRoutes'

export async function POST(request: Request) {
  return handleV1Subtitles(request)
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS })
}

import { CORS_HEADERS } from '@/lib/apiProvider'
import { handleV1Playlist } from '@/lib/apiProviderRoutes'

export async function POST(request: Request) {
  return handleV1Playlist(request)
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS })
}

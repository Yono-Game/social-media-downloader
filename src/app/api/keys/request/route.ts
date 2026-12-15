import { CORS_HEADERS } from '@/lib/apiProvider'
import { handleKeyRequest } from '@/lib/apiProviderRoutes'

export async function POST(request: Request) {
  return handleKeyRequest(request)
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS })
}

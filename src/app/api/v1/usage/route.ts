import { CORS_HEADERS } from '@/lib/apiProvider'
import { handleV1Usage } from '@/lib/apiProviderRoutes'

export async function GET(request: Request) {
  return handleV1Usage(request)
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS })
}

import { CORS_HEADERS } from '@/lib/apiProvider'
import { handleV1Health } from '@/lib/apiProviderRoutes'

export function GET() {
  return handleV1Health()
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS })
}

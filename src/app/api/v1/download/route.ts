import { CORS_HEADERS } from '@/lib/apiProvider'
import { handleV1Download } from '@/lib/apiProviderRoutes'

export async function GET(request: Request) {
  return handleV1Download(request)
}

export async function POST(request: Request) {
  return handleV1Download(request)
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS })
}

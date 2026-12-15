import { handleAdminKeyDetail } from '@/lib/apiProviderRoutes'

export async function GET(request: Request) {
  return handleAdminKeyDetail(request)
}

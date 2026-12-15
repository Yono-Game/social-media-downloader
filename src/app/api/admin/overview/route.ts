import { handleAdminOverview } from '@/lib/apiProviderRoutes'

export async function GET(request: Request) {
  return handleAdminOverview(request)
}

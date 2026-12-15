import { handleAdminAuth } from '@/lib/apiProviderRoutes'

export async function POST(request: Request) {
  return handleAdminAuth(request)
}

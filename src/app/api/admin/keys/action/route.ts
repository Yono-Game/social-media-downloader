import { handleAdminKeyAction } from '@/lib/apiProviderRoutes'

export async function POST(request: Request) {
  return handleAdminKeyAction(request)
}

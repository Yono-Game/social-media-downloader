import { handleAdminLogs } from '@/lib/apiProviderRoutes'

export async function GET(request: Request) {
  return handleAdminLogs(request)
}

import type { Metadata } from 'next'
import Link from '@/components/IntentLink'
import { AdminDashboard } from '@/components/AdminDashboard'
import { InteractiveBackground } from '@/components/InteractiveBackground'

export const metadata: Metadata = {
  title: 'Admin Control Dashboard — Developer API Provider',
  description: 'Real-time API key management, approvals, usage analytics, and download logs.',
  robots: { index: false, follow: false },
}

export default function AdminPage() {
  return (
    <div className='app-bg relative min-h-[100dvh] overflow-clip'>
      <div className='pointer-events-none fixed inset-0 z-0'>
        <InteractiveBackground />
      </div>

      <div className='relative z-10 mx-auto max-w-6xl px-4 py-8 sm:py-12'>
        <header className='mb-8 flex flex-wrap items-end justify-between gap-4'>
          <div>
            <span className='btn-grad inline-flex rounded-full px-3 py-1 text-xs font-semibold tracking-wide uppercase'>
              Admin Control Center
            </span>
            <h1 className='mt-3 text-2xl font-bold tracking-tight text-white text-balance sm:text-3xl'>
              Real-Time API Keys &amp; <span className='text-grad'>Traffic Dashboard</span>
            </h1>
          </div>
          <Link
            href='/'
            className='text-xs font-medium text-cyan-300 hover:text-cyan-200'
          >
            ← Back to Site
          </Link>
        </header>

        <main>
          <AdminDashboard />
        </main>
      </div>
    </div>
  )
}

import type { Metadata } from 'next'
import Link from '@/components/IntentLink'
import { DocsPortal } from '@/components/DocsPortal'
import { InteractiveBackground } from '@/components/InteractiveBackground'
import { SiteFooter } from '@/components/SiteFooter'
import { siteConfig } from '@/config/site'

const title = 'Developer API Docs & Key Request — Video Downloader API'
const description =
  'Integrate our high-speed social media downloader API into your website or app. Pro and Unlimited monthly plans, live docs, and API key request.'

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: '/docs' },
  openGraph: {
    title,
    description,
    url: `${siteConfig.url}/docs`,
    siteName: siteConfig.name,
    type: 'website',
  },
}

export default function DocsPage() {
  return (
    <div className='app-bg relative min-h-[100dvh] overflow-clip'>
      <div className='pointer-events-none fixed inset-0 z-0'>
        <InteractiveBackground />
      </div>

      <div className='relative z-10 mx-auto max-w-5xl px-4 py-10 sm:py-16'>
        <main>
          <header className='mb-10 text-center'>
            <span className='btn-grad inline-flex rounded-full px-3 py-1 text-xs font-semibold tracking-wide uppercase'>
              Developer API v1
            </span>
            <h1 className='mt-4 text-3xl font-bold tracking-tight text-white text-balance sm:text-4xl'>
              Video Downloader <span className='text-grad'>API for Developers</span>
            </h1>
            <p className='mx-auto mt-3 max-w-2xl text-sm text-pretty text-white/70 md:text-base'>
              Power your website, app, or bot with high-speed HD video, MP3 audio, and carousel extraction across 15+ platforms — built on Cloudflare Edge for million-request scale.
            </p>
          </header>

          <DocsPortal defaultBaseUrl={siteConfig.url} />

          <div className='mt-10'>
            <Link
              href='/'
              className='inline-block text-sm text-cyan-300 hover:text-cyan-200'
            >
              ← Back to Downloader
            </Link>
          </div>
        </main>

        <SiteFooter locale='en' path='/docs' />
      </div>
    </div>
  )
}

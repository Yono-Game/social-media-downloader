import type { ApiPlan } from '@/lib/apiProvider'

export interface PlanDefinition {
  id: ApiPlan
  name: string
  tagline: string
  priceLabel: string
  defaultRateLimitRpm: number
  defaultMonthlyLimit: number | null
  defaultDurationDays: number
  features: string[]
}

export const API_PLANS: Record<ApiPlan, PlanDefinition> = {
  pro: {
    id: 'pro',
    name: 'Pro Monthly',
    tagline: 'For websites, Telegram bots, and growing SaaS apps',
    priceLabel: '$19 / month (Manual)',
    defaultRateLimitRpm: 120,
    defaultMonthlyLimit: 100_000,
    defaultDurationDays: 30,
    features: [
      '100,000 API requests / month',
      '120 requests / minute burst limit',
      'All 15+ social platforms & generic links',
      'Priority resolver chain + edge caching',
      'Playlist & YouTube subtitle endpoints',
      'Real-time usage & download history portal',
    ],
  },
  unlimited: {
    id: 'unlimited',
    name: 'Unlimited Monthly',
    tagline: 'For high-traffic production apps & million-request scale',
    priceLabel: '$49 / month (Manual)',
    defaultRateLimitRpm: 1200,
    defaultMonthlyLimit: null,
    defaultDurationDays: 30,
    features: [
      'Unlimited monthly API requests',
      '1,200+ requests / minute (customizable by admin)',
      'All 15+ social platforms & generic links',
      'Priority resolver chain + direct CDN URLs',
      'Playlist & YouTube subtitle endpoints',
      'Dedicated CORS origin allowlist & priority support',
    ],
  },
}

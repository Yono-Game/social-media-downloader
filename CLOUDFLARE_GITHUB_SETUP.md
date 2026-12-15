# Cloudflare & GitHub Setup Guide

Is folder aur ZIP mein sirf GitHub-ready source files hain (`node_modules`, `.next`, `out`, `.wrangler`, aur temporary build files exclude kiye gaye hain).

## 1. GitHub Repository Setup
1. GitHub par ek naya repository banayein aur is folder ka sara content push karein:
   ```bash
   git init
   git add .
   git commit -m "Initial Developer API Provider setup"
   git branch -M main
   git remote add origin https://github.com/<YOUR_USER>/<YOUR_REPO>.git
   git push -u origin main
   ```
2. GitHub Repo **Settings -> Secrets and variables -> Actions** mein add karein:
   - **Secrets**:
     - `CLOUDFLARE_API_TOKEN` (Cloudflare API token with Workers Scripts Edit, Account Settings Read, D1 Edit, Zone Edit)
     - `CLOUDFLARE_ACCOUNT_ID`
   - **Variables**:
     - `NEXT_PUBLIC_SITE_URL` = `https://your-domain.com` (ya apna `https://<worker>.<subdomain>.workers.dev`)

## 2. Cloudflare D1 Database Setup
1. Dependencies install karein aur D1 database banayein:
   ```bash
   pnpm install
   pnpm exec wrangler d1 create social-media-downloader
   ```
2. Jo `database_id` mile use `wrangler.jsonc` mein update karein.
3. Migrations apply karein (includes `migrations/0010_api_provider.sql`):
   ```bash
   pnpm cf:migrate
   ```

## 3. Cloudflare Worker Secrets Set Karein
`.env.sample` ko `.env` mein copy karke values bharein, phir secrets upload karein:
```bash
node scripts/cf-setup.mjs secrets PRO_TOKEN_SECRET ADMIN_SECRET
```
- `PRO_TOKEN_SECRET`: 32+ random chars (sessions & API key AES-GCM encryption ke liye zaroori)
- `ADMIN_SECRET`: `/admin` dashboard login password
- Optional: `ADMIN_EMAILS`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `COBALT_API_URL`, `CANONICAL_ORIGIN`

## 4. Cloudflare WAF & Rate-Limit Rules
Custom domain lagane ke baad WAF rules apply karein (already `/api/v1/` aur `/api/keys/` ke liye developer-safe configured hai):
```bash
pnpm cf:waf
```

## 5. Live URLs After Deploy
- Website: `/`
- Developer Docs & API Key Request + Portal: `/docs`
- Real-Time Admin Control Dashboard: `/admin`
- API Endpoint: `POST /api/v1/download` (Header: `X-API-Key: smd_live_...`)

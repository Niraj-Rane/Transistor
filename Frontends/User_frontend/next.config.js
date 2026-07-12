/** @type {import('next').NextConfig} */

// ── Content-Security-Policy origin allow-list ───────────────────────────
// connect-src must permit exactly the backends the browser talks to: the FastAPI
// user backend and Supabase (REST + Auth over https, Realtime over wss). These
// come from the same public env vars the app already uses, resolved at build
// time so the header matches the deployment. Dev fallbacks mirror .env.example.
const API_URL = process.env.NEXT_PUBLIC_USER_API_URL || 'http://127.0.0.1:8001'
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || ''

// Supabase Realtime uses a wss:// origin derived from the https:// project URL.
const SUPABASE_WSS = SUPABASE_URL ? SUPABASE_URL.replace(/^https:\/\//, 'wss://') : ''

const connectSrc = [
  "'self'",
  API_URL,
  SUPABASE_URL,
  SUPABASE_WSS,
  'https://accounts.google.com', // Google OAuth (sign-in redirect/token)
].filter(Boolean).join(' ')

// script-src: Next.js injects a small inline bootstrap script; without a nonce
// pipeline that requires 'unsafe-inline'. 'self' covers the bundled app + the
// bundled @google/model-viewer element. style-src likewise needs 'unsafe-inline'
// for Next/Tailwind/styled-jsx injected styles. img-src allows https: because
// phone photos are arbitrary external catalog/CDN URLs; data:/blob: cover inline
// and object URLs. frame-src permits Google's OAuth iframe.
const csp = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  `connect-src ${connectSrc}`,
  "frame-src https://accounts.google.com",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
].join('; ')

const securityHeaders = [
  { key: 'Content-Security-Policy', value: csp },
  // 2 years, include subdomains, and eligible for browser preload lists.
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
  { key: 'X-DNS-Prefetch-Control', value: 'off' },
]

const nextConfig = {
  reactStrictMode: true,
  experimental: {
    // lucide-react exports hundreds of icons as individual modules; without this
    // a `import { X } from 'lucide-react'` can pull far more than the icons
    // actually used. optimizePackageImports rewrites these to per-icon imports
    // so only the referenced icons land in the bundle (big win — lucide is
    // imported across nearly every page here).
    optimizePackageImports: ['lucide-react'],
  },
  images: {
    // Phone photos come from arbitrary external catalog/CDN hosts, so remote
    // images are allowed over https. next/image proxies them through the
    // same-origin /_next/image optimizer endpoint, which is why the CSP's
    // img-src 'self' (plus https:) still covers optimized output. Tighten these
    // patterns to the specific CDN host(s) once the image source is fixed.
    remotePatterns: [
      { protocol: 'https', hostname: '**' },
    ],
  },
  async headers() {
    return [
      {
        // Apply to every route.
        source: '/:path*',
        headers: securityHeaders,
      },
    ]
  },
}

module.exports = nextConfig

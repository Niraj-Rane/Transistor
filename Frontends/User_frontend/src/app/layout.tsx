import type { Metadata } from 'next'
import { GeistSans } from 'geist/font/sans'
import { GeistMono } from 'geist/font/mono'
import { Fraunces, Hanken_Grotesk } from 'next/font/google'
import { AuthProvider } from '@/components/auth/AuthProvider'
import { PageViewTracker } from '@/components/analytics/PageViewTracker'
import './globals.css'

// Landing-page type voice (scoped under .lp-scene in globals.css so the dark
// app pages keep Geist). Fraunces = warm, soft display serif; Hanken Grotesk =
// friendly humanist body.
// Fraunces is only ever used at font-weight 500/600 for headings (.lp-serif /
// .lp-serif-bold) — none of its variable axes (SOFT/WONK/opsz) are driven via
// font-variation-settings anywhere in globals.css, so we DON'T request them
// (each axis inflates the font file). Limiting to the two weights we render
// keeps the download small.
const fraunces = Fraunces({
  subsets: ['latin'],
  variable: '--font-display',
  display: 'swap',
  weight: ['500', '600'],
})
const hanken = Hanken_Grotesk({
  subsets: ['latin'],
  variable: '--font-sans',
  display: 'swap',
})

export const metadata: Metadata = {
  title: 'Transistor — Find your phone',
  description: 'Browse, filter, and compare phones for the Indian market.',
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <html
      lang="en"
      className={`${GeistSans.variable} ${GeistMono.variable} ${fraunces.variable} ${hanken.variable}`}
    >
      <body>
        <AuthProvider>{children}</AuthProvider>
        <PageViewTracker />
      </body>
    </html>
  )
}

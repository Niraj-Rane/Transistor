import type { Metadata } from 'next'
import { GeistSans } from 'geist/font/sans'
import { GeistMono } from 'geist/font/mono'
import { Fraunces, Hanken_Grotesk } from 'next/font/google'
import './globals.css'

// Light "luxury-professional" type voice for migrated admin pages — scoped under
// .lp-scene in globals.css so not-yet-migrated dark pages keep Geist. Fraunces =
// warm display serif (page titles only); Hanken Grotesk = the UI/body sans.
const fraunces = Fraunces({
  subsets: ['latin'],
  variable: '--font-display',
  display: 'swap',
  axes: ['SOFT', 'WONK', 'opsz'],
})
const hanken = Hanken_Grotesk({
  subsets: ['latin'],
  variable: '--font-sans',
  display: 'swap',
})

export const metadata: Metadata = {
  title: 'SpecAI Admin',
  description: 'Admin panel for mobile specs pipeline',
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable} ${fraunces.variable} ${hanken.variable}`}>
      <body>{children}</body>
    </html>
  )
}

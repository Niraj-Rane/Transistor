'use client'

import { Smartphone, Sparkles } from 'lucide-react'
import {
  Monitor, Cpu, Battery, Gauge, Camera, Wifi, Volume2, MemoryStick, Video,
  Radio, Fingerprint, Settings2, ShieldCheck, Brain, Plus, Box, Tag, Aperture,
} from 'lucide-react'
import { LandingNavbar } from '@/components/landing/LandingNavbar'
import { COMPARE_GROUPS, PHONE_A, PHONE_B } from '@/lib/compareDemoData'
import { cn } from '@/lib/utils'

/* ============================================================================
   Demo side-by-side comparison — Samsung Galaxy S25 Ultra vs iPhone 17 Pro Max.
   Static data sourced from the spec catalog. Light .lp-scene language: warm
   surfaces, navy ink, sapphire + gold. A real datasheet comparison, the way
   the product's "we read the whole datasheet" promise is meant to feel.
   ============================================================================ */

// One lucide icon per spec group (falls back to a tag icon).
const GROUP_ICON: Record<string, React.ElementType> = {
  'Body': Smartphone,
  'Display': Monitor,
  'Processor': Cpu,
  'Performance & Benchmarks': Gauge,
  'Memory': MemoryStick,
  'Cameras': Camera,
  'Main Camera': Aperture,
  'Ultra-wide Camera': Aperture,
  'Telephoto Camera': Aperture,
  'Periscope Camera': Aperture,
  'Front Camera': Aperture,
  'Video': Video,
  'Camera Features': Sparkles,
  'Battery & Charging': Battery,
  'Audio': Volume2,
  'Connectivity': Wifi,
  'Network': Radio,
  'Sensors': Fingerprint,
  'OS & Security': Settings2,
  'Certifications': ShieldCheck,
  'AI & Smart Features': Brain,
  'Extra Features': Plus,
  'In the Box': Box,
}

const DASH = '—'
const norm = (v: string | null) => (v && v.trim() && v.trim() !== '~' ? v.trim() : null)

// Shared 3-column template so the sticky phone header lines up with every row.
const COLS = 'grid grid-cols-[1.15fr_1fr_1fr] gap-x-3 sm:gap-x-5'

function PhoneHead({ brand, model, price, sub }: { brand: string; model: string; price: string; sub?: string }) {
  return (
    <div className="min-w-0">
      <div className="flex items-center gap-2">
        <span className="flex items-center justify-center w-7 h-7 rounded-lg bg-[var(--lp-blue-soft)] border border-[var(--lp-line)] flex-shrink-0">
          <Smartphone className="w-3.5 h-3.5 text-[var(--lp-accent)]" />
        </span>
        <span className="text-[11px] text-[var(--color-text-muted)] truncate">{brand}</span>
      </div>
      <p className="lp-serif-bold text-[15px] sm:text-[17px] leading-tight text-[var(--lp-ink)] mt-1.5">{model}</p>
      <p className="text-[14px] font-semibold text-[var(--lp-gold-text)] tabular-nums mt-0.5">{price}</p>
      {sub && <p className="text-[10.5px] text-[var(--color-text-muted)] mt-0.5 leading-tight">{sub}</p>}
    </div>
  )
}

function SpecRow({ label, a, b }: { label: string; a: string | null; b: string | null }) {
  const av = norm(a)
  const bv = norm(b)
  // When both sides match, mute them so the eye lands on the differences.
  const same = av !== null && bv !== null && av === bv
  const valCls = (v: string | null) =>
    cn(
      'text-[12px] leading-snug whitespace-pre-line break-words min-w-0',
      v === null ? 'text-[var(--color-text-disabled)]' : same ? 'text-[var(--color-text-muted)]' : 'text-[var(--lp-ink)]',
    )
  return (
    <div className={cn(COLS, 'py-2 border-b border-dashed border-[var(--lp-line-soft)] last:border-0')}>
      <span className="text-[12px] text-[var(--color-text-muted)] leading-snug break-words min-w-0">{label}</span>
      <span className={valCls(av)}>{av ?? DASH}</span>
      <span className={valCls(bv)}>{bv ?? DASH}</span>
    </div>
  )
}

export default function CompareDemoPage() {
  return (
    <div className="lp-scene min-h-screen">
      <LandingNavbar app />

      <main className="max-w-5xl mx-auto px-4 sm:px-6 py-8">
        {/* Title */}
        <div className="mb-6 max-w-[60ch]">
          <span className="lp-warm-chip mb-3">Demo · Side by side</span>
          <h1 className="lp-serif-bold text-[28px] sm:text-[36px] leading-[1.05] tracking-[-0.02em] text-[var(--lp-ink)]">
            The whole datasheet, <span className="text-[var(--lp-gold-text)]">side by side</span>
          </h1>
          <p className="text-[15px] text-[var(--color-text-body)] mt-3 leading-relaxed">
            Every field cross-checked and aligned — matching values are muted so the
            real differences stand out. Two of India&rsquo;s flagships, head to head.
          </p>
        </div>

        {/* Sticky phone header — stays put under the navbar while you scroll the rows. */}
        <div className="sticky top-[58px] z-20 -mx-4 sm:-mx-6 px-4 sm:px-6 py-3 mb-4 bg-[rgba(242,245,250,0.88)] backdrop-blur-xl border-y border-[var(--lp-line)]">
          <div className={COLS}>
            <span className="self-end text-[10px] uppercase tracking-[0.12em] font-semibold text-[var(--color-text-muted)] pb-0.5">
              Specification
            </span>
            <PhoneHead brand={PHONE_A.brand} model={PHONE_A.model} price={PHONE_A.price} sub={PHONE_A.launch} />
            <PhoneHead brand={PHONE_B.brand} model={PHONE_B.model} price={PHONE_B.price} sub={PHONE_B.launch} />
          </div>
        </div>

        {/* Variants row (just below the header, not sticky). */}
        <div className={cn(COLS, 'mb-5')}>
          <span className="text-[12px] text-[var(--color-text-muted)]">Variants</span>
          <span className="text-[12px] text-[var(--lp-ink)] break-words">{PHONE_A.variants}</span>
          <span className="text-[12px] text-[var(--lp-ink)] break-words">{PHONE_B.variants}</span>
        </div>

        {/* Spec groups */}
        <div className="flex flex-col gap-4">
          {COMPARE_GROUPS.map((group) => {
            const Icon = GROUP_ICON[group.title] ?? Tag
            return (
              <section key={group.title} className="lp-card overflow-hidden">
                <div className="flex items-center gap-2 px-4 py-2.5 bg-[var(--lp-paper-2)] border-b border-[var(--lp-line)]">
                  <Icon className="w-4 h-4 text-[var(--lp-accent)]" />
                  <h2 className="text-[11px] uppercase tracking-[0.12em] font-semibold text-[var(--color-text-muted)]">
                    {group.title}
                  </h2>
                </div>
                <div className="px-4 py-1.5">
                  {group.rows.map((r) => (
                    <SpecRow key={r.label} label={r.label} a={r.a} b={r.b} />
                  ))}
                </div>
              </section>
            )
          })}
        </div>

        <p className="text-[12px] text-[var(--color-text-muted)] mt-6 leading-relaxed">
          Demo comparison · data aggregated &amp; verified from official brand sources and trusted databases.
        </p>
      </main>
    </div>
  )
}

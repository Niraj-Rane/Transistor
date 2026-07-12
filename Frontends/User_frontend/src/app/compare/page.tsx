'use client'

import { Suspense, useEffect, useMemo, useState } from 'react'
import { useSearchParams, useRouter } from 'next/navigation'
import Link from 'next/link'
import Image from 'next/image'
import { Loader2, AlertTriangle, Package, X, Plus, ArrowRight, GitCompareArrows } from 'lucide-react'
import { userApi } from '@/lib/userApi'
import type { CompareResponse, PhoneBlob, Val } from '@/lib/types'
import { LandingNavbar } from '@/components/landing/LandingNavbar'
import { ComparePicker } from '@/components/store/ComparePicker'
import { PHONE_A, PHONE_B } from '@/lib/compareDemoData'
import { useCompareCap } from '@/lib/useMediaQuery'
import { cn } from '@/lib/utils'

const DASH = '—'

function fmt(val: Val): string {
  if (val === null || val === undefined || val === '') return DASH
  if (typeof val === 'boolean') return val ? 'Yes' : 'No'
  return String(val)
}

// The comparison rows: [label, accessor]. Kept to the high-signal fields a buyer
// actually cross-shops on. (Full per-phone detail lives on the detail page.)
type Accessor = (p: PhoneBlob) => Val
interface CmpRow { label: string; get: Accessor }
interface CmpGroup { title: string; rows: CmpRow[] }

const GROUPS: CmpGroup[] = [
  {
    title: 'Overview',
    rows: [
      { label: 'Price (base)', get: (p) => {
        const base = p.variants.find((v) => v.base_variant) ?? p.variants[0]
        return base?.price_inr ? `₹${base.price_inr.toLocaleString('en-IN')}` : null
      } },
      { label: 'Launch date', get: (p) => p.launch_date },
    ],
  },
  {
    title: 'Display',
    rows: [
      { label: 'Type',         get: (p) => p.display?.type },
      { label: 'Size',         get: (p) => p.display?.size },
      { label: 'Resolution',   get: (p) => p.display?.resolution },
      { label: 'Refresh rate', get: (p) => p.display?.refresh_rate },
      { label: 'Brightness',   get: (p) => p.display?.brightness },
      { label: 'Protection',   get: (p) => p.display?.glass_protection },
    ],
  },
  {
    title: 'Performance',
    rows: [
      { label: 'Chipset',   get: (p) => p.processor_details?.cpu_chipset },
      { label: 'CPU cores', get: (p) => p.processor_details?.number_of_cpu_cores },
      { label: 'GPU',       get: (p) => p.processor_details?.gpu_chipset },
      { label: 'AnTuTu',    get: (p) => p.performance_and_benchmarks?.antutu_score },
      { label: 'Cooling',   get: (p) => p.performance_and_benchmarks?.cooling_system },
    ],
  },
  {
    title: 'Cameras',
    rows: [
      { label: 'Rear setup',   get: (p) => p.cameras?.rear_camera_setup },
      { label: 'Main camera',  get: (p) => p.cameras?.main_camera?.megapixels },
      { label: 'Ultra-wide',   get: (p) => p.cameras?.ultra_wide_camera?.megapixels },
      { label: 'Telephoto',    get: (p) => p.cameras?.telephoto_camera?.megapixels },
      { label: 'Front camera', get: (p) => p.cameras?.front_camera?.megapixels },
      { label: 'Rear video',   get: (p) => p.video?.rear_camera_video },
    ],
  },
  {
    title: 'Battery & Charging',
    rows: [
      { label: 'Capacity',          get: (p) => p.battery_and_charging?.battery_capacity },
      { label: 'Charging power',    get: (p) => p.battery_and_charging?.charger_output_power },
      { label: 'Wireless charging', get: (p) => p.battery_and_charging?.wireless_charging },
    ],
  },
  {
    title: 'Body & Build',
    rows: [
      { label: 'Dimensions', get: (p) => p.body?.dimensions },
      { label: 'Weight',     get: (p) => p.body?.weight },
      { label: 'IP rating',  get: (p) => p.certifications?.ip_rating },
    ],
  },
  {
    title: 'Software',
    rows: [
      { label: 'OS',             get: (p) => p.os_and_security?.operating_system_version },
      { label: 'UI skin',        get: (p) => p.os_and_security?.ui_skin },
      { label: 'Upgrade policy', get: (p) => p.os_and_security?.software_upgrade_policy },
    ],
  },
]

function CompareInner() {
  const searchParams = useSearchParams()
  const router = useRouter()
  const idsParam = searchParams.get('ids') ?? ''

  // Responsive cap: 4 on laptop/desktop, 2 on mobile.
  const cap = useCompareCap()

  const ids = useMemo(
    () => idsParam.split(',').map((s) => Number(s.trim())).filter((n) => !Number.isNaN(n)),
    [idsParam],
  )

  const [phones, setPhones] = useState<PhoneBlob[] | null>(null)
  const [missing, setMissing] = useState<number[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [pickerOpen, setPickerOpen] = useState(false)

  // Enforce the responsive cap: if the screen shrank (e.g. rotate to portrait)
  // and more phones are selected than the cap allows, trim the extras from the
  // URL so we never render more columns than the screen supports.
  useEffect(() => {
    if (ids.length > cap) {
      router.replace(`/compare?ids=${ids.slice(0, cap).join(',')}`)
    }
  }, [ids, cap, router])

  useEffect(() => {
    if (ids.length < 2) {
      setLoading(false)
      return
    }
    setLoading(true)
    setError(null)
    userApi<CompareResponse>('/products/compare', { method: 'POST', body: { model_ids: ids } })
      .then((res) => { setPhones(res.phones); setMissing(res.missing) })
      .catch((e) => setError(e?.message ?? 'Failed to load comparison'))
      .finally(() => setLoading(false))
  }, [ids])

  function removeColumn(modelId: number) {
    const next = ids.filter((id) => id !== modelId)
    if (next.length === 0) router.push('/')
    else router.replace(`/compare?ids=${next.join(',')}`)
  }

  function addPhone(modelId: number) {
    if (ids.includes(modelId) || ids.length >= cap) return
    const next = [...ids, modelId]
    router.replace(`/compare?ids=${next.join(',')}`)
  }

  const remainingSlots = Math.max(0, cap - ids.length)
  const canAddMore = remainingSlots > 0

  return (
    <div className="lp-scene min-h-screen">
      <LandingNavbar app />

      <main className="max-w-[1400px] mx-auto px-5 sm:px-8 py-8">
        <div className="flex items-start justify-between gap-4 mb-6">
          <div>
            <h1 className="lp-serif-bold text-[28px] sm:text-[34px] leading-none tracking-[-0.02em] text-[var(--lp-ink)] mb-2">
              Compare
            </h1>
            <p className="text-[14px] text-[var(--color-text-body)]">
              Side-by-side specs. Differences are easiest to spot row by row.
              <span className="text-[var(--color-text-muted)]"> Up to {cap} on this screen.</span>
            </p>
          </div>
          {ids.length >= 2 && (
            <button
              onClick={() => setPickerOpen(true)}
              disabled={!canAddMore}
              title={canAddMore ? 'Search and add a phone' : `Maximum ${cap} on this screen`}
              className={cn(
                'flex items-center gap-1.5 text-[13px] px-3.5 py-2 rounded-xl flex-shrink-0',
                canAddMore
                  ? 'lp-btn-blue'
                  : 'bg-[var(--color-bg-elevated)] text-[var(--color-text-disabled)] cursor-not-allowed font-medium',
              )}
            >
              <Plus className="w-3.5 h-3.5" />
              Add phone
            </button>
          )}
        </div>

        {ids.length < 2 && (
          <div className="flex flex-col gap-8">
            <div className="lp-card flex flex-col items-center justify-center gap-3 py-14 px-6 text-center">
              <span className="flex items-center justify-center w-12 h-12 rounded-2xl bg-[var(--lp-blue-soft)] border border-[var(--lp-line)]">
                <GitCompareArrows className="w-6 h-6 text-[var(--lp-accent)]" />
              </span>
              <p className="text-[15px] text-[var(--color-text-body)]">
                {ids.length === 0
                  ? 'Pick two phones to put them head to head.'
                  : 'Add at least one more phone to compare.'}
              </p>
              <div className="flex items-center gap-3 mt-1">
                <button
                  onClick={() => setPickerOpen(true)}
                  className="flex items-center gap-1.5 text-[13px] px-4 py-2 rounded-xl lp-btn-blue"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Search phones
                </button>
                <Link href="/browse" className="text-[13px] font-medium text-[var(--lp-accent)] hover:underline">
                  Browse all
                </Link>
              </div>
            </div>

            <ComparePreview />
          </div>
        )}

        {loading && ids.length >= 2 && (
          <div className="flex items-center justify-center gap-2 text-[var(--color-text-muted)] py-24">
            <Loader2 className="w-4 h-4 animate-spin" />
            <span className="text-sm">Loading comparison…</span>
          </div>
        )}

        {!loading && error && (
          <div className="flex items-start gap-3 px-4 py-3 rounded-xl bg-[var(--color-error)]/8 border border-[var(--color-error)]/25">
            <AlertTriangle className="w-4 h-4 text-[var(--color-error)] flex-shrink-0 mt-0.5" />
            <p className="text-[13px] text-[var(--color-error)]">{error}</p>
          </div>
        )}

        {!loading && !error && phones && phones.length > 0 && (
          <>
            {missing.length > 0 && (
              <p className="text-[12px] text-[var(--color-text-muted)] mb-3">
                {missing.length} requested phone(s) aren’t available and were skipped.
              </p>
            )}

            <div className="overflow-x-auto panel-scroll">
              <table className="w-full border-collapse">
                {/* Phone headers */}
                <thead>
                  <tr>
                    <th className="sticky left-0 z-10 bg-[var(--color-bg-base)] w-40 min-w-40" />
                    {phones.map((p) => (
                      <th key={p.model_id} className="p-2 min-w-[180px] align-bottom">
                        <div className="lp-card p-3 relative">
                          <button
                            onClick={() => removeColumn(p.model_id)}
                            className="absolute top-2 right-2 text-[var(--color-text-muted)] hover:text-[var(--color-error)] transition-colors"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                          <div className="relative w-16 h-16 mx-auto rounded-xl bg-[var(--color-bg-surface)] border border-[var(--lp-line)] flex items-center justify-center overflow-hidden mb-2">
                            {p.photo
                              ? <Image src={p.photo} alt={p.model_name ?? ''} fill sizes="64px" className="object-contain" />
                              : <Package className="w-6 h-6 text-[var(--color-text-disabled)]" />}
                          </div>
                          <p className="text-[10px] text-[var(--color-text-muted)] text-center">{p.brand}</p>
                          <p className="text-[12px] font-semibold text-[var(--lp-ink)] text-center leading-tight">
                            {p.model_name}
                          </p>
                        </div>
                      </th>
                    ))}
                    {/* Add-phone slot — shown while under the screen's cap. */}
                    {canAddMore && (
                      <th className="p-2 min-w-[160px] align-bottom">
                        <button
                          onClick={() => setPickerOpen(true)}
                          className="w-full h-full min-h-[140px] rounded-xl border border-dashed border-[var(--lp-line-strong)] flex flex-col items-center justify-center gap-2 text-[var(--color-text-muted)] hover:text-[var(--lp-accent)] hover:border-[var(--lp-accent)] transition-colors"
                        >
                          <div className="w-10 h-10 rounded-full bg-[var(--color-bg-surface)] border border-[var(--lp-line)] flex items-center justify-center">
                            <Plus className="w-5 h-5" />
                          </div>
                          <span className="text-[12px] font-medium">Add phone</span>
                        </button>
                      </th>
                    )}
                  </tr>
                </thead>

                <tbody>
                  {GROUPS.map((group) => (
                    <GroupRows key={group.title} group={group} phones={phones} />
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </main>

      <ComparePicker
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        onAdd={addPhone}
        excludeIds={ids}
        remainingSlots={remainingSlots}
      />
    </div>
  )
}

// A short, static teaser comparing two flagships — shown on the empty compare
// page so the side-by-side feature is discoverable before any phone is added.
// Links through to the full datasheet comparison at /compare-demo.
function ComparePreview() {
  const rows: Array<[string, string, string]> = [
    ['Price', PHONE_A.price, PHONE_B.price],
    ['Display', 'Dynamic AMOLED 2X', 'ProMotion Super Retina XDR OLED'],
    ['Chipset', 'Snapdragon 8 Elite for Galaxy', 'Apple A19 Pro'],
    ['Main camera', '200 MP', '48 MP'],
    ['Battery', '5000 mAh', '4832 mAh'],
    ['Software', 'Android 15 · One UI 7', 'iOS 26'],
  ]
  const COLS = 'grid grid-cols-[1.1fr_1fr_1fr] gap-x-3 sm:gap-x-5'
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3 mb-3">
        <h2 className="lp-serif-bold text-[18px] sm:text-[20px] text-[var(--lp-ink)]">
          See it in action
        </h2>
        <Link href="/compare-demo" className="inline-flex items-center gap-1 text-[13px] font-medium text-[var(--lp-accent)] hover:underline whitespace-nowrap">
          Full comparison <ArrowRight className="w-3.5 h-3.5" />
        </Link>
      </div>

      <Link href="/compare-demo" className="lp-card block overflow-hidden hover:shadow-[var(--shadow-card-hover)] transition-shadow">
        {/* Phone heads */}
        <div className={cn(COLS, 'px-4 py-3 bg-[var(--lp-paper-2)] border-b border-[var(--lp-line)]')}>
          <span className="self-end text-[10px] uppercase tracking-[0.12em] font-semibold text-[var(--color-text-muted)] pb-0.5">
            Specification
          </span>
          {[PHONE_A, PHONE_B].map((p) => (
            <div key={p.model} className="min-w-0">
              <p className="text-[11px] text-[var(--color-text-muted)] truncate">{p.brand}</p>
              <p className="lp-serif-bold text-[14px] sm:text-[15px] leading-tight text-[var(--lp-ink)]">{p.model}</p>
              <p className="text-[13px] font-semibold text-[var(--lp-gold-text)] tabular-nums mt-0.5">{p.price}</p>
            </div>
          ))}
        </div>
        {/* Teaser rows */}
        <div className="px-4 py-1.5">
          {rows.map(([label, a, b]) => {
            const same = a === b
            const valCls = cn('text-[12px] leading-snug break-words min-w-0', same ? 'text-[var(--color-text-muted)]' : 'text-[var(--lp-ink)]')
            return (
              <div key={label} className={cn(COLS, 'py-2 border-b border-dashed border-[var(--lp-line-soft)] last:border-0')}>
                <span className="text-[12px] text-[var(--color-text-muted)] leading-snug">{label}</span>
                <span className={valCls}>{a}</span>
                <span className={valCls}>{b}</span>
              </div>
            )
          })}
        </div>
        <div className="px-4 py-3 border-t border-[var(--lp-line)] flex items-center justify-center gap-1.5 text-[12px] font-medium text-[var(--lp-accent)] bg-[var(--lp-paper-2)]">
          See the full datasheet — every spec, side by side <ArrowRight className="w-3.5 h-3.5" />
        </div>
      </Link>
    </div>
  )
}

function GroupRows({ group, phones }: { group: CmpGroup; phones: PhoneBlob[] }) {
  return (
    <>
      <tr>
        <td
          colSpan={phones.length + 1}
          className="pt-5 pb-2 px-1 text-[11px] uppercase tracking-[0.12em] text-[var(--lp-accent)] font-semibold"
        >
          {group.title}
        </td>
      </tr>
      {group.rows.map((row) => {
        const values = phones.map((p) => fmt(row.get(p)))
        // Highlight when values differ across phones.
        const allSame = values.every((v) => v === values[0])
        return (
          <tr key={row.label} className="border-t border-[var(--lp-line-soft)]">
            <td className="sticky left-0 z-10 bg-[var(--color-bg-base)] py-2 pr-3 text-[12px] text-[var(--color-text-muted)] align-top w-40 min-w-40">
              {row.label}
            </td>
            {values.map((v, i) => (
              <td
                key={i}
                className={cn(
                  'py-2 px-2 text-[13px] align-top min-w-[180px]',
                  v === DASH ? 'text-[var(--color-text-disabled)]' : allSame ? 'text-[var(--color-text-muted)]' : 'text-[var(--lp-ink)]',
                )}
              >
                {v.includes('\n') ? v.split('\n').map((ln, j) => <div key={j}>{ln}</div>) : v}
              </td>
            ))}
          </tr>
        )
      })}
    </>
  )
}

export default function ComparePage() {
  return (
    <Suspense fallback={
      <div className="lp-scene min-h-screen">
        <LandingNavbar app />
        <div className="flex items-center justify-center gap-2 text-[var(--color-text-muted)] py-24">
          <Loader2 className="w-4 h-4 animate-spin" />
          <span className="text-sm">Loading…</span>
        </div>
      </div>
    }>
      <CompareInner />
    </Suspense>
  )
}

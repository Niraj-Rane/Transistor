'use client'

import { cn } from '@/lib/utils'

// A dual-thumb min/max range filter built from two native range inputs.
// Kept dependency-free (no rc-slider) to match the lean v1 stack.
// Used for CONTINUOUS values (price, battery).

interface RangeFilterProps {
  label: string
  unit?: string
  min: number
  max: number
  step: number
  value: [number, number]
  onChange: (v: [number, number]) => void
  format?: (n: number) => string
}

export function RangeFilter({
  label, unit, min, max, step, value, onChange, format,
}: RangeFilterProps) {
  const [lo, hi] = value
  const fmt = format ?? ((n: number) => `${n.toLocaleString('en-IN')}${unit ? ` ${unit}` : ''}`)

  const span = max - min || 1
  const loPct = ((lo - min) / span) * 100
  const hiPct = ((hi - min) / span) * 100

  function setLo(n: number) {
    onChange([Math.min(n, hi), hi])
  }
  function setHi(n: number) {
    onChange([lo, Math.max(n, lo)])
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between">
        <span className="text-[11px] uppercase tracking-[0.12em] text-[var(--color-text-muted)] font-semibold">
          {label}
        </span>
        <span className="text-[11px] text-[var(--color-text-body)] font-mono tabular-nums">
          {fmt(lo)} – {fmt(hi)}
        </span>
      </div>

      <div className="relative h-5 flex items-center">
        <div className="absolute left-0 right-0 h-1 rounded-full bg-[var(--color-bg-elevated)]" />
        <div
          className="absolute h-1 rounded-full bg-[var(--lp-blue-deep)]"
          style={{ left: `${loPct}%`, right: `${100 - hiPct}%` }}
        />
        <input
          type="range"
          min={min} max={max} step={step} value={lo}
          onChange={(e) => setLo(Number(e.target.value))}
          className="range-thumb absolute left-0 right-0 w-full appearance-none bg-transparent pointer-events-none"
        />
        <input
          type="range"
          min={min} max={max} step={step} value={hi}
          onChange={(e) => setHi(Number(e.target.value))}
          className="range-thumb absolute left-0 right-0 w-full appearance-none bg-transparent pointer-events-none"
        />
      </div>

      <style jsx>{`
        .range-thumb::-webkit-slider-thumb {
          pointer-events: auto;
          appearance: none;
          width: 14px;
          height: 14px;
          border-radius: 9999px;
          background: #fff;
          border: 2px solid var(--color-blue-primary);
          cursor: pointer;
          box-shadow: 0 1px 3px rgba(20, 30, 55, 0.28);
        }
        .range-thumb::-moz-range-thumb {
          pointer-events: auto;
          width: 14px;
          height: 14px;
          border-radius: 9999px;
          background: #fff;
          border: 2px solid var(--color-blue-primary);
          cursor: pointer;
        }
        .range-thumb::-webkit-slider-runnable-track {
          background: transparent;
        }
      `}</style>
    </div>
  )
}

// Stepped range filter — a snapping slider over DISCRETE values. The thumb only
// rests on allowed values (e.g. RAM 1/2/3/4/6/8/12/16/24); it operates on the
// INDEX into the values array, so the track is evenly spaced and the label
// never shows an impossible in-between number like 9 GB or 160 GB.
// Used for RAM and storage.

interface SteppedRangeFilterProps {
  label: string
  values: number[]
  value: [number, number]
  onChange: (v: [number, number]) => void
  format?: (n: number) => string
}

export function SteppedRangeFilter({
  label, values, value, onChange, format,
}: SteppedRangeFilterProps) {
  const fmt = format ?? ((n: number) => n.toLocaleString('en-IN'))
  const maxIdx = values.length - 1

  const nearestIdx = (val: number) => {
    let best = 0
    let bestDist = Infinity
    values.forEach((v, i) => {
      const d = Math.abs(v - val)
      if (d < bestDist) { bestDist = d; best = i }
    })
    return best
  }
  const loIdx = nearestIdx(value[0])
  const hiIdx = nearestIdx(value[1])

  const span = maxIdx || 1
  const loPct = (loIdx / span) * 100
  const hiPct = (hiIdx / span) * 100

  function setLoIdx(i: number) {
    const clamped = Math.min(i, hiIdx)
    onChange([values[clamped], values[hiIdx]])
  }
  function setHiIdx(i: number) {
    const clamped = Math.max(i, loIdx)
    onChange([values[loIdx], values[clamped]])
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between">
        <span className="text-[11px] uppercase tracking-[0.12em] text-[var(--color-text-muted)] font-semibold">
          {label}
        </span>
        <span className="text-[11px] text-[var(--color-text-body)] font-mono tabular-nums">
          {fmt(values[loIdx])} – {fmt(values[hiIdx])}
        </span>
      </div>

      <div className="relative h-5 flex items-center">
        <div className="absolute left-0 right-0 h-1 rounded-full bg-[var(--color-bg-elevated)]" />
        <div
          className="absolute h-1 rounded-full bg-[var(--lp-blue-deep)]"
          style={{ left: `${loPct}%`, right: `${100 - hiPct}%` }}
        />
        {values.map((_, i) => (
          <div
            key={i}
            className="absolute w-0.5 h-1.5 rounded-full bg-[var(--color-border)]"
            style={{ left: `calc(${(i / span) * 100}% - 1px)` }}
          />
        ))}
        <input
          type="range"
          min={0} max={maxIdx} step={1} value={loIdx}
          onChange={(e) => setLoIdx(Number(e.target.value))}
          className="range-thumb absolute left-0 right-0 w-full appearance-none bg-transparent pointer-events-none"
        />
        <input
          type="range"
          min={0} max={maxIdx} step={1} value={hiIdx}
          onChange={(e) => setHiIdx(Number(e.target.value))}
          className="range-thumb absolute left-0 right-0 w-full appearance-none bg-transparent pointer-events-none"
        />
      </div>

      <style jsx>{`
        .range-thumb::-webkit-slider-thumb {
          pointer-events: auto;
          appearance: none;
          width: 14px;
          height: 14px;
          border-radius: 9999px;
          background: #fff;
          border: 2px solid var(--color-blue-primary);
          cursor: pointer;
          box-shadow: 0 1px 3px rgba(20, 30, 55, 0.28);
        }
        .range-thumb::-moz-range-thumb {
          pointer-events: auto;
          width: 14px;
          height: 14px;
          border-radius: 9999px;
          background: #fff;
          border: 2px solid var(--color-blue-primary);
          cursor: pointer;
        }
        .range-thumb::-webkit-slider-runnable-track {
          background: transparent;
        }
      `}</style>
    </div>
  )
}

// Brand multi-select — shows ALL brands; greys out / disables zero-phone ones.

interface BrandOption {
  name: string
  count: number
}

interface BrandFilterProps {
  brands: BrandOption[]
  selected: Set<string>
  onToggle: (brand: string) => void
}

export function BrandFilter({ brands, selected, onToggle }: BrandFilterProps) {
  return (
    <div className="flex flex-col gap-2">
      <span className="text-[11px] uppercase tracking-[0.12em] text-[var(--color-text-muted)] font-semibold">
        Brand
      </span>
      <div className="flex flex-wrap gap-1.5">
        {brands.map((b) => {
          const on = selected.has(b.name)
          const empty = b.count === 0
          return (
            <button
              key={b.name}
              onClick={() => { if (!empty) onToggle(b.name) }}
              disabled={empty}
              title={empty ? `No ${b.name} phones available yet` : `${b.count} phone(s)`}
              className={cn(
                'text-[12px] px-2.5 py-1 rounded-lg border transition-colors',
                empty
                  ? 'bg-[var(--color-bg-surface)] border-[var(--lp-line)] text-[var(--color-text-disabled)] opacity-50 cursor-not-allowed'
                  : on
                    ? 'bg-[var(--lp-blue-soft)] border-[var(--lp-accent)] text-[var(--lp-accent)] font-medium'
                    : 'bg-[var(--lp-paper-2)] border-[var(--lp-line)] text-[var(--color-text-muted)] hover:text-[var(--lp-ink)] hover:border-[var(--lp-accent)]/40',
              )}
            >
              {b.name}
            </button>
          )
        })}
      </div>
    </div>
  )
}

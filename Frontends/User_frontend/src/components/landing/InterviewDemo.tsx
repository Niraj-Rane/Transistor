'use client'

import { useState } from 'react'
import Link from 'next/link'
import { RotateCcw, ArrowRight, Check } from 'lucide-react'
import { MeterBar } from './primitives'

/* ------------------------------------------------------------------
   InterviewDemo — an illustrative click-through of the funnel.
   A fixed sequence of questions builds a profile, then a sample "best
   match" appears with plain-English fit reasons. Marketing surface only:
   it intentionally does NOT expose how the recommendation is computed.
   Clearly framed as a sample run — the app shows live ₹ pricing & variants.
------------------------------------------------------------------ */

interface Step {
  id: string
  label: string
  question: string
  options: { id: string; text: string; chip: string }[]
}

const STEPS: Step[] = [
  {
    id: 'budget',
    label: 'Q1 · Budget',
    question: "What's your budget range?",
    options: [
      { id: 'b', text: 'Midrange · ₹15–25k', chip: '₹15–25k' },
      { id: 'c', text: 'Premium midrange · ₹25–45k', chip: '₹25–45k' },
      { id: 'd', text: 'Flagship killer · ₹45–80k', chip: '₹45–80k' },
    ],
  },
  {
    id: 'use',
    label: 'Q2 · Primary use',
    question: 'What will you mainly use it for?',
    options: [
      { id: 'cam', text: 'Camera & photos', chip: 'Camera-first' },
      { id: 'game', text: 'Gaming', chip: 'Gaming' },
      { id: 'gen', text: 'All-round use', chip: 'All-round' },
    ],
  },
  {
    id: 'isp',
    label: 'Q3 · Network',
    question: 'Which network do you use most? (affects 5G band support)',
    options: [
      { id: 'jio', text: 'Jio', chip: 'Jio 5G' },
      { id: 'airtel', text: 'Airtel', chip: 'Airtel 5G' },
      { id: 'vi', text: 'Vi', chip: 'Vi' },
    ],
  },
  {
    id: 'longevity',
    label: 'Q4 · Longevity',
    question: 'How long do you want software updates?',
    options: [
      { id: '2y', text: '2 years is fine', chip: '2 yr updates' },
      { id: '4y', text: 'At least 3–4 years', chip: '4 yr updates' },
      { id: '5y', text: 'As future-proof as possible', chip: '5+ yr updates' },
    ],
  },
]

export function InterviewDemo() {
  const [step, setStep] = useState(0)
  const [picks, setPicks] = useState<string[]>([])
  const done = step >= STEPS.length

  function choose(chip: string) {
    setPicks((p) => [...p, chip])
    setStep((s) => s + 1)
  }
  function reset() {
    setPicks([])
    setStep(0)
  }

  return (
    <div className="lp-card relative overflow-hidden p-0">
      {/* header bar */}
      <div className="flex items-center justify-between px-5 py-3.5 border-b border-[var(--lp-line)]">
        <div className="flex items-center gap-2">
          <span className="lp-live-dot" />
          <span className="text-[13px] font-semibold text-[var(--lp-ink)]">
            {done ? 'Your match' : `Question ${step + 1} of ${STEPS.length}`}
          </span>
        </div>
        <button
          onClick={reset}
          className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--color-text-muted)] hover:text-[var(--lp-accent)] transition-colors"
        >
          <RotateCcw className="w-3 h-3" /> Replay
        </button>
      </div>

      {/* accumulating profile chips */}
      <div className="px-5 pt-4 min-h-[2.5rem] flex flex-wrap gap-1.5">
        {picks.length === 0 && (
          <span className="text-[13px] text-[var(--color-text-disabled)]">
            Your answers show up here →
          </span>
        )}
        {picks.map((c, i) => (
          <span key={i} className="lp-chip lp-chip-accent">
            <Check className="w-3 h-3" /> {c}
          </span>
        ))}
      </div>

      <div className="px-5 pb-5 pt-3">
        {!done ? (
          <div key={step}>
            <p className="text-[12px] font-semibold text-[var(--lp-gold-deep)] mb-1.5">
              {STEPS[step].label}
            </p>
            <p className="text-[16px] font-semibold text-[var(--lp-ink)] mb-3.5 tracking-[-0.01em]">
              {STEPS[step].question}
            </p>
            <div className="flex flex-col gap-2">
              {STEPS[step].options.map((o) => (
                <button
                  key={o.id}
                  onClick={() => choose(o.chip)}
                  className="group/opt flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-lg border border-[var(--lp-line)] bg-[var(--lp-paper-2)] text-left text-[13.5px] text-[var(--color-text-body)] hover:border-[var(--lp-accent)] hover:bg-[var(--lp-accent-soft)] hover:text-[var(--lp-ink)] transition-all"
                >
                  {o.text}
                  <ArrowRight className="w-3.5 h-3.5 text-[var(--color-text-disabled)] opacity-0 -translate-x-1 group-hover/opt:opacity-100 group-hover/opt:translate-x-0 transition-all" />
                </button>
              ))}
            </div>
          </div>
        ) : (
          <Result />
        )}
      </div>
    </div>
  )
}

function Result() {
  return (
    <div className="lp-rise">
      <div className="flex items-start justify-between gap-3 mb-4">
        <div>
          <p className="text-[12px] font-semibold text-[var(--lp-gold-deep)]">Top match · #1</p>
          <p className="text-[17px] font-semibold text-[var(--lp-ink)] leading-snug">
            Samsung Galaxy A55 5G
          </p>
        </div>
        <div className="text-right">
          <p className="lp-num text-[19px] font-semibold text-[var(--lp-ink)]">₹39,999*</p>
          <span className="lp-chip lp-chip-accent mt-1">Strong value in segment</span>
        </div>
      </div>

      <div className="rounded-xl border border-[var(--lp-line)] bg-[var(--lp-paper-2)] p-4">
        <p className="text-[12.5px] font-semibold text-[var(--lp-ink)] mb-3">
          Why it&rsquo;s a great fit for you
        </p>
        <MeterBar label="Matches what you need" value={8.6} delay={0} />
        <MeterBar label="Fits your budget" value={9.2} delay={140} />
        <MeterBar label="Recent model" value={7.4} delay={280} />
        <MeterBar label="Long software support" value={8.0} delay={420} />
      </div>

      <p className="text-[11.5px] leading-relaxed text-[var(--color-text-disabled)] mt-3">
        * Illustrative sample run. The app returns live ₹ pricing, real
        variants and a full explanation. Same answers always produce the same
        ranking.
      </p>

      <Link
        href="/find"
        className="lp-cta-dark w-full justify-center mt-4"
      >
        Run it for real
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" className="lp-cta-arrow">
          <path d="M3 8h10M9 4l4 4-4 4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </Link>
    </div>
  )
}

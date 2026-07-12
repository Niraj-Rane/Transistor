import Link from 'next/link'
import { LandingNavbar } from '@/components/landing/LandingNavbar'
import { Reveal, MeterBar } from '@/components/landing/primitives'
import { InterviewDemo } from '@/components/landing/InterviewDemo'
import { MascotViewer } from '@/components/landing/MascotViewer'

/* ============================================================================
   Transistor — landing page.
   Warm, friendly, mascot-led ("Qbit"). Light theme scoped under .lp-scene so the
   dark app pages stay untouched. The product's edge — deterministic, neutral,
   honest, India-aware — is told plainly, not bashed-against-a-strawman. Display
   type is Fraunces (warm serif); body is Hanken Grotesk. Motion respects
   prefers-reduced-motion (Reveal + CSS).
   ============================================================================ */

const ARROW = (
  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" className="lp-cta-arrow">
    <path d="M3 8h10M9 4l4 4-4 4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
)

const CHECK = (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" className="flex-shrink-0">
    <path d="M13 4.5 6.5 11.5 3 8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
)

// Brand logos (black PNGs, transparent bg) in public/brands/. Filenames match
// what's on disk exactly (note Google1.png, Oneplus.png).
const BRANDS = [
  { name: 'Samsung', file: 'Samsung.png' },
  { name: 'Apple', file: 'Apple.png' },
  { name: 'Motorola', file: 'Motorola.png' },
  { name: 'Google', file: 'Google1.png' },
  { name: 'Vivo', file: 'Vivo.png' },
  { name: 'Oppo', file: 'Oppo.png' },
  { name: 'OnePlus', file: 'Oneplus.png' },
  { name: 'Nothing', file: 'Nothing.png' },
  { name: 'Realme', file: 'Realme.png' },
  { name: 'Xiaomi', file: 'Xiaomi.png' },
  { name: 'Poco', file: 'Poco.png' },
  { name: 'iQOO', file: 'iQOO.png' },
]

function Kicker({ children }: { children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center gap-2 text-[13px] font-semibold tracking-wide text-[#4A566E]">
      <span className="w-1.5 h-1.5 rounded-full bg-[var(--lp-gold)] ring-2 ring-[var(--lp-gold-soft)]" />
      {children}
    </span>
  )
}

export default function HomePage() {
  return (
    <div className="lp-scene">
      <LandingNavbar />

      <div className="lp-doc">
        {/* ════════════════════ HERO ════════════════════ */}
        <section className="lp-sec pt-6 sm:pt-10 pb-14 sm:pb-20">
          <div className="grid lg:grid-cols-[1.06fr_0.94fr] gap-8 lg:gap-12 items-center">
            {/* copy — first in DOM so it sits on TOP on mobile, LEFT on desktop */}
            <div>
              <div className="lp-rise lp-d1">
                <span className="lp-warm-chip">
                  <span className="lp-live-dot" /> Meet Qbit · your phone-finder
                </span>
              </div>

              <h1 className="lp-rise lp-d2 lp-serif-bold mt-5 text-[clamp(40px,6.4vw,76px)] leading-[0.98] tracking-[-0.03em] text-[var(--lp-ink)] [text-wrap:balance]">
                Find the phone that&rsquo;s{' '}
                <em className="not-italic text-[var(--lp-gold-text)]">actually right</em>{' '}
                for you.
              </h1>

              <p className="lp-rise lp-d3 mt-6 text-[18px] sm:text-[21px] leading-relaxed text-[var(--color-text-body)] max-w-xl">
                Answer a few quick questions and Qbit matches you to real phones —
                live ₹ prices, honest trade-offs, and no ads deciding the order.
                Built for India, end to end.
              </p>

              <div className="lp-rise lp-d4 mt-8 flex flex-wrap items-center gap-3">
                <Link href="/find" className="lp-cta-primary text-[15.5px]">
                  Start matching {ARROW}
                </Link>
                <Link href="/browse" className="lp-cta-ghost">Browse all phones</Link>
              </div>

              <div className="lp-rise lp-d5 mt-8 flex flex-wrap items-center gap-x-6 gap-y-2 text-[13.5px] text-[var(--color-text-muted)]">
                {['Curated, verified specs', 'Live ₹ pricing', 'No paid placements'].map((t) => (
                  <span key={t} className="inline-flex items-center gap-1.5">
                    <span className="text-[var(--color-done)]">{CHECK}</span>
                    {t}
                  </span>
                ))}
              </div>
            </div>

            {/* mascot — below the intro on mobile, right column on desktop */}
            <div className="lp-rise lp-d3">
              <div className="lp-mascot-stage relative mx-auto aspect-square w-full max-w-[380px]">
                <div className="lp-glow-orb" />
                <div className="lp-mascot-float relative z-[1] h-full w-full">
                  <MascotViewer className="h-full w-full" />
                </div>
                <div className="lp-mascot-shadow" />
              </div>
            </div>
          </div>
        </section>

        <hr className="lp-hr" />

        {/* ════════════════ HOW IT WORKS (3 steps) ════════════════ */}
        <section className="lp-sec py-14 sm:py-20">
          <Reveal>
            <div className="max-w-2xl">
              <Kicker>Three steps, a couple of minutes</Kicker>
              <h2 className="lp-serif-bold mt-4 text-[clamp(28px,4.6vw,50px)] leading-[1.08] tracking-[-0.02em] text-[var(--lp-ink)] [text-wrap:balance]">
                How Qbit finds your match
              </h2>
            </div>
          </Reveal>

          <div className="mt-12 grid md:grid-cols-3 gap-6 lg:gap-8">
            {[
              { n: '1', t: 'Tell Qbit what you need', d: 'Budget, what you’ll use it for, must-haves, your network. A short, guided set of questions — no spec-sheet knowledge required.' },
              { n: '2', t: 'It does the homework', d: 'Every phone is checked against everything you said matters — no guessing, no made-up specs, and no ads nudging the order.' },
              { n: '3', t: 'Get a shortlist you trust', d: 'A short ranked list with live ₹ prices and the honest reasons each phone made the cut — trade-offs spelled out, not hidden.' },
            ].map((s, i) => (
              <Reveal key={s.n} delay={i * 90}>
                <div className="relative h-full">
                  <div className="flex items-center gap-3">
                    <span className="lp-serif text-[var(--lp-gold-text)] text-[40px] leading-none">{s.n}</span>
                    {i < 2 && <span className="hidden md:block flex-1 border-t border-dashed border-[var(--lp-line)]" />}
                  </div>
                  <h3 className="mt-4 text-[19px] font-semibold tracking-[-0.01em] text-[var(--lp-ink)]">{s.t}</h3>
                  <p className="mt-2.5 text-[16px] leading-relaxed text-[var(--color-text-body)]">{s.d}</p>
                </div>
              </Reveal>
            ))}
          </div>

          <Reveal delay={120}>
            <div className="mt-12 flex justify-center">
              <Link href="/find" className="lp-cta-primary">Start with a few questions {ARROW}</Link>
            </div>
          </Reveal>
        </section>

        <hr className="lp-hr" />

        {/* ════════════════ WHY TRUST IT (sapphire band) ════════════════ */}
        <section>
          <div className="relative overflow-hidden bg-[var(--lp-blue-deep)]">
            <div
              className="absolute inset-0 pointer-events-none"
              style={{
                background:
                  'radial-gradient(90% 80% at 100% 0%, rgba(59,179,255,0.26), transparent 58%), radial-gradient(90% 90% at 0% 100%, rgba(6,16,46,0.45), transparent 60%), radial-gradient(55% 55% at 8% 6%, rgba(194,161,74,0.14), transparent 60%)',
              }}
            />
            <div className="relative lp-sec py-14 sm:py-20">
              <div className="grid lg:grid-cols-[0.85fr_1.15fr] gap-10 lg:gap-16">
                <Reveal>
                  <div className="lg:sticky lg:top-24">
                    <p className="text-[12.5px] font-bold uppercase tracking-[0.14em] text-[var(--lp-gold-2)]">
                      Why you can trust it
                    </p>
                    <h2 className="lp-serif-bold mt-3 text-[clamp(28px,4.6vw,50px)] leading-[1.04] tracking-[-0.03em] text-[#F2F6FF] [text-wrap:balance]">
                      Not a chatbot guessing — an engine that shows its work.
                    </h2>
                    <p className="mt-5 text-[17px] leading-relaxed text-[#B7C5E0] max-w-md">
                      A general AI answers from memory — no live prices, no real catalog.
                      Worse, it guesses at what you mean: say &ldquo;good camera for low light&rdquo;
                      and it outputs a megapixel number. Qbit asks the right questions,
                      maps your real needs, and finds the best value phone that fits them.
                      The opposite by design.
                    </p>
                  </div>
                </Reveal>

                <Reveal delay={120}>
                  <div className="flex flex-col">
                    {[
                      { t: 'Actually understands what you need', d: 'Generic AI converts your words into spec-sheet numbers and calls it a recommendation. Qbit maps your real requirements — use case, habits, budget reality — and matches you to phones that are genuinely the best value for your money, not just the highest spec.' },
                      { t: 'Consistent, not a roll of the dice', d: 'The same answers always give you the same shortlist — and every pick comes with the plain-English reasons behind it.' },
                      { t: 'Neutral — no one pays to rank', d: 'Curated, trusted brands only, and zero paid placements. A phone rises because it fits you, not because of a deal.' },
                      { t: 'Honest about trade-offs', d: 'If your budget can’t realistically deliver something — five years of updates at ₹10k, say — Qbit tells you in the moment, not after.' },
                      { t: 'Real catalog, live ₹ prices', d: 'Every recommendation points to an actual phone with current pricing and storage variants — never free-text invented on the spot.' },
                    ].map((p, i) => (
                      <div key={i} className="flex gap-4 py-6 border-b border-[rgba(255,255,255,0.12)] first:pt-0">
                        <span className="mt-1 w-7 h-7 rounded-full bg-white/10 ring-1 ring-[rgba(194,161,74,0.40)] text-[var(--lp-gold-2)] flex items-center justify-center flex-shrink-0">{CHECK}</span>
                        <div>
                          <h3 className="text-[17px] font-semibold tracking-[-0.01em] text-[#EAF1FF]">{p.t}</h3>
                          <p className="mt-1.5 text-[15.5px] leading-relaxed text-[#B7C5E0]">{p.d}</p>
                        </div>
                      </div>
                    ))}
                  </div>
                </Reveal>
              </div>
            </div>
          </div>
        </section>


        {/* ════════════════ DATA DEPTH ════════════════ */}
        <section className="lp-sec py-14 sm:py-20">
          <div className="grid lg:grid-cols-[0.82fr_1.18fr] gap-12 lg:gap-16 items-start">
            <Reveal>
              <div>
                <h2 className="lp-serif-bold text-[clamp(28px,4.6vw,50px)] leading-[1.06] tracking-[-0.02em] text-[var(--lp-ink)] [text-wrap:balance]">
                  We read the whole datasheet, so you don&rsquo;t have to
                </h2>
                <p className="mt-5 text-[17px] leading-relaxed text-[var(--color-text-body)] max-w-xl">
                  Every phone is documented far beyond a normal spec sheet, with the
                  camera broken out <em className="not-italic font-semibold text-[var(--lp-ink)]">per module</em> —
                  each lens with its own sensor, optics and video modes.
                </p>
                <p className="mt-4 text-[16px] leading-relaxed text-[var(--color-text-body)] max-w-xl">
                  Specs are aggregated and cross-verified across official brand sources
                  and trusted databases for a complete, accurate catalog. We also layer
                  in <em className="not-italic font-semibold text-[var(--lp-ink)]">real-world usage data</em> —
                  camera, network and battery in everyday use — so picks reflect how a
                  phone actually feels, not just how it specs on paper.
                </p>
                <div className="mt-6 flex flex-wrap gap-2">
                  {['Body & build', 'Display', 'Processor & benchmarks', 'Memory', 'Cameras, per module', 'Video modes', 'Battery & charging', 'Connectivity & 5G bands', 'Sensors', 'OS & update policy', 'AI features'].map((c) => (
                    <span key={c} className="lp-chip">{c}</span>
                  ))}
                </div>
              </div>
            </Reveal>

            <Reveal delay={120}>
              <div className="lp-card overflow-hidden">
                {/* Card header */}
                <div className="flex items-center justify-between px-5 py-3.5 border-b border-[var(--lp-line)] bg-[var(--lp-paper-2)]">
                  <span className="text-[13px] font-semibold text-[var(--lp-ink)]">Compare · Side by side</span>
                  <span className="lp-warm-chip">Verified data</span>
                </div>
                {/* Phone column headers */}
                <div className="grid grid-cols-[90px_1fr_1fr] gap-3 px-5 py-3 border-b border-[var(--lp-line)] bg-[var(--lp-paper-2)]">
                  <div className="text-[10px] font-semibold text-[var(--color-text-muted)] uppercase tracking-wide self-end pb-0.5">Spec</div>
                  <div>
                    <div className="text-[12px] font-semibold text-[var(--lp-ink)] leading-tight">Samsung S25 Ultra</div>
                    <div className="text-[11px] font-semibold text-[var(--lp-gold-deep)] mt-0.5">₹1,65,000</div>
                  </div>
                  <div>
                    <div className="text-[12px] font-semibold text-[var(--lp-ink)] leading-tight">Vivo X200 Pro</div>
                    <div className="text-[11px] font-semibold text-[var(--lp-gold-deep)] mt-0.5">₹94,999</div>
                  </div>
                </div>
                {/* Comparison rows */}
                <div className="px-5 py-1">
                  {[
                    ['Display',     'Dynamic AMOLED 2X',     'AMOLED'],
                    ['Glass',       'Gorilla Armor 2',        'Armor Glass'],
                    ['Build',       'Glass · Titanium frame', 'Glass fiber · Alloy'],
                    ['Chipset',     'Snapdragon 8 Elite',     'Dimensity 9400'],
                    ['Main sensor', 'Samsung HP2',            'Sony LYT-818'],
                    ['Camera',      '200 MP',                 '50 MP'],
                    ['Battery',     '5,000 mAh',              '6,000 mAh'],
                    ['Charger',     'Not included ✗',         'Included ✓'],
                    ['Updates',     '7 yr OS · 7 yr sec',    '4 yr OS · 5 yr sec'],
                  ].map(([k, s25, vivo]) => (
                    <div key={k} className="grid grid-cols-[90px_1fr_1fr] gap-3 py-[0.45rem] border-b border-dashed border-[var(--lp-line)] last:border-0">
                      <span className="text-[10.5px] text-[var(--color-text-muted)] font-mono leading-tight self-center">{k}</span>
                      <span className="text-[11.5px] text-[var(--lp-ink)] leading-tight self-center">{s25}</span>
                      <span className="text-[11.5px] text-[var(--lp-ink)] leading-tight self-center">{vivo}</span>
                    </div>
                  ))}
                </div>
                <div className="px-5 py-3.5 border-t border-[var(--lp-line)] text-[11.5px] text-[var(--color-text-muted)] leading-relaxed">
                  Aggregated from official brand sources &amp; trusted databases · verified. All catalog phones documented at this depth.
                </div>
              </div>
            </Reveal>
          </div>
        </section>

        {/* ════════════════ MADE FOR INDIA (saffron band) ════════════════ */}
        <section>
          <div className="relative overflow-hidden bg-[var(--lp-blue-deep)]">
            {/* depth wash — azure light top-right, deeper navy bottom-left, a gold breath */}
            <div
              className="absolute inset-0 pointer-events-none"
              style={{
                background:
                  'radial-gradient(90% 80% at 100% 0%, rgba(59,179,255,0.28), transparent 58%), radial-gradient(90% 90% at 0% 100%, rgba(6,16,46,0.45), transparent 60%), radial-gradient(60% 60% at 12% 8%, rgba(194,161,74,0.16), transparent 60%)',
              }}
            />
            <div className="relative lp-sec py-14 sm:py-20">
              <Reveal>
                <div className="max-w-2xl">
                  <p className="text-[12.5px] font-bold uppercase tracking-[0.14em] text-[var(--lp-gold-2)]">
                    Built for India, not bolted on
                  </p>
                  <h2 className="lp-serif-bold mt-3 text-[clamp(32px,5.2vw,58px)] leading-[0.98] tracking-[-0.03em] text-[#F2F6FF] [text-wrap:balance]">
                    It knows how India actually buys
                  </h2>
                </div>
              </Reveal>

              <div className="mt-12 grid sm:grid-cols-2 lg:grid-cols-4 gap-x-8 gap-y-10">
                {[
                  { t: 'Your carrier’s 5G', d: 'Band compatibility scored for Jio, Airtel, Vi and BSNL — so the phone actually works on your network.' },
                  { t: 'Festive-sale timing', d: 'Launch and sale context — Diwali, Big Billion Days, Republic & Independence Day — factored in.' },
                  { t: 'Value in its segment', d: 'Each phone judged against its own price tier, not the whole market. Fairly compared.' },
                  { t: '₹ all the way through', d: 'Real rupee pricing and storage variants at every step. Nothing converted or approximated.' },
                ].map((c, i) => (
                  <Reveal key={c.t} delay={i * 70}>
                    <div className="h-full">
                      <span className="flex items-center justify-center w-9 h-9 rounded-xl bg-white/10 ring-1 ring-[rgba(194,161,74,0.40)] mb-4">
                        <span className="w-2.5 h-2.5 rounded-[3px] bg-[var(--lp-gold-2)]" />
                      </span>
                      <h3 className="text-[17px] font-bold tracking-[-0.01em] text-[#EAF1FF]">{c.t}</h3>
                      <p className="mt-2 text-[15px] leading-relaxed text-[#B7C5E0]">{c.d}</p>
                    </div>
                  </Reveal>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* ════════════════ SEE IT RUN ════════════════ */}
        <section className="lp-sec py-14 sm:py-20 bg-[var(--lp-paper-2)] -mx-[1px]">
          <div className="grid lg:grid-cols-[0.85fr_1.15fr] gap-12 lg:gap-16 items-center">
            <Reveal>
              <div>
                <h2 className="lp-serif-bold text-[clamp(28px,4.6vw,48px)] leading-[1.06] tracking-[-0.02em] text-[var(--lp-ink)] [text-wrap:balance]">
                  Four answers, one ranked match
                </h2>
                <p className="mt-5 text-[17px] leading-relaxed text-[var(--color-text-body)] max-w-md">
                  Tap through a sample run and watch your profile build, then your best
                  match appear — with the honest reasons it fits you spelled out.
                </p>
                <Link href="/find" className="lp-cta-primary mt-7">Try the real thing {ARROW}</Link>
              </div>
            </Reveal>
            <Reveal delay={120}><InterviewDemo /></Reveal>
          </div>
        </section>

        <hr className="lp-hr" />

        {/* ════════════════ VOICES ════════════════ */}
        <section className="lp-sec py-14 sm:py-20">
          <Reveal>
            <div className="max-w-2xl">
              <h2 className="lp-serif-bold text-[clamp(28px,4.6vw,48px)] leading-[1.06] tracking-[-0.02em] text-[var(--lp-ink)] [text-wrap:balance]">
                Decisions people could finally trust
              </h2>
            </div>
          </Reveal>
          <div className="mt-12 grid md:grid-cols-3 gap-8 lg:gap-10">
            {[
              { q: 'It explained why each phone ranked where it did — no vague “this is good.” I finally understood the trade-offs.', n: 'Ananya Iyer', c: 'Bengaluru' },
              { q: 'It warned me that five years of updates wasn’t realistic at my budget. First tool that was honest instead of overselling.', n: 'Rohit Sharma', c: 'Pune' },
              { q: 'Comparing the camera modules side by side made the choice obvious. The depth of data is on another level.', n: 'Meghna Das', c: 'Kolkata' },
            ].map((t, i) => (
              <Reveal key={t.n} delay={i * 90}>
                <figure className="h-full flex flex-col">
                  <span className="lp-serif text-[var(--lp-gold)] text-[44px] leading-none">&ldquo;</span>
                  <blockquote className="lp-serif text-[19px] leading-snug text-[var(--lp-ink)] -mt-3 flex-1">
                    {t.q}
                  </blockquote>
                  <figcaption className="mt-5 pt-4 border-t border-[var(--lp-line)] text-[13.5px]">
                    <span className="font-semibold text-[var(--lp-ink)]">{t.n}</span>
                    <span className="text-[var(--color-text-muted)]"> · {t.c}</span>
                  </figcaption>
                </figure>
              </Reveal>
            ))}
          </div>
          <p className="text-[12.5px] text-[var(--color-text-disabled)] mt-10">
            Illustrative — representative of the experience the product is built to deliver.
          </p>
        </section>

        <hr className="lp-hr" />

        {/* ════════════════ THE LINEUP ════════════════ */}
        <section className="lp-sec py-14 sm:py-20">
          <Reveal>
            <div className="max-w-2xl">
              <h2 className="lp-serif-bold text-[clamp(26px,4.2vw,44px)] leading-[1.04] tracking-[-0.03em] text-[var(--lp-ink)] [text-wrap:balance]">
                Top brands, fairly compared
              </h2>
              <p className="mt-4 text-[15.5px] leading-relaxed text-[var(--color-text-body)] max-w-md">
                Curated, trusted brands only — and every one ranked on fit, never on
                who paid.
              </p>
            </div>
          </Reveal>

          <Reveal delay={100}>
            <div className="lp-marquee-mask mt-12 [mask-image:linear-gradient(90deg,transparent,#000_6%,#000_94%,transparent)] [-webkit-mask-image:linear-gradient(90deg,transparent,#000_6%,#000_94%,transparent)]">
              <div className="lp-marquee-track">
                {[0, 1].map((dup) => (
                  <ul key={dup} className="flex items-center gap-12 sm:gap-16 pr-12 sm:pr-16" aria-hidden={dup === 1}>
                    {BRANDS.map((b) => (
                      <li key={b.name} className="flex items-center">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={`/brands/${b.file}`}
                          alt={dup === 0 ? b.name : ''}
                          loading="lazy"
                          className="h-7 sm:h-8 w-auto max-w-[132px] object-contain opacity-60 hover:opacity-100 transition-opacity duration-300"
                        />
                      </li>
                    ))}
                  </ul>
                ))}
              </div>
            </div>
          </Reveal>

          <Reveal delay={140}>
            <div className="mt-12 flex justify-center">
              <Link href="/browse" className="lp-cta-ghost">Browse all phones {ARROW}</Link>
            </div>
          </Reveal>
        </section>

        {/* ════════════════ CLOSING ════════════════ */}
        <section className="lp-sec py-14 sm:py-20">
          <div className="rounded-[24px] bg-[var(--lp-blue-deep)] px-6 sm:px-12 py-14 sm:py-16 relative overflow-hidden">
            <div className="absolute -top-1/3 -right-10 w-[440px] h-[440px] rounded-full pointer-events-none"
                 style={{ background: 'radial-gradient(circle, rgba(59,179,255,0.34) 0%, transparent 70%)' }} />
            <div className="absolute -bottom-1/4 -left-16 w-[360px] h-[360px] rounded-full pointer-events-none"
                 style={{ background: 'radial-gradient(circle, rgba(194,161,74,0.20) 0%, transparent 68%)' }} />
            <div className="relative grid lg:grid-cols-[1.1fr_0.9fr] gap-8 items-center">
              <Reveal>
                <div>
                  <span className="inline-flex items-center gap-2 text-[12.5px] font-semibold tracking-[0.12em] uppercase text-[var(--lp-gold-2)]">
                    <span className="w-5 h-px bg-[var(--lp-gold-2)]" /> Ready when you are
                  </span>
                  <h2 className="lp-serif-bold mt-4 text-[clamp(32px,5vw,58px)] leading-[1.0] tracking-[-0.03em] text-[#F2F6FF] [text-wrap:balance]">
                    Let Qbit find your next phone
                  </h2>
                  <p className="mt-5 text-[17px] leading-relaxed text-[#B7C5E0] max-w-md">
                    A few honest answers and a deterministic engine — that&rsquo;s the whole
                    deal. No accounts, no noise.
                  </p>
                  <div className="mt-8 flex flex-wrap items-center gap-3">
                    <Link href="/find" className="inline-flex items-center gap-2 px-6 py-3.5 rounded-xl bg-[#F7F9FD] text-[var(--lp-ink)] font-semibold text-[15px] hover:bg-white transition-colors">
                      Find my Phone {ARROW}
                    </Link>
                    <Link href="/browse" className="inline-flex items-center gap-2 px-6 py-3.5 rounded-xl border border-white/25 text-[#EAF1FF] font-medium text-[15px] hover:bg-white/10 transition-colors">
                      Browse the catalog
                    </Link>
                  </div>
                </div>
              </Reveal>
              <Reveal delay={120}>
                <div className="lp-mascot-stage relative mx-auto aspect-square w-full max-w-[300px] hidden lg:block">
                  <div className="lp-glow-orb" />
                  <div className="lp-mascot-float relative z-[1] h-full w-full">
                    <MascotViewer className="h-full w-full" />
                  </div>
                </div>
              </Reveal>
            </div>
          </div>
        </section>

        {/* ════════════════ FOOTER ════════════════ */}
        <footer className="lp-sec border-t border-[var(--lp-line)] py-12">
          <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-8">
            <div>
              <div className="flex items-center gap-2.5 group">
                <div className="lp-logo-mark"><span /><span /><span /><span /></div>
                <span className="text-[16px] font-semibold tracking-[-0.01em] text-[var(--lp-ink)]">Transistor</span>
              </div>
              <p className="mt-3 text-[13.5px] text-[var(--color-text-muted)] max-w-xs leading-relaxed">
                Honest phone recommendations for the Indian market. Curated data,
                live ₹ pricing, no paid placements.
              </p>
            </div>
            <nav className="grid grid-cols-2 gap-x-12 gap-y-2.5">
              {[
                { href: '/find', label: 'Find my Phone' },
                { href: '/browse', label: 'Search Phones' },
                { href: '/compare', label: 'Compare' },
                { href: '/find', label: 'Start matching' },
              ].map((l, i) => (
                <Link key={i} href={l.href} className="text-[14px] font-medium text-[var(--color-text-muted)] hover:text-[var(--lp-accent)] transition-colors">
                  {l.label}
                </Link>
              ))}
            </nav>
          </div>
          <hr className="lp-hr my-8" />
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-[13px] text-[var(--color-text-disabled)]">
            <span>© {new Date().getFullYear()} Transistor · SpecAI</span>
            <span>Built for India · same answers, same picks</span>
          </div>
        </footer>
      </div>
    </div>
  )
}

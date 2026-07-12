import { JarvisPhoneQueue } from '@/components/admin/jarvis/JarvisPhoneQueue'

export default function JarvisQueuePage() {
  return (
    <div className="lp-scene lp-light-scene -mx-6 -my-6 px-4 sm:px-6 pt-[8vh] pb-16 flex flex-col gap-7">

      {/* Title block */}
      <header className="text-center">
        <span className="lp-warm-chip">
          <span className="w-1.5 h-1.5 rounded-full bg-[var(--lp-gold)]" />
          Stage&nbsp;3 · Human review &amp; commit
        </span>
        <h1 className="lp-serif-bold text-5xl sm:text-6xl text-[var(--color-text-primary)] tracking-[-0.025em] mt-4" style={{ textWrap: 'balance' }}>
          Jarvis
        </h1>
        <p className="mt-3 text-base text-[var(--color-text-muted)] max-w-lg mx-auto" style={{ textWrap: 'pretty' }}>
          Review each phone’s specs, experiences, and conflicts, clear every gate, then commit it to production.
        </p>
      </header>

      {/* Queue */}
      <div className="w-full max-w-5xl mx-auto">
        <JarvisPhoneQueue />
      </div>

    </div>
  )
}

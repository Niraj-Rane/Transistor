'use client'

import { useState, useEffect, useRef } from 'react'
import { cn } from '@/lib/utils'

interface ConfirmActionButtonProps {
  onConfirm: () => void
  label: string
  confirmLabel?: string
  disabled?: boolean
  className?: string
  variant?: 'default' | 'destructive'
}

const REVERT_DELAY_MS = 3000

export function ConfirmActionButton({
  onConfirm,
  label,
  confirmLabel = 'Click again to confirm',
  disabled = false,
  className,
  variant = 'default',
}: ConfirmActionButtonProps) {
  const [pending, setPending] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  function handleClick() {
    if (disabled) return
    if (!pending) {
      setPending(true)
      timerRef.current = setTimeout(() => setPending(false), REVERT_DELAY_MS)
    } else {
      if (timerRef.current) clearTimeout(timerRef.current)
      setPending(false)
      onConfirm()
    }
  }

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [])

  const isDestructive = variant === 'destructive'

  return (
    <button
      type="button"
      onClick={handleClick}
      disabled={disabled}
      className={cn(
        'inline-flex items-center justify-center h-8 px-3 rounded-md text-sm font-medium',
        'transition-all duration-150 focus:outline-none',
        'disabled:opacity-50 disabled:cursor-not-allowed',
        !pending && !isDestructive && [
          'bg-[var(--color-blue-primary)] text-white',
          'hover:bg-[var(--color-blue-hover)]',
        ],
        !pending && isDestructive && [
          'bg-[var(--color-error)]/10 text-[var(--color-error)]',
          'border border-[var(--color-error)]/30',
          'hover:bg-[var(--color-error)]/20',
        ],
        pending && [
          'border border-[var(--color-partial)] text-[var(--color-partial)]',
          'bg-[var(--color-partial)]/10',
        ],
        className,
      )}
    >
      {pending ? confirmLabel : label}
    </button>
  )
}

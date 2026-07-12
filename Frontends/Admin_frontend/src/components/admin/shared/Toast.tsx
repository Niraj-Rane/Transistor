'use client'

import { create } from 'zustand'
import { useEffect } from 'react'
import { cn } from '@/lib/utils'
import { X, CheckCircle, AlertTriangle, XCircle } from 'lucide-react'

export type ToastVariant = 'success' | 'warning' | 'error'

export interface ToastItem {
  id:      string
  message: string
  variant: ToastVariant
}

interface ToastStore {
  toasts:  ToastItem[]
  push:    (message: string, variant: ToastVariant) => void
  dismiss: (id: string) => void
}

export const useToastStore = create<ToastStore>((set) => ({
  toasts: [],
  push: (message, variant) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    set((s) => ({ toasts: [...s.toasts, { id, message, variant }] }))
    setTimeout(() => {
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }))
    }, 4000)
  },
  dismiss: (id) =>
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}))

/** Convenience hook */
export function useToast() {
  const { push } = useToastStore()
  return {
    success: (msg: string) => push(msg, 'success'),
    warning: (msg: string) => push(msg, 'warning'),
    error:   (msg: string) => push(msg, 'error'),
  }
}

const iconMap: Record<ToastVariant, React.ReactNode> = {
  success: <CheckCircle className="w-4 h-4 text-[var(--color-done)]" />,
  warning: <AlertTriangle className="w-4 h-4 text-[var(--color-partial)]" />,
  error:   <XCircle className="w-4 h-4 text-[var(--color-error)]" />,
}

const borderMap: Record<ToastVariant, string> = {
  success: 'border-[var(--color-done)]/30',
  warning: 'border-[var(--color-partial)]/30',
  error:   'border-[var(--color-error)]/30',
}

/** Render this once in the admin layout */
export function ToastContainer() {
  const { toasts, dismiss } = useToastStore()

  return (
    <div className="fixed top-4 right-4 z-[9999] flex flex-col gap-2 pointer-events-none">
      {toasts.map((t) => (
        <div
          key={t.id}
          className={cn(
            'pointer-events-auto flex items-center gap-3 px-4 py-3 rounded-lg',
            'glass-heavy shadow-lg border text-sm text-[var(--color-text-body)]',
            'animate-in slide-in-from-right-2 duration-200',
            borderMap[t.variant],
          )}
        >
          {iconMap[t.variant]}
          <span className="flex-1">{t.message}</span>
          <button
            onClick={() => dismiss(t.id)}
            className="text-[var(--color-text-muted)] hover:text-[var(--color-text-body)] transition-colors"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      ))}
    </div>
  )
}

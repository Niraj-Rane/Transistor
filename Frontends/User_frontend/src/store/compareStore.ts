'use client'

import { create } from 'zustand'

// A small in-session "compare tray". Holds up to 4 phones the user has added
// from the browse grid. Not persisted — resets on full reload, which is fine
// for v1 (the compare page reads ids from the URL too).

const MAX_COMPARE = 4

interface CompareEntry {
  model_id: number
  label: string // "Brand Model" for the chip
}

interface CompareState {
  items: CompareEntry[]
  add: (entry: CompareEntry) => void
  remove: (model_id: number) => void
  clear: () => void
  has: (model_id: number) => boolean
  isFull: () => boolean
}

export const useCompareStore = create<CompareState>((set, get) => ({
  items: [],
  add: (entry) =>
    set((s) => {
      if (s.items.some((i) => i.model_id === entry.model_id)) return s
      if (s.items.length >= MAX_COMPARE) return s
      return { items: [...s.items, entry] }
    }),
  remove: (model_id) =>
    set((s) => ({ items: s.items.filter((i) => i.model_id !== model_id) })),
  clear: () => set({ items: [] }),
  has: (model_id) => get().items.some((i) => i.model_id === model_id),
  isFull: () => get().items.length >= MAX_COMPARE,
}))

export { MAX_COMPARE }

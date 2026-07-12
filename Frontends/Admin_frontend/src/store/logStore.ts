import { create } from 'zustand'

export interface LogEntry {
  id:         string
  method:     string
  path:       string
  status:     number | null   // null while in-flight
  startedAt:  number
  durationMs: number | null
}

interface LogStore {
  entries:        LogEntry[]
  open:           boolean
  toggleOpen:     () => void
  pushPending:    (e: { method: string; path: string }) => string
  resolvePending: (id: string, e: { status: number; durationMs: number }) => void
  clear:          () => void
}

export const useLogStore = create<LogStore>((set) => ({
  entries: [],
  open:    false,

  toggleOpen: () => set((s) => ({ open: !s.open })),

  pushPending: (e) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    set((s) => ({
      entries: [
        {
          id,
          method:     e.method,
          path:       e.path,
          status:     null,
          startedAt:  Date.now(),
          durationMs: null,
        },
        ...s.entries,
      ].slice(0, 50), // Keep last 50 entries
    }))
    return id
  },

  resolvePending: (id, e) =>
    set((s) => ({
      entries: s.entries.map((entry) =>
        entry.id === id
          ? { ...entry, status: e.status, durationMs: e.durationMs }
          : entry,
      ),
    })),

  clear: () => set({ entries: [] }),
}))

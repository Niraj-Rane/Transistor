'use client'

/**
 * copilotStore — self-contained UI/state store for the Jarvis Copilot.
 *
 * Kept SEPARATE from jarvisStore (different lifecycle — copilot is global, the
 * jarvis session is per-phone and resets on unmount).
 *
 * Conversation history (Supabase-backed) is layered on top: the store holds the
 * ACTIVE conversation's id + its messages and a `view` flag (chat | history).
 * Persistence/loading is driven by the panel via copilotConversationsApi; the
 * store is the in-memory working copy of whichever conversation is open.
 */

import { create } from 'zustand'

export type CopilotRole = 'user' | 'assistant' | 'system'
export type CopilotView = 'chat' | 'history'

/**
 * Specialized modes. 'general' is the default page-aware assistant. The others
 * lock Qbit into a domain classifier with its own ontology prompt + lookup
 * table, so a request like 'classify astrophotography' is unambiguous and uses
 * the correct enums (no keyword guessing). Add audio/display here later.
 */
export type CopilotMode = 'general' | 'camera' | 'ai'

export interface CopilotMessage {
  id:        string
  role:      CopilotRole
  content:   string
  proposal?: unknown
  at:        string
  pending?:  boolean
  error?:    string
}

interface CopilotStore {
  open: boolean
  view: CopilotView
  mode: CopilotMode
  focusedFieldPath: string | null
  messages: CopilotMessage[]

  /** Active conversation id (null = unsaved/new, created lazily on first send). */
  conversationId: number | null
  /** True once a title has been auto-generated for the active conversation, so
   *  we only auto-title once (after the first exchange). */
  titledOnce: boolean

  // panel
  setOpen: (v: boolean) => void
  toggle:  () => void
  setView: (v: CopilotView) => void
  setMode: (m: CopilotMode) => void

  // focus
  setFocusedField: (fieldPath: string | null) => void

  // conversation lifecycle
  setConversationId: (id: number | null) => void
  setTitledOnce:     (v: boolean) => void
  /** Replace the whole thread (used when resuming a saved conversation). */
  loadMessages: (msgs: CopilotMessage[]) => void
  /** Start a fresh, empty, unsaved conversation. */
  startNewConversation: () => void

  // thread
  addMessage:    (msg: Omit<CopilotMessage, 'id' | 'at'> & { id?: string; at?: string }) => string
  updateMessage: (id: string, patch: Partial<CopilotMessage>) => void
  clearThread:   () => void
}

let _seq = 0
function nextId(): string {
  _seq += 1
  return `cmsg_${Date.now()}_${_seq}`
}

export const useCopilotStore = create<CopilotStore>((set) => ({
  open: false,
  view: 'chat',
  mode: 'general',
  focusedFieldPath: null,
  messages: [],
  conversationId: null,
  titledOnce: false,

  setOpen: (v) => set({ open: v }),
  toggle:  () => set((s) => ({ open: !s.open })),
  setView: (v) => set({ view: v }),
  setMode: (m) => set({ mode: m }),

  setFocusedField: (fieldPath) => set({ focusedFieldPath: fieldPath }),

  setConversationId: (id) => set({ conversationId: id }),
  setTitledOnce:     (v)  => set({ titledOnce: v }),

  loadMessages: (msgs) => set({ messages: msgs, view: 'chat' }),

  startNewConversation: () =>
    set({ messages: [], conversationId: null, titledOnce: false, view: 'chat' }),

  addMessage: (msg) => {
    const id = msg.id ?? nextId()
    const full: CopilotMessage = {
      id,
      role:     msg.role,
      content:  msg.content,
      proposal: msg.proposal,
      pending:  msg.pending,
      error:    msg.error,
      at:       msg.at ?? new Date().toISOString(),
    }
    set((s) => ({ messages: [...s.messages, full] }))
    return id
  },

  updateMessage: (id, patch) =>
    set((s) => ({
      messages: s.messages.map((m) => (m.id === id ? { ...m, ...patch } : m)),
    })),

  clearThread: () => set({ messages: [] }),
}))

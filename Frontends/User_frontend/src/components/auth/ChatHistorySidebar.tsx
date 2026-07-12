'use client'

// ChatHistorySidebar — left panel inside /find listing the signed-in user's past
// conversations. Clicking one asks the parent to reopen it (fetch + hydrate).
// Reads /history/me (account-scoped, includes merged anonymous history).

import { useEffect, useState, useCallback } from 'react'
import { Plus, MessageSquareText, Sparkles } from 'lucide-react'
import { userApi } from '@/lib/userApi'
import type { HistoryListItem, HistoryListResponse } from '@/lib/types'
import { cn } from '@/lib/utils'

interface Props {
  activeConversationId: string | null
  onOpen: (conversationId: string) => void
  onNew: () => void
  // Bumped by the parent whenever a turn is taken, so the list refreshes to show
  // the newest activity/title without a manual reload.
  refreshKey?: number
}

export function ChatHistorySidebar({
  activeConversationId, onOpen, onNew, refreshKey = 0,
}: Props) {
  const [items, setItems] = useState<HistoryListItem[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const res = await userApi<HistoryListResponse>('/history/me')
      setItems(res.conversations ?? [])
      setError(null)
    } catch {
      setError('Could not load your chats.')
      setItems([])
    }
  }, [])

  useEffect(() => { load() }, [load, refreshKey])

  return (
    <div className="flex flex-col h-full min-h-0 p-3.5">
      {/* Header */}
      <div className="flex items-center mb-3 flex-shrink-0 px-0.5">
        <h2 className="text-[11px] uppercase tracking-widest text-[var(--color-text-disabled)]">
          Your chats
        </h2>
      </div>

      {/* New chat */}
      <button
        onClick={onNew}
        className="flex items-center gap-2 w-full mb-3 flex-shrink-0 px-3 py-2.5 rounded-xl border border-[var(--lp-line)] text-[13px] font-medium text-[var(--lp-ink)] hover:border-[var(--lp-accent)] hover:bg-white transition-colors"
      >
        <Plus className="w-4 h-4" /> New search
      </button>

      {/* List */}
      <div className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-1.5 pr-0.5">
        {items === null ? (
          <HistorySkeleton />
        ) : items.length === 0 ? (
          <EmptyState error={error} />
        ) : (
          items.map((c) => (
            <button
              key={c.conversation_id}
              onClick={() => onOpen(c.conversation_id)}
              className={cn(
                'text-left w-full px-3 py-2.5 rounded-xl border transition-colors group',
                c.conversation_id === activeConversationId
                  ? 'border-[var(--lp-accent)] bg-[var(--lp-blue-soft)]'
                  : 'border-transparent hover:border-[var(--lp-line)] hover:bg-[var(--color-bg-elevated)]',
              )}
            >
              <div className="flex items-start gap-2">
                <span className="mt-0.5 text-[var(--color-text-muted)] flex-shrink-0">
                  {c.has_recommendation
                    ? <Sparkles className="w-3.5 h-3.5 text-[var(--lp-gold-deep)]" />
                    : <MessageSquareText className="w-3.5 h-3.5" />}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-[13px] font-medium text-[var(--lp-ink)] truncate leading-snug">
                    {c.title}
                  </p>
                  {c.preview && (
                    <p className="text-[11px] text-[var(--color-text-muted)] truncate mt-0.5">
                      {c.preview}
                    </p>
                  )}
                  <p className="text-[10px] text-[var(--color-text-disabled)] mt-1">
                    {c.has_recommendation ? 'Has results' : phaseLabel(c.phase)}
                    {c.last_active_at ? ` · ${relTime(c.last_active_at)}` : ''}
                  </p>
                </div>
              </div>
            </button>
          ))
        )}
      </div>
    </div>
  )
}

function phaseLabel(phase: string): string {
  if (phase === 'qa') return 'Q&A'
  if (phase === 'recommendation') return 'Ready for results'
  return 'In progress'
}

// Compact relative time ("2h", "3d", "just now").
function relTime(iso: string): string {
  const then = new Date(iso).getTime()
  if (Number.isNaN(then)) return ''
  const s = Math.max(0, (Date.now() - then) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)}m`
  if (s < 86400) return `${Math.floor(s / 3600)}h`
  if (s < 604800) return `${Math.floor(s / 86400)}d`
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function HistorySkeleton() {
  return (
    <div className="flex flex-col gap-1.5" aria-hidden>
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="px-3 py-2.5 rounded-xl border border-[var(--lp-line-soft,var(--lp-line))]">
          <div className="h-3 w-3/4 rounded bg-[var(--color-bg-elevated)] animate-pulse" />
          <div className="h-2.5 w-1/2 rounded bg-[var(--color-bg-elevated)] animate-pulse mt-2" />
        </div>
      ))}
    </div>
  )
}

function EmptyState({ error }: { error: string | null }) {
  return (
    <div className="flex flex-col items-center text-center px-3 py-10 gap-2">
      <MessageSquareText className="w-6 h-6 text-[var(--color-text-disabled)]" />
      <p className="text-[12px] text-[var(--color-text-muted)] leading-relaxed">
        {error ?? "No chats yet. Start a search and it'll show up here."}
      </p>
    </div>
  )
}

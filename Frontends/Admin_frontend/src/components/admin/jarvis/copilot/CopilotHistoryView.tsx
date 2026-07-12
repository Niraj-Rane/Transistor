'use client'

/**
 * CopilotHistoryView — the saved-conversations list shown inside the panel when
 * view === 'history'. Lists conversations newest-first with their auto-title and
 * relative time; clicking one resumes it; trash deletes it.
 */

import { useEffect, useState } from 'react'
import { MessageSquare, Trash2, Loader2, Plus } from 'lucide-react'
import {
  listConversations,
  deleteConversation,
  type ConversationSummary,
} from './copilotConversationsApi'

const NAVY = {
  textBody:  '#D5E0F2',
  textMuted: '#93A6C9',
  textFaint: '#6E83A8',
  hover:     'rgba(255,255,255,0.07)',
  border:    'rgba(255,255,255,0.10)',
}

function relTime(iso: string): string {
  const d = new Date(iso).getTime()
  const diff = Date.now() - d
  const m = Math.floor(diff / 60000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m}m ago`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ago`
  const days = Math.floor(h / 24)
  if (days < 7) return `${days}d ago`
  return new Date(iso).toLocaleDateString()
}

export function CopilotHistoryView({
  onOpen,
  onNew,
  activeId,
}: {
  onOpen: (id: number) => void
  onNew: () => void
  activeId: number | null
}) {
  const [items, setItems] = useState<ConversationSummary[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [deletingId, setDeletingId] = useState<number | null>(null)

  async function refresh() {
    setError(null)
    try {
      setItems(await listConversations())
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load history')
    }
  }

  useEffect(() => { refresh() }, [])

  async function handleDelete(e: React.MouseEvent, id: number) {
    e.stopPropagation()
    setDeletingId(id)
    try {
      await deleteConversation(id)
      setItems((prev) => prev?.filter((c) => c.conversation_id !== id) ?? null)
    } catch {
      /* ignore; refresh on next open */
    } finally {
      setDeletingId(null)
    }
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      {/* New chat button */}
      <div className="px-3 pt-1 pb-2">
        <button
          onClick={onNew}
          className="flex items-center gap-2 w-full px-3 py-2 rounded-lg text-[13px] font-medium transition-colors"
          style={{ background: 'rgba(91,184,255,0.12)', color: '#9FD2FF', border: '1px solid rgba(91,184,255,0.22)' }}
          onMouseEnter={(e) => { e.currentTarget.style.background = 'rgba(91,184,255,0.2)' }}
          onMouseLeave={(e) => { e.currentTarget.style.background = 'rgba(91,184,255,0.12)' }}
        >
          <Plus className="w-4 h-4" /> New chat
        </button>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto px-2 pb-2 copilot-scroll">
        {items === null && !error && (
          <div className="flex items-center justify-center py-8" style={{ color: NAVY.textMuted }}>
            <Loader2 className="w-4 h-4 animate-spin" />
          </div>
        )}
        {error && (
          <p className="px-3 py-4 text-[12px]" style={{ color: '#FF8A8A' }}>{error}</p>
        )}
        {items?.length === 0 && (
          <p className="px-3 py-6 text-center text-[12px]" style={{ color: NAVY.textFaint }}>
            No saved chats yet.
          </p>
        )}
        {items?.map((c) => (
          <button
            key={c.conversation_id}
            onClick={() => onOpen(c.conversation_id)}
            className="group flex items-center gap-2.5 w-full px-3 py-2.5 rounded-lg text-left transition-colors"
            style={{
              background: c.conversation_id === activeId ? 'rgba(91,184,255,0.12)' : 'transparent',
            }}
            onMouseEnter={(e) => { if (c.conversation_id !== activeId) e.currentTarget.style.background = NAVY.hover }}
            onMouseLeave={(e) => { if (c.conversation_id !== activeId) e.currentTarget.style.background = 'transparent' }}
          >
            <MessageSquare className="w-3.5 h-3.5 flex-shrink-0" style={{ color: NAVY.textFaint }} />
            <div className="flex-1 min-w-0">
              <p className="text-[13px] truncate" style={{ color: NAVY.textBody }}>{c.title}</p>
              <p className="text-[10px]" style={{ color: NAVY.textFaint }}>
                {relTime(c.updated_at)} · {c.message_count} msg
              </p>
            </div>
            <span
              onClick={(e) => handleDelete(e, c.conversation_id)}
              className="opacity-0 group-hover:opacity-100 p-1 rounded transition-opacity flex-shrink-0"
              style={{ color: NAVY.textFaint }}
              title="Delete chat"
            >
              {deletingId === c.conversation_id
                ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
                : <Trash2 className="w-3.5 h-3.5" />}
            </span>
          </button>
        ))}
      </div>
    </div>
  )
}

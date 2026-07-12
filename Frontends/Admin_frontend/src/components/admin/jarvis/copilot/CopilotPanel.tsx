'use client'

/**
 * CopilotPanel — the chat surface, now with Supabase-backed conversation history.
 *
 * Persistence model:
 *   - The first time the admin sends in a fresh thread, we lazily create a
 *     conversation (createConversation) and store its id.
 *   - Every user + assistant turn is persisted (addMessage) so a chat resumes
 *     exactly where it left off.
 *   - After the first assistant reply, we auto-title the conversation from the
 *     opening exchange (once).
 *   - The history view lists saved conversations; opening one hydrates the thread.
 *
 * `onClose` collapses the launcher. The flying Qbit mascot lives in the launcher.
 */

import { useEffect, useRef, useState } from 'react'
import { cn } from '@/lib/utils'
import { Send, Loader2, AlertCircle, Plus, History } from 'lucide-react'
import { useCopilotStore, type CopilotMessage } from '@/store/copilotStore'
import { useCopilotContext } from './useCopilotContext'
import { sendCopilotMessage, proposeCameraFeatures, proposeAiFeatures, proposeFieldFills } from './copilotApi'
import { CopilotProposalCard } from './CopilotProposalCard'
import { CopilotFillCard } from './CopilotFillCard'
import { CopilotHistoryView } from './CopilotHistoryView'
import { isCameraProposal } from './copilotProposalTypes'
import { useCopilotActionRegistry } from '@/store/copilotActionRegistry'
import {
  createConversation, addMessage as apiAddMessage, autoTitle,
  getConversation,
} from './copilotConversationsApi'

// ── Navy theme tokens ────────────────────────────────────────────────────────
const NAVY = {
  textPrimary: '#F2F6FC',
  textBody:    '#D5E0F2',
  textMuted:   '#93A6C9',
  textFaint:   '#6E83A8',
  border:      'rgba(255,255,255,0.10)',
  borderSoft:  'rgba(255,255,255,0.07)',
  hover:       'rgba(255,255,255,0.07)',
}

// ── Minimal inline markdown ──────────────────────────────────────────────────

function renderInline(text: string): React.ReactNode[] {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g)
  return parts.map((part, i) => {
    if (part.startsWith('**') && part.endsWith('**')) {
      return <strong key={i} className="font-semibold">{part.slice(2, -2)}</strong>
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return (
        <code key={i} className="px-1 py-0.5 rounded text-[11px] font-mono"
          style={{ background: 'rgba(0,0,0,0.25)', border: `1px solid ${NAVY.borderSoft}`, color: NAVY.textBody }}>
          {part.slice(1, -1)}
        </code>
      )
    }
    return <span key={i}>{part}</span>
  })
}

function MessageBody({ content }: { content: string }) {
  const lines = content.split('\n')
  return (
    <div className="flex flex-col gap-1">
      {lines.map((line, i) => (
        <p key={i} className={cn('text-[13px] leading-relaxed', line === '' && 'h-1')}>
          {renderInline(line)}
        </p>
      ))}
    </div>
  )
}

// ── Camera-classification intent detection ───────────────────────────────────

function detectCameraFeatures(message: string): string[] | null {
  const lower = message.toLowerCase()
  const mentionsCamera = /camera feature|classify.*feature|camera.*ontology/.test(lower)
  if (!mentionsCamera) return null
  const afterColon = message.includes(':') ? message.slice(message.indexOf(':') + 1) : message
  const items = afterColon
    .split(/[,\n]/)
    .map((s) => s.replace(/^[-*\d.\s]+/, '').trim())
    .filter((s) => s.length > 1 && !/^(classify|stage|the|these|camera|features?)$/i.test(s))
  return items.length >= 1 ? items : null
}

// Fill intent: the admin asks to set/fill/select/choose/enter field values. We
// only treat it as a fill when the page actually has registered fields, so on
// pages with no fillable fields this falls through to normal chat.
function detectFillIntent(message: string): boolean {
  const lower = message.toLowerCase()
  return /\b(fill|set|select|choose|pick|enter|put|change|update)\b/.test(lower)
    && useCopilotActionRegistry.getState().snapshot().length > 0
}

// Parse a feature list out of a free-text message for the specialized modes.
// Handles 'classify X, Y, Z', 'fill the values for Astrophotography', or a bare
// 'Nightography\nPro Mode' list. Strips leading imperatives and list bullets.
function parseFeatureList(message: string): string[] {
  let body = message
  if (message.includes(':')) body = message.slice(message.indexOf(':') + 1)
  // Strip a leading imperative clause like 'fill the values for' / 'classify'.
  body = body.replace(
    /^\s*(please\s+)?(fill|classify|stage|add|set|propose)\b[^,\n]*?\b(for|the values? for|these|this)?\s*/i,
    '',
  )
  const items = body
    .split(/[,\n]|\band\b/)
    .map((s) => s.replace(/^[-*\d.\s]+/, '').trim())
    .filter((s) => s.length > 1 && !/^(the|a|an|in|staged?|values?|features?)$/i.test(s))
  // Fall back to the cleaned whole body as a single feature.
  return items.length >= 1 ? items : [body.trim()].filter(Boolean)
}

// ── Panel ────────────────────────────────────────────────────────────────────

export function CopilotPanel(_props: { onClose?: () => void }) {
  const messages    = useCopilotStore((s) => s.messages)
  const addMessage  = useCopilotStore((s) => s.addMessage)
  const updateMsg   = useCopilotStore((s) => s.updateMessage)
  const view        = useCopilotStore((s) => s.view)
  const setView     = useCopilotStore((s) => s.setView)
  const mode        = useCopilotStore((s) => s.mode)
  const setMode     = useCopilotStore((s) => s.setMode)
  const conversationId = useCopilotStore((s) => s.conversationId)
  const setConversationId = useCopilotStore((s) => s.setConversationId)
  const titledOnce  = useCopilotStore((s) => s.titledOnce)
  const setTitledOnce = useCopilotStore((s) => s.setTitledOnce)
  const loadMessages = useCopilotStore((s) => s.loadMessages)
  const startNewConversation = useCopilotStore((s) => s.startNewConversation)

  const { getContext } = useCopilotContext()

  const [input, setInput] = useState('')
  const [busy, setBusy]   = useState(false)
  const [resuming, setResuming] = useState(false)

  const scrollRef = useRef<HTMLDivElement>(null)
  const inputRef  = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' })
  }, [messages])

  useEffect(() => {
    if (view === 'chat') {
      const t = setTimeout(() => inputRef.current?.focus(), 260)
      return () => clearTimeout(t)
    }
  }, [view])

  // Auto-grow the composer to fit its content, from a single-line baseline up to
  // a capped max-height (max-h-48). We reset to the one-line height first so it
  // can shrink back down, then grow to fit scrollHeight. This runs on input
  // changes AND when the chat view/mode becomes active — the latter matters
  // because on first mount the panel is still animating in and an early
  // scrollHeight read would otherwise lock in an inflated height.
  const LINE_HEIGHT = 38 // one row of text at py-2 + 13px text
  useEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.style.height = `${LINE_HEIGHT}px`
    const next = el.scrollHeight
    // Only grow past one line when the content actually needs it.
    if (next > LINE_HEIGHT) el.style.height = `${next}px`
  }, [input, view, mode])

  // Ensure a conversation row exists; returns its id. Lazily created on first send.
  async function ensureConversation(): Promise<number | null> {
    if (conversationId != null) return conversationId
    try {
      const conv = await createConversation()
      setConversationId(conv.conversation_id)
      return conv.conversation_id
    } catch {
      // If creation fails we still let the chat work in-memory; just no history.
      return null
    }
  }

  // Persist a message to the active conversation (best-effort, non-blocking UX).
  async function persist(convId: number | null, role: CopilotMessage['role'], content: string, proposal?: unknown) {
    if (convId == null) return
    try { await apiAddMessage(convId, role, content, proposal ?? null) } catch { /* best-effort */ }
  }

  async function handleSend() {
    const text = input.trim()
    if (!text || busy) return

    setInput('')
    setBusy(true)

    const context = getContext()
    const history = messages
      .filter((m) => !m.pending && !m.error && m.role !== 'system')
      .slice(-10)
      .map((m) => ({ role: m.role, content: m.content }))

    const isFirstExchange = messages.filter((m) => !m.pending).length === 0

    addMessage({ role: 'user', content: text })
    const assistantId = addMessage({ role: 'assistant', content: '', pending: true })

    // Create/resolve the conversation and persist the user turn.
    const convId = await ensureConversation()
    await persist(convId, 'user', text)

    // ── Specialized mode routing (takes precedence over keyword detection) ──
    // In camera/ai mode, the whole message is the feature(s) to classify. We
    // parse a list out of it (comma / newline separated, or a single feature).
    if (mode === 'camera' || mode === 'ai') {
      const feats = parseFeatureList(text)
      try {
        const brand = context.identity.brand
        const finalId = context.identity.final_id ?? null
        const proposal = mode === 'camera'
          ? await proposeCameraFeatures({ brand, features: feats, final_id: finalId })
          : await proposeAiFeatures({ brand, features: feats, final_id: finalId })
        const label = mode === 'camera' ? 'camera' : 'AI'
        const reply =
          `Classified ${proposal.rows.length} ${label} feature(s) for ` +
          `${proposal.phone_brand || brand || 'this phone'}. Review and apply below.`
        updateMsg(assistantId, { content: reply, proposal, pending: false })
        await persist(convId, 'assistant', reply, proposal)
        await maybeAutoTitle(convId, isFirstExchange, text, reply)
      } catch (err) {
        updateMsg(assistantId, { content: '', pending: false, error: err instanceof Error ? err.message : `${mode} classification failed` })
      } finally {
        setBusy(false)
      }
      return
    }

    // Fill intent (page has registered fields + an imperative verb) → fill flow.
    if (detectFillIntent(text)) {
      try {
        const fields = useCopilotActionRegistry.getState().snapshot()
        const fill = await proposeFieldFills({
          message: text,
          fields,
          page_name: context.page_name,
          page_text: context.page_text,
        })
        const reply = fill.message || `I can fill ${fill.fills.filter((f) => !f.flag_reason).length} field(s) — review below.`
        // Tag so the renderer picks the fill card (vs a camera proposal).
        const tagged = { __kind: 'fill' as const, ...fill }
        updateMsg(assistantId, { content: reply, proposal: tagged, pending: false })
        await persist(convId, 'assistant', reply, tagged)
        await maybeAutoTitle(convId, isFirstExchange, text, reply)
      } catch (err) {
        updateMsg(assistantId, { content: '', pending: false, error: err instanceof Error ? err.message : 'Fill proposal failed' })
      } finally {
        setBusy(false)
      }
      return
    }

    const features = detectCameraFeatures(text)
    if (features) {
      try {
        const brand = context.identity.brand
        const proposal = await proposeCameraFeatures({ brand, features })
        const reply =
          `Classified ${proposal.rows.length} camera feature(s) for ` +
          `${proposal.phone_brand || brand || 'this phone'}. Review and apply below — ` +
          `matches stage reversibly; new canonicals apply individually.`
        updateMsg(assistantId, { content: reply, proposal, pending: false })
        await persist(convId, 'assistant', reply, proposal)
        await maybeAutoTitle(convId, isFirstExchange, text, reply)
      } catch (err) {
        updateMsg(assistantId, { content: '', pending: false, error: err instanceof Error ? err.message : 'Camera proposal failed' })
      } finally {
        setBusy(false)
      }
      return
    }

    try {
      const res = await sendCopilotMessage({ message: text, context, history })
      updateMsg(assistantId, { content: res.reply, proposal: res.proposal ?? undefined, pending: false })
      await persist(convId, 'assistant', res.reply, res.proposal ?? null)
      await maybeAutoTitle(convId, isFirstExchange, text, res.reply)
    } catch (err) {
      updateMsg(assistantId, { content: '', pending: false, error: err instanceof Error ? err.message : 'Request failed' })
    } finally {
      setBusy(false)
    }
  }

  async function maybeAutoTitle(convId: number | null, isFirst: boolean, userMsg: string, reply: string) {
    if (convId == null || !isFirst || titledOnce) return
    setTitledOnce(true)
    try { await autoTitle(convId, userMsg, reply) } catch { /* best-effort */ }
  }

  // Resume a saved conversation: hydrate its messages into the store.
  async function handleOpenConversation(id: number) {
    setResuming(true)
    try {
      const { messages: stored } = await getConversation(id)
      const hydrated: CopilotMessage[] = stored.map((m, i) => ({
        id: `stored_${m.message_id}_${i}`,
        role: m.role,
        content: m.content,
        proposal: m.proposal ?? undefined,
        at: m.created_at,
      }))
      loadMessages(hydrated)
      setConversationId(id)
      setTitledOnce(true) // already titled
    } catch {
      /* ignore; stay on history */
    } finally {
      setResuming(false)
    }
  }

  function handleNewChat() {
    startNewConversation()
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleSend() }
  }

  const iconBtn = 'p-1.5 rounded-md transition-colors'
  const headerBtnStyle = { color: NAVY.textMuted }

  return (
    <div className="absolute inset-0 flex flex-col overflow-hidden" role="dialog" aria-label="Jarvis Copilot">
      {/* Header — flying mascot occupies the reserved left padding (from launcher) */}
      <div className="flex items-center justify-end gap-1 px-3 py-2.5 flex-shrink-0" style={{ background: 'transparent', minHeight: 58 }}>
        <button
          onClick={handleNewChat}
          title="New chat"
          className={iconBtn}
          style={headerBtnStyle}
          onMouseEnter={(e) => { e.currentTarget.style.background = NAVY.hover; e.currentTarget.style.color = NAVY.textBody }}
          onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; e.currentTarget.style.color = NAVY.textMuted }}
        >
          <Plus className="w-4 h-4" />
        </button>
        <button
          onClick={() => setView(view === 'history' ? 'chat' : 'history')}
          title={view === 'history' ? 'Back to chat' : 'History'}
          className={iconBtn}
          style={{ color: view === 'history' ? '#9FD2FF' : NAVY.textMuted }}
          onMouseEnter={(e) => { e.currentTarget.style.background = NAVY.hover }}
          onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent' }}
        >
          <History className="w-4 h-4" />
        </button>
      </div>

      {/* History view */}
      {view === 'history' ? (
        <CopilotHistoryView
          activeId={conversationId}
          onOpen={handleOpenConversation}
          onNew={handleNewChat}
        />
      ) : (
        <>
          {/* Thread */}
          <div ref={scrollRef} className="flex-1 min-h-0 overflow-y-auto px-3 py-3 flex flex-col gap-3 copilot-scroll">
            {resuming && (
              <div className="flex items-center justify-center py-4" style={{ color: NAVY.textMuted }}>
                <Loader2 className="w-4 h-4 animate-spin" />
              </div>
            )}
            {!resuming && messages.length === 0 && (
              <div className="flex flex-col items-center justify-center h-full text-center gap-2 px-4">
                <p className="text-[13px] font-medium" style={{ color: NAVY.textBody }}>Hi, I'm Qbit</p>
                <p className="text-[11px] leading-relaxed" style={{ color: NAVY.textMuted }}>
                  How can I help with this phone?
                </p>
              </div>
            )}

            {messages.map((m) => {
              const cameraProposal = m.proposal && isCameraProposal(m.proposal) ? m.proposal : null
              const fillProposal = m.proposal && (m.proposal as any).__kind === 'fill' ? (m.proposal as any) : null
              const hasCard = !!cameraProposal || !!fillProposal
              const isUser = m.role === 'user'
              return (
                <div
                  key={m.id}
                  className={cn(
                    'flex flex-col',
                    isUser ? 'self-end items-end max-w-[85%]' : 'self-start items-start',
                    !isUser && (hasCard ? 'w-full' : 'max-w-[88%]'),
                  )}
                >
                  <div className="w-full">
                    <div
                      className="px-3 py-2 rounded-2xl inline-block"
                      style={
                        isUser
                          ? { background: 'linear-gradient(135deg, #1B4DD1, #2F6BE0)', color: '#FFFFFF', borderBottomRightRadius: 5 }
                          : { background: 'rgba(255,255,255,0.08)', color: NAVY.textBody, borderBottomLeftRadius: 5 }
                      }
                    >
                      {m.pending ? (
                        <div className="flex items-center gap-2" style={{ color: NAVY.textMuted }}>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          <span className="text-[12px]">Thinking…</span>
                        </div>
                      ) : m.error ? (
                        <div className="flex items-start gap-1.5" style={{ color: '#FF8A8A' }}>
                          <AlertCircle className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />
                          <span className="text-[12px]">{m.error}</span>
                        </div>
                      ) : (
                        <MessageBody content={m.content} />
                      )}
                    </div>
                    {cameraProposal && <CopilotProposalCard proposal={cameraProposal} />}
                    {fillProposal && <CopilotFillCard proposal={fillProposal} />}
                  </div>
                </div>
              )
            })}
          </div>

          {/* Mode pills + composer */}
          <div className="p-2 flex-shrink-0" style={{ background: 'transparent' }}>
            <div className="flex items-center gap-1 mb-2 px-0.5">
              {([
                { id: 'general', label: 'General' },
                { id: 'camera',  label: 'Camera' },
                { id: 'ai',      label: 'AI' },
              ] as const).map((m) => {
                const active = mode === m.id
                return (
                  <button
                    key={m.id}
                    onClick={() => setMode(m.id)}
                    className="text-[11px] font-medium px-2.5 py-1 rounded-full transition-colors"
                    style={
                      active
                        ? { background: 'linear-gradient(135deg, #1B4DD1, #3BB3FF)', color: '#fff' }
                        : { background: 'rgba(255,255,255,0.06)', color: NAVY.textMuted, border: `1px solid ${NAVY.borderSoft}` }
                    }
                  >
                    {m.label}
                  </button>
                )
              })}
              {mode !== 'general' && (
                <span className="text-[10px] ml-1" style={{ color: NAVY.textFaint }}>
                  {mode === 'camera' ? 'classifying camera features' : 'classifying AI features'}
                </span>
              )}
            </div>
            <div className="flex items-end gap-2">
              <textarea
                ref={inputRef}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={handleKeyDown}
                rows={1}
                placeholder={
                  mode === 'camera' ? 'Camera feature(s) to classify…'
                  : mode === 'ai'   ? 'AI feature(s) to classify…'
                  : 'Ask Qbit, or paste camera features…'
                }
                className="flex-1 resize-none max-h-48 px-3 py-2 rounded-lg text-[13px] focus:outline-none copilot-scroll"
                style={{ background: 'rgba(0,0,0,0.22)', border: `1px solid ${NAVY.border}`, color: NAVY.textBody, height: LINE_HEIGHT, minHeight: LINE_HEIGHT, lineHeight: '1.4', overflowY: 'auto' }}
                onFocus={(e) => { e.currentTarget.style.borderColor = 'rgba(91,184,255,0.45)' }}
                onBlur={(e) => { e.currentTarget.style.borderColor = NAVY.border }}
              />
              <button
                onClick={handleSend}
                disabled={!input.trim() || busy}
                className="flex items-center justify-center w-9 h-9 rounded-lg flex-shrink-0 transition-opacity"
                style={
                  input.trim() && !busy
                    ? { background: 'linear-gradient(135deg, #1B4DD1, #3BB3FF)', color: '#fff' }
                    : { background: 'rgba(255,255,255,0.06)', color: NAVY.textFaint, border: `1px solid ${NAVY.borderSoft}`, cursor: 'not-allowed' }
                }
              >
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
              </button>
            </div>
          </div>
        </>
      )}

      {/* Scoped scrollbar styling */}
      <style>{`
        .copilot-scroll::-webkit-scrollbar { width: 7px; height: 7px; }
        .copilot-scroll::-webkit-scrollbar-track { background: transparent; }
        .copilot-scroll::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.14); border-radius: 4px; }
        .copilot-scroll::-webkit-scrollbar-thumb:hover { background: rgba(255,255,255,0.24); }
      `}</style>
    </div>
  )
}

'use client'

import { useEffect, useRef, useState, type RefObject } from 'react'
import Link from 'next/link'
import Image from 'next/image'
import {
  Loader2, Send, Sparkles, ArrowRight, RotateCcw, Package, Info, ChevronDown, Check,
  Filter, Database, Search, ListOrdered, FileText, MessageSquare,
  Zap, Layers, Brain, Lock,
} from 'lucide-react'
import { userApi, streamSse, UserApiError } from '@/lib/userApi'
import type {
  ConversationStart, TurnResponse, QuestionCard as QCard,
  BuyerProfile, RecommendResponse, ShortlistItem, QaResponse,
  HistoryReopenResponse, ChatMode,
} from '@/lib/types'
import { LandingNavbar } from '@/components/landing/LandingNavbar'
import { ChatHistorySidebar } from '@/components/auth/ChatHistorySidebar'
import { useAuthStore, setAnonSession } from '@/store/authStore'
import { useRouter } from 'next/navigation'
import { PanelLeft } from 'lucide-react'
import { cn } from '@/lib/utils'
import dynamic from 'next/dynamic'

// Debug-only side panel. Code-split via next/dynamic (ssr:false) so its JS is
// pulled only when the debug column actually renders (xl screens with a
// profile), keeping it out of the initial /find bundle for everyone else.
const ProfileDebugPanel = dynamic(
  () => import('@/components/find/ProfileDebugPanel'),
  { ssr: false },
)

// A single bubble in the chat stream.
interface ChatMsg {
  id: string
  role: 'assistant' | 'user'
  text: string
  animate?: boolean   // assistant messages typed out char-by-char when true
}

type Phase = 'funnel' | 'recommending' | 'results' | 'qa'

let _mid = 0
const mkId = () => `m${++_mid}`

// ── Session persistence ───────────────────────────────────────────────────────
// The whole conversation lives in component state, which is wiped when the page
// unmounts (e.g. tapping a result card to view its spec page, then navigating
// back). To keep the chat intact across in-app navigation and reloads, we mirror
// the session into sessionStorage. sessionStorage (not localStorage) is the right
// scope: it survives navigation + reload but clears when the tab/app is closed,
// matching "stay unless I restart or close the app". `restart()` clears it.
const SESSION_KEY = 'transistor.find.session.v1'

interface PersistedSession {
  conversationId: string | null
  mode: ChatMode
  messages: ChatMsg[]
  profile: BuyerProfile | null
  card: QCard | null
  phase: Phase
  signal: number
  readyToRecommend: boolean
  shortlist: ShortlistItem[]
  recoMode: string | null
  qaNotice: string | null
  // Bumped past the highest message id so newly-created bubbles never collide
  // with restored ones.
  midCounter: number
}

function loadSession(): PersistedSession | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.sessionStorage.getItem(SESSION_KEY)
    if (!raw) return null
    return JSON.parse(raw) as PersistedSession
  } catch {
    return null
  }
}

function clearSession() {
  if (typeof window === 'undefined') return
  try { window.sessionStorage.removeItem(SESSION_KEY) } catch { /* ignore */ }
}

// ── Recommendation pipeline stages (SSE contract from /recommend/stream) ──────
// Order MUST match the backend orchestrator's yielded stage names. Each row is
// what the live tracker shows while the engine runs (log-driven, no DB).
const RECO_STAGES: Array<{ id: string; label: string; icon: any }> = [
  { id: 'applying_filters',    label: 'Applying hard filters',     icon: Filter },
  { id: 'fetching_data',       label: 'Fetching data',             icon: Database },
  { id: 'finding_matches',     label: 'Finding matches',           icon: Search },
  { id: 'reranking',           label: 'Reranking candidates',      icon: ListOrdered },
  { id: 'getting_specs',       label: 'Getting specs',             icon: FileText },
  { id: 'generating_response', label: 'Generating response',       icon: MessageSquare },
]
const RECO_STAGE_IDS = RECO_STAGES.map((s) => s.id)

// Intro greeting variants. Each of the 4 bubbles keeps the SAME structure and
// key words (greeting+identity → purpose → the offer → prompt) but varies the
// wording so the opener doesn't feel like a fixed, canned script every time.
const INTRO_GREETING = [
  'Hi there! 👋 I’m Qbit, your personal phone-finding assistant.',
  'Hey! 👋 I’m Qbit — your personal phone-finding assistant.',
  'Hello! 👋 I’m Qbit, here to help you find the right phone.',
  'Hi! 👋 Qbit here — your personal phone-finding assistant.',
]
const INTRO_PURPOSE = [
  'My job is to understand what you need and build your “Ideal Phone” profile, then match it against real phones to find your best options.',
  'What I do is learn what you’re after, build your “Ideal Phone” profile, and match it against real phones to find your best picks.',
  'I’ll work out what you need, put together your “Ideal Phone” profile, and match it against real phones to surface your best options.',
  'My role is to figure out what matters to you, shape your “Ideal Phone” profile, then match it against real phones for the best fits.',
]
const INTRO_OFFER = [
  'If you already know what you want, just tell me below. If not, no worries — I’ll ask you a few quick questions and we’ll build your profile together.',
  'Already know what you’re looking for? Just tell me below. If not, no problem — I’ll ask a few quick questions and we’ll build your profile together.',
  'If you’ve got something in mind, tell me below. If not, that’s fine — I’ll ask you a few quick questions and we’ll build the profile together.',
  'Know what you want already? Tell me below. Not sure yet? No worries — I’ll ask a few quick questions and we’ll figure it out together.',
]
const pick = <T,>(arr: T[]): T => arr[Math.floor(Math.random() * arr.length)]

// Derive the initial buffered selection for a freshly-arrived card. For grouped
// cards, any group carrying a `preselected_option` (e.g. battery capacity the
// opener already stated) is seeded as a "groupId:optionId" token so it renders
// already-chosen; the user can still change it. Non-grouped cards start empty.
function seedSelection(card: QCard | null): string[] {
  if (!card || !card.grouped || !card.groups) return []
  const tokens: string[] = []
  for (const g of card.groups) {
    if (g.preselected_option) tokens.push(`${g.group_id}:${g.preselected_option}`)
  }
  return tokens
}

export default function FindPage() {
  const status = useAuthStore((s) => s.status)

  // /find is open to everyone now: the mode system gates access PER MODE, not at
  // the page. Fast works fully anonymously; Standard/Thinking enforce their caps
  // inside the backend and surface a sign-in prompt only where actually needed
  // (e.g. the locked Thinking card, or a cap downgrade). So the only gate here is
  // the brief auth-resolving loader — after that, everyone reaches the mode picker.
  if (status === 'loading') {
    return (
      <div className="lp-scene h-screen flex flex-col">
        <LandingNavbar app />
        <div className="flex-1 flex items-center justify-center text-[var(--color-text-muted)]">
          <Loader2 className="w-5 h-5 animate-spin" />
        </div>
      </div>
    )
  }
  return <FindChat />
}

function FindChat() {
  const authStatus = useAuthStore((s) => s.status)
  const [conversationId, setConversationId] = useState<string | null>(null)
  const [messages, setMessages] = useState<ChatMsg[]>([])
  const [card, setCard] = useState<QCard | null>(null)
  const [profile, setProfile] = useState<BuyerProfile | null>(null)
  const [phase, setPhase] = useState<Phase>('funnel')
  const [signal, setSignal] = useState(0)
  const [readyToRecommend, setReadyToRecommend] = useState(false)

  const [customText, setCustomText] = useState('')
  const [busy, setBusy] = useState(false)
  const [booting, setBooting] = useState(true)
  const [error, setError] = useState<string | null>(null)

  // Mode system (Fast / Standard / Thinking). The user picks a mode via the
  // inline toggle in the composer BEFORE sending their first message. We don't
  // create the backend conversation until that first send, so the mode stays
  // changeable until then; `/start` stamps it and it's immutable thereafter.
  //   - selectedMode: the pre-chat choice (editable until the first message).
  //   - activeMode:    the locked mode of the live conversation (set on /start).
  // While no conversation exists, the composer toggle drives selectedMode; once
  // a conversation exists, the toggle is disabled and shows activeMode.
  const [selectedMode, setSelectedMode] = useState<ChatMode>('standard')
  const [activeMode, setActiveMode] = useState<ChatMode | null>(null)
  const [downgradeNotice, setDowngradeNotice] = useState<string | null>(null)

  // Buffered option selection for the current question card (select-then-confirm).
  // Lifted to the parent so the always-present bottom input can coexist with it.
  const [selected, setSelected] = useState<string[]>([])

  // Results
  const [shortlist, setShortlist] = useState<ShortlistItem[]>([])
  const [recoMode, setRecoMode] = useState<string | null>(null)
  // Latest shortlist mirrored into a ref, so the SSE handler can read phone
  // names synchronously without nesting setState calls.
  const shortlistRef = useRef<ShortlistItem[]>([])
  useEffect(() => { shortlistRef.current = shortlist }, [shortlist])

  // Live recommendation progress (SSE). `recoSeen` is the set of stage ids that
  // have started (in backend arrival order); `recoActive` is the latest one.
  const [recoSeen, setRecoSeen] = useState<string[]>([])
  const [recoActive, setRecoActive] = useState<string | null>(null)
  const [recoDone, setRecoDone] = useState(false)

  // Q&A
  const [qaInput, setQaInput] = useState('')
  const [qaNotice, setQaNotice] = useState<string | null>(null)

  // History drawer (hidden by default). Two ways to open:
  //   - HOVER the left-edge rail  → opens; leaving closes after a ~2s delay
  //     (so the pointer can travel to it without it slamming shut / flickering).
  //   - CLICK the rail            → PINS it open persistently until the user
  //     clicks outside the drawer.
  // Explicit actions always win over the hover timer: opening a chat closes the
  // drawer immediately (and cancels any pending hover-close), and click-to-pin
  // overrides a pending hover-close.
  const [historyOpen, setHistoryOpen] = useState(false)   // is the drawer visible right now
  const [historyPinned, setHistoryPinned] = useState(false) // click-opened (stays until outside click)
  const [historyRefresh, setHistoryRefresh] = useState(0)
  const historyCloseTimer = useRef<number | null>(null)
  const historyDrawerRef = useRef<HTMLDivElement>(null)

  function cancelHistoryClose() {
    if (historyCloseTimer.current !== null) {
      window.clearTimeout(historyCloseTimer.current)
      historyCloseTimer.current = null
    }
  }
  // Hover-open: show immediately, cancel any pending close.
  function hoverOpenHistory() {
    cancelHistoryClose()
    setHistoryOpen(true)
  }
  // Hover-close: only when NOT pinned. Closes instantly on leave (no grace
  // delay) — the pointer either is over the rail/drawer or it isn't.
  function hoverCloseHistory() {
    if (historyPinned) return
    cancelHistoryClose()
    setHistoryOpen(false)
  }
  // Click the rail: pin it open (or, if already pinned, unpin+close as a toggle).
  function togglePinHistory() {
    cancelHistoryClose()
    if (historyPinned) {
      setHistoryPinned(false)
      setHistoryOpen(false)
    } else {
      setHistoryPinned(true)
      setHistoryOpen(true)
    }
  }
  // Fully close (used when opening a chat): unpin + hide, cancel timers.
  function closeHistoryNow() {
    cancelHistoryClose()
    setHistoryPinned(false)
    setHistoryOpen(false)
  }

  // Click-outside closes a PINNED drawer. (Unpinned drawers close on hover-out.)
  useEffect(() => {
    if (!historyPinned) return
    function onDocClick(e: MouseEvent) {
      if (historyDrawerRef.current && !historyDrawerRef.current.contains(e.target as Node)) {
        setHistoryPinned(false)
        setHistoryOpen(false)
      }
    }
    document.addEventListener('mousedown', onDocClick)
    return () => document.removeEventListener('mousedown', onDocClick)
  }, [historyPinned])

  // Clean up any pending hover-close timer on unmount.
  useEffect(() => () => cancelHistoryClose(), [])
  const router = useRouter()

  const streamRef = useRef<HTMLDivElement>(null)
  const composerRef = useRef<HTMLInputElement>(null)

  // Auto-scroll the chat stream as it grows.
  useEffect(() => {
    streamRef.current?.scrollTo({ top: streamRef.current.scrollHeight, behavior: 'smooth' })
  }, [messages, card, shortlist, busy])

  // Boot: restore a saved session if one exists (e.g. returning from a phone's
  // spec page), otherwise start a fresh conversation. This is what keeps the
  // chat intact across in-app navigation until the user restarts or closes.
  const hydratedRef = useRef(false)
  useEffect(() => {
    let cancelled = false

    const saved = loadSession()
    if (saved && saved.conversationId) {
      // Restore prior state. Messages are shown instantly (animate stripped) so
      // we don't re-type the whole history on return.
      _mid = Math.max(_mid, saved.midCounter ?? 0)
      setConversationId(saved.conversationId)
      setActiveMode(saved.mode ?? 'standard')
      setSelectedMode(saved.mode ?? 'standard')
      setMessages((saved.messages ?? []).map((m) => ({ ...m, animate: false })))
      setProfile(saved.profile ?? null)
      setCard(saved.card ?? null)
      setPhase(saved.phase ?? 'funnel')
      setSignal(saved.signal ?? 0)
      setReadyToRecommend(saved.readyToRecommend ?? false)
      setShortlist(saved.shortlist ?? [])
      shortlistRef.current = saved.shortlist ?? []
      setRecoMode(saved.recoMode ?? null)
      setQaNotice(saved.qaNotice ?? null)
      hydratedRef.current = true
      setBooting(false)
      return
    }

    // No saved session: show the intro greeting + composer immediately, but do
    // NOT create the backend conversation yet. The mode toggle in the composer
    // stays editable until the user sends their first message — that first send
    // is what calls /start (stamping the chosen mode) and locks it. This is how
    // the mode lives "by the input" while still honouring the backend's
    // immutability rule.
    setMessages([
      { id: mkId(), role: 'assistant', text: pick(INTRO_GREETING) },
      { id: mkId(), role: 'assistant', text: pick(INTRO_PURPOSE) },
      { id: mkId(), role: 'assistant', text: pick(INTRO_OFFER) },
    ])
    hydratedRef.current = true
    setBooting(false)
    return () => { cancelled = true }
  }, [])

  // Lazily create the conversation in the currently-selected mode, on the first
  // user action. Returns the new conversation_id (or null on failure). Safe to
  // call when a conversation already exists (returns it unchanged). This is the
  // single place /start is called, so the mode is locked exactly once.
  async function ensureConversation(): Promise<string | null> {
    if (conversationId) return conversationId
    try {
      const start = await userApi<ConversationStart>('/conversation/start', {
        method: 'POST',
        body: { mode: selectedMode },
      })
      if (start.session_uuid) setAnonSession(start.session_uuid)
      setConversationId(start.conversation_id)
      setActiveMode(start.mode)
      setSelectedMode(start.mode)
      if (start.downgraded && start.mode_message) setDowngradeNotice(start.mode_message)
      setHistoryRefresh((k) => k + 1)
      return start.conversation_id
    } catch (e: any) {
      if (!handleAuthError(e)) setError(e?.message ?? 'Failed to start a conversation.')
      return null
    }
  }

  // Persist the session whenever meaningful state changes. We only start saving
  // after the initial hydrate/boot has completed (hydratedRef), so we never
  // overwrite a restored session with empty initial state. Transient flags
  // (busy, error, live SSE progress) are intentionally NOT persisted. The write
  // is debounced so token-by-token streaming doesn't hammer sessionStorage.
  useEffect(() => {
    if (!hydratedRef.current || !conversationId) return
    if (typeof window === 'undefined') return
    const id = window.setTimeout(() => {
      const payload: PersistedSession = {
        conversationId,
        mode: activeMode ?? 'standard',
        messages,
        profile,
        card,
        phase: phase === 'recommending' ? 'funnel' : phase, // never persist the transient "recommending" phase
        signal,
        readyToRecommend,
        shortlist,
        recoMode,
        qaNotice,
        midCounter: _mid,
      }
      try { window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(payload)) } catch { /* quota / serialize errors are non-fatal */ }
    }, 250)
    return () => window.clearTimeout(id)
  }, [conversationId, activeMode, messages, profile, card, phase, signal, readyToRecommend, shortlist, recoMode, qaNotice])

  function pushMessage(role: 'assistant' | 'user', text: string, animate = false) {
    setMessages((prev) => [...prev, { id: mkId(), role, text, animate: role === 'assistant' && animate }])
  }

  // Create an empty assistant bubble for streaming and return its id. The bubble
  // renders deltas as they arrive (animate=false: we append raw, not typewriter).
  function startStreamingMessage(): string {
    const id = mkId()
    setMessages((prev) => [...prev, { id, role: 'assistant', text: '', animate: false }])
    return id
  }

  // Append a text delta to an existing (streaming) bubble.
  function appendToMessage(id: string, delta: string) {
    setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, text: m.text + delta } : m)))
  }

  function applyTurn(res: TurnResponse) {
    setProfile(res.profile)
    setSignal(res.signal_score)
    // A turn changes this conversation's title/recency — refresh the history list.
    setHistoryRefresh((k) => k + 1)
    // Seed the buffered selection from any backend pre-selection (e.g. battery
    // capacity captured from the open query) so the card shows it already chosen.
    setSelected(seedSelection(res.question_card))
    setCustomText('')      // clear the bottom input

    if (res.acknowledgement) {
      pushMessage('assistant', res.acknowledgement, true)
      // Hold the question card / ready-CTA back until the acknowledgement has
      // finished typing, so options don't pop in over a still-streaming reply.
      // Estimate the typewriter duration (must match ChatBubble: 22ms/char,
      // stepping 2-3 chars on longer text) and reveal the card just after.
      const t = res.acknowledgement
      const step = t.length > 220 ? 3 : t.length > 120 ? 2 : 1
      const typingMs = Math.ceil(t.length / step) * 22 + 120
      setCard(null)               // hide previous card while the reply types
      setReadyToRecommend(false)  // and hold the CTA back too
      window.setTimeout(() => {
        setCard(res.question_card)
        setReadyToRecommend(res.ready_to_recommend)
        setSelected(seedSelection(res.question_card))
        // Fast mode: no CTA, no interview — the single opener IS the request.
        // Auto-trigger the recommendation the moment the ack finishes typing.
        if (activeMode === 'fast' && res.ready_to_recommend) {
          runRecommend()
        }
      }, typingMs)
    } else {
      setCard(res.question_card)
      setReadyToRecommend(res.ready_to_recommend)
      if (activeMode === 'fast' && res.ready_to_recommend) {
        runRecommend()
      }
    }
  }

  // Confirm the buffered option selection for the current card (single, multi,
  // or grouped). For grouped cards, `selected` holds "groupId:optionId" tokens
  // (one per group); we unpack them into a group_answers map.
  function confirmCard() {
    if (!card || busy) return
    if (card.grouped) {
      const groups = card.groups ?? []
      // Require exactly one pick per group before sending.
      const picks: Record<string, string> = {}
      for (const tok of selected) {
        const [gid, oid] = tok.split(':')
        if (gid && oid) picks[gid] = oid
      }
      if (groups.some((g) => !picks[g.group_id])) return
      const labels = groups
        .map((g) => g.options.find((o) => o.id === picks[g.group_id])?.label)
        .filter(Boolean) as string[]
      answerGroups(picks, labels.join(' · '))
      return
    }
    if (selected.length === 0) return
    const labels = selected
      .map((id) => card.options.find((o) => o.id === id)?.label)
      .filter(Boolean) as string[]
    if (card.multi_select) {
      answerOptions(selected, labels.join(', '))
    } else {
      answerOption(selected[0], labels[0] ?? selected[0])
    }
  }

  // The very first turn is the open-query (free text). Afterwards, turns are
  // follow_ups tied to the active question card.
  const isOpenQueryStage = !profile?.open_query_text

  // ── Bottom input bar behaviour ─────────────────────────────────────────
  // The text input is ALWAYS visible AND active during the funnel and results.
  // What sending does depends on context:
  //   - open-query stage       → sends the free-text opener
  //   - results / qa phase      → sends a Q&A message
  //   - active card             → sends a free-text message that the BACKEND
  //                               routes (question / requirement / answer). This
  //                               lets the user ask an aside ("what's LTPO?"),
  //                               state a new requirement, or answer in prose —
  //                               without being boxed into only tapping chips.
  //   - no card, not results    → sends the opener
  const isResultsPhase = phase === 'results' || phase === 'qa'
  const cardAllowsCustom = !!card?.allow_custom
  // Always active now (the funnel chat is never closed); only busy disables it.
  const bottomInputActive = true

  const bottomValue = isResultsPhase ? qaInput : customText
  const setBottomValue = isResultsPhase ? setQaInput : setCustomText

  function bottomPlaceholder(): string {
    if (isResultsPhase) return 'Ask about these phones… e.g. which has the better camera?'
    if (isOpenQueryStage || !card) return 'e.g. a phone with a great camera under ₹30,000…'
    // A question card is showing. The bottom input stays open for asides, new
    // requirements, or (when the card allows it) a typed answer — the backend
    // routes whatever is sent. Keep the placeholder accurate to what THIS card
    // permits so it never invites a typed answer the card can't take.
    if (cardAllowsCustom) {
      return card?.custom_placeholder
        ? `Type your own answer, ask a question, e.g. ${card.custom_placeholder}`
        : 'Type your own answer, or ask me anything…'
    }
    // Option-only card: a typed answer isn't accepted here, but the user can
    // still ask Qbit anything or add a requirement (the backend routes it). The
    // card itself already implies "tap an option", so the input speaks to its
    // OTHER job instead of repeating that.
    return 'Ask Qbit anything — or add a requirement…'
  }

  function sendBottomBar() {
    if (busy) return
    if (isResultsPhase) { sendQa(); return }
    if (isOpenQueryStage || !card) { sendOpenQuery(); return }
    // A card is showing. If the question explicitly allows a custom answer AND
    // the user tapped the "type my own" chip path, send it as a direct custom
    // answer; otherwise route through the backend's mid-funnel intent router so
    // asides/questions don't pollute the profile.
    sendFreeText()
  }

  async function sendOpenQuery() {
    const text = customText.trim()
    if (!text || busy) return
    setBusy(true); setError(null)
    // Lazily create the conversation on this first send, stamping the mode the
    // user chose in the composer toggle. From here on the mode is locked.
    const cid = await ensureConversation()
    if (!cid) { setBusy(false); return }  // start failed (error/redirect already handled)
    pushMessage('user', text)
    setCustomText('')
    try {
      const res = await userApi<TurnResponse>('/conversation/turn', {
        method: 'POST',
        body: { conversation_id: cid, turn_type: 'open_query', custom_text: text },
      })
      applyTurn(res)
    } catch (e: any) {
      setError(e?.detail?.detail ?? e?.message ?? 'Something went wrong.')
    } finally {
      setBusy(false)
    }
  }

  async function answerOption(optionId: string, label: string) {
    if (!conversationId || !card || busy) return
    setBusy(true); setError(null)
    // Record the question in the stream so the transcript reads Q → A, then the
    // user's chosen answer. (The card itself disappears once answered.)
    pushMessage('assistant', card.text)
    pushMessage('user', label)
    const questionId = card.question_id
    setCard(null)
    try {
      const res = await userApi<TurnResponse>('/conversation/turn', {
        method: 'POST',
        body: {
          conversation_id: conversationId,
          turn_type: 'follow_up',
          question_id: questionId,
          answer_option: optionId,
        },
      })
      applyTurn(res)
    } catch (e: any) {
      setError(e?.detail?.detail ?? e?.message ?? 'Something went wrong.')
    } finally {
      setBusy(false)
    }
  }

  // Multi-select confirm (e.g. brand): send a list of selected option ids.
  async function answerOptions(optionIds: string[], label: string) {
    if (!conversationId || !card || busy || optionIds.length === 0) return
    setBusy(true); setError(null)
    pushMessage('assistant', card.text)
    pushMessage('user', label)
    const questionId = card.question_id
    setCard(null)
    try {
      const res = await userApi<TurnResponse>('/conversation/turn', {
        method: 'POST',
        body: {
          conversation_id: conversationId,
          turn_type: 'follow_up',
          question_id: questionId,
          answer_options: optionIds,
        },
      })
      applyTurn(res)
    } catch (e: any) {
      setError(e?.detail?.detail ?? e?.message ?? 'Something went wrong.')
    } finally {
      setBusy(false)
    }
  }

  // Grouped confirm (e.g. battery): send a group_answers map { group_id:
  // option_id }, one pick per group. Counts as a single follow_up turn.
  async function answerGroups(picks: Record<string, string>, label: string) {
    if (!conversationId || !card || busy || Object.keys(picks).length === 0) return
    setBusy(true); setError(null)
    pushMessage('assistant', card.text)
    pushMessage('user', label)
    const questionId = card.question_id
    setCard(null)
    try {
      const res = await userApi<TurnResponse>('/conversation/turn', {
        method: 'POST',
        body: {
          conversation_id: conversationId,
          turn_type: 'follow_up',
          question_id: questionId,
          group_answers: picks,
        },
      })
      applyTurn(res)
    } catch (e: any) {
      setError(e?.detail?.detail ?? e?.message ?? 'Something went wrong.')
    } finally {
      setBusy(false)
    }
  }

  async function answerCustom() {
    const text = customText.trim()
    if (!text || !conversationId || !card || busy) return
    await submitCustomAnswer(text)
    setCustomText('')
  }

  // Send a custom (free-text) answer that is bound to the CURRENT question card.
  // Used by the card's inline "type my own" field (text passed directly) and by
  // answerCustom (text from the bottom bar). Goes through the follow_up turn with
  // answer_option='custom', so it's applied as the card's answer — NOT routed by
  // the mid-funnel intent router (that's what the bottom Ask-Qbit bar is for).
  async function submitCustomAnswer(text: string) {
    const t = text.trim()
    if (!t || !conversationId || !card || busy) return
    setBusy(true); setError(null)
    pushMessage('assistant', card.text)
    pushMessage('user', t)
    const questionId = card.question_id
    setCard(null)
    try {
      const res = await userApi<TurnResponse>('/conversation/turn', {
        method: 'POST',
        body: {
          conversation_id: conversationId,
          turn_type: 'follow_up',
          question_id: questionId,
          answer_option: 'custom',
          custom_text: t,
        },
      })
      applyTurn(res)
    } catch (e: any) {
      setError(e?.detail?.detail ?? e?.message ?? 'Something went wrong.')
    } finally {
      setBusy(false)
    }
  }

  // Free-text typed while a question card is showing. The BACKEND routes it:
  //   question    → answers the aside, profile untouched, same card re-shown
  //   requirement → parses the new preference into the profile, funnel continues
  //   answer      → treats it as a prose answer to the current card
  // We DON'T echo the card text here (the card stays visible for a 'question'
  // route), only the user's message; applyTurn then reconciles the next card.
  async function sendFreeText() {
    const text = customText.trim()
    if (!text || !conversationId || busy) return
    setBusy(true); setError(null)
    pushMessage('user', text)
    setCustomText('')
    const questionId = card?.question_id ?? null
    // Keep the card visible while we wait — a 'question' route will re-show it,
    // and applyTurn replaces it for requirement/answer routes anyway.
    try {
      const res = await userApi<TurnResponse>('/conversation/turn', {
        method: 'POST',
        body: {
          conversation_id: conversationId,
          turn_type: 'free_text',
          question_id: questionId,
          custom_text: text,
        },
      })
      applyTurn(res)
    } catch (e: any) {
      setError(e?.detail?.detail ?? e?.message ?? 'Something went wrong.')
    } finally {
      setBusy(false)
    }
  }

  async function runRecommend() {
    if (!conversationId || busy) return
    setBusy(true); setError(null); setPhase('recommending')
    // Reset the live tracker + results.
    setRecoSeen([]); setRecoActive(null); setRecoDone(false)
    setShortlist([])

    // Maps a phone's model_id to the streaming chat bubble showing its paragraph.
    const phoneMsgId = new Map<number, string>()
    let cardsShown = false
    let streamError: string | null = null

    try {
      await streamSse('/recommend/stream', { conversation_id: conversationId }, {
        onEvent: (event, data) => {
          if (event === 'stage' && data?.stage) {
            const stage = data.stage as string
            setRecoActive(stage)
            setRecoSeen((prev) => (prev.includes(stage) ? prev : [...prev, stage]))

          } else if (event === 'cards') {
            // Cards are ready — render them on the right rail IMMEDIATELY and
            // switch to results, while explanations stream in next.
            const sl = (data?.shortlist ?? []) as ShortlistItem[]
            cardsShown = true
            setRecoActive(null)
            setRecoDone(true)
            shortlistRef.current = sl
            setShortlist(sl)
            setRecoMode(data?.mode ?? null)
            setPhase('results')
            setHistoryRefresh((k) => k + 1)  // reco landed — list now shows "Has results"
            if (sl.length === 0) {
              pushMessage('assistant', 'I couldn’t find a confident match with those criteria. Try widening the budget or brand.', true)
            } else {
              pushMessage('assistant', `Here ${sl.length === 1 ? 'is' : 'are'} my top ${sl.length} for you — the card${sl.length === 1 ? '' : 's'} are on the right. Here’s why ${sl.length === 1 ? 'it fits' : 'each one fits'}:`, true)
            }

          } else if (event === 'explain_start') {
            // Begin a fresh streaming bubble for this phone, prefixed with its name.
            const mid = data?.model_id as number
            const phone = shortlistRef.current.find((p) => p.model_id === mid)
            const id = startStreamingMessage()
            phoneMsgId.set(mid, id)
            if (phone?.model_name) {
              appendToMessage(id, `${phone.brand_name ? phone.brand_name + ' ' : ''}${phone.model_name} — `)
            }

          } else if (event === 'explain_delta') {
            const mid = data?.model_id as number
            const delta = (data?.delta ?? '') as string
            const id = phoneMsgId.get(mid)
            if (id && delta) appendToMessage(id, delta)

          } else if (event === 'explain_done') {
            const mid = data?.model_id as number
            const text = (data?.text ?? '') as string
            // Persist the final explanation onto the card too.
            shortlistRef.current = shortlistRef.current.map((p) => (p.model_id === mid ? { ...p, explanation: text } : p))
            setShortlist((prev) => prev.map((p) => (p.model_id === mid ? { ...p, explanation: text } : p)))

          } else if (event === 'done') {
            // Terminal frame — reconcile final shortlist (explanations + any
            // server-side fields) in case a stream delta was missed.
            const res = data as RecommendResponse
            if (Array.isArray(res?.shortlist) && res.shortlist.length > 0) {
              shortlistRef.current = res.shortlist
              setShortlist(res.shortlist)
            }
            setPhase('results')

          } else if (event === 'error') {
            streamError = data?.detail ?? 'Recommendation failed.'
          }
        },
      })
      if (streamError) throw new Error(streamError)
      if (!cardsShown) {
        // Stream closed without ever delivering cards.
        throw new Error('The recommendation stream ended unexpectedly.')
      }
    } catch (e: any) {
      const detail = e instanceof UserApiError ? (e.detail as any)?.detail ?? e.message : e?.message
      // Only bounce back to the funnel if we never showed cards; otherwise keep
      // the results visible even if the explanation stream hiccuped.
      if (!cardsShown) {
        setError(detail ?? 'Recommendation failed.')
        setPhase('funnel')
      }
    } finally {
      setBusy(false)
    }
  }

  async function sendQa() {
    const text = qaInput.trim()
    if (!text || !conversationId || busy) return
    setBusy(true); setError(null); setQaNotice(null)
    pushMessage('user', text)
    setQaInput('')
    try {
      const res = await userApi<QaResponse>('/conversation/qa', {
        method: 'POST',
        body: { conversation_id: conversationId, message: text },
      })
      if (res.answer) pushMessage('assistant', res.answer, true)

      // new_search route: the backend re-ran the recommendation pipeline and
      // returned an updated shortlist. Replace the displayed cards so the new
      // matches render. (Q&A does NOT mutate the funnel profile beyond this.)
      if (res.route === 'new_search' && Array.isArray(res.shortlist)) {
        setShortlist(res.shortlist)
        if (res.mode) setRecoMode(res.mode)
        setPhase('results')
        if (res.shortlist.length === 0) {
          pushMessage('assistant', 'I couldn’t find a match with those new criteria. Try widening the budget or brand.')
        }
      }

      if (res.notice) setQaNotice(res.notice)
      if (res.action === 'force_new_conversation') {
        // The backend wants a brand-new conversation. Clear the persisted
        // session so the next load starts fresh rather than restoring this one.
        clearSession()
        setQaNotice('We’ve covered a lot — reload to begin a fresh search. Your preferences are saved.')
      }
    } catch (e: any) {
      setError(e?.detail?.detail ?? e?.message ?? 'Q&A failed.')
    } finally {
      setBusy(false)
    }
  }

  function restart() {
    // Explicit restart: drop the persisted session so we boot a fresh
    // conversation instead of restoring this one.
    clearSession()
    window.location.reload()
  }

  // If any gated call 401s (expired/invalid token), send the user to login and
  // come back to /find. Returns true if it handled a 401.
  function handleAuthError(e: unknown): boolean {
    if (e instanceof UserApiError && e.status === 401) {
      router.push('/login?next=/find')
      return true
    }
    return false
  }

  // Start a brand-new chat from the sidebar without a full page reload: clear the
  // persisted session + local state and re-show the intro, with the mode toggle
  // editable again. No /start yet — the next first send re-creates it (letting the
  // user pick a fresh mode each time, which is the point of giving them control).
  function newChat() {
    if (busy) return
    clearSession()
    setCard(null); setProfile(null); setPhase('funnel')
    setSignal(0); setReadyToRecommend(false); setShortlist([]); shortlistRef.current = []
    setRecoMode(null); setQaNotice(null); setConversationId(null)
    setActiveMode(null); setSelectedMode('standard'); setDowngradeNotice(null)
    setMessages([
      { id: mkId(), role: 'assistant', text: pick(INTRO_GREETING) },
      { id: mkId(), role: 'assistant', text: pick(INTRO_PURPOSE) },
      { id: mkId(), role: 'assistant', text: pick(INTRO_OFFER) },
    ])
  }

  // Reopen a past conversation from the history sidebar: fetch its full state
  // (messages + past shortlist, re-rendered from the stored blob — no model
  // re-run) and hydrate this page so the user can continue in it. The restored
  // state flows into the SAME component state the live chat uses, so continuing
  // (Q&A / new search) just works through the existing endpoints.
  async function openConversation(cid: string) {
    if (busy || cid === conversationId) return
    closeHistoryNow()  // opening a chat always closes the drawer (explicit action wins)
    setBusy(true); setError(null)
    try {
      const data = await userApi<HistoryReopenResponse>(`/history/me/${cid}`)
      clearSession() // the reopened chat becomes the active one; drop stale local mirror

      // Rebuild the chat transcript from persisted messages (no typewriter on
      // restore — show instantly).
      const restored: ChatMsg[] = data.messages.map((m) => ({
        id: mkId(), role: m.role, text: m.content, animate: false,
      }))

      // Latest past shortlist (if any) becomes the visible results.
      const lastReco = data.recommendations.length
        ? data.recommendations[data.recommendations.length - 1]
        : null
      const sl = lastReco?.shortlist ?? []

      // Derive the phase the UI should show. A conversation that produced results
      // opens in results/qa so the cards + Q&A bar are available.
      const serverPhase = data.conversation.phase
      const uiPhase: Phase = sl.length > 0
        ? (serverPhase === 'qa' ? 'qa' : 'results')
        : 'funnel'

      setConversationId(cid)
      setActiveMode(data.conversation.mode ?? 'standard')
      setMessages(restored)
      setProfile(data.profile ?? null)
      setSignal(data.profile?.signal_score ?? 0)
      setShortlist(sl); shortlistRef.current = sl
      setRecoMode(lastReco?.mode ?? null)
      setPhase(uiPhase)
      // In results/qa there's no active question card or funnel CTA.
      setCard(null)
      setReadyToRecommend(serverPhase === 'recommendation')
      setQaNotice(null)
      setError(null)
      // Scroll to newest.
      window.requestAnimationFrame(() =>
        streamRef.current?.scrollTo({ top: streamRef.current.scrollHeight }),
      )
    } catch (e: any) {
      if (!handleAuthError(e)) setError(e?.message ?? 'Could not open that chat.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="lp-scene h-screen flex flex-col overflow-hidden">
      <LandingNavbar app />

      <main className="relative flex-1 min-h-0 w-full max-w-[100rem] mx-auto px-4 sm:px-6 py-4 flex gap-4 justify-center">
        {/* History drawer — hidden by default, ATTACHED to its own toggle button:
            both live in ONE fixed-to-viewport-edge container that just changes
            WIDTH (collapsed = a thin icon rail flush against the true screen
            edge; expanded = the full panel), so the icon moves in and out with
            the panel rather than floating separately. Hover opens it (closes
            ~0.5s after leaving); clicking the icon pins it open until an
            outside click. Because the button is INSIDE this same ref, clicking
            it is never mistaken for an "outside" click by the pin-close logic
            below — that was the earlier double-toggle bug. */}
        <div
          ref={historyDrawerRef}
          onMouseEnter={hoverOpenHistory}
          onMouseLeave={hoverCloseHistory}
          className={cn(
            'hidden md:flex fixed left-0 top-16 bottom-4 z-40 flex-col gap-3',
            'transition-[width] duration-200 ease-out overflow-hidden',
            historyOpen ? 'w-72 xl:w-80 pl-4 pr-2' : 'w-[3.75rem] pl-3',
          )}
        >
          {/* Toggle — always rendered, pinned top-left of this container in BOTH
              states, so it visually reads as the corner of the sidebar itself. */}
          <button
            onClick={togglePinHistory}
            aria-label={historyPinned ? 'Close chat history' : 'Open chat history'}
            aria-expanded={historyOpen}
            className={cn(
              'flex-shrink-0 h-9 w-9 flex items-center justify-center rounded-lg border transition-colors',
              historyOpen
                ? 'border-[var(--lp-accent)] text-[var(--lp-ink)] bg-[var(--lp-accent-soft)]'
                : 'border-[var(--lp-line)] text-[var(--color-text-muted)] hover:text-[var(--lp-ink)] hover:border-[var(--lp-accent)] bg-[var(--color-bg-surface)]',
            )}
          >
            <PanelLeft className="w-4 h-4" />
          </button>

          {/* Panel content — fades in once the container has widened. Hidden (not
              just transparent) while collapsed so it can't be tabbed/clicked. */}
          <div className={cn(
            'flex-1 min-h-0 flex flex-col gap-3 transition-opacity duration-150',
            historyOpen ? 'opacity-100 delay-100' : 'opacity-0 pointer-events-none',
          )}>
            <div className={cn(
              'flex flex-col min-h-0 rounded-2xl border border-[var(--lp-line)] bg-[var(--color-bg-surface)] shadow-[0_12px_40px_rgba(19,49,110,0.14)] overflow-hidden',
              isResultsPhase ? 'h-1/2' : 'flex-1',
            )}>
              <ChatHistorySidebar
                activeConversationId={conversationId}
                onOpen={openConversation}
                onNew={() => { newChat(); closeHistoryNow() }}
                refreshKey={historyRefresh}
              />
            </div>
            {isResultsPhase && (
              <div className="flex-1 min-h-0 flex flex-col rounded-2xl border border-[var(--lp-line)] bg-[var(--color-bg-surface)] shadow-[0_12px_40px_rgba(19,49,110,0.14)] overflow-hidden p-3">
                <h2 className="text-[11px] uppercase tracking-widest text-[var(--color-text-disabled)] mb-2 flex-shrink-0">
                  Your matches
                </h2>
                <div className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-3 pr-0.5">
                  <ResultsList shortlist={shortlist} recoMode={recoMode} hideHeader />
                </div>
              </div>
            )}
          </div>
        </div>

        {/* ── Conversation column (always centered) ────────────────────────── */}
        <section className="flex-1 min-w-0 flex flex-col min-h-0 max-w-[60.5rem] w-full">
          {/* Header */}
          <div className="mb-3 flex items-center justify-between flex-shrink-0">
            <div>
              <h1 className="lp-serif-bold text-[28px] sm:text-[34px] leading-none tracking-[-0.02em] text-[var(--lp-ink)] flex items-center gap-2.5">
                <Sparkles className="w-6 h-6 text-[var(--lp-gold-deep)]" />
                Find my <span className="text-[var(--lp-gold-text)]">phone</span>
              </h1>
              <p className="text-[13px] text-[var(--color-text-muted)] mt-1">
                Answer a few questions and I’ll shortlist the best matches.
              </p>
            </div>
            <button
              onClick={restart}
              className="flex items-center gap-1.5 text-[12px] text-[var(--color-text-muted)] hover:text-[var(--lp-ink)] transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5" /> Restart
            </button>
          </div>

          {/* Signal progress (funnel only) */}
          {phase === 'funnel' && (
            <div className="mb-3 flex-shrink-0">
              <div className="flex items-center justify-between text-[10px] uppercase tracking-[0.12em] text-[var(--color-text-muted)] mb-1">
                <span>Building your profile</span>
                <span className="tabular-nums">{Math.min(signal, 100)}%</span>
              </div>
              <div className="h-1.5 rounded-full bg-[var(--color-bg-elevated)] overflow-hidden">
                <div
                  className="h-full rounded-full transition-all duration-500"
                  style={{
                    width: `${Math.min(signal, 100)}%`,
                    background: signal >= 90 ? 'var(--lp-gold)' : 'var(--lp-blue-deep)',
                  }}
                />
              </div>
            </div>
          )}

          {/* Chat stream — the ONLY scrolling region in the conversation column */}
          <div
            ref={streamRef}
            className="flex-1 min-h-0 overflow-y-auto lp-surface p-4 flex flex-col gap-3"
          >
            {booting && (
              <div className="flex items-center justify-center gap-2 text-[var(--color-text-muted)] py-12">
                <Loader2 className="w-4 h-4 animate-spin" />
                <span className="text-sm">Starting…</span>
              </div>
            )}

            {messages.map((m) => (
              <ChatBubble
                key={m.id}
                role={m.role}
                text={m.text}
                animate={m.animate}
                onTick={() => streamRef.current?.scrollTo({ top: streamRef.current.scrollHeight })}
              />
            ))}

            {busy && (phase === 'funnel' || phase === 'qa' || phase === 'results') && <ThinkingBubble />}

            {/* Live recommendation tracker — shown in the stream while the engine
                runs. Cards themselves render on the RIGHT rail once results land. */}
            {phase === 'recommending' && (
              <RecommendProgress seen={recoSeen} active={recoActive} done={recoDone} />
            )}
          </div>

          {/* Results inline (narrow screens only) — on lg+ these render in the
              right rail instead. Guarantees the matched cards are visible even
              when the right column is hidden. */}
          {isResultsPhase && (
            <div className="xl:hidden flex-shrink-0 mt-3 max-h-[40vh] overflow-y-auto flex flex-col gap-3">
              <ResultsList shortlist={shortlist} recoMode={recoMode} />
            </div>
          )}

          {/* ── Fixed interaction zone (does NOT scroll with the stream) ────── */}
          <div className="flex-shrink-0 pt-3 pb-2 flex flex-col gap-3">
            {error && (
              <div className="text-[12px] text-[var(--color-error)] bg-[var(--color-error)]/8 border border-[var(--color-error)]/20 rounded-lg px-3 py-2">
                {error}
              </div>
            )}
            {qaNotice && (
              <div className="text-[12px] text-[var(--color-text-muted)] bg-[var(--color-bg-elevated)] border border-[var(--color-border)] rounded-lg px-3 py-2">
                {qaNotice}
              </div>
            )}
            {downgradeNotice && (
              <div className="flex items-start gap-2 text-[12px] text-[var(--color-text-body)] bg-[var(--lp-gold-soft)] border border-[var(--lp-gold)] rounded-lg px-3 py-2">
                <Info className="w-3.5 h-3.5 flex-shrink-0 mt-0.5 text-[var(--lp-gold-deep)]" />
                <span>{downgradeNotice}</span>
              </div>
            )}

            {/* Options block — shown ABOVE the input when a question card is active */}
            {phase === 'funnel' && card && (
              <QuestionCardView
                card={card}
                busy={busy}
                selected={selected}
                setSelected={setSelected}
                onConfirm={confirmCard}
                onCustomSubmit={submitCustomAnswer}
              />
            )}

            {/* Ready-to-recommend CTA — shown above the input once the funnel is done */}
            {phase === 'funnel' && readyToRecommend && !card && (
              <button
                onClick={runRecommend}
                disabled={busy}
                className="w-full lp-btn-blue py-3 text-sm"
              >
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                Show my matches
              </button>
            )}

            {/* Always-present bottom input bar with the inline mode toggle. Shows
                from the very first render (before any conversation exists) so the
                user can pick their mode right by the input, then type. The toggle
                locks once the conversation is created. */}
            {!booting && (
              <Composer
                inputRef={composerRef}
                value={bottomValue}
                onChange={setBottomValue}
                onSend={sendBottomBar}
                busy={busy}
                disabled={!bottomInputActive}
                placeholder={bottomPlaceholder()}
                modeToggle={
                  <ModeToggle
                    selectedMode={activeMode ?? selectedMode}
                    setSelectedMode={setSelectedMode}
                    locked={conversationId !== null}
                    signedIn={authStatus === 'signed_in'}
                  />
                }
              />
            )}
          </div>
        </section>

        {/* ── Debug panel column (right) ───────────────────────────────────── */}
        {profile && (
          <aside className="hidden xl:flex flex-col w-80 flex-shrink-0 min-h-0 h-full gap-3">
            <ProfileDebugPanel
              profile={profile}
              signal={signal}
              ready={readyToRecommend}
              defaultOpen={!isResultsPhase}
              fill={!isResultsPhase}
            />
          </aside>
        )}
      </main>
    </div>
  )
}

// ── Chat bubble ───────────────────────────────────────────────────────────────
function ChatBubble({
  role, text, animate = false, onTick,
}: {
  role: 'assistant' | 'user'
  text: string
  animate?: boolean
  onTick?: () => void
}) {
  const isUser = role === 'user'
  // Typewriter: reveal assistant text character-by-character when animate=true.
  // User messages and intro lines (animate=false) render full text immediately.
  const [shown, setShown] = useState(animate ? '' : text)

  useEffect(() => {
    if (!animate) { setShown(text); return }
    // Start from empty every time this effect runs. Under React StrictMode the
    // effect runs twice on mount; restarting the interval each time (with proper
    // cleanup) is correct and still yields a visible typewriter. A module-level
    // guard would wrongly skip the animation on the second invoke.
    let i = 0
    setShown('')
    const step = text.length > 220 ? 3 : text.length > 120 ? 2 : 1
    const id = setInterval(() => {
      i += step
      if (i >= text.length) {
        setShown(text)
        clearInterval(id)
      } else {
        setShown(text.slice(0, i))
      }
      onTick?.()
    }, 22)
    return () => clearInterval(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, animate])

  const isTyping = animate && shown.length < text.length

  return (
    <div className={cn('flex', isUser ? 'justify-end' : 'justify-start')}>
      <div
        className={cn(
          'max-w-[min(82%,66ch)] px-3.5 py-2.5 rounded-2xl text-[14px] leading-relaxed whitespace-pre-wrap',
          isUser
            ? 'bg-[var(--lp-blue-deep)] text-[#FBFCFE] shadow-[0_2px_6px_rgba(19,49,110,0.20)]'
            : 'bg-[var(--color-bg-elevated)] text-[var(--color-text-body)] rounded-bl-sm',
        )}
      >
        {shown}
        {isTyping && <span className="type-caret" />}
      </div>

      <style jsx>{`
        .type-caret {
          display: inline-block;
          width: 2px;
          height: 1em;
          margin-left: 1px;
          vertical-align: text-bottom;
          background: var(--color-blue-hover);
          animation: caret-blink 0.8s steps(1) infinite;
        }
        @keyframes caret-blink { 50% { opacity: 0; } }
      `}</style>
    </div>
  )
}

// Animated "thinking" bubble shown while the assistant's LLM call is in flight.
function ThinkingBubble() {
  return (
    <div className="flex justify-start">
      <div className="flex items-center gap-1.5 px-3.5 py-2.5 rounded-2xl rounded-bl-sm bg-[var(--color-bg-elevated)]">
        <span className="think-dot" />
        <span className="think-dot" />
        <span className="think-dot" />
      </div>

      <style jsx>{`
        .think-dot {
          width: 6px;
          height: 6px;
          border-radius: 9999px;
          background: var(--color-text-muted);
          display: inline-block;
          opacity: 0.3;
          animation: think-pulse 1.1s cubic-bezier(0.22, 1, 0.36, 1) infinite;
        }
        .think-dot:nth-child(2) { animation-delay: 0.18s; }
        .think-dot:nth-child(3) { animation-delay: 0.36s; }
        /* Smooth breathing wave — scale + fade, no bounce/translate. */
        @keyframes think-pulse {
          0%, 70%, 100% { opacity: 0.3; transform: scale(0.7); }
          35%           { opacity: 1;   transform: scale(1); }
        }
        @media (prefers-reduced-motion: reduce) {
          .think-dot { animation: none; opacity: 0.55; }
        }
      `}</style>
    </div>
  )
}

// ── Question card (options + confirm; inline custom input when allowed) ──────
function QuestionCardView({
  card, busy, selected, setSelected, onConfirm, onCustomSubmit,
}: {
  card: QCard
  busy: boolean
  selected: string[]
  setSelected: (ids: string[]) => void
  onConfirm: () => void
  onCustomSubmit?: (text: string) => void
}) {
  // GROUPED card (e.g. battery): render one sub-group per group, the user picks
  // exactly one option from each. Selections are tracked in `selected` as
  // "groupId:optionId" tokens (at most one per group).
  if (card.grouped) {
    const groups = card.groups ?? []

    // Currently-selected option id within a group (or undefined).
    const pickedIn = (groupId: string): string | undefined => {
      const tok = selected.find((t) => t.startsWith(`${groupId}:`))
      return tok ? tok.split(':')[1] : undefined
    }

    function selectInGroup(groupId: string, optId: string) {
      if (busy) return
      // Drop any previous pick for this group, then add the new one (one per group).
      const others = selected.filter((t) => !t.startsWith(`${groupId}:`))
      setSelected([...others, `${groupId}:${optId}`])
    }

    const pickedCount = groups.filter((g) => pickedIn(g.group_id) !== undefined).length
    const allPicked = groups.length > 0 && pickedCount === groups.length

    return (
      <div className="lp-panel-blue p-4 fade-slide-in">
        <p className="lp-serif-bold text-[15px] leading-snug text-[var(--lp-ink)] mb-3">{card.text}</p>

        <div className="flex flex-col gap-3">
          {groups.map((group) => {
            const picked = pickedIn(group.group_id)
            return (
              <div key={group.group_id}>
                <p className="text-[11px] uppercase tracking-widest text-[var(--color-text-muted)] mb-1.5">
                  {group.label}
                </p>
                <div className="flex flex-wrap gap-2">
                  {group.options.map((opt) => {
                    const isSel = picked === opt.id
                    return (
                      <button
                        key={opt.id}
                        onClick={() => selectInGroup(group.group_id, opt.id)}
                        disabled={busy}
                        data-selected={isSel}
                        className="lp-opt text-[13px] px-3 py-2 rounded-xl disabled:opacity-50"
                      >
                        {opt.label}
                      </button>
                    )
                  })}
                </div>
              </div>
            )
          })}
        </div>

        <div className="mt-3 flex items-center justify-end gap-2">
          <span className="text-[11px] text-[var(--color-text-muted)] mr-auto">
            {pickedCount}/{groups.length} selected
          </span>
          <button
            onClick={onConfirm}
            disabled={busy || !allPicked}
            className="lp-btn-blue text-[13px] px-4 py-2"
          >
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <><Send className="w-3.5 h-3.5" /> Confirm</>}
          </button>
        </div>
      </div>
    )
  }

  const isMulti = !!card.multi_select

  // Inline custom-answer affordance: tapping the "type my own" chip reveals a
  // text field RIGHT HERE in the card (not the bottom Ask-Qbit bar), so the user
  // answers the question in place. Submitting calls onCustomSubmit, which the
  // parent routes through the proper custom-answer turn. Reset whenever the card
  // identity changes so a new question never inherits a stale open field/text.
  const [showCustom, setShowCustom] = useState(false)
  const [customDraft, setCustomDraft] = useState('')
  const customRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    setShowCustom(false)
    setCustomDraft('')
  }, [card.question_id])
  function revealCustom() {
    if (busy) return
    setShowCustom(true)
    window.requestAnimationFrame(() => customRef.current?.focus())
  }
  function submitCustom() {
    const t = customDraft.trim()
    if (!t || busy) return
    onCustomSubmit?.(t)
  }

  function toggle(optId: string) {
    if (busy) return
    if (isMulti) {
      setSelected(
        selected.includes(optId) ? selected.filter((x) => x !== optId) : [...selected, optId],
      )
    } else {
      setSelected([optId])
    }
  }

  return (
    <div className="lp-panel-blue p-4 fade-slide-in">
      <p className="lp-serif-bold text-[15px] text-[var(--lp-ink)] mb-3">{card.text}</p>
      <div className="flex flex-wrap gap-2">
        {card.options.map((opt) => {
          // Synthetic "type my own" affordance: tapping it leads the user to the
          // text input below instead of selecting a value. Rendered with a dashed
          // outline so it reads as "enter something else", not a normal choice.
          if (opt.is_custom_entry) {
            return (
              <button
                key={opt.id}
                onClick={revealCustom}
                disabled={busy}
                data-selected={showCustom}
                className="lp-opt text-[13px] px-3 py-2 rounded-xl disabled:opacity-50 flex items-center gap-1.5 border-dashed"
                style={{ borderStyle: 'dashed' }}
              >
                {opt.label}
              </button>
            )
          }
          const isSel = selected.includes(opt.id)
          return (
            <button
              key={opt.id}
              onClick={() => toggle(opt.id)}
              disabled={busy}
              data-selected={isSel}
              className="lp-opt text-[13px] px-3 py-2 rounded-xl disabled:opacity-50 flex items-center gap-1.5"
            >
              {isMulti && (
                <span className={cn(
                  'w-3.5 h-3.5 rounded-[4px] border flex items-center justify-center flex-shrink-0',
                  isSel ? 'bg-[var(--lp-accent)] border-[var(--lp-accent)]' : 'border-[var(--color-text-disabled)]',
                )}>
                  {isSel && <Check className="w-2.5 h-2.5 text-white" />}
                </span>
              )}
              {opt.label}
            </button>
          )
        })}
      </div>

      {/* Inline custom-answer field — revealed by the "type my own" chip. The user
          answers the question HERE (not the bottom Ask-Qbit bar), keeping the
          custom answer bound to this card. Enter or the arrow button submits. */}
      {showCustom && (
        <div className="mt-3 flex items-center gap-2 fade-slide-in">
          <input
            ref={customRef}
            value={customDraft}
            onChange={(e) => setCustomDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') submitCustom() }}
            placeholder={card.custom_placeholder ? `e.g. ${card.custom_placeholder}` : 'Type your answer…'}
            disabled={busy}
            className="flex-1 px-3.5 py-2.5 rounded-xl text-[13px] bg-[var(--color-bg-surface)] border border-[var(--lp-line)] text-[var(--color-text-body)] placeholder:text-[var(--color-text-disabled)] focus:outline-none focus:border-[var(--lp-accent)] focus:ring-2 focus:ring-[var(--lp-accent-soft)] disabled:opacity-50"
          />
          <button
            onClick={submitCustom}
            disabled={busy || !customDraft.trim()}
            className="w-10 h-10 flex-shrink-0 lp-btn-blue rounded-xl flex items-center justify-center"
            aria-label="Submit answer"
          >
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
          </button>
        </div>
      )}

      <div className="mt-3 flex items-center justify-end gap-2">
        {isMulti && selected.length > 0 && (
          <span className="text-[11px] text-[var(--color-text-muted)] mr-auto">
            {selected.length} selected
          </span>
        )}
        <button
          onClick={onConfirm}
          disabled={busy || selected.length === 0}
          className="lp-btn-blue text-[13px] px-4 py-2"
        >
          {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <><Send className="w-3.5 h-3.5" /> Confirm</>}
        </button>
      </div>
    </div>
  )
}

// ── Free-text composer (open query + Q&A) ─────────────────────────────────────
function Composer({
  value, onChange, onSend, busy, placeholder, disabled = false, inputRef, modeToggle,
}: {
  value: string
  onChange: (s: string) => void
  onSend: () => void
  busy: boolean
  placeholder: string
  disabled?: boolean
  inputRef?: RefObject<HTMLInputElement>
  modeToggle?: React.ReactNode
}) {
  const inactive = busy || disabled
  return (
    <div className="flex items-center gap-2 rounded-2xl border border-[var(--lp-line)] bg-[var(--color-bg-surface)] pl-1 pr-1.5 py-1 focus-within:border-[var(--lp-accent)] focus-within:ring-2 focus-within:ring-[var(--lp-accent-soft)] transition-colors">
      <input
        ref={inputRef}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && !inactive) onSend() }}
        placeholder={placeholder}
        disabled={inactive}
        className="flex-1 bg-transparent px-3.5 py-3 text-[14px] text-[var(--color-text-body)] placeholder:text-[var(--color-text-disabled)] focus:outline-none disabled:opacity-50 disabled:cursor-not-allowed"
      />
      {/* Icon-only mode toggle sits BETWEEN the input and the send button, as a
          compact cluster — the mode lives right next to where you send. */}
      {modeToggle && <div className="flex-shrink-0">{modeToggle}</div>}
      <button
        onClick={onSend}
        disabled={inactive || !value.trim()}
        className="w-11 h-11 flex-shrink-0 lp-btn-blue rounded-xl"
      >
        {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
      </button>
    </div>
  )
}

// ── Shortlist result card ─────────────────────────────────────────────────────
function RecommendProgress({
  seen, active, done,
}: {
  seen: string[]
  active: string | null
  done: boolean
}) {
  const seenSet = new Set(seen)
  return (
    <div className="lp-panel-blue p-4 max-w-[80%]">
      <div className="flex items-center gap-2 mb-3">
        <Sparkles className="w-4 h-4 text-[var(--lp-gold-deep)]" />
        <span className="lp-serif-bold text-[14px] text-[var(--lp-ink)]">
          {done ? 'Matches ready' : 'Finding your best matches…'}
        </span>
      </div>
      <div className="flex flex-col gap-2">
        {RECO_STAGES.map((stage) => {
          const isActive = !done && active === stage.id
          const isDone = done || (seenSet.has(stage.id) && active !== stage.id)
          const isPending = !isActive && !isDone
          const Icon = stage.icon
          return (
            <div
              key={stage.id}
              className={cn(
                'flex items-center gap-2.5 text-[12px] transition-colors duration-300',
                isPending && 'text-[var(--color-text-disabled)]',
                isActive && 'text-[var(--color-text-primary)]',
                isDone && 'text-[var(--color-text-body)]',
              )}
            >
              <span
                className={cn(
                  'w-5 h-5 rounded-full flex items-center justify-center flex-shrink-0 border transition-colors duration-300',
                  isDone && 'bg-[var(--lp-blue-deep)] border-[var(--lp-blue-deep)]',
                  isActive && 'border-[var(--lp-accent)]',
                  isPending && 'border-[var(--color-border)]',
                )}
              >
                {isDone ? (
                  <Check className="w-3 h-3 text-white" />
                ) : isActive ? (
                  <Loader2 className="w-3 h-3 animate-spin text-[var(--lp-accent)]" />
                ) : (
                  <Icon className="w-3 h-3 text-[var(--color-text-disabled)]" />
                )}
              </span>
              <span className={cn(isActive && 'font-medium')}>{stage.label}</span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

// Shared results list — rendered both in the right rail (lg+) and inline in the
// chat column (below lg), so the matched cards are visible on every screen size.
function ResultsList({
  shortlist, recoMode, hideHeader = false,
}: {
  shortlist: ShortlistItem[]
  recoMode: string | null
  hideHeader?: boolean
}) {
  if (shortlist.length === 0) {
    return (
      <div className="text-[12px] text-[var(--color-text-muted)] px-1 py-6 text-center">
        No confident matches yet. Try widening the budget or brand in the chat.
      </div>
    )
  }
  return (
    <>
      {shortlist[0]?.relaxation_note && (
        <div className="flex items-start gap-2 text-[11px] text-[var(--color-text-body)] bg-[var(--color-blue-primary)]/8 border border-[var(--color-blue-primary)]/20 rounded-lg px-2.5 py-2">
          <Info className="w-3.5 h-3.5 flex-shrink-0 mt-0.5 text-[var(--color-blue-primary)]" />
          <span>{shortlist[0].relaxation_note}</span>
        </div>
      )}
      {/* Header row + cold-start note are suppressed in the left rail (hideHeader)
          so the first phone card top-aligns with the chat window. */}
      {!hideHeader && (
        <div className="flex items-center justify-between px-0.5">
          <h2 className="text-[11px] uppercase tracking-widest text-[var(--color-text-disabled)]">
            Your matches
          </h2>
          <span className="text-[11px] text-[var(--color-text-muted)]">
            {shortlist.length} {shortlist.length === 1 ? 'phone' : 'phones'}
          </span>
        </div>
      )}
      {!hideHeader && recoMode === 'cold_start' && (
        <div className="flex items-start gap-2 text-[11px] text-[var(--color-text-muted)] px-0.5">
          <Info className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" />
          <span>Ranked by value &amp; recency — semantic matching warms up as the catalog grows.</span>
        </div>
      )}
      {shortlist.map((p, i) => (
        <ShortlistCard key={p.model_id} item={p} rank={i + 1} />
      ))}
    </>
  )
}

function ShortlistCard({ item, rank }: { item: ShortlistItem; rank: number }) {
  // First card opens by default; the rest start collapsed and can be expanded.
  // Cards are keyed by model_id upstream, so a fresh shortlist resets this.
  const [open, setOpen] = useState(rank === 1)
  const isTop = rank === 1

  return (
    <div
      className={cn(
        'fade-up rounded-xl border transition-all duration-200',
        isTop
          ? 'border-[var(--lp-gold)] bg-[var(--lp-gold-soft)]'
          : 'border-[rgba(27,77,209,0.25)] bg-[var(--lp-blue-soft)]',
      )}
      style={{ animationDelay: `${(rank - 1) * 70}ms` }}
    >
      {/* Header — photo + name link to the specs page; the chevron toggles detail. */}
      <div className="flex gap-3 p-3 pb-2">
        <div className="flex gap-3 min-w-0 flex-1">
          <div className="relative w-16 h-16 rounded-xl bg-[var(--color-bg-surface)] border border-[var(--lp-line)] flex items-center justify-center overflow-hidden flex-shrink-0">
            {item.image_url
              ? <Image src={item.image_url} alt={item.model_name ?? ''} fill sizes="64px" className="object-contain" />
              : <Package className="w-6 h-6 text-[var(--color-text-disabled)]" />}
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-[13px] text-[var(--color-text-muted)] leading-tight">{item.brand_name}</p>
            <p className="text-[16px] font-semibold text-[var(--lp-ink)] leading-tight">
              {item.model_name}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          aria-label={open ? 'Collapse details' : 'Expand details'}
          className="-mr-1 flex-shrink-0 w-7 h-7 flex items-center justify-center rounded-lg text-[var(--color-text-muted)] hover:text-[var(--lp-ink)] hover:bg-[var(--lp-accent-soft)] transition-colors"
        >
          <ChevronDown className={cn('w-4 h-4 transition-transform duration-200', open && 'rotate-180')} />
        </button>
      </div>

      {/* Variants (each links to the specs page) + fit warnings; shown collapsed too. */}
      {((item.variants && item.variants.length > 0) || item.variant_note || item.charger_note) && (
        <div className="px-3 pb-3">
          {item.variants && item.variants.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {item.variants.map((v, idx) => {
                const isPrimary = item.primary_variant
                  ? v.storage === item.primary_variant.storage && v.is_base === item.primary_variant.is_base
                  : idx === 0
                return (
                  <Link
                    key={v.variant_id ?? `${v.storage}-${idx}`}
                    href={`/phone/${item.model_id}`}
                    className={cn(
                      'text-[10px] px-1.5 py-0.5 rounded-md border transition-colors',
                      isPrimary
                        ? 'bg-[var(--color-blue-primary)]/15 border-[var(--color-blue-primary)]/50 text-[var(--lp-ink)] hover:bg-[var(--color-blue-primary)]/20'
                        : 'bg-[var(--color-bg-surface)] border-[var(--lp-line)] text-[var(--color-text-muted)] hover:border-[var(--lp-accent)] hover:text-[var(--lp-ink)]',
                    )}
                  >
                    {v.label}
                  </Link>
                )
              })}
            </div>
          )}
          {item.variant_note && (
            <p className="text-[10px] text-[var(--color-text-muted)] mt-1.5 italic">{item.variant_note}</p>
          )}
          {item.charger_note && (
            <p className="text-[10px] text-[var(--lp-gold-deep)] mt-1.5 flex items-center gap-1">
              <Info className="w-3 h-3 flex-shrink-0" /> {item.charger_note}
            </p>
          )}
        </div>
      )}

      {/* Expanded detail — per-need fit highlights + a link to the full spec page.
          Requirement highlights are the specs matching THIS user's stated needs
          (durability, network, updates, camera…), not generic specs. */}
      {open && (
        <div className="px-3 pb-3">
          <div className="pt-2.5 border-t border-[var(--lp-line-soft)] flex flex-col gap-2">
            {item.requirement_highlights && item.requirement_highlights.length > 0 ? (
              <div className="flex flex-col gap-1">
                {item.requirement_highlights.map((h) => (
                  <div key={h.need} className="flex items-baseline gap-1.5 text-[11px] leading-snug">
                    <span className="text-[var(--lp-gold-deep)] font-semibold whitespace-nowrap">{h.label}:</span>
                    <span className="text-[var(--color-text-body)] min-w-0">{h.value}</span>
                  </div>
                ))}
              </div>
            ) : !item.explanation ? (
              <p className="text-[12px] text-[var(--color-text-disabled)] flex items-center gap-1.5">
                <Loader2 className="w-3 h-3 animate-spin" /> Matching your needs…
              </p>
            ) : null}

            <Link
              href={`/phone/${item.model_id}`}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--color-blue-hover)] hover:underline"
            >
              View full specs <ArrowRight className="w-3 h-3" />
            </Link>
          </div>
        </div>
      )}
    </div>
  )
}

// ── Mode picker ──────────────────────────────────────────────────────────────
// Shown before a conversation starts. The heart of the "give the user control"
// change: instead of the system guessing whether to interview, the user picks how
// deep to go and sees plainly what each mode does AND what it costs
// (free / limited / sign-in). Standard is the default (the visually primary card).
type ModeDef = {
  mode: ChatMode
  icon: any
  title: string
  tagline: string
  detail: string
  access: (signedIn: boolean) => { text: string; locked: boolean }
  recommended?: boolean
}

const MODE_DEFS: ModeDef[] = [
  {
    mode: 'fast',
    icon: Zap,
    title: 'Fast',
    tagline: 'One message, instant picks',
    detail: 'Tell me what you want in a single message — “best phone under ₹30,000” — and I’ll go straight to your matches. No interview.',
    access: () => ({ text: 'Free · no sign-in · unlimited', locked: false }),
  },
  {
    mode: 'standard',
    icon: Layers,
    title: 'Standard',
    tagline: 'A few quick questions',
    detail: 'I’ll ask 5–6 focused questions to pin down the essentials, then recommend. The sweet spot for most people.',
    access: (signedIn) =>
      signedIn
        ? { text: 'Signed in · 3 per day', locked: false }
        : { text: '3 free · sign in for more', locked: false },
    recommended: true,
  },
  {
    mode: 'thinking',
    icon: Brain,
    title: 'Thinking',
    tagline: 'The full, deep interview',
    detail: 'A thorough 10–12 question interview that captures every nuance for the most personalised match. Best when the phone really matters.',
    access: (signedIn) =>
      signedIn
        ? { text: '3 per week · 10 per month', locked: false }
        : { text: 'Sign in required', locked: true },
  },
]

function ModeToggle({
  selectedMode, setSelectedMode, locked, signedIn,
}: {
  selectedMode: ChatMode
  setSelectedMode: (m: ChatMode) => void
  locked: boolean          // true once a conversation exists — toggle is read-only
  signedIn: boolean
}) {
  const router = useRouter()
  const [hovered, setHovered] = useState<ChatMode | null>(null)

  return (
    <div
      role="radiogroup"
      aria-label="Search mode"
      className={cn(
        'flex items-center gap-0.5 rounded-full border p-0.5 transition-opacity',
        locked
          ? 'border-[var(--lp-line)] bg-[var(--color-bg-elevated)] opacity-70'
          : 'border-[var(--lp-line)] bg-[var(--color-bg-surface)]',
      )}
    >
      {MODE_DEFS.map((m) => {
        const Icon = m.icon
        const isActive = selectedMode === m.mode
        const access = m.access(signedIn)
        // Icon-only: each button is a square that shows only the mode's icon.
        // The full explanation lives in the hover tooltip. Once locked, only the
        // chosen mode reads as active; the others are inert.
        return (
          <div key={m.mode} className="relative">
            <button
              type="button"
              role="radio"
              aria-checked={isActive}
              aria-label={m.title}
              disabled={locked}
              onMouseEnter={() => setHovered(m.mode)}
              onMouseLeave={() => setHovered((h) => (h === m.mode ? null : h))}
              onFocus={() => setHovered(m.mode)}
              onBlur={() => setHovered((h) => (h === m.mode ? null : h))}
              onClick={() => {
                if (locked) return
                // Thinking requires sign-in: route anon users to login instead
                // of selecting a mode they can't use.
                if (m.mode === 'thinking' && access.locked) {
                  router.push('/login?next=/find')
                  return
                }
                setSelectedMode(m.mode)
              }}
              className={cn(
                'relative w-9 h-9 rounded-full flex items-center justify-center transition-all disabled:cursor-default',
                isActive
                  ? 'bg-[var(--lp-blue-deep)] text-[#FBFCFE] shadow-[0_1px_3px_rgba(19,49,110,0.25)]'
                  : locked
                    ? 'text-[var(--color-text-disabled)]'
                    : 'text-[var(--color-text-muted)] hover:text-[var(--lp-ink)] hover:bg-[var(--lp-accent-soft)]',
              )}
            >
              <Icon className="w-4 h-4" />
              {/* Tiny lock badge on Thinking when it needs sign-in (pre-lock). */}
              {m.mode === 'thinking' && access.locked && !locked && (
                <Lock className="w-2.5 h-2.5 absolute -top-0.5 -right-0.5 text-[var(--lp-gold-deep)]" />
              )}
            </button>

            {/* Hover tooltip — what the mode does + its cost, plus (for Fast) the
                guidance about building the profile. Positioned ABOVE the toggle
                so it never collides with the input row. */}
            {hovered === m.mode && (
              <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 w-64 z-30 pointer-events-none">
                <div className="rounded-xl border border-[var(--lp-line)] bg-[var(--color-bg-surface)] shadow-[0_8px_28px_rgba(19,49,110,0.16)] p-3 text-left">
                  <div className="flex items-center gap-1.5 mb-1">
                    <Icon className="w-3.5 h-3.5 text-[var(--lp-blue-deep)]" />
                    <span className="lp-serif-bold text-[13px] text-[var(--lp-ink)]">{m.title}</span>
                    <span className="text-[10.5px] text-[var(--color-text-muted)] ml-auto">{m.tagline}</span>
                  </div>
                  <p className="text-[11.5px] leading-relaxed text-[var(--color-text-body)]">
                    {m.detail}
                  </p>
                  <div className={cn(
                    'flex items-center gap-1 text-[10.5px] font-medium mt-2 pt-1.5 border-t border-[var(--lp-line-soft,var(--lp-line))]',
                    access.locked ? 'text-[var(--lp-gold-deep)]' : 'text-[var(--color-text-muted)]',
                  )}>
                    {access.locked && <Lock className="w-2.5 h-2.5 flex-shrink-0" />}
                    <span>{access.text}</span>
                  </div>
                  {m.mode === 'fast' && (
                    <p className="text-[10.5px] leading-relaxed text-[var(--lp-gold-deep)] mt-1.5">
                      Not sure what you want? Use Standard or Thinking instead —
                      they build your buyer profile so the picks truly fit. Fast
                      alone can’t show that.
                    </p>
                  )}
                </div>
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

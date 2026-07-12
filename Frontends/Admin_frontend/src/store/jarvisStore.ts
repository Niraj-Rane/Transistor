import { create } from 'zustand'

// ── Types ──────────────────────────────────────────────────────────────────

export interface GateConditions {
  spec_human_approved:         boolean
  experience_human_approved:   boolean
  experience_entries_reviewed: boolean
  has_unresolved_conflicts:    boolean
  pending_staging_values:      number
  fields_remaining_null:       number
  ready_for_commit:            boolean
}

export interface FlaggedConflict {
  conflict_id:             number
  field_path:              string
  run_a_value:             unknown
  enrichment_value:        unknown
  enrichment_candidate_id: number | null
  resolution:              string
  resolved_by:             string | null
  resolution_note:         string | null
  resolved_at:             string | null
}

export interface StagingEntry {
  staging_id:          number
  extracted_value:     string
  target_lookup_table: string
  field_path:          string
  source_stage:        string
  status:              string
  created_at:          string
}

export interface ApprovalPackage {
  final_id:               number
  url_registry_id:        number
  normalized_id:          number
  final_json:             Record<string, unknown> | null
  gate_conditions:        GateConditions
  approver_metadata:      Record<string, unknown>
  flagged_conflicts:      FlaggedConflict[]
  flagged_conflict_count: number
  pending_staging:        StagingEntry[]
  pending_staging_count:  number
  /** field_path → lookup IDs that are currently in that array AND were
   *  introduced via an admin manual "+ Add" on FkArrayEditor (reconstructed
   *  server-side from admin_field_overrides — durable, survives refresh).
   *  Used to render those specific pills amber instead of the default blue. */
  manually_added_array_ids: Record<string, number[]>
}

export interface EvidenceEntry {
  field_path:        string
  source_type:       string | null
  source_label:      string
  evidence_text:     string
  char_start:        number | null
  char_end:          number | null
  raw_id:            number | null
  raw_transcript_id: number | null
  grounded:          boolean
  enriched?:         boolean
  /** For junction-array elements: the canonical value this evidence belongs to
   *  (e.g. "LDAC"). null/undefined for scalar fields. Used to match evidence to
   *  the correct pill by value rather than by positional index. */
  element_value?:    string | null
}

export interface PreCommitError {
  code:    string
  message: string
  [k: string]: unknown
}

export interface PreCommitResult {
  passed:        boolean
  errors:        PreCommitError[]
  warnings:      PreCommitError[]
  commit_val_id: number
  validated_at?: string
  status?:       string
}

// --- Staging resolution preview (checkpointed to localStorage per final_id) ---
// IMPORTANT: keyed by staging_id (unique per staged value), NOT by field_path.
// Array FK fields (e.g. displays[0].display_features) produce MULTIPLE staged
// values that all share one field_path; keying by field_path made them collide
// so every card showed the last-resolved value. staging_id is unique per entry.
export interface StagingPreviewEntry {
  staging_id:               number
  field_path:               string      // which spec field this resolution targets
  displayValue:             string      // human-readable value for Rendered JSON
  resolution:               'inserted_new' | 'mapped_to_existing' | 'commit_as_null'
  resolved_lookup_id?:      number | null
  new_row_data?:            Record<string, unknown> | null
  resolution_target_table?: string | null
  /** The brand alias (extracted value / brand marketing name) for this staged
   *  value. For a mapped_to_existing camera feature the rendered pill must show
   *  THIS, not the canonical it maps to (e.g. "Ultra-Wide Macro", not "Macro
   *  Photography"). Stored explicitly so the pill is correct even if displayValue
   *  was written by older code or display logic changes later. Optional for
   *  back-compat with checkpoints created before this field existed. */
  aliasValue?:              string | null
}

// ── localStorage checkpoint helpers ─────────────────────────────────────────
// Staging resolutions are otherwise store-only (flushed to the backend only on
// "Lock in"). To match the rendered-JSON checkpoint behaviour — where a refresh
// or tab-close resumes from where you left off — we mirror the in-progress
// preview map + lock flag to localStorage, keyed by final_id. This survives a
// page refresh AND a refreshPhonePackage() call (which re-runs setPhonePackage).

const STAGING_CKPT_PREFIX = 'jarvis:stagingPreview:'

interface StagingCheckpoint {
  resolvedStagingPreview: Record<string, StagingPreviewEntry>
  stagingRedoStack:       Record<string, StagingPreviewEntry>
  stagingLockedIn:        boolean
}

function ckptKey(finalId: number): string {
  return `${STAGING_CKPT_PREFIX}${finalId}`
}

function loadStagingCheckpoint(finalId: number | null | undefined): StagingCheckpoint {
  const empty: StagingCheckpoint = {
    resolvedStagingPreview: {},
    stagingRedoStack:       {},
    stagingLockedIn:        false,
  }
  if (finalId == null || typeof window === 'undefined') return empty
  try {
    const raw = window.localStorage.getItem(ckptKey(finalId))
    if (!raw) return empty
    const parsed = JSON.parse(raw) as Partial<StagingCheckpoint>
    return {
      resolvedStagingPreview: parsed.resolvedStagingPreview ?? {},
      stagingRedoStack:       parsed.stagingRedoStack ?? {},
      stagingLockedIn:        parsed.stagingLockedIn ?? false,
    }
  } catch {
    return empty
  }
}

function saveStagingCheckpoint(
  finalId: number | null | undefined,
  preview: Record<string, StagingPreviewEntry>,
  redo: Record<string, StagingPreviewEntry>,
  lockedIn: boolean,
): void {
  if (finalId == null || typeof window === 'undefined') return
  try {
    // Nothing to remember → drop the key so a fresh load starts clean.
    if (
      Object.keys(preview).length === 0 &&
      Object.keys(redo).length === 0 &&
      !lockedIn
    ) {
      window.localStorage.removeItem(ckptKey(finalId))
      return
    }
    const payload: StagingCheckpoint = {
      resolvedStagingPreview: preview,
      stagingRedoStack:       redo,
      stagingLockedIn:        lockedIn,
    }
    window.localStorage.setItem(ckptKey(finalId), JSON.stringify(payload))
  } catch {
    /* quota / serialization failure — checkpoint is best-effort */
  }
}

function clearStagingCheckpoint(finalId: number | null | undefined): void {
  if (finalId == null || typeof window === 'undefined') return
  try {
    window.localStorage.removeItem(ckptKey(finalId))
  } catch {
    /* best-effort */
  }
}

// ── Store ──────────────────────────────────────────────────────────────────

interface JarvisStore {
  // Identity
  finalId: number | null

  // Session
  sessionId: number | null

  // Mount payloads
  phonePackage:    ApprovalPackage | null
  evidenceMap:     Map<string, EvidenceEntry> | null
  preCommitResult: PreCommitResult | null

  // Event bus — field path that the right panel should scroll to + highlight
  highlightRequest: string | null

  // Event bus — experience "view in transcript". Carries the resolved transcript
  // id + char offsets (computed by GET /approval/experience-evidence) plus a
  // nonce so re-clicking the same experience re-fires the effect. The right
  // panel consumes this to switch to the Transcripts tab and highlight the span.
  experienceHighlightRequest: {
    raw_transcript_id: number
    char_start:        number | null
    char_end:          number | null
    nonce:             number
  } | null

  // Event bus — field path the LEFT rendered panel should scroll to + flash.
  // Carries a nonce so re-clicking the same field re-triggers the effect.
  fieldFocusRequest: { fieldPath: string; nonce: number } | null

  // --- Staging resolution preview (checkpointed to localStorage per final_id) ---
  // Keyed by staging_id (string form), NOT field_path — see StagingPreviewEntry.
  resolvedStagingPreview: Record<string, StagingPreviewEntry>
  // Redo stash: a resolution that was undone, kept so it can be re-applied.
  // Also keyed by staging_id. Also checkpointed.
  stagingRedoStack:       Record<string, StagingPreviewEntry>
  stagingLockedIn:        boolean
  stagingLockError:       string | null

  // Setters
  setFinalId:          (id: number) => void
  setSessionId:        (id: number | null) => void
  setPhonePackage:     (pkg: ApprovalPackage | null) => void
  setEvidenceMap:      (m: Map<string, EvidenceEntry> | null) => void
  setPreCommitResult:  (r: PreCommitResult | null) => void
  setHighlightRequest: (fieldPath: string | null) => void
  setExperienceHighlightRequest: (payload: { raw_transcript_id: number; char_start: number | null; char_end: number | null }) => void
  setFieldFocusRequest: (fieldPath: string) => void

  // Lightweight gate patch — update a few gate_conditions fields in place
  // without refetching the whole package (used by optimistic field edits).
  patchGateConditions: (patch: Partial<GateConditions>) => void

  // Staging preview actions — all keyed by staging_id
  setStagingPreview:        (stagingId: number, payload: StagingPreviewEntry) => void
  clearStagingPreviewEntry: (stagingId: number) => void  // remove one (re-resolve / undo single card)
  clearStagingPreview:      () => void                    // remove all
  setStagingLockedIn:       (v: boolean) => void
  setStagingLockError:      (v: string | null) => void

  // Staging undo / redo (per staging_id)
  undoStagingResolution:    (stagingId: number) => void  // resolved → unresolved (pushes to redo)
  redoStagingResolution:    (stagingId: number) => void  // re-apply an undone resolution

  reset: () => void
}

export const useJarvisStore = create<JarvisStore>((set, get) => ({
  finalId:          null,
  sessionId:        null,
  phonePackage:     null,
  evidenceMap:      null,
  preCommitResult:  null,
  highlightRequest: null,
  experienceHighlightRequest: null,
  fieldFocusRequest: null,

  // Staging preview — always start empty
  resolvedStagingPreview: {},
  stagingRedoStack:        {},
  stagingLockedIn:        false,
  stagingLockError:       null,

  setFinalId:          (id)  => set({ finalId:          id }),
  setSessionId:        (id)  => set({ sessionId:        id }),
  // Rehydrate staging-preview state from the localStorage checkpoint whenever a
  // phone package is loaded. This runs on initial mount AND on every
  // refreshPhonePackage() call, so in-progress staging resolutions survive a
  // refresh / tab-close exactly like the rendered-JSON edits do. Keyed by the
  // package's own final_id so switching phones loads the correct checkpoint.
  setPhonePackage:     (pkg) => {
    const ckpt = loadStagingCheckpoint(pkg?.final_id ?? get().finalId)
    set({
      phonePackage:           pkg,
      resolvedStagingPreview: ckpt.resolvedStagingPreview,
      stagingRedoStack:       ckpt.stagingRedoStack,
      stagingLockedIn:        ckpt.stagingLockedIn,
      stagingLockError:       null,
    })
  },
  setEvidenceMap:      (m)   => set({ evidenceMap:      m }),
  setPreCommitResult:  (r)   => set({ preCommitResult:  r }),
  setHighlightRequest: (fp)  => set({ highlightRequest: fp }),
  setExperienceHighlightRequest: (payload) =>
    set((s) => ({
      experienceHighlightRequest: {
        ...payload,
        nonce: (s.experienceHighlightRequest?.nonce ?? 0) + 1,
      },
    })),
  setFieldFocusRequest: (fp) =>
    set((s) => ({
      fieldFocusRequest: {
        fieldPath: fp,
        nonce: (s.fieldFocusRequest?.nonce ?? 0) + 1,
      },
    })),

  // Patch gate_conditions in place (no refetch). No-op if no package loaded.
  patchGateConditions: (patch) =>
    set((s) => {
      if (!s.phonePackage) return {}
      return {
        phonePackage: {
          ...s.phonePackage,
          gate_conditions: { ...s.phonePackage.gate_conditions, ...patch },
        },
      }
    }),

  // Staging preview actions — each write-through persists the checkpoint so a
  // refresh resumes from here. Keyed by staging_id (unique per staged value).
  // A fresh resolution also clears any redo entry for that staging_id.
  setStagingPreview: (stagingId, payload) =>
    set((s) => {
      const key = String(stagingId)
      const next = { ...s.resolvedStagingPreview, [key]: payload }
      const nextRedo = { ...s.stagingRedoStack }
      delete nextRedo[key]
      saveStagingCheckpoint(s.finalId, next, nextRedo, s.stagingLockedIn)
      return { resolvedStagingPreview: next, stagingRedoStack: nextRedo }
    }),
  clearStagingPreviewEntry: (stagingId) =>
    set((s) => {
      const key = String(stagingId)
      const next = { ...s.resolvedStagingPreview }
      delete next[key]
      saveStagingCheckpoint(s.finalId, next, s.stagingRedoStack, s.stagingLockedIn)
      return { resolvedStagingPreview: next }
    }),
  clearStagingPreview:  () =>
    set((s) => {
      // Wipe the persisted checkpoint too (used by Unlock / full reset).
      clearStagingCheckpoint(s.finalId)
      return { resolvedStagingPreview: {}, stagingRedoStack: {}, stagingLockedIn: false }
    }),
  setStagingLockedIn:   (v) =>
    set((s) => {
      saveStagingCheckpoint(s.finalId, s.resolvedStagingPreview, s.stagingRedoStack, v)
      return { stagingLockedIn: v }
    }),
  setStagingLockError:  (v) => set({ stagingLockError:  v }),

  // ── Staging undo / redo (per staging_id) ─────────────────────────────────
  // Undo: take a currently-resolved card back to unresolved, stashing its
  // resolution on the redo stack so it can be re-applied. No-op if not resolved.
  undoStagingResolution: (stagingId) =>
    set((s) => {
      const key = String(stagingId)
      const current = s.resolvedStagingPreview[key]
      if (!current) return {}
      const nextPreview = { ...s.resolvedStagingPreview }
      delete nextPreview[key]
      const nextRedo = { ...s.stagingRedoStack, [key]: current }
      saveStagingCheckpoint(s.finalId, nextPreview, nextRedo, s.stagingLockedIn)
      return { resolvedStagingPreview: nextPreview, stagingRedoStack: nextRedo }
    }),
  // Redo: re-apply the most recently undone resolution for this staging_id.
  // No-op if there's nothing on the redo stack for it.
  redoStagingResolution: (stagingId) =>
    set((s) => {
      const key = String(stagingId)
      const stashed = s.stagingRedoStack[key]
      if (!stashed) return {}
      const nextPreview = { ...s.resolvedStagingPreview, [key]: stashed }
      const nextRedo = { ...s.stagingRedoStack }
      delete nextRedo[key]
      saveStagingCheckpoint(s.finalId, nextPreview, nextRedo, s.stagingLockedIn)
      return { resolvedStagingPreview: nextPreview, stagingRedoStack: nextRedo }
    }),

  // reset() runs on session unmount. It deliberately does NOT clear the
  // localStorage checkpoint — that's what lets a refresh / tab-close resume the
  // staging resolutions. The in-memory copy is cleared; setPhonePackage will
  // rehydrate it from the checkpoint on the next mount.
  reset: () => set({
    finalId:                null,
    sessionId:              null,
    phonePackage:           null,
    evidenceMap:            null,
    preCommitResult:        null,
    highlightRequest:       null,
    experienceHighlightRequest: null,
    fieldFocusRequest:      null,
    resolvedStagingPreview: {},
    stagingRedoStack:       {},
    stagingLockedIn:        false,
    stagingLockError:       null,
  }),
}))

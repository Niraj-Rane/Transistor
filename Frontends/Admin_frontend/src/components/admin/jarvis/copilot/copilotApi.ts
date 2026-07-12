'use client'

/**
 * copilotApi — thin client for the Copilot backend endpoints.
 *
 * Phase 4: stub mode is OFF by default now that the backend (/approval/copilot/*)
 * exists. Set COPILOT_USE_STUB back to true to test the panel UI without a live
 * backend.
 */

import { adminApi } from '@/lib/adminApi'
import { reportError } from '@/store/errorStore'
import type { CopilotPageContext } from './copilotContext'
import type { CopilotMessage } from '@/store/copilotStore'
import type { SerializedField } from '@/store/copilotActionRegistry'
import type { CameraProposal } from './copilotProposalTypes'

/** Set true to exercise the panel without the backend. */
export const COPILOT_USE_STUB = false

export interface CopilotChatRequest {
  message: string
  context: CopilotPageContext
  history: Array<{ role: CopilotMessage['role']; content: string }>
}

export interface CopilotChatResponse {
  reply: string
  proposal?: unknown | null
}

// ── Stub (testing only) ──────────────────────────────────────────────────────

function stubReply(req: CopilotChatRequest): CopilotChatResponse {
  const { context } = req
  const phone = context.identity.brand && context.identity.model_name
    ? `${context.identity.brand} ${context.identity.model_name}`
    : context.identity.final_id != null
      ? `final_id ${context.identity.final_id}`
      : 'no phone loaded'
  return {
    reply: `**[stub]** Page context seen — phone: ${phone}, route: \`${context.route}\`.`,
    proposal: null,
  }
}

// ── Chat ─────────────────────────────────────────────────────────────────────

export async function sendCopilotMessage(
  req: CopilotChatRequest,
): Promise<CopilotChatResponse> {
  if (COPILOT_USE_STUB) {
    await new Promise((r) => setTimeout(r, 450))
    return stubReply(req)
  }

  try {
    return await adminApi<CopilotChatResponse>('/approval/copilot/chat', {
      method: 'POST',
      body:   req,
    })
  } catch (err) {
    // Classify so a Gemini overload/rate-limit surfaces the model name
    // (EXTRACTION_MODEL) in the copilot's inline error bubble, and log to
    // the error history. Friendly 404/401 cases are covered by the parser's
    // config/transport matchers.
    const parsed = reportError(err, '/approval/copilot/chat', { context: 'Copilot' })
    throw new Error(parsed.fix ? `${parsed.title} — ${parsed.fix}` : parsed.title)
  }
}

// ── Camera-feature proposal ──────────────────────────────────────────────────

export interface ProposeCameraFeaturesRequest {
  brand:     string | null
  features:  string[]
  final_id?: number | null
}

export async function proposeCameraFeatures(
  req: ProposeCameraFeaturesRequest,
): Promise<CameraProposal> {
  try {
    return await adminApi<CameraProposal>('/approval/copilot/propose-camera-features', {
      method: 'POST',
      body:   req,
    })
  } catch (err) {
    const parsed = reportError(err, '/approval/copilot/propose-camera-features', { context: 'Copilot' })
    throw new Error(parsed.fix ? `${parsed.title} — ${parsed.fix}` : parsed.title)
  }
}

// ── AI-feature proposal ────────────────────────────────────────────────
// Reuses the camera review-table shape (CameraProposal) for UI consistency —
// the backend maps the AI ontology onto it.

export async function proposeAiFeatures(
  req: ProposeCameraFeaturesRequest,
): Promise<CameraProposal> {
  try {
    return await adminApi<CameraProposal>('/approval/copilot/propose-ai-features', {
      method: 'POST',
      body:   req,
    })
  } catch (err) {
    const parsed = reportError(err, '/approval/copilot/propose-ai-features', { context: 'Copilot' })
    throw new Error(parsed.fix ? `${parsed.title} — ${parsed.fix}` : parsed.title)
  }
}

// ── Field-fill proposal (form autofill) ──────────────────────────────────────

export interface FieldFillRow {
  field_id:    string
  label:       string
  value:       string
  value_label: string
  reason:      string
  confidence:  number
  flag_reason: string | null
}

export interface FieldFillProposal {
  fills:   FieldFillRow[]
  message: string
  notes:   string
}

export interface ProposeFillsRequest {
  message:   string
  fields:    SerializedField[]
  page_name: string
  page_text: string
}

export async function proposeFieldFills(
  req: ProposeFillsRequest,
): Promise<FieldFillProposal> {
  try {
    return await adminApi<FieldFillProposal>('/approval/copilot/propose-fills', {
      method: 'POST',
      body:   req,
    })
  } catch (err) {
    const parsed = reportError(err, '/approval/copilot/propose-fills', { context: 'Copilot' })
    throw new Error(parsed.fix ? `${parsed.title} — ${parsed.fix}` : parsed.title)
  }
}

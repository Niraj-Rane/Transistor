/**
 * apiError.ts — the single error-classification point for the admin frontend.
 *
 * Every surface (CommitBar, VideoTable, scraper, enrichment, …) funnels its
 * caught errors through `parseApiError()`. It turns a raw AdminApiError / Error
 * / {success:false} body into a `ParsedError` with a one-glance title, a plain
 * cause, a concrete fix, a severity, and — where the backend gives us structure
 * — extracted fields (staging_id, value, table, column, pgCode).
 *
 * The matchers are ordered: specific signatures first, generic fallbacks last.
 * The first match wins. This mirrors ERROR_CATALOG.md section for section.
 *
 * Design rule (frontend-design skill): errors don't apologize and are never
 * vague. Title = what happened. Fix = what to do. Raw text is available but
 * never the headline (except the 500 fallback, and even then collapsed).
 */

import { AdminApiError } from './adminApi'

// ── Public types ────────────────────────────────────────────────────────────

export type ErrorSeverity = 'blocking' | 'transient' | 'partial' | 'config'

export interface ParsedError {
  /** One-glance headline. Sentence case, no "Error:" prefix, no apology. */
  title: string
  /** Plain-language cause, 1 sentence. May interpolate extracted fields. */
  cause: string
  /** Concrete next step. Active voice. */
  fix: string
  severity: ErrorSeverity
  /** Catalog id, e.g. "1.1", for logging / drawer grouping. */
  code: string
  /** HTTP status if known (0 = network failure, -1 = not HTTP). */
  status: number
  /** Structured bits pulled out of the raw detail, when present. */
  fields: ExtractedFields
  /** The full raw detail string — shown collapsed, copyable. Never the headline. */
  raw: string
  /** True when retrying the exact same action is a reasonable next step. */
  retryable: boolean
}

export interface ExtractedFields {
  stagingId?: number
  value?: string
  table?: string
  column?: string
  fieldPath?: string
  pgCode?: string
  /** For multi-unresolved staging failures: each inner segment parsed. */
  unresolved?: Array<{ stagingId?: number; value?: string; reason: string }>
  /** Free-form count where the message carries one (e.g. "3 errors"). */
  count?: number
  /** The Gemini model string folded into the error by the backend, e.g. "gemini-3.1-flash-lite". */
  model?: string
  /** Which pipeline run the model call belonged to, inferred from the model. */
  run?: string
}

// ── Entry point ─────────────────────────────────────────────────────────────

export function parseApiError(err: unknown, path = ''): ParsedError {
  // Normalize to { status, rawDetail } regardless of the error's origin.
  const { status, rawDetail, body } = normalize(err)

  // {success:false} bodies arrive at HTTP 200 — treat as errors explicitly.
  const successFalse = isSuccessFalse(body)
  const haystack = buildHaystack(rawDetail, body)

  for (const matcher of MATCHERS) {
    if (matcher.test(haystack, status, path, successFalse, body)) {
      const fields = matcher.extract ? matcher.extract(haystack, body) : {}
      return finalize(matcher, fields, status, rawDetail || haystack)
    }
  }

  // Nothing matched — generic fallback by status.
  return genericFallback(status, rawDetail || haystack, path)
}

// ── Normalization ───────────────────────────────────────────────────────────

interface Normalized {
  status: number
  rawDetail: string
  body: unknown
}

function normalize(err: unknown): Normalized {
  if (err instanceof AdminApiError) {
    return {
      status: err.status,
      rawDetail: detailToString(err.detail),
      body: err.detail,
    }
  }
  if (err instanceof Error) {
    // A thrown fetch failure (TypeError: Failed to fetch) => network down.
    const msg = err.message || ''
    const isNetwork = /failed to fetch|networkerror|load failed/i.test(msg)
    return { status: isNetwork ? 0 : -1, rawDetail: msg, body: null }
  }
  // A raw {success:false} object passed directly (not thrown).
  if (err && typeof err === 'object') {
    return { status: 200, rawDetail: detailToString(err), body: err }
  }
  return { status: -1, rawDetail: String(err ?? 'Unknown error'), body: null }
}

/** FastAPI usually wraps errors as {detail: "..."} or {detail: {...}}. Unwrap. */
function detailToString(detail: unknown): string {
  if (detail == null) return ''
  if (typeof detail === 'string') return detail
  if (typeof detail === 'object') {
    const d = detail as Record<string, unknown>
    // Common shapes: {detail: "..."} nested, {message}, {error}, {error:{message}}
    if (typeof d.detail === 'string') return d.detail
    if (typeof d.message === 'string') return d.message
    if (typeof d.error === 'string') return d.error
    if (d.error && typeof d.error === 'object') {
      const e = d.error as Record<string, unknown>
      if (typeof e.message === 'string') return e.message
    }
    try {
      return JSON.stringify(detail)
    } catch {
      return String(detail)
    }
  }
  return String(detail)
}

function isSuccessFalse(body: unknown): boolean {
  return !!(
    body &&
    typeof body === 'object' &&
    'success' in body &&
    (body as { success: unknown }).success === false
  )
}

/** Lowercased combined text used for case-insensitive signature matching. */
function buildHaystack(rawDetail: string, body: unknown): string {
  let s = rawDetail || ''
  if (body && typeof body === 'object') {
    try {
      s += ' ' + JSON.stringify(body)
    } catch {
      /* ignore */
    }
  }
  return s
}

// ── Field extraction helpers ────────────────────────────────────────────────

function extractStagingWrapper(text: string): ExtractedFields {
  const fields: ExtractedFields = {}
  const countMatch = text.match(/Staging resolution failed:\s*(\d+)\s*value/i)
  if (countMatch) fields.count = parseInt(countMatch[1], 10)

  // Split the "Unresolved: staging_id=.. value=.. : reason; staging_id=.." tail.
  const unresolvedIdx = text.indexOf('Unresolved:')
  if (unresolvedIdx !== -1) {
    const tail = text.slice(unresolvedIdx + 'Unresolved:'.length)
    const segments = tail.split(';').map((s) => s.trim()).filter(Boolean)
    fields.unresolved = segments.map((seg) => {
      const idM = seg.match(/staging_id=(\d+)/)
      const valM = seg.match(/value=['"]?(.+?)['"]?\s*:/)
      const reason = seg.replace(/^.*?:\s*/, '') // text after the first colon
      return {
        stagingId: idM ? parseInt(idM[1], 10) : undefined,
        value: valM ? valM[1] : undefined,
        reason: reason || seg,
      }
    })
    // Promote the first unresolved's fields for single-error convenience.
    const first = fields.unresolved[0]
    if (first) {
      fields.stagingId = first.stagingId
      fields.value = first.value
    }
  }
  return fields
}

function extractPgType(text: string): ExtractedFields {
  const fields: ExtractedFields = { pgCode: '22P02' }
  // invalid input syntax for type smallint: "4.5"
  const m = text.match(/invalid input syntax for type (\w+):\s*\\?["']?([^"'\\]+)/i)
  if (m) {
    fields.column = m[1] // actually the TYPE; kept in column slot for the template
    fields.value = m[2]
  }
  return fields
}

function extractTableColumn(text: string): ExtractedFields {
  const fields: ExtractedFields = {}
  // UNIQUE violation on mobile_specs.lookup_box_items.item_name for value='...'
  const tblM = text.match(/on\s+([a-z_]+\.[a-z_]+)\.([a-z_]+)/i)
  if (tblM) {
    fields.table = tblM[1]
    fields.column = tblM[2]
  }
  const valM = text.match(/value=['"](.+?)['"]/)
  if (valM) fields.value = valM[1]
  const idM = text.match(/staging_id=(\d+)/)
  if (idM) fields.stagingId = parseInt(idM[1], 10)
  const fpM = text.match(/for\s+([a-z_]+(?:\[\d+\])?(?:\.[a-z_]+)+)/i)
  if (fpM) fields.fieldPath = fpM[1]
  return fields
}

function extractCount(re: RegExp) {
  return (text: string): ExtractedFields => {
    const m = text.match(re)
    return m ? { count: parseInt(m[1], 10) } : {}
  }
}


/** Pulls the "[model=...]" marker the backend folds into exhausted Gemini errors. */
function extractModel(text: string): ExtractedFields {
  const m = text.match(/\[model=([\w.\-]+)\]/)
  if (!m) return {}
  const model = m[1]
  return { model, run: runForModel(model) }
}

/**
 * Maps a Gemini model string to the pipeline stage that uses it, so the operator
 * sees "Run A (spec extraction)" not just a model name. Kept in sync with
 * gemini_client.py: EXTRACTION_MODEL=Run A, RUN_B_MODEL=Run B, ENRICHMENT_MODEL,
 * translation uses its own 3.1-flash-lite. Because two stages can share a model
 * string, this is a best-effort hint appended in parentheses, never the headline.
 */
function runForModel(model: string): string | undefined {
  const m = model.toLowerCase()
  if (m.includes('embedding')) return 'Embedding'
  if (m.includes('3.1-flash-lite')) return 'Run A / translation / copilot'
  if (m.includes('2.5-flash-lite')) return 'Run B / enrichment'
  return undefined
}

// ── Matcher definitions (ordered — first match wins) ─────────────────────────

interface Matcher {
  code: string
  severity: ErrorSeverity
  retryable?: boolean
  title: string | ((f: ExtractedFields) => string)
  cause: string | ((f: ExtractedFields) => string)
  fix: string | ((f: ExtractedFields) => string)
  test: (
    text: string,
    status: number,
    path: string,
    successFalse: boolean,
    body: unknown,
  ) => boolean
  extract?: (text: string, body: unknown) => ExtractedFields
}

const has = (text: string, ...needles: string[]) =>
  needles.some((n) => text.toLowerCase().includes(n.toLowerCase()))

const PG_TYPE_HUMAN: Record<string, string> = {
  smallint: 'a whole number up to 32767',
  integer: 'a whole number',
  bigint: 'a whole number',
  numeric: 'a decimal number',
  boolean: 'true or false',
  date: 'a date',
  uuid: 'a UUID',
}

const MATCHERS: Matcher[] = [
  // ── 1.2 Staging resolution wrapper (parse inner segments) ────────────────
  {
    code: '1.2',
    severity: 'blocking',
    test: (t) => has(t, 'Staging resolution failed'),
    extract: (t) => {
      const base = extractStagingWrapper(t)
      // Re-classify the first inner reason to sharpen the wrapper message.
      return base
    },
    title: (f) =>
      f.count && f.count > 1
        ? `${f.count} staged values couldn't be saved — commit stopped`
        : `A staged value couldn't be saved — commit stopped before any write`,
    cause: (f) =>
      `${f.count ?? 'Some'} staged value(s) couldn't be turned into a database reference. Nothing was written — the commit aborted cleanly.`,
    fix: `Resolve each staged value listed below (classify it or map it to an existing entry), then commit again.`,
  },

  // ── 1.1 Type mismatch (22P02) ────────────────────────────────────────────
  {
    code: '1.1',
    severity: 'blocking',
    test: (t) => has(t, '22P02', 'invalid input syntax for type'),
    extract: extractPgType,
    title: `Wrong value type for a database column`,
    cause: (f) => {
      const type = f.column ?? 'a specific'
      const human = PG_TYPE_HUMAN[(f.column ?? '').toLowerCase()] ?? `a ${type} value`
      return `The value ${f.value ? `"${f.value}"` : ''} was sent to a ${type} column, which only accepts ${human}. Most often a decimal reached a whole-number column.`
    },
    fix: (f) => {
      const human = PG_TYPE_HUMAN[(f.column ?? '').toLowerCase()] ?? 'the correct type'
      return `Correct the staged value to ${human}. If the field legitimately needs decimals, the column type must be migrated (smallint → numeric).`
    },
  },

  // ── 1.4 Camera feature unclassified ──────────────────────────────────────
  {
    code: '1.4',
    severity: 'blocking',
    test: (t) => has(t, 'reached commit unclassified', 'new_row_data is empty'),
    extract: extractTableColumn,
    title: (f) => `Camera feature ${f.value ? `"${f.value}"` : ''} needs classification first`,
    cause: (f) =>
      `${f.value ? `"${f.value}"` : 'This camera feature'} arrived at commit without its ontology fields (category, subcategory, display group, feature type) or brand alias, so a new lookup row can't be created.`,
    fix: `Run it through the camera-features review workflow (Stage 1 review → approve → populate metadata), then commit again.`,
  },

  // ── 1.5 C7 race ──────────────────────────────────────────────────────────
  {
    code: '1.5',
    severity: 'transient',
    retryable: true,
    test: (t) => has(t, 'C7 race', 'could not SELECT existing'),
    extract: extractTableColumn,
    title: (f) => `Two commits raced on ${f.value ? `"${f.value}"` : 'the same value'} — couldn't recover the existing row`,
    cause: (f) =>
      `Another commit inserted ${f.value ? `"${f.value}"` : 'this value'} at the same moment (UNIQUE violation${f.table ? ` on ${f.table}` : ''}), but the follow-up read to reuse it came back empty.`,
    fix: `Retry the commit — the row now exists, so the next attempt will find and reuse it. If it repeats, the value may differ by whitespace or casing from the committed row.`,
  },

  // ── 1.3 Unresolved FK / not in cache ─────────────────────────────────────
  {
    code: '1.3',
    severity: 'blocking',
    test: (t) => has(t, 'not found in cache', 'could not be resolved'),
    extract: extractTableColumn,
    title: (f) => `${f.value ? `"${f.value}"` : 'A value'} isn't a known lookup entry yet`,
    cause: (f) =>
      `${f.value ? `"${f.value}"` : 'This value'}${f.fieldPath ? ` for ${f.fieldPath}` : ''} has no matching row${f.table ? ` in ${f.table}` : ''}, so it can't be linked.`,
    fix: `In the Staged tab, either map it to an existing entry, or approve it as a new one.`,
  },

  // ── 1.7 Brand not seeded ─────────────────────────────────────────────────
  {
    code: '1.7',
    severity: 'blocking',
    test: (t) => has(t, 'not found in public.brands') || has(t, "'brand_id'"),
    extract: (t) => {
      const m = t.match(/brand_name=['"]?(.+?)['"]?\s+not found/i)
      return m ? { value: m[1] } : extractTableColumn(t)
    },
    title: (f) => `Brand ${f.value ? `"${f.value}"` : ''} isn't in the database yet`,
    cause: (f) =>
      `The phone's brand must exist in public.brands before its specs can be committed${f.value ? `; "${f.value}" wasn't found` : ''}.`,
    fix: `Seed the brand in public.brands, then commit again.`,
  },

  // ── 1.8 Empty model name ─────────────────────────────────────────────────
  {
    code: '1.8',
    severity: 'blocking',
    test: (t) => has(t, 'model_name is empty'),
    title: `Model name is missing`,
    cause: `The phone can't be written without a model name, and this package has none.`,
    fix: `Set the model name in Phone Identity before committing.`,
  },

  // ── 1.9 NOT NULL ─────────────────────────────────────────────────────────
  {
    code: '1.9',
    severity: 'blocking',
    test: (t) => has(t, '23502', 'violates not-null', 'null value in column'),
    extract: (t) => {
      const m = t.match(/column "([^"]+)"/i)
      return m ? { column: m[1] } : {}
    },
    title: (f) => `Required field ${f.column ? `"${f.column}"` : ''} is empty`,
    cause: (f) =>
      `The database requires ${f.column ? `"${f.column}"` : 'this field'} to have a value, but none was provided.`,
    fix: (f) => `Fill in ${f.column ? `"${f.column}"` : 'the required field'} for this phone, then commit again.`,
  },

  // ── 1.10 FK violation ────────────────────────────────────────────────────
  {
    code: '1.10',
    severity: 'blocking',
    test: (t) => has(t, '23503', 'violates foreign key'),
    extract: (t) => {
      const m = t.match(/constraint "([^"]+)"/i)
      return m ? { column: m[1] } : {}
    },
    title: `A linked record doesn't exist`,
    cause: (f) =>
      `A value points to a record that isn't in the database${f.column ? ` (foreign key ${f.column})` : ''}.`,
    fix: `Make sure the referenced record exists before committing, or correct the value.`,
  },

  // ── 1.11 UNIQUE (generic, non-race) ──────────────────────────────────────
  {
    code: '1.11',
    severity: 'blocking',
    test: (t) => has(t, '23505', 'duplicate key value', 'unique constraint'),
    extract: extractTableColumn,
    title: `This value already exists`,
    cause: (f) => `A row with the same ${f.column ?? 'unique'} value is already in the database.`,
    fix: `Map to the existing entry instead of creating a new one.`,
  },

  // ── 1.12 Pre-commit validation ───────────────────────────────────────────
  {
    code: '1.12',
    severity: 'blocking',
    test: (t) => has(t, 'Pre-commit validation failed'),
    extract: extractCount(/(\d+)\s+errors?/i),
    title: (f) => `Pre-commit checks failed${f.count ? ` — ${f.count} issue(s)` : ''}`,
    cause: (f) =>
      `Validation found ${f.count ?? 'one or more'} problem(s) that must be cleared before the phone can be committed.`,
    fix: `Review the listed validation errors, fix each, and re-run pre-commit validation.`,
  },

  // ── 1.13 final_id not found ──────────────────────────────────────────────
  {
    code: '1.13',
    severity: 'blocking',
    test: (t) => has(t, 'not found in final_merged_json'),
    title: `This phone package no longer exists`,
    cause: `The final merged package for this session couldn't be loaded.`,
    fix: `Reopen the phone from the queue to regenerate its package.`,
  },

  // ── 8.1 Extraction gate not passed (Run A or Run B) ──────────────────────
  {
    code: '8.1',
    severity: 'blocking',
    test: (t) => has(t, 'gate', 'can_proceed') && has(t, 'validate'),
    title: `Extraction gate isn't cleared`,
    cause: `This phone hasn't passed source validation, so extraction can't start.`,
    fix: `Run source validation (POST /extraction/validate) and confirm it reports can_proceed before extracting.`,
  },

  // ── 8.2 All source fetches failed (Run A assembly) ───────────────────────
  {
    code: '8.2',
    severity: 'blocking',
    test: (t) => has(t, 'all source file fetches failed'),
    title: `Couldn't load any source documents`,
    cause: `Every scraped page and transcript for this phone failed to download from storage, so there's nothing to extract from.`,
    fix: `Check that the scraped/transcript files exist in storage and retry. If storage is down, wait and retry.`,
  },

  // ── 8.3 Nothing to assemble (Run A) ──────────────────────────────────────
  {
    code: '8.3',
    severity: 'blocking',
    test: (t) => has(t, 'raw_source_ids is empty and raw_transcript_ids is empty', 'Nothing to assemble'),
    title: `No sources selected for extraction`,
    cause: `Neither scraped sources nor transcripts were provided, so Run A has no input.`,
    fix: `Select at least one scraped source or transcript for this phone before running extraction.`,
  },

  // ── 8.4 Duplicate site_name (Run A assembly) ─────────────────────────────
  {
    code: '8.4',
    severity: 'blocking',
    test: (t) => has(t, 'duplicate site_name'),
    extract: (t) => {
      const m = t.match(/duplicate site_name=['"]?(.+?)['"]?\s+across/i)
      return m ? { value: m[1] } : {}
    },
    title: (f) => `Two sources share the same site name${f.value ? ` (${f.value})` : ''}`,
    cause: (f) =>
      `${f.value ? `"${f.value}"` : 'A site name'} appears on two selected sources, which would corrupt evidence attribution.`,
    fix: `De-duplicate the selected sources so each site appears once, then re-run extraction.`,
  },

  // ── 9.1 Embedding: degenerate zero-norm vector ───────────────────────────
  {
    code: '9.1',
    severity: 'blocking',
    test: (t) => has(t, 'zero-norm vector', 'degenerate embedding'),
    title: `Embedding came back empty (zero vector)`,
    cause: `The embedding model returned an all-zero vector, which can't be normalized or stored — it carries no meaning.`,
    fix: `Re-run the embedding. If it repeats for one phone, its assembled document may be effectively empty — check that Run B/Run C produced content.`,
    retryable: true,
  },

  // ── 9.2 Embedding: empty embedding list from API ─────────────────────────
  {
    code: '9.2',
    severity: 'blocking',
    test: (t) => has(t, 'API returned empty embedding list', 'empty embedding'),
    title: `Embedding model returned nothing`,
    cause: `The embedding API responded with no vector at all.`,
    fix: `Re-run the embedding. If it persists, the embedding model string may be stale (it's a preview model) — verify EMBEDDING_MODEL.`,
    retryable: true,
  },

  // ── 9.3 Embedding: hard-ceiling truncation risk ──────────────────────────
  {
    code: '9.3',
    severity: 'partial',
    test: (t) => has(t, 'HARD-CEILING BREACH', 'hard_ceiling'),
    title: `Embedding document was too long and may be truncated`,
    cause: `The assembled document exceeded the model's token window, so the embedding model silently dropped the end (the [SPECS] tail first). The trim step should have prevented this.`,
    fix: `Investigate why the trim didn't fit the budget — the resulting vector may not represent the whole phone. Re-embed after checking the assembler.`,
  },

  // ── 10.1 Normalizer: lookup cache empty (startup failure) ────────────────
  {
    code: '10.1',
    severity: 'config',
    test: (t) => has(t, 'LOOKUP_CACHE is empty'),
    title: `Lookup cache didn't load — normalization can't resolve anything`,
    cause: `The in-memory lookup cache is empty, usually because it failed to build at startup. Every field would fall through to staging.`,
    fix: `Call POST /extraction/cache/refresh to rebuild the cache, then re-run normalization. If it fails, the DB/lookup tables may be unreachable.`,
  },

  // ── 2.8 Stage 2 preserved (success:false) ────────────────────────────────
  {
    code: '2.8',
    severity: 'partial',
    test: (_t, _s, _p, successFalse, body) =>
      successFalse && has(detailToString(body), 'stage2', 'aggregation'),
    extract: (t) => {
      const cM = t.match(/(\d+)\s+candidates/i)
      const tM = t.match(/(\d+)\s+transcripts/i)
      return {
        count: cM ? parseInt(cM[1], 10) : undefined,
        value: tM ? tM[1] : undefined,
      }
    },
    title: `Experience aggregation failed — extracted data is safe`,
    cause: (f) =>
      `Stage 1 saved ${f.count ?? 'the'} candidates${f.value ? ` from ${f.value} transcripts` : ''}, but the single Stage 2 aggregation call failed (usually a sustained overload).`,
    fix: `Re-run Run B. It reuses Stage 1 and retries only Stage 2 — no re-fetching.`,
    retryable: true,
  },

  // ── 2.4 Truncation ───────────────────────────────────────────────────────
  {
    code: '2.4',
    severity: 'blocking',
    test: (t) => has(t, 'MAX_TOKENS', 'truncated at the output token'),
    title: `Gemini's answer was cut off (too long)`,
    cause: `The model hit its output-token limit mid-response, so the JSON came back incomplete.`,
    fix: `Raise max_output_tokens for this call, or reduce the number of input items.`,
  },

  // ── 2.2 Gemini daily quota ───────────────────────────────────────────────
  {
    code: '2.2',
    severity: 'blocking',
    test: (t) =>
      has(t, 'gemini') && has(t, 'quota') && has(t, 'day', 'rpd', 'daily', 'per day'),
    title: `Gemini daily request quota is used up`,
    cause: `The project hit its requests-per-day ceiling. It doesn't reset on a short wait.`,
    fix: `Resume after the midnight-Pacific reset, or raise the tier / spread work across days.`,
  },

  // ── 2.1 Gemini rate limit (RPM/TPM) — names the specific model ───────────
  {
    code: '2.1',
    severity: 'transient',
    retryable: true,
    test: (t) =>
      (has(t, 'gemini') || has(t, 'GeminiRateLimit') || has(t, '[model=')) &&
      has(t, '429', 'resource_exhausted', 'rate'),
    extract: extractModel,
    title: (f) =>
      f.model
        ? `${f.model} is rate-limited — too many requests just now`
        : `Gemini is rate-limited — too many requests just now`,
    cause: (f) =>
      `The per-minute request or token limit${f.model ? ` for ${f.model}${f.run ? ` (${f.run})` : ''}` : ''} was hit. This clears within a minute (limits are per project, shared across all models' calls).`,
    fix: `Wait ~60s and retry. If it's constant, run fewer transcripts/phones at once, or raise the tier.`,
  },

  // ── 2.3 Gemini overloaded (names the specific model) ─────────────────────
  {
    code: '2.3',
    severity: 'transient',
    retryable: true,
    test: (t) =>
      (has(t, 'gemini') || has(t, 'GeminiTransient') || has(t, '[model=')) &&
      has(t, '503', 'high demand', 'overloaded', 'unavailable'),
    extract: extractModel,
    title: (f) =>
      f.model
        ? `${f.model} is temporarily overloaded`
        : `Gemini is temporarily overloaded`,
    cause: (f) =>
      `${f.model ? `The model ${f.model}` : `Google's model`}${f.run ? ` (${f.run})` : ''} is briefly at capacity. Retrying rides it out.`,
    fix: `Retry — the client backs off automatically. If a whole batch fails, re-run it; Stage 1 candidates are preserved.`,
  },

  // ── 2.5 Gemini unreadable output ─────────────────────────────────────────
  {
    code: '2.5',
    severity: 'blocking',
    test: (t) =>
      (has(t, 'gemini') || has(t, 'call_gemini')) &&
      has(t, 'JSON decode failed', 'empty or whitespace response', 'unparseable'),
    title: `Gemini returned an unreadable response`,
    cause: `The model's output wasn't valid JSON (or was empty), so it couldn't be parsed.`,
    fix: `Re-run the step. If it repeats on the same phone, its prompt/input needs attention.`,
    retryable: true,
  },

  // ── 2.7 Gemini key missing ───────────────────────────────────────────────
  {
    code: '2.7',
    severity: 'config',
    test: (t) => has(t, 'GEMINI_API_KEY is not set'),
    title: `Gemini API key isn't configured`,
    cause: `The backend has no GEMINI_API_KEY, so no Gemini calls can be made.`,
    fix: `Set GEMINI_API_KEY in the backend .env and restart.`,
  },

  // ── 3.1 YouTube daily quota ──────────────────────────────────────────────
  {
    code: '3.1',
    severity: 'blocking',
    test: (t) =>
      has(t, 'quotaExceeded', 'dailyLimitExceeded') ||
      (has(t, 'youtube') && has(t, 'quota') && has(t, 'exhausted', 'midnight')),
    title: `YouTube search quota is used up for today`,
    cause: `The 10,000-unit daily quota is spent (each search costs 100 units). It resets at midnight Pacific, not on a wait.`,
    fix: `Resume tomorrow, request a quota increase, or search fewer phones/channels per day.`,
  },

  // ── 3.2 YouTube burst ────────────────────────────────────────────────────
  {
    code: '3.2',
    severity: 'transient',
    retryable: true,
    test: (t) => has(t, 'rateLimitExceeded', 'userRateLimitExceeded'),
    title: `YouTube throttled a burst of searches`,
    cause: `Too many searches fired in the same instant. This recovers almost immediately.`,
    fix: `Retry — the client backs off and caps concurrency automatically.`,
  },

  // ── 3.3 YouTube key/access ───────────────────────────────────────────────
  {
    code: '3.3',
    severity: 'config',
    test: (t) => has(t, 'keyInvalid', 'accessNotConfigured'),
    title: `YouTube API key is invalid or the API isn't enabled`,
    cause: `The key was rejected, or YouTube Data API v3 isn't enabled for the project.`,
    fix: `Check YOUTUBE_DATA_API_KEY and enable YouTube Data API v3 in Google Cloud Console.`,
  },

  // ── 3.4 No active channels ───────────────────────────────────────────────
  {
    code: '3.4',
    severity: 'blocking',
    test: (t) => has(t, 'No active channels'),
    title: `No channels to search`,
    cause: `The channel list is empty, so there's nothing to search against.`,
    fix: `Seed youtube_channels before running a search.`,
  },

  // ── 3.5 No GSMArena anchor ───────────────────────────────────────────────
  {
    code: '3.5',
    severity: 'blocking',
    test: (t) => has(t, 'gsmarena') && has(t, 'anchor'),
    title: `This phone has no GSMArena anchor`,
    cause: `Searches key off a canonical GSMArena URL for the phone, and none exists yet.`,
    fix: `Add the GSMArena URL for this phone to the URL registry, then search.`,
  },

  // ── 4.1 No transcript ────────────────────────────────────────────────────
  {
    code: '4.1',
    severity: 'blocking',
    test: (t) => has(t, 'NoTranscriptFound', 'no transcript'),
    title: `This video has no usable transcript`,
    cause: `The video has no English or Hindi captions (manual or auto), so nothing can be extracted.`,
    fix: `Nothing to do — it's marked failed and skipped. Ban it if it keeps surfacing.`,
  },

  // ── 4.2 Captions disabled ────────────────────────────────────────────────
  {
    code: '4.2',
    severity: 'blocking',
    test: (t) => has(t, 'TranscriptsDisabled'),
    title: `Captions are turned off for this video`,
    cause: `The uploader disabled captions, so there's no transcript to fetch.`,
    fix: `Nothing to do — marked failed and skipped.`,
  },

  // ── 4.3 Video unavailable ────────────────────────────────────────────────
  {
    code: '4.3',
    severity: 'blocking',
    test: (t) => has(t, 'VideoUnavailable'),
    title: `Video is private, deleted, or region-locked`,
    cause: `YouTube won't serve this video, so its transcript can't be reached.`,
    fix: `Nothing to do — marked failed. Remove or ban if needed.`,
  },

  // ── 4.5 Fetch already running (409) ──────────────────────────────────────
  {
    code: '4.5',
    severity: 'transient',
    test: (t, s) => s === 409 && has(t, 'already running', 'in progress'),
    title: `This video is already being fetched`,
    cause: `Another fetch for this video is in flight.`,
    fix: `Wait for it to finish — no action needed.`,
  },

  // ── 4.6 Translation timeout ──────────────────────────────────────────────
  {
    code: '4.6',
    severity: 'transient',
    retryable: true,
    test: (t) => has(t, 'translation timed out'),
    title: `Hindi translation timed out`,
    cause: `The translate step exceeded its time budget (usually model congestion).`,
    fix: `Retry the fetch; translation re-runs.`,
  },

  // ── 4.4 Proxy / transcript network ───────────────────────────────────────
  {
    code: '4.4',
    severity: 'transient',
    retryable: true,
    test: (t) =>
      has(t, 'ProxyError', 'ChunkedEncoding', '407') ||
      (has(t, 'transcript', 'proxy') && has(t, 'connection', 'timeout')),
    title: `Couldn't reach YouTube through the proxy`,
    cause: `A network or residential-proxy hiccup interrupted the fetch. The video is retryable.`,
    fix: `Retry the fetch. If many fail together, the proxy IP may be throttled — a new batch rotates the session.`,
  },

  // ── 5.1 Firecrawl credits ────────────────────────────────────────────────
  {
    code: '5.1',
    severity: 'blocking',
    test: (t, s) => (s === 402 || has(t, '402')) && has(t, 'firecrawl', 'credit', 'payment'),
    title: `Firecrawl credits are used up`,
    cause: `The Firecrawl plan's credits are exhausted or the subscription needs renewal; requests are blocked until resolved.`,
    fix: `Top up credits or renew the Firecrawl plan.`,
  },

  // ── 5.3 Firecrawl target blocked ─────────────────────────────────────────
  {
    code: '5.3',
    severity: 'blocking',
    test: (t, s) => (s === 403 || has(t, '403')) && has(t, 'firecrawl', 'forbidden', 'blocked'),
    title: `The target site blocked the scrape`,
    cause: `The site detected automated access and refused it (anti-bot). This persists until request characteristics change.`,
    fix: `Try a different source URL for this phone, or a template with browser rendering / proxy rotation.`,
  },

  // ── 5.4 Firecrawl rate limit ─────────────────────────────────────────────
  {
    code: '5.4',
    severity: 'transient',
    retryable: true,
    test: (t, s) => (s === 429 || has(t, '429')) && has(t, 'firecrawl'),
    title: `Firecrawl is rate-limited`,
    cause: `The team's per-minute or concurrency limit was hit (all keys on the team share it).`,
    fix: `Retry after the Retry-After delay. Reduce parallel scrapes if constant.`,
  },

  // ── 5.6 Firecrawl no content ─────────────────────────────────────────────
  {
    code: '5.6',
    severity: 'blocking',
    test: (t) =>
      has(t, 'firecrawl') &&
      has(t, 'success=false', 'markdown missing', 'screenshots', 'no usable'),
    title: `Scrape returned no usable content`,
    cause: `Firecrawl responded, but the page had no markdown / required screenshots — nothing to extract.`,
    fix: `Verify the URL loads real content; try a different template or source.`,
  },

  // ── 6.1 Storage duplicate ────────────────────────────────────────────────
  {
    code: '6.1',
    severity: 'partial',
    test: (t) => has(t, 'StorageDuplicateError', 'already exists at path'),
    title: `File already exists in storage`,
    cause: `An object is already stored at this path (usually a re-run).`,
    fix: `Usually safe — re-runs reuse the existing file. Only a problem if the path should have been unique.`,
  },

  // ── 6.2 Storage fetch ────────────────────────────────────────────────────
  {
    code: '6.2',
    severity: 'transient',
    retryable: true,
    test: (t) => has(t, 'StorageFetchError'),
    title: `Couldn't read a file from storage`,
    cause: `A stored file (transcript / scrape) couldn't be retrieved — signed-URL or transient HTTP failure.`,
    fix: `Retry. If it persists, the file may be missing at its recorded path.`,
  },

  // ── 7.1 Backend unreachable ──────────────────────────────────────────────
  {
    code: '7.1',
    severity: 'transient',
    retryable: true,
    test: (_t, s) => s === 0,
    title: `Can't reach the backend`,
    cause: `The request never got a response — the API server may be down or the network dropped.`,
    fix: `Confirm the admin backend is running and NEXT_PUBLIC_ADMIN_API_URL is correct.`,
  },

  // ── 7.2 Unauthorized ─────────────────────────────────────────────────────
  {
    code: '7.2',
    severity: 'config',
    test: (_t, s, path) => (s === 401 || s === 403) && path.startsWith('/approval/'),
    title: `Not authorized for this action`,
    cause: `The admin API key or header was missing or rejected.`,
    fix: `Check that NEXT_PUBLIC_ADMIN_API_KEY matches the backend's ADMIN_API_KEY.`,
  },
]

// ── Finalization & fallback ──────────────────────────────────────────────────

function resolve<T>(v: T | ((f: ExtractedFields) => T), f: ExtractedFields): T {
  return typeof v === 'function' ? (v as (f: ExtractedFields) => T)(f) : v
}

function finalize(
  m: Matcher,
  fields: ExtractedFields,
  status: number,
  raw: string,
): ParsedError {
  return {
    title: resolve(m.title, fields),
    cause: resolve(m.cause, fields),
    fix: resolve(m.fix, fields),
    severity: m.severity,
    code: m.code,
    status,
    fields,
    raw,
    retryable: m.retryable ?? m.severity === 'transient',
  }
}

function genericFallback(status: number, raw: string, _path: string): ParsedError {
  if (status === 404) {
    return {
      title: `Not found`,
      cause: `The requested record or route doesn't exist.`,
      fix: `Refresh — the item may have been removed, or the URL is stale.`,
      severity: 'blocking',
      code: '7.3',
      status,
      fields: {},
      raw,
      retryable: false,
    }
  }
  // 7.4 unhandled server error — the only place raw text is worth surfacing,
  // and even here it goes in `raw` (collapsed), not the title.
  return {
    title: `The server hit an unexpected error`,
    cause: `Something failed on the backend that isn't specifically classified.`,
    fix: `Check the raw detail below and the backend logs. Retry once in case it was transient.`,
    severity: 'blocking',
    code: '7.4',
    status: status < 0 ? 500 : status,
    fields: {},
    raw,
    retryable: false,
  }
}

// ── Convenience: short one-liner for toasts (benign successes only) ──────────

/** For genuinely short, non-detailed notifications only. Not for real errors. */
export function shortLine(p: ParsedError): string {
  return p.title
}

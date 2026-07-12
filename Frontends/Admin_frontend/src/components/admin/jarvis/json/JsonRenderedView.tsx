'use client'

import { useMemo, useState, useEffect } from 'react'
import { useJarvisStore, type FlaggedConflict } from '@/store/jarvisStore'
import { FieldRow, toLabel } from './FieldRow'
import { ConflictRow } from './ConflictRow'
import { CameraLensesEditor } from './CameraLensesEditor'
import { SECTION_ORDER, FIELD_ORDER, orderEntries } from './fieldOrder'
import { cn } from '@/lib/utils'
import { ChevronRight } from 'lucide-react'
import type { LensObject } from './cameraLensOps'

// ── Section accordion ──────────────────────────────────────────────────────

function Section({
  title, sectionKey, children, defaultOpen = false,
}: {
  title: string; sectionKey: string; children: React.ReactNode; defaultOpen?: boolean
}) {
  const [open, setOpen] = useState(defaultOpen)
  const fieldFocusRequest = useJarvisStore((s) => s.fieldFocusRequest)

  // Auto-expand when a staging breadcrumb focuses a field inside this section.
  // Match on the section key prefix (e.g. focus 'os_and_security.biometrics'
  // opens the 'os_and_security' section).
  useEffect(() => {
    if (!fieldFocusRequest) return
    const fp = fieldFocusRequest.fieldPath
    if (fp === sectionKey || fp.startsWith(`${sectionKey}.`) || fp.startsWith(`${sectionKey}[`)) {
      setOpen(true)
    }
  }, [fieldFocusRequest, sectionKey])

  return (
    <div className="border-b border-[var(--color-border)] last:border-0">
      <button
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center gap-2 px-3 py-2 hover:bg-[var(--lp-accent-soft)] transition-colors text-left"
      >
        <ChevronRight className={cn(
          'w-3 h-3 text-[var(--color-text-muted)] flex-shrink-0 transition-transform duration-150',
          open && 'rotate-90',
        )} />
        <span className="text-[10px] font-semibold uppercase tracking-widest text-[var(--color-text-muted)]">
          {title}
        </span>
      </button>
      {open && <div className="pb-2">{children}</div>}
    </div>
  )
}

// ── Recursive node renderer ────────────────────────────────────────────────

interface NodeRendererProps {
  path:        string
  keyName:     string
  value:       unknown
  depth:       number
  conflictMap: Map<string, FlaggedConflict>
}

export function NodeRenderer({ path, keyName, value, depth, conflictMap }: NodeRendererProps) {
  const label = toLabel(keyName)

  // The top-level section root is the first path segment (before any '.' or '[').
  // Used to look up the canonical field order for this section, which applies
  // both to the section object itself and to each element of an array section
  // (e.g. 'displays[0].panel_type' → root 'displays').
  const sectionRoot = path.split(/[.[]/)[0]
  const fieldOrder = FIELD_ORDER[sectionRoot]

  // Conflict check for this exact path
  if (conflictMap.has(path)) {
    return (
      <ConflictRow
        key={path}
        conflict={conflictMap.get(path)!}
        depth={depth}
      />
    )
  }

  // Special case — camera_lenses[] gets structural add/remove controls and
  // canonical-order enforcement. Render via the dedicated editor, which still
  // delegates each lens's fields back to NodeRenderer. Also handles an empty
  // array (so the "Add lens" button is always available).
  if (path === 'camera_lenses' && Array.isArray(value)) {
    return (
      <CameraLensesEditor
        key={path}
        path={path}
        label={label}
        lenses={value as LensObject[]}
        depth={depth}
        conflictMap={conflictMap}
      />
    )
  }

  // Nested object — render as a sub-section with all children
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>
    return (
      <div key={path}>
        {depth > 0 && (
          <p className={cn(
            'text-[9px] uppercase tracking-widest text-[var(--color-text-disabled)] font-semibold mt-2 mb-0.5',
          )} style={{ paddingLeft: `${depth * 12 + 12}px` }}>
            {label}
          </p>
        )}
        {orderEntries(Object.entries(obj), fieldOrder).map(([k, v]) => (
          <NodeRenderer
            key={`${path}.${k}`}
            path={`${path}.${k}`}
            keyName={k}
            value={v}
            depth={depth + (depth > 0 ? 1 : 0)}
            conflictMap={conflictMap}
          />
        ))}
      </div>
    )
  }

  // Array of objects — each element is a numbered sub-group
  if (Array.isArray(value) && value.length > 0 && typeof value[0] === 'object' && value[0] !== null) {
    return (
      <div key={path}>
        {(value as Record<string, unknown>[]).map((item, idx) => (
          <div key={`${path}[${idx}]`}>
            <p className={cn(
              'text-[9px] uppercase tracking-widest text-[var(--color-text-disabled)] font-semibold mt-2 mb-0.5',
            )} style={{ paddingLeft: `${depth * 12 + 12}px` }}>
              {label} [{idx}]
            </p>
            {orderEntries(Object.entries(item as Record<string, unknown>), fieldOrder).map(([k, v]) => (
              <NodeRenderer
                key={`${path}[${idx}].${k}`}
                path={`${path}[${idx}].${k}`}
                keyName={k}
                value={v}
                depth={depth + 1}
                conflictMap={conflictMap}
              />
            ))}
          </div>
        ))}
      </div>
    )
  }

  // Scalar (string, number, boolean, null) or array of primitives
  return (
    <FieldRow
      key={path}
      fieldPath={path}
      label={label}
      value={value}
      depth={depth}
    />
  )
}

// ── JsonRenderedView ───────────────────────────────────────────────────────

export function JsonRenderedView() {
  const phonePackage = useJarvisStore((s) => s.phonePackage)
  const finalJson    = phonePackage?.final_json

  // Build field_path → conflict map once per render
  const conflictMap = useMemo<Map<string, FlaggedConflict>>(() => {
    const m = new Map<string, FlaggedConflict>()
    for (const c of phonePackage?.flagged_conflicts ?? []) {
      m.set(c.field_path, c)
    }
    return m
  }, [phonePackage?.flagged_conflicts])

  if (!finalJson) {
    return (
      <div className="flex items-center justify-center h-full">
        <p className="text-sm text-[var(--color-text-disabled)]">No spec data available</p>
      </div>
    )
  }

  return (
    <div id="jarvis-rendered-scroll" className="h-full panel-scroll-light pb-[280px]">
      {orderEntries(Object.entries(finalJson), SECTION_ORDER).map(([sectionKey, sectionValue]) => (
        <Section key={sectionKey} title={toLabel(sectionKey)} sectionKey={sectionKey}>
          <NodeRenderer
            path={sectionKey}
            keyName={sectionKey}
            value={sectionValue}
            depth={0}
            conflictMap={conflictMap}
          />
        </Section>
      ))}
    </div>
  )
}

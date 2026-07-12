'use client'

import { useEffect, useState, useCallback } from 'react'
import {
  KeyRound, Plus, Trash2, Power, Crown, Loader2, Pencil, Check, X,
  Server, Globe, Youtube, Sparkles, Database, Network, ChevronRight,
} from 'lucide-react'
import {
  listApiKeys, addApiKey, updateApiKey, deleteApiKey, listAdmins,
  listInfrastructureKeys,
  type ApiKeyMeta, type AdminRow, type InfraKey,
} from '@/lib/adminsApi'
import { apiErrorMessage } from '@/lib/adminApi'
import { useAuthStore } from '@/store/authStore'

/**
 * API keys.
 *
 * God (level 0) sees TWO sections:
 *   1. Shared / Infrastructure — the backend's own env-var secrets (Gemini,
 *      YouTube, Firecrawl, Supabase, Proxy), masked to last4, read-only.
 *   2. Per-admin vault — every admin's personal Gemini/YouTube keys.
 *
 * Admins (level 1) see ONLY their own vault keys — never the infrastructure
 * section, never other admins' keys. They can add Gemini and YouTube keys.
 *
 * No full key value is ever shown anywhere — only •••last4.
 */

// Providers an ADMIN can add to their personal vault.
const VAULT_PROVIDERS = ['gemini', 'youtube'] as const
const PROVIDER_LABEL: Record<string, string> = {
  gemini: 'Gemini', youtube: 'YouTube', firecrawl: 'Firecrawl', other: 'Other',
}

function InfraIcon({ provider }: { provider: string }) {
  const cls = 'w-4 h-4'
  switch (provider) {
    case 'gemini': return <Sparkles className={cls} />
    case 'youtube': return <Youtube className={cls} />
    case 'firecrawl': return <Globe className={cls} />
    case 'supabase': return <Database className={cls} />
    case 'supabase_url': return <Globe className={cls} />
    case 'proxy': return <Network className={cls} />
    default: return <Server className={cls} />
  }
}

export default function ApiKeysPage() {
  const admin = useAuthStore((s) => s.admin)
  const isGod = admin?.permission_level === 0

  const [keys, setKeys] = useState<ApiKeyMeta[]>([])
  const [admins, setAdmins] = useState<AdminRow[]>([])
  const [infra, setInfra] = useState<InfraKey[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  // Add-form state
  const [adding, setAdding] = useState(false)
  const [newKey, setNewKey] = useState('')
  const [provider, setProvider] = useState<string>('gemini')
  const [keyLabel, setKeyLabel] = useState('')
  const [submitting, setSubmitting] = useState(false)

  // Inline relabel state
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editLabel, setEditLabel] = useState('')

  // Which expandable infra rows (e.g. the proxy) are open.
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [k, a, inf] = await Promise.all([
        listApiKeys(isGod), // God sees all vault keys; admins see their own
        isGod ? listAdmins() : Promise.resolve([] as AdminRow[]),
        isGod ? listInfrastructureKeys() : Promise.resolve([] as InfraKey[]),
      ])
      setKeys(k)
      setAdmins(a)
      setInfra(inf)
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not load API keys.'))
    } finally {
      setLoading(false)
    }
  }, [isGod])

  useEffect(() => { load() }, [load])

  function ownerName(adminId: string): string {
    if (admin && adminId === admin.admin_id) return 'You'
    const a = admins.find((x) => x.admin_id === adminId)
    return a ? (a.display_name || a.username) : 'Unknown admin'
  }

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault()
    if (submitting || !newKey.trim()) return
    setSubmitting(true)
    setError(null)
    try {
      await addApiKey({
        api_key: newKey.trim(),
        provider,
        key_label: keyLabel.trim() || undefined,
      })
      setNewKey(''); setKeyLabel(''); setProvider('gemini'); setAdding(false)
      await load()
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not add the key.'))
    } finally {
      setSubmitting(false)
    }
  }

  async function handleToggle(k: ApiKeyMeta) {
    setError(null)
    try {
      await updateApiKey(k.key_id, { is_active: !k.is_active })
      await load()
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not update the key.'))
    }
  }

  async function handleSaveLabel(k: ApiKeyMeta) {
    setError(null)
    try {
      await updateApiKey(k.key_id, { key_label: editLabel.trim() })
      setEditingId(null)
      await load()
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not rename the key.'))
    }
  }

  async function handleDelete(k: ApiKeyMeta) {
    if (!confirm(`Delete the ${PROVIDER_LABEL[k.provider] ?? k.provider} key ending •••${k.key_last4 ?? '????'}? This can't be undone.`)) return
    setError(null)
    try {
      await deleteApiKey(k.key_id)
      await load()
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not delete the key.'))
    }
  }

  // Group vault keys by provider.
  const grouped = VAULT_PROVIDERS
    .map((p) => ({ provider: p as string, items: keys.filter((k) => k.provider === p) }))
    .filter((g) => g.items.length > 0)
  // Any keys with a provider outside the known vault set (legacy) still show.
  const otherKeys = keys.filter((k) => !VAULT_PROVIDERS.includes(k.provider as any))
  if (otherKeys.length) grouped.push({ provider: 'other', items: otherKeys })

  return (
    <div className="lp-scene max-w-3xl mx-auto">
      <header className="mb-6">
        <div className="flex items-center gap-2.5">
          <span className="flex items-center justify-center w-9 h-9 rounded-xl bg-[var(--lp-blue-soft)] text-[var(--lp-blue-deep)]">
            <KeyRound className="w-4 h-4" />
          </span>
          <div className="flex-1">
            <div className="flex items-center gap-2">
              <h1 className="lp-serif text-2xl text-[var(--color-text-primary)] leading-tight">API keys</h1>
              {isGod && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[var(--lp-gold-soft)] text-[var(--lp-gold-deep)]">
                  <Crown className="w-3 h-3" /> Field Marshal
                </span>
              )}
            </div>
            <p className="text-sm text-[var(--color-text-muted)]">
              {isGod
                ? 'Shared infrastructure keys and every admin’s personal keys.'
                : 'Your paid provider keys. Add a Gemini key before running the pipeline.'}
            </p>
          </div>
        </div>
      </header>

      {error && <p className="lp-login-error mb-4" role="alert">{error}</p>}

      {/* ── Shared / Infrastructure (God only, read-only) ───────────────── */}
      {isGod && (
        <section className="mb-8">
          <div className="flex items-center gap-2 mb-2">
            <Server className="w-4 h-4 text-[var(--color-text-muted)]" />
            <h2 className="text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">
              Shared / infrastructure
            </h2>
          </div>
          <p className="text-[12px] text-[var(--color-text-muted)] mb-3">
            Stored in the backend’s environment (host config), not the database. Read-only, masked.
          </p>
          {loading && infra.length === 0 ? (
            <div className="flex items-center gap-2 text-sm text-[var(--color-text-muted)] py-4">
              <Loader2 className="w-4 h-4 animate-spin" /> Loading…
            </div>
          ) : (
            <ul className="flex flex-col gap-2">
              {infra.map((k) => {
                const hasChildren = !!k.children && k.children.length > 0
                const isOpen = !!expanded[k.provider]
                return (
                  <li key={k.provider} className="lp-surface overflow-hidden">
                    <div
                      className={`px-4 py-3 flex items-center gap-3 ${hasChildren ? 'cursor-pointer select-none' : ''}`}
                      onClick={hasChildren ? () => setExpanded((s) => ({ ...s, [k.provider]: !isOpen })) : undefined}
                    >
                      <span className={`flex items-center justify-center w-8 h-8 rounded-lg flex-shrink-0 ${
                        k.present ? 'bg-[var(--lp-gold-soft)] text-[var(--lp-gold-deep)]' : 'bg-[var(--color-bg-elevated)] text-[var(--color-text-disabled)]'
                      }`}>
                        <InfraIcon provider={k.provider} />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium text-[var(--color-text-primary)] truncate">
                          {k.name}
                        </p>
                        <p className="text-[11px] text-[var(--color-text-muted)] mt-0.5">
                          {k.present ? 'Configured' : 'Not set'}
                          {k.note ? ` · ${k.note}` : ''}
                        </p>
                      </div>
                      {(k.full || (k.present && k.last4)) && (
                        <span className="font-mono text-[12px] text-[var(--color-text-muted)] flex-shrink-0 text-right">
                          {k.full ? k.full : `…${k.last4}`}
                        </span>
                      )}
                      {hasChildren && (
                        <ChevronRight
                          className={`w-4 h-4 text-[var(--color-text-muted)] flex-shrink-0 transition-transform ${isOpen ? 'rotate-90' : ''}`}
                        />
                      )}
                    </div>

                    {hasChildren && isOpen && (
                      <ul className="border-t border-[var(--color-border)] bg-[var(--color-bg-elevated)]/40">
                        {k.children!.map((c) => (
                          <li key={c.name} className="flex items-center justify-between px-4 py-2 pl-14 text-[13px]">
                            <span className="text-[var(--color-text-body)]">{c.name}</span>
                            <span className="font-mono text-[var(--color-text-muted)]">
                              {c.full != null ? c.full : c.last4 ? `…${c.last4}` : '—'}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
        </section>
      )}

      {/* ── Per-admin vault ─────────────────────────────────────────────── */}
      <section>
        <div className="flex items-center gap-2 mb-2">
          <KeyRound className="w-4 h-4 text-[var(--color-text-muted)]" />
          <h2 className="text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">
            {isGod ? 'Admin keys' : 'Your keys'}
          </h2>
        </div>

        {/* Add key */}
        {!adding ? (
          <button onClick={() => setAdding(true)} className="lp-btn-ghost inline-flex items-center gap-2 px-3.5 py-2 text-sm mb-4">
            <Plus className="w-4 h-4" /> Add a key
          </button>
        ) : (
          <form onSubmit={handleAdd} className="lp-surface p-4 mb-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-1">
                <label className="lp-login-label">Provider</label>
                <select
                  value={provider}
                  onChange={(e) => setProvider(e.target.value)}
                  className="lp-login-input"
                  disabled={submitting}
                >
                  {VAULT_PROVIDERS.map((p) => (
                    <option key={p} value={p}>{PROVIDER_LABEL[p]}</option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="lp-login-label">Label (optional)</label>
                <input
                  value={keyLabel}
                  onChange={(e) => setKeyLabel(e.target.value)}
                  className="lp-login-input"
                  placeholder="e.g. Personal paid tier"
                  disabled={submitting}
                />
              </div>
            </div>
            <div className="mt-3">
              <label className="lp-login-label">API key</label>
              <input
                value={newKey}
                onChange={(e) => setNewKey(e.target.value)}
                className="lp-login-input font-mono"
                placeholder="Paste the key — stored encrypted, shown only as •••last4"
                spellCheck={false}
                autoComplete="off"
                disabled={submitting}
              />
            </div>
            <div className="flex items-center gap-2 mt-4">
              <button type="submit" className="lp-btn-blue px-3.5 py-2 text-sm inline-flex items-center gap-2" disabled={submitting || !newKey.trim()}>
                {submitting ? <><Loader2 className="w-4 h-4 animate-spin" /> Saving…</> : 'Save key'}
              </button>
              <button type="button" onClick={() => { setAdding(false); setNewKey(''); setKeyLabel('') }} className="lp-btn-ghost px-3.5 py-2 text-sm" disabled={submitting}>
                Cancel
              </button>
            </div>
          </form>
        )}

        {/* Vault list, grouped by provider */}
        {loading ? (
          <div className="flex items-center gap-2 text-sm text-[var(--color-text-muted)] py-8 justify-center">
            <Loader2 className="w-4 h-4 animate-spin" /> Loading keys…
          </div>
        ) : keys.length === 0 ? (
          <div className="lp-surface p-8 text-center">
            <p className="text-sm text-[var(--color-text-muted)]">
              No keys yet. Add a Gemini key with the button above to start running the pipeline under your own quota.
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-5">
            {grouped.map(({ provider: p, items }) => (
              <div key={p}>
                <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)] mb-2">
                  {PROVIDER_LABEL[p]} <span className="text-[var(--color-text-disabled)]">· {items.length}</span>
                </h3>
                <ul className="flex flex-col gap-2">
                  {items.map((k) => (
                    <li key={k.key_id} className="lp-surface px-4 py-3 flex items-center gap-3">
                      <span className="flex items-center justify-center w-8 h-8 rounded-lg bg-[var(--lp-blue-soft)] text-[var(--lp-blue-deep)] flex-shrink-0">
                        <KeyRound className="w-4 h-4" />
                      </span>
                      <div className="min-w-0 flex-1">
                        {editingId === k.key_id ? (
                          <div className="flex items-center gap-2">
                            <input
                              value={editLabel}
                              onChange={(e) => setEditLabel(e.target.value)}
                              className="lp-login-input h-8 text-sm flex-1"
                              placeholder="Key label"
                              autoFocus
                              onKeyDown={(e) => { if (e.key === 'Enter') handleSaveLabel(k); if (e.key === 'Escape') setEditingId(null) }}
                            />
                            <button onClick={() => handleSaveLabel(k)} title="Save" className="flex items-center justify-center w-7 h-7 rounded-md text-[var(--color-done)] hover:bg-[var(--lp-blue-soft)]">
                              <Check className="w-4 h-4" />
                            </button>
                            <button onClick={() => setEditingId(null)} title="Cancel" className="flex items-center justify-center w-7 h-7 rounded-md text-[var(--color-text-muted)] hover:bg-[var(--color-bg-elevated)]">
                              <X className="w-4 h-4" />
                            </button>
                          </div>
                        ) : (
                          <>
                            <p className="text-sm font-medium text-[var(--color-text-primary)] truncate">
                              {k.key_label || `${PROVIDER_LABEL[k.provider] ?? k.provider} key`}
                            </p>
                            <p className="text-[11px] text-[var(--color-text-muted)] mt-0.5">
                              {isGod && <span className="text-[var(--lp-gold-deep)]">{ownerName(k.admin_id)} · </span>}
                              {k.is_active ? 'Active' : 'Disabled'}
                            </p>
                          </>
                        )}
                      </div>

                      {editingId !== k.key_id && (
                        <>
                          <span className="font-mono text-[12px] text-[var(--color-text-muted)] flex-shrink-0 mr-1">
                            …{k.key_last4 ?? '????'}
                          </span>
                          <button
                            onClick={() => { setEditingId(k.key_id); setEditLabel(k.key_label ?? '') }}
                            title="Rename"
                            className="flex items-center justify-center w-8 h-8 rounded-lg text-[var(--color-text-muted)] hover:text-[var(--lp-accent)] hover:bg-[var(--lp-blue-soft)] transition-colors"
                          >
                            <Pencil className="w-4 h-4" />
                          </button>
                          <button
                            onClick={() => handleToggle(k)}
                            title={k.is_active ? 'Disable' : 'Enable'}
                            className={`flex items-center justify-center w-8 h-8 rounded-lg transition-colors ${
                              k.is_active
                                ? 'text-[var(--color-done)] hover:bg-[var(--lp-blue-soft)]'
                                : 'text-[var(--color-text-disabled)] hover:bg-[var(--color-bg-elevated)]'
                            }`}
                          >
                            <Power className="w-4 h-4" />
                          </button>
                          <button
                            onClick={() => handleDelete(k)}
                            title="Delete"
                            className="flex items-center justify-center w-8 h-8 rounded-lg text-[var(--color-error)] hover:bg-[rgba(194,53,31,0.08)] transition-colors"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}

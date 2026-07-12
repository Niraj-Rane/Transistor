'use client'

/**
 * DEPRECATED SHIM. The canonical navbar alert bell lives at
 * `@/components/admin/monitoring/AlertBell` (imported by AdminNavbar). This file
 * previously held a duplicate implementation; it now just re-exports the
 * canonical component under both names so any stray import keeps working without
 * a second, divergent copy of the logic.
 */

export { AlertBell, AlertBell as AlertsBell } from '@/components/admin/monitoring/AlertBell'

'use client'

import { Suspense } from 'react'
import { EmbeddingConsole } from '@/components/admin/embedding/EmbeddingConsole'

// The Embedding tab — manual review-and-trigger surface for the semantic
// embedding pipeline. After a phone is committed and Run C has run, the admin
// comes here to read the exact document that will be embedded (Run B
// experiences + emitted Run C inferences + the [SPECS] tail, post-trim), then
// triggers the embed explicitly. Embedding is no longer automatic.
export default function EmbeddingPage() {
  return (
    <Suspense fallback={null}>
      <EmbeddingConsole />
    </Suspense>
  )
}

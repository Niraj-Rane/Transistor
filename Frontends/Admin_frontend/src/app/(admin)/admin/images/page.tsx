'use client'

import { Suspense } from 'react'
import { ImageConsole } from '@/components/admin/images/ImageConsole'

// The Images tab — human-in-the-loop phone image ingestion (C8). The admin
// picks a source URL for a committed phone + angle, the backend validates it,
// hands it to the serverless rembg container (background removal, hole-fill,
// front/back split, crop, WebP), and stages the result. The admin then reviews
// each staged render and approves or denies it. The frontend catalog only ever
// serves approved images.
export default function ImagesPage() {
  return (
    <Suspense fallback={null}>
      <ImageConsole />
    </Suspense>
  )
}

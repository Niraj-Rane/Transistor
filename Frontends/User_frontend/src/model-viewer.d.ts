// Ambient JSX typing for the <model-viewer> custom element (@google/model-viewer).
import type React from 'react'

declare global {
  namespace JSX {
    interface IntrinsicElements {
      'model-viewer': React.DetailedHTMLProps<
        React.HTMLAttributes<HTMLElement> & { [attr: string]: unknown },
        HTMLElement
      >
    }
  }
}

export {}

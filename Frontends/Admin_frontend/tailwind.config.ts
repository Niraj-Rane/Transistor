import type { Config } from 'tailwindcss'

const config: Config = {
  content: ['./src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        'bg-base':        'var(--color-bg-base)',
        'bg-surface':     'var(--color-bg-surface)',
        'bg-elevated':    'var(--color-bg-elevated)',
        'border-default': 'var(--color-border)',
        'border-subtle':  'var(--color-border-subtle)',
        'text-primary':   'var(--color-text-primary)',
        'text-body':      'var(--color-text-body)',
        'text-muted':     'var(--color-text-muted)',
        'text-disabled':  'var(--color-text-disabled)',
        'blue-primary':   'var(--color-blue-primary)',
        'blue-hover':     'var(--color-blue-hover)',
        'status-pending':  'var(--color-pending)',
        'status-running':  'var(--color-running)',
        'status-partial':  'var(--color-partial)',
        'status-raw':      'var(--color-raw)',
        'status-done':     'var(--color-done)',
        'status-error':    'var(--color-error)',
        'status-conflict': 'var(--color-conflict)',
        'status-ai':       'var(--color-ai)',
      },
      boxShadow: {
        'glow-sm': 'var(--glow-sm)',
        'glow-md': 'var(--glow-md)',
        'glow-lg': 'var(--glow-lg)',
      },
    },
  },
  plugins: [],
}
export default config

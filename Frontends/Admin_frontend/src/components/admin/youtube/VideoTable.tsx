'use client'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { adminApi, AdminApiError } from '@/lib/adminApi'
import { StatusDot, type StatusColor } from '@/components/admin/shared/StatusDot'
import { useToast } from '@/components/admin/shared/Toast'
import { cn } from '@/lib/utils'
import { useState } from 'react'
import { FileText, ExternalLink, Ban, Trash2 } from 'lucide-react'

export interface VideoItem {
  video_registry_id: number
  yt_video_id:       string
  video_url:         string
  video_title:       string
  published_at:      string | null
  status:            'not_fetched' | 'currently_fetching' | 'fetched_raw' | 'failed'
  badge_color:       'gray' | 'yellow' | 'green' | 'red'
  channel_name:      string
  channel_handle:    string
  language:          string
}

interface VideosResponse { videos: VideoItem[] }

interface SrtResponse {
  signed_url: string
  expires_in: number
  srt_path:   string
}

interface FetchTranscriptResponse {
  success: boolean
  exec_id: number
  message: string
}

const STATUS_COLOR: Record<VideoItem['status'], StatusColor> = {
  not_fetched:        'pending',
  currently_fetching: 'running',
  fetched_raw:        'done',
  failed:             'error',
}

const STATUS_LABEL: Record<VideoItem['status'], string> = {
  not_fetched:        'Not fetched',
  currently_fetching: 'Fetching…',
  fetched_raw:        'Fetched',
  failed:             'Failed',
}

function formatDate(iso: string | null): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleDateString('en-IN', {
    day: '2-digit', month: 'short', year: 'numeric',
  })
}

interface VideoRowProps {
  video:      VideoItem
  brand:      string
  modelName:  string
  onRefetch:  () => void
}

function VideoRow({ video, brand, modelName, onRefetch }: VideoRowProps) {
  const toast = useToast()
  const [fetching, setFetching] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)   // ban scope menu
  const [busy, setBusy] = useState(false)           // ban/delete in flight

  async function handleFetchTranscript() {
    setFetching(true)
    try {
      await adminApi<FetchTranscriptResponse>('/admin/youtube/fetch-transcript', {
        method: 'POST',
        body:   { video_registry_id: video.video_registry_id },
      })
      toast.success(`Transcript fetched for "${video.video_title}"`)
      onRefetch()
    } catch (err) {
      let msg = 'Failed to fetch transcript'
      if (err instanceof AdminApiError) {
        if (err.status === 409) msg = 'Fetch already in progress'
        else {
          const d = err.detail as { detail?: string } | string | null
          msg = typeof d === 'string' ? d : d?.detail ?? msg
        }
      }
      toast.error(msg)
    } finally {
      setFetching(false)
    }
  }

  async function handleViewSrt() {
    try {
      const res = await adminApi<SrtResponse>(
        `/admin/youtube/transcript/${video.video_registry_id}/srt`
      )
      window.open(res.signed_url, '_blank', 'noopener,noreferrer')
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 404) {
        toast.warning('No transcript file yet for this video')
      } else {
        toast.error('Failed to get SRT URL')
      }
    }
  }

  async function handleDelete() {
    setBusy(true)
    try {
      await adminApi(`/admin/youtube/video/${video.video_registry_id}`, { method: 'DELETE' })
      toast.success('Video removed from this list')
      onRefetch()
    } catch {
      toast.error('Failed to delete video')
    } finally {
      setBusy(false)
    }
  }

  async function handleBan(scope: 'phone' | 'global') {
    setMenuOpen(false)
    setBusy(true)
    try {
      await adminApi(`/admin/youtube/video/${video.video_registry_id}/ban`, {
        method: 'POST',
        body:   { scope },
      })
      toast.success(
        scope === 'global'
          ? 'Banned everywhere — will be skipped for every phone'
          : 'Banned for this phone — will be skipped on re-search',
      )
      onRefetch()
    } catch {
      toast.error('Failed to ban video')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={cn(
      'grid grid-cols-[1fr_90px_80px_auto] gap-3 px-3 py-2.5 items-center',
      'rounded-lg transition-colors hover:bg-[var(--color-bg-elevated)]',
    )}>
      {/* Title + meta */}
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <StatusDot color={STATUS_COLOR[video.status]} size="sm" />
          <a
            href={video.video_url}
            target="_blank"
            rel="noopener noreferrer"
            className="text-sm text-[var(--color-text-body)] hover:text-[var(--color-blue-hover)] truncate block"
            title={video.video_title}
          >
            {video.video_title}
          </a>
        </div>
        <p className="text-[10px] text-[var(--color-text-disabled)] mt-0.5 pl-4 truncate">
          {video.channel_name} · {video.language} · {formatDate(video.published_at)}
        </p>
      </div>

      {/* Status */}
      <span className="text-xs text-[var(--color-text-muted)] text-right">
        {STATUS_LABEL[video.status]}
      </span>

      {/* Published */}
      <span className="text-xs text-[var(--color-text-disabled)] text-right">
        {formatDate(video.published_at)}
      </span>

      {/* Actions */}
      <div className="flex items-center gap-1.5 justify-end">
        {/* View SRT — only if fetched */}
        {video.status === 'fetched_raw' && (
          <button
            onClick={handleViewSrt}
            title="View SRT transcript"
            className="p-1.5 rounded-md text-[var(--color-text-muted)] hover:text-[var(--color-blue-hover)] hover:bg-[var(--color-bg-elevated)] transition-colors"
          >
            <FileText className="w-3.5 h-3.5" />
          </button>
        )}

        {/* Fetch transcript — not_fetched or failed */}
        {(video.status === 'not_fetched' || video.status === 'failed') && (
          <button
            onClick={handleFetchTranscript}
            disabled={fetching}
            title="Fetch transcript"
            className={cn(
              'px-2 py-1 rounded-md text-xs font-medium transition-colors',
              fetching
                ? 'opacity-50 cursor-wait text-[var(--color-text-muted)]'
                : 'text-[var(--color-blue-primary)] hover:bg-[var(--color-blue-primary)]/10',
            )}
          >
            {fetching ? 'Fetching…' : 'Fetch'}
          </button>
        )}

        {/* YouTube link */}
        <a
          href={video.video_url}
          target="_blank"
          rel="noopener noreferrer"
          title="Open on YouTube"
          className="p-1.5 rounded-md text-[var(--color-text-muted)] hover:text-[var(--color-blue-hover)] hover:bg-[var(--color-bg-elevated)] transition-colors"
        >
          <ExternalLink className="w-3.5 h-3.5" />
        </a>

        {/* Ban — opens a small scope menu (phone-only vs global) */}
        <div className="relative">
          <button
            onClick={() => setMenuOpen((o) => !o)}
            disabled={busy}
            title="Ban this video (permanently skip on re-search)"
            className="p-1.5 rounded-md text-[var(--color-text-muted)] hover:text-[var(--color-error)] hover:bg-[var(--color-error)]/10 transition-colors disabled:opacity-50"
          >
            <Ban className="w-3.5 h-3.5" />
          </button>
          {menuOpen && (
            <>
              {/* click-away backdrop */}
              <div className="fixed inset-0 z-10" onClick={() => setMenuOpen(false)} />
              <div className="absolute right-0 top-full mt-1 z-20 w-52 rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-bg-elevated)] shadow-lg py-1">
                <button
                  onClick={() => handleBan('phone')}
                  className="w-full text-left px-3 py-2 text-xs text-[var(--color-text-body)] hover:bg-[var(--color-error)]/10 hover:text-[var(--color-error)] transition-colors"
                >
                  Ban for this phone
                  <span className="block text-[10px] text-[var(--color-text-disabled)]">
                    Wrong phone matched
                  </span>
                </button>
                <button
                  onClick={() => handleBan('global')}
                  className="w-full text-left px-3 py-2 text-xs text-[var(--color-text-body)] hover:bg-[var(--color-error)]/10 hover:text-[var(--color-error)] transition-colors"
                >
                  Ban everywhere
                  <span className="block text-[10px] text-[var(--color-text-disabled)]">
                    Spam / clickbait channel
                  </span>
                </button>
              </div>
            </>
          )}
        </div>

        {/* Delete — removes from this list only (re-search can re-add) */}
        <button
          onClick={handleDelete}
          disabled={busy}
          title="Remove from this list (may reappear on re-search)"
          className="p-1.5 rounded-md text-[var(--color-text-muted)] hover:text-[var(--color-error)] hover:bg-[var(--color-error)]/10 transition-colors disabled:opacity-50"
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  )
}

interface VideoTableProps {
  brand:     string | null
  modelName: string | null
}

function SkeletonRows() {
  return (
    <div className="space-y-1 p-1">
      {Array.from({ length: 4 }).map((_, i) => (
        <div
          key={i}
          className="h-12 rounded-lg bg-[var(--color-bg-elevated)] animate-pulse"
          style={{ opacity: 1 - i * 0.18 }}
        />
      ))}
    </div>
  )
}

export function VideoTable({ brand, modelName }: VideoTableProps) {
  const queryClient = useQueryClient()

  const { data, isLoading, isError } = useQuery({
    queryKey: ['yt-videos', brand, modelName],
    queryFn:  () =>
      adminApi<VideosResponse>('/admin/youtube/videos', {
        query: { brand: brand!, model: modelName! },
      }),
    enabled: !!brand && !!modelName,
  })

  function handleRefetch() {
    queryClient.invalidateQueries({ queryKey: ['yt-videos', brand, modelName] })
    queryClient.invalidateQueries({ queryKey: ['yt-phones', brand] })
  }

  if (!brand || !modelName) {
    return (
      <p className="px-3 py-4 text-sm text-[var(--color-text-disabled)]">
        ← Select a phone
      </p>
    )
  }
  if (isLoading) return <SkeletonRows />
  if (isError) {
    return (
      <p className="px-3 py-4 text-sm text-[var(--color-error)]">
        Failed to load videos — no GSMArena anchor may exist for this phone
      </p>
    )
  }

  const videos = data?.videos ?? []

  if (videos.length === 0) {
    return (
      <p className="px-3 py-4 text-sm text-[var(--color-text-disabled)]">
        No videos registered — run a YouTube search first
      </p>
    )
  }

  return (
    <div className="panel-scroll flex-1">
      {/* Header */}
      <div className="grid grid-cols-[1fr_90px_80px_auto] gap-3 px-3 py-2 text-[10px] font-semibold uppercase tracking-wider text-[var(--color-text-disabled)] border-b border-[var(--color-border-subtle)]">
        <span>Title</span>
        <span className="text-right">Status</span>
        <span className="text-right">Published</span>
        <span className="text-right">Actions</span>
      </div>

      <div className="space-y-0.5 p-1">
        {videos.map((v) => (
          <VideoRow
            key={v.video_registry_id}
            video={v}
            brand={brand}
            modelName={modelName}
            onRefetch={handleRefetch}
          />
        ))}
      </div>
    </div>
  )
}

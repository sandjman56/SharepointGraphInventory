import { useRef, useEffect } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { Row } from '../api'
import { Folder, File } from 'lucide-react'

interface Props {
  rows: Row[]
  scanning: boolean
}

export default function TreeView({ rows, scanning }: Props) {
  const parentRef = useRef<HTMLDivElement>(null)
  const shouldAutoScroll = useRef(true)

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 34,
    overscan: 25,
  })

  // Auto-scroll to bottom while scanning; stop if user scrolls up manually
  useEffect(() => {
    const el = parentRef.current
    if (!el) return
    const onScroll = () => {
      const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 60
      shouldAutoScroll.current = atBottom
    }
    el.addEventListener('scroll', onScroll)
    return () => el.removeEventListener('scroll', onScroll)
  }, [])

  useEffect(() => {
    if (scanning && shouldAutoScroll.current && rows.length > 0) {
      virtualizer.scrollToIndex(rows.length - 1, { behavior: 'smooth' })
    }
  }, [rows.length, scanning])

  return (
    <div className="h-full flex flex-col bg-neutral-950">
      <div ref={parentRef} className="flex-1 overflow-auto">
        <div style={{ height: virtualizer.getTotalSize() }} className="relative w-full">
          {virtualizer.getVirtualItems().map(vRow => {
            const row = rows[vRow.index]
            const depth = row.FolderPath === '/' ? 0 : row.FolderPath.split('/').filter(Boolean).length
            const isFolder = row.ItemType === 'Folder'
            const hasCount = row.ChildItems !== '' && row.ChildItems !== undefined && row.ChildItems !== null

            return (
              <div
                key={vRow.key}
                data-index={vRow.index}
                ref={virtualizer.measureElement}
                style={{ transform: `translateY(${vRow.start}px)` }}
                className={`absolute top-0 left-0 right-0 flex items-center gap-2 px-4 py-1.5 hover:bg-neutral-900/60 transition-colors group ${!row.Accessible ? 'opacity-40' : ''}`}
              >
                {/* Indent */}
                <span style={{ width: depth * 16 }} className="shrink-0" />

                {/* Icon */}
                {isFolder ? (
                  <Folder className="w-3.5 h-3.5 text-arcadis-orange shrink-0" />
                ) : (
                  <File className="w-3.5 h-3.5 text-neutral-600 shrink-0" />
                )}

                {/* Name */}
                <span
                  className={`text-sm truncate ${
                    isFolder ? 'text-arcadis-orange font-medium' : 'text-neutral-400'
                  }`}
                >
                  {row.Name}
                </span>

                {/* Child items badge */}
                {hasCount && (
                  <span className="ml-1 text-xs text-neutral-500 bg-neutral-800/80 px-1.5 py-0.5 rounded-full shrink-0">
                    {row.ChildItems} {Number(row.ChildItems) === 1 ? 'file' : 'files'}
                  </span>
                )}

                {/* Extension pill for files */}
                {!isFolder && row.Extension && (
                  <span className="ml-auto text-xs text-neutral-600 shrink-0 opacity-0 group-hover:opacity-100 transition-opacity">
                    .{row.Extension}
                  </span>
                )}

                {/* Error */}
                {row.Error && (
                  <span className="ml-2 text-xs text-red-400 truncate shrink-0">{row.Error}</span>
                )}
              </div>
            )
          })}
        </div>
      </div>

      {/* Status bar */}
      <div className="shrink-0 flex items-center gap-3 px-4 py-2 border-t border-neutral-800/60 text-xs text-neutral-500">
        {scanning ? (
          <>
            <span className="w-1.5 h-1.5 bg-arcadis-orange rounded-full animate-breathing" />
            <span>Scanning… {rows.length.toLocaleString()} items found</span>
          </>
        ) : (
          <span>{rows.length.toLocaleString()} items</span>
        )}
      </div>
    </div>
  )
}

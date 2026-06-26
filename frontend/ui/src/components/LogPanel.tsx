import { useEffect, useRef, useState } from 'react'
import { X, Copy, Check, Terminal } from 'lucide-react'

interface Props {
  lines: string[]
  onClose: () => void
}

export default function LogPanel({ lines, onClose }: Props) {
  const [pos, setPos] = useState(() => ({
    x: Math.max(0, window.innerWidth - 730),
    y: 50,
  }))
  const [copied, setCopied] = useState(false)
  const dragging = useRef(false)
  const dragOffset = useRef({ x: 0, y: 0 })
  const bottomRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)

  // Auto-scroll to bottom when new lines arrive
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [lines.length])

  // ESC to close
  useEffect(() => {
    const handler = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [onClose])

  // Drag logic
  const onHeaderMouseDown = (e: React.MouseEvent) => {
    dragging.current = true
    dragOffset.current = { x: e.clientX - pos.x, y: e.clientY - pos.y }
    e.preventDefault()
  }

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!dragging.current) return
      setPos({ x: e.clientX - dragOffset.current.x, y: e.clientY - dragOffset.current.y })
    }
    const onUp = () => { dragging.current = false }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [])

  const handleCopy = () => {
    navigator.clipboard.writeText(lines.join('\n')).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    })
  }

  return (
    <div
      ref={panelRef}
      style={{
        position: 'fixed',
        left: pos.x,
        top: pos.y,
        width: 700,
        height: 420,
        resize: 'both',
        overflow: 'hidden',
        zIndex: 9999,
        minWidth: 380,
        minHeight: 180,
      }}
      className="bg-neutral-900 border border-neutral-700/80 rounded-xl shadow-2xl shadow-black/60 flex flex-col"
    >
      {/* Header / drag handle */}
      <div
        onMouseDown={onHeaderMouseDown}
        className="flex items-center justify-between px-4 py-2.5 border-b border-neutral-800 cursor-move shrink-0 select-none"
      >
        <div className="flex items-center gap-2 text-sm font-medium text-neutral-300">
          <Terminal className="w-3.5 h-3.5 text-neutral-500" />
          Logs
          <span className="text-xs font-normal text-neutral-600 ml-1">{lines.length} lines</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            onClick={handleCopy}
            className="flex items-center gap-1.5 text-xs text-neutral-500 hover:text-white px-2.5 py-1 rounded-md hover:bg-neutral-800 transition-colors"
          >
            {copied ? <Check className="w-3 h-3 text-green-400" /> : <Copy className="w-3 h-3" />}
            {copied ? 'Copied' : 'Copy'}
          </button>
          <button
            onClick={onClose}
            className="p-1 text-neutral-500 hover:text-white rounded-md hover:bg-neutral-800 transition-colors ml-1"
            title="Close (Esc)"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Log content — fills remaining height, scrollable */}
      <div className="absolute inset-0 top-[45px] overflow-y-auto p-3">
        {lines.length === 0 ? (
          <p className="text-neutral-600 text-xs italic">No logs yet…</p>
        ) : (
          lines.map((line, i) => {
            const isError = line.includes('ERROR')
            const isWarn = line.includes('WARNING') || line.includes('WARN')
            const color = isError
              ? 'text-red-400'
              : isWarn
              ? 'text-yellow-400'
              : 'text-neutral-300'
            return (
              <div key={i} className={`font-mono text-xs leading-5 whitespace-pre-wrap ${color}`}>
                {line}
              </div>
            )
          })
        )}
        <div ref={bottomRef} />
      </div>
    </div>
  )
}

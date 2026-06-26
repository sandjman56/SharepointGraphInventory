import { useState, useRef, useEffect, useCallback } from 'react'
import { X, Send, MessageSquare, Loader2 } from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { api } from '../api'
import type { Row, ChatAIStreamResponse } from '../api'

interface Message {
  role: 'user' | 'assistant' | 'error'
  content: string
}

interface Props {
  rows: Row[]
  highlightedRows: Record<string, string>[]
  onClose: () => void
}

const DEFAULT_WIDTH = 480
const DEFAULT_HEIGHT = 540
const MIN_WIDTH = 320
const MIN_HEIGHT = 280

export default function ChatModal({ rows, highlightedRows, onClose }: Props) {
  const [messages, setMessages] = useState<Message[]>([])
  const [streamingContent, setStreamingContent] = useState<string>('')
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(false)
  const [pos, setPos] = useState({ x: 0, y: 0 })
  const [size, setSize] = useState({ w: DEFAULT_WIDTH, h: DEFAULT_HEIGHT })
  const streamIdRef = useRef<string>('')

  const dragState = useRef<{ sx: number; sy: number; px: number; py: number } | null>(null)
  const resizeState = useRef<{ sx: number; sy: number; sw: number; sh: number } | null>(null)
  const modalRef = useRef<HTMLDivElement>(null)
  const messagesEndRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  // Position bottom-right on first render
  useEffect(() => {
    setPos({
      x: window.innerWidth - DEFAULT_WIDTH - 24,
      y: window.innerHeight - DEFAULT_HEIGHT - 96,
    })
    inputRef.current?.focus()
  }, [])

  // ESC to close
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [onClose])

  // Scroll to latest message
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, loading, streamingContent])

  // Register streaming callbacks
  useEffect(() => {
    window.__onAIChunk__ = (data) => {
      if (data.stream_id !== streamIdRef.current) return
      setStreamingContent(prev => prev + data.chunk)
    }
    window.__onAIDone__ = (data) => {
      if (data.stream_id !== streamIdRef.current) return
      setStreamingContent(prev => {
        if (data.error) {
          setMessages(msgs => [...msgs, { role: 'error', content: data.error }])
        } else if (prev) {
          setMessages(msgs => [...msgs, { role: 'assistant', content: prev }])
        }
        return ''
      })
      setLoading(false)
    }
    return () => {
      window.__onAIChunk__ = () => {}
      window.__onAIDone__ = () => {}
    }
  }, [])

  // ── Build context strings ─────────────────────────────────────────────

  const buildTreeContext = useCallback((): string => {
    if (rows.length === 0) return ''
    // Keep context lean: path + type only, cap at 150 items (~8 KB)
    const MAX = 150
    const sample = rows.slice(0, MAX)
    const lines = sample.map(r =>
      `${r.ItemType === 'Folder' ? 'D' : 'F'} ${r.FullPath || r.Name}`
    )
    const overflow = rows.length > MAX ? `\n…and ${rows.length - MAX} more items` : ''
    return `Total items: ${rows.length}\n${lines.join('\n')}${overflow}`
  }, [rows])

  const buildHighlightedContext = useCallback((): string => {
    if (highlightedRows.length === 0) return ''
    return highlightedRows.map((r, i) =>
      `Row ${i + 1}: ` + Object.entries(r)
        .filter(([, v]) => v !== '' && v !== null && v !== undefined)
        .map(([k, v]) => `${k}=${v}`)
        .join(', ')
    ).join('\n')
  }, [highlightedRows])

  // ── Send message ──────────────────────────────────────────────────────

  const handleSend = async () => {
    const text = input.trim()
    if (!text || loading) return

    setInput('')
    setMessages(prev => [...prev, { role: 'user', content: text }])
    setLoading(true)
    setStreamingContent('')

    try {
      const result: ChatAIStreamResponse = await api.chatAIStream(
        text,
        buildTreeContext(),
        buildHighlightedContext(),
      )
      if (result.error) {
        setMessages(prev => [...prev, { role: 'error', content: result.error! }])
        setLoading(false)
      } else {
        streamIdRef.current = result.stream_id ?? ''
        // loading + streamingContent stays active until __onAIDone__ fires
      }
    } catch (e) {
      setMessages(prev => [...prev, { role: 'error', content: String(e) }])
      setLoading(false)
    }
  }

  // ── Drag (header) ─────────────────────────────────────────────────────

  const onHeaderMouseDown = (e: React.MouseEvent) => {
    e.preventDefault()
    dragState.current = { sx: e.clientX, sy: e.clientY, px: pos.x, py: pos.y }
  }

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (dragState.current) {
        const dx = e.clientX - dragState.current.sx
        const dy = e.clientY - dragState.current.sy
        setPos({
          x: Math.max(0, Math.min(window.innerWidth - size.w, dragState.current.px + dx)),
          y: Math.max(0, Math.min(window.innerHeight - size.h, dragState.current.py + dy)),
        })
      }
      if (resizeState.current) {
        const dw = e.clientX - resizeState.current.sx
        const dh = e.clientY - resizeState.current.sy
        setSize({
          w: Math.max(MIN_WIDTH, resizeState.current.sw + dw),
          h: Math.max(MIN_HEIGHT, resizeState.current.sh + dh),
        })
      }
    }
    const onUp = () => {
      dragState.current = null
      resizeState.current = null
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [size.w, size.h])

  // ── Resize handle (bottom-right corner) ──────────────────────────────

  const onResizeMouseDown = (e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    resizeState.current = { sx: e.clientX, sy: e.clientY, sw: size.w, sh: size.h }
  }

  // ── Render ────────────────────────────────────────────────────────────

  return (
    <div
      ref={modalRef}
      style={{
        position: 'fixed',
        left: pos.x,
        top: pos.y,
        width: size.w,
        height: size.h,
        zIndex: 20000,
      }}
      className="bg-neutral-900 border border-neutral-700 rounded-2xl shadow-2xl flex flex-col select-none"
    >
      {/* Header — drag handle */}
      <div
        className="shrink-0 flex items-center justify-between px-4 py-3 border-b border-neutral-800 cursor-move rounded-t-2xl"
        onMouseDown={onHeaderMouseDown}
      >
        <div className="flex items-center gap-2 pointer-events-none">
          <MessageSquare className="w-4 h-4 text-arcadis-orange" />
          <span className="text-sm font-semibold text-white">Ask AI</span>
          {rows.length > 0 && (
            <span className="text-xs text-neutral-500">· {rows.length.toLocaleString()} items loaded</span>
          )}
          {highlightedRows.length > 0 && (
            <span className="text-xs text-arcadis-orange/70">· {highlightedRows.length} highlighted</span>
          )}
        </div>
        <button
          onMouseDown={e => e.stopPropagation()}
          onClick={onClose}
          className="p-1 rounded-lg text-neutral-500 hover:text-white hover:bg-neutral-800 transition-colors pointer-events-auto"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Messages */}
      <div className="flex-1 overflow-y-auto p-4 space-y-3">
        {messages.length === 0 && (
          <div className="text-center text-neutral-600 text-sm pt-8 space-y-1">
            <p>Ask anything about your directory tree or Excel data.</p>
            <p className="text-xs">The current scan ({rows.length.toLocaleString()} items) is in context.</p>
            {highlightedRows.length > 0 && (
              <p className="text-xs text-arcadis-orange/60">
                {highlightedRows.length} highlighted row{highlightedRows.length !== 1 ? 's' : ''} will also be included.
              </p>
            )}
          </div>
        )}

        {messages.map((msg, i) => (
          <div key={i} className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
            <div
              className={`max-w-[85%] px-3 py-2 rounded-xl text-sm leading-relaxed select-text ${
                msg.role === 'user'
                  ? 'bg-arcadis-orange text-white rounded-br-none whitespace-pre-wrap'
                  : msg.role === 'error'
                  ? 'bg-red-950/50 text-red-300 border border-red-900/40 rounded-bl-none whitespace-pre-wrap'
                  : 'bg-neutral-800 text-neutral-200 rounded-bl-none'
              }`}
            >
              {msg.role === 'assistant' ? (
                <ReactMarkdown
                  remarkPlugins={[remarkGfm]}
                  components={{
                    h1: ({children}) => <h1 className="text-base font-bold text-white mt-2 mb-1 first:mt-0">{children}</h1>,
                    h2: ({children}) => <h2 className="text-sm font-bold text-white mt-3 mb-1 first:mt-0">{children}</h2>,
                    h3: ({children}) => <h3 className="text-sm font-semibold text-neutral-100 mt-2 mb-1 first:mt-0">{children}</h3>,
                    p: ({children}) => <p className="mb-2 last:mb-0">{children}</p>,
                    strong: ({children}) => <strong className="font-semibold text-white">{children}</strong>,
                    em: ({children}) => <em className="italic text-neutral-300">{children}</em>,
                    ul: ({children}) => <ul className="list-disc list-outside pl-4 mb-2 space-y-0.5">{children}</ul>,
                    ol: ({children}) => <ol className="list-decimal list-outside pl-4 mb-2 space-y-0.5">{children}</ol>,
                    li: ({children}) => <li>{children}</li>,
                    pre: ({children}) => <pre className="bg-neutral-900 rounded-lg p-2 text-xs font-mono overflow-x-auto mb-2 whitespace-pre">{children}</pre>,
                    code: ({children}) => <code className="bg-neutral-900/70 text-arcadis-orange px-1 rounded text-xs font-mono">{children}</code>,
                    table: ({children}) => <div className="overflow-x-auto mb-2"><table className="w-full text-xs border-collapse">{children}</table></div>,
                    th: ({children}) => <th className="border border-neutral-600 px-2 py-1 bg-neutral-700 text-left text-white font-semibold">{children}</th>,
                    td: ({children}) => <td className="border border-neutral-600 px-2 py-1 text-neutral-300">{children}</td>,
                    blockquote: ({children}) => <blockquote className="border-l-2 border-arcadis-orange pl-3 my-2 text-neutral-400 italic">{children}</blockquote>,
                    a: ({href, children}) => <a href={href} className="text-arcadis-orange underline hover:opacity-80">{children}</a>,
                    hr: () => <hr className="border-neutral-700 my-2" />,
                  }}
                >
                  {msg.content}
                </ReactMarkdown>
              ) : (
                msg.content
              )}
            </div>
          </div>
        ))}

        {/* Live streaming message */}
        {streamingContent && (
          <div className="flex justify-start">
            <div className="max-w-[85%] px-3 py-2 rounded-xl rounded-bl-none text-sm leading-relaxed select-text bg-neutral-800 text-neutral-200">
              <ReactMarkdown
                remarkPlugins={[remarkGfm]}
                components={{
                  h1: ({children}) => <h1 className="text-base font-bold text-white mt-2 mb-1 first:mt-0">{children}</h1>,
                  h2: ({children}) => <h2 className="text-sm font-bold text-white mt-3 mb-1 first:mt-0">{children}</h2>,
                  h3: ({children}) => <h3 className="text-sm font-semibold text-neutral-100 mt-2 mb-1 first:mt-0">{children}</h3>,
                  p: ({children}) => <p className="mb-2 last:mb-0">{children}</p>,
                  strong: ({children}) => <strong className="font-semibold text-white">{children}</strong>,
                  em: ({children}) => <em className="italic text-neutral-300">{children}</em>,
                  ul: ({children}) => <ul className="list-disc list-outside pl-4 mb-2 space-y-0.5">{children}</ul>,
                  ol: ({children}) => <ol className="list-decimal list-outside pl-4 mb-2 space-y-0.5">{children}</ol>,
                  li: ({children}) => <li>{children}</li>,
                  pre: ({children}) => <pre className="bg-neutral-900 rounded-lg p-2 text-xs font-mono overflow-x-auto mb-2 whitespace-pre">{children}</pre>,
                  code: ({children}) => <code className="bg-neutral-900/70 text-arcadis-orange px-1 rounded text-xs font-mono">{children}</code>,
                  table: ({children}) => <div className="overflow-x-auto mb-2"><table className="w-full text-xs border-collapse">{children}</table></div>,
                  th: ({children}) => <th className="border border-neutral-600 px-2 py-1 bg-neutral-700 text-left text-white font-semibold">{children}</th>,
                  td: ({children}) => <td className="border border-neutral-600 px-2 py-1 text-neutral-300">{children}</td>,
                  blockquote: ({children}) => <blockquote className="border-l-2 border-arcadis-orange pl-3 my-2 text-neutral-400 italic">{children}</blockquote>,
                  a: ({href, children}) => <a href={href} className="text-arcadis-orange underline hover:opacity-80">{children}</a>,
                  hr: () => <hr className="border-neutral-700 my-2" />,
                }}
              >
                {streamingContent}
              </ReactMarkdown>
              <span className="inline-block w-1.5 h-3.5 bg-arcadis-orange/70 ml-0.5 align-middle animate-pulse" />
            </div>
          </div>
        )}

        {loading && !streamingContent && (
          <div className="flex justify-start">
            <div className="bg-neutral-800 px-3 py-2.5 rounded-xl rounded-bl-none">
              <Loader2 className="w-4 h-4 text-arcadis-orange animate-spin" />
            </div>
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Input row */}
      <div className="shrink-0 border-t border-neutral-800 p-3">
        <div className="flex gap-2">
          <input
            ref={inputRef}
            type="text"
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleSend() }
            }}
            placeholder="Ask about your files… (Enter to send)"
            disabled={loading}
            className="flex-1 bg-neutral-950 border border-neutral-700 rounded-xl px-3 py-2 text-sm text-white placeholder-neutral-600 focus:outline-none focus:border-arcadis-orange disabled:opacity-50 transition-colors select-text"
          />
          <button
            onClick={handleSend}
            disabled={!input.trim() || loading}
            className="p-2.5 bg-arcadis-orange hover:bg-arcadis-orange-light disabled:bg-neutral-800 disabled:text-neutral-600 disabled:cursor-not-allowed text-white rounded-xl transition-colors shrink-0"
          >
            <Send className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Resize handle */}
      <div
        onMouseDown={onResizeMouseDown}
        className="absolute bottom-0 right-0 w-5 h-5 cursor-se-resize"
        style={{ borderRadius: '0 0 1rem 0' }}
      >
        <svg width="12" height="12" viewBox="0 0 12 12" className="absolute bottom-1.5 right-1.5 text-neutral-600">
          <path d="M11 1L1 11M11 6L6 11M11 11L11 11" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      </div>
    </div>
  )
}

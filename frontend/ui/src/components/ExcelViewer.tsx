import { useEffect, useState, useRef, useCallback } from 'react'
import * as XLSX from 'xlsx'
import { api } from '../api'

interface Props {
  xlsxPath: string
  onHighlightedRowsChange?: (rows: Record<string, string>[]) => void
}

export default function ExcelViewer({ xlsxPath, onHighlightedRowsChange }: Props) {
  const [sheets, setSheets] = useState<string[]>([])
  const [activeSheet, setActiveSheet] = useState('')
  const [headers, setHeaders] = useState<string[]>([])
  const [data, setData] = useState<string[][]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [selectedRows, setSelectedRows] = useState<Set<number>>(new Set())
  const wbRef = useRef<XLSX.WorkBook | null>(null)

  useEffect(() => {
    setLoading(true)
    setError('')
    setSelectedRows(new Set())

    api.readXlsx(xlsxPath)
      .then(b64 => {
        const binary = atob(b64)
        const bytes = new Uint8Array(binary.length)
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)

        const workbook = XLSX.read(bytes, { type: 'array' })
        wbRef.current = workbook
        setSheets(workbook.SheetNames)

        const last = workbook.SheetNames[workbook.SheetNames.length - 1]
        setActiveSheet(last)
        renderSheet(workbook, last)
        setLoading(false)
      })
      .catch(err => {
        setError(String(err))
        setLoading(false)
      })
  }, [xlsxPath])

  const renderSheet = (workbook: XLSX.WorkBook, name: string) => {
    const ws = workbook.Sheets[name]
    const raw: string[][] = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' }) as string[][]
    if (raw.length === 0) { setHeaders([]); setData([]); return }
    setHeaders(raw[0].map(String))
    setData(raw.slice(1).map(r => r.map(String)))
    setSelectedRows(new Set())
  }

  const handleSheetChange = (name: string) => {
    setActiveSheet(name)
    if (wbRef.current) renderSheet(wbRef.current, name)
  }

  const toggleRow = useCallback((ri: number, e: React.MouseEvent) => {
    setSelectedRows(prev => {
      const next = new Set(prev)
      if (next.has(ri)) {
        next.delete(ri)
      } else {
        next.add(ri)
      }
      return next
    })
  }, [])

  // Notify parent whenever selection changes
  useEffect(() => {
    if (!onHighlightedRowsChange) return
    const highlighted = [...selectedRows].sort((a, b) => a - b).map(ri => {
      const row: Record<string, string> = {}
      headers.forEach((h, ci) => { row[h || `Col${ci + 1}`] = data[ri]?.[ci] ?? '' })
      return row
    })
    onHighlightedRowsChange(highlighted)
  }, [selectedRows, headers, data, onHighlightedRowsChange])

  if (loading) {
    return (
      <div className="h-full flex items-center justify-center text-neutral-500 text-sm">
        Loading spreadsheet…
      </div>
    )
  }

  if (error) {
    return (
      <div className="h-full flex items-center justify-center text-red-400 text-sm px-8 text-center">
        {error}
      </div>
    )
  }

  return (
    <div className="h-full flex flex-col bg-neutral-950">
      {/* Sheet tabs */}
      <div className="flex gap-1 px-4 pt-3 shrink-0 border-b border-neutral-800 overflow-x-auto">
        {sheets.map(name => (
          <button
            key={name}
            onClick={() => handleSheetChange(name)}
            className={`px-3 py-1.5 text-xs font-medium rounded-t-md transition-colors whitespace-nowrap ${
              activeSheet === name
                ? 'bg-neutral-800 text-arcadis-orange border-b-2 border-arcadis-orange'
                : 'text-neutral-500 hover:text-neutral-300'
            }`}
          >
            {name}
          </button>
        ))}
      </div>

      {/* Table */}
      <div className="flex-1 overflow-auto">
        <table className="text-xs border-collapse min-w-full">
          <thead className="sticky top-0 z-10 bg-neutral-900">
            <tr>
              {headers.map((h, i) => (
                <th
                  key={i}
                  className="px-3 py-2.5 text-left font-medium text-arcadis-orange border-b border-neutral-800 whitespace-nowrap bg-neutral-900/50"
                >
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.map((row, ri) => (
              <tr
                key={ri}
                onClick={e => toggleRow(ri, e)}
                className={`cursor-pointer transition-colors ${
                  selectedRows.has(ri)
                    ? 'bg-arcadis-orange/15 hover:bg-arcadis-orange/20'
                    : 'hover:bg-neutral-900/50'
                }`}
              >
                {row.map((cell, ci) => (
                  <td
                    key={ci}
                    className={`px-3 py-2 border-b border-neutral-900/80 whitespace-nowrap ${
                      selectedRows.has(ri) ? 'text-white' : 'text-neutral-300'
                    }`}
                  >
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Status bar */}
      <div className="shrink-0 flex items-center justify-between px-4 py-1.5 border-t border-neutral-800 text-xs text-neutral-600">
        <span>{data.length.toLocaleString()} rows</span>
        {selectedRows.size > 0
          ? <span className="text-arcadis-orange/70">{selectedRows.size} row{selectedRows.size !== 1 ? 's' : ''} highlighted — visible to AI</span>
          : <span>Click rows to highlight for AI context</span>
        }
      </div>
    </div>
  )
}

import { api } from '../api'
import { FolderOpen } from 'lucide-react'

interface Props {
  value: string
  onChange: (path: string) => void
  disabled?: boolean
  label?: string
  placeholder?: string
}

export default function DirectoryPicker({ value, onChange, disabled, label = 'Root folder', placeholder = 'C:\\path\\to\\folder' }: Props) {
  const handleBrowse = async () => {
    const folder = await api.pickFolder()
    if (folder) onChange(folder)
  }

  return (
    <div className="space-y-1.5">
      <label className="text-xs font-medium text-neutral-400 uppercase tracking-wider">
        {label}
      </label>
      <div className="flex gap-2">
        <input
          type="text"
          value={value}
          onChange={e => onChange(e.target.value)}
          disabled={disabled}
          placeholder={placeholder}
          className="flex-1 bg-neutral-900 border border-neutral-700 rounded-lg px-3 py-2.5 text-sm text-white placeholder-neutral-600 focus:outline-none focus:border-arcadis-orange transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
        />
        <button
          onClick={handleBrowse}
          disabled={disabled}
          className="flex items-center gap-2 px-4 py-2.5 bg-arcadis-orange hover:bg-arcadis-orange-light border border-arcadis-orange rounded-lg text-sm text-white font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap"
        >
          <FolderOpen className="w-4 h-4" />
          Browse
        </button>
      </div>
    </div>
  )
}

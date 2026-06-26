import { useState, useCallback, useEffect } from 'react'
import { api, Row, OnedriveStatus, HydrationProgress, HydrationResult, DeviceCodeInfo, GraphAuthResult, GraphDrive, GraphSite, GraphDrivesResult } from './api'
import DirectoryPicker from './components/DirectoryPicker'
import TreeView from './components/TreeView'
import ExcelViewer from './components/ExcelViewer'
import LogPanel from './components/LogPanel'
import ChatModal from './components/ChatModal'
import { FolderOpen, Play, RotateCcw, Table, List, AlertCircle, Terminal, Cloud, CloudOff, ArrowLeft, ArrowRight, Download, LogIn, ChevronDown, ChevronRight, Building2, HardDrive, Loader2, Check, MessageSquare } from 'lucide-react'

type AppMode = 'choose' | 'local' | 'graph'
type AppState = 'idle' | 'checking' | 'cloud_prompt' | 'hydrating' | 'scanning' | 'done' | 'error'
type GraphStep = 'config' | 'authenticating' | 'picking_drive'

export default function App() {
  const [appMode, setAppMode] = useState<AppMode>('choose')
  const [appState, setAppState] = useState<AppState>('idle')
  const [folder, setFolder] = useState('')
  const [outputFolder, setOutputFolder] = useState('')
  const [includeHidden, setIncludeHidden] = useState(false)
  const [followSymlinks, setFollowSymlinks] = useState(false)
  const [rows, setRows] = useState<Row[]>([])
  const [outputPath, setOutputPath] = useState('')
  const [activeTab, setActiveTab] = useState<'tree' | 'excel'>('tree')
  const [errorMsg, setErrorMsg] = useState('')
  const [logs, setLogs] = useState<string[]>([])
  const [showLogs, setShowLogs] = useState(false)
  const [cloudStatus, setCloudStatus] = useState<OnedriveStatus | null>(null)
  const [hydrationProgress, setHydrationProgress] = useState<HydrationProgress | null>(null)

  // Chat state
  const [chatOpen, setChatOpen] = useState(false)
  const [highlightedRows, setHighlightedRows] = useState<Record<string, string>[]>([])

  // Graph state
  const [graphStep, setGraphStep] = useState<GraphStep>('config')
  const [tenantId, setTenantId] = useState('')
  const [clientId, setClientId] = useState('')
  const [graphAuthLoading, setGraphAuthLoading] = useState(false)
  const [graphAuthError, setGraphAuthError] = useState('')
  const [deviceCodeInfo, setDeviceCodeInfo] = useState<DeviceCodeInfo | null>(null)
  const [graphAccount, setGraphAccount] = useState('')
  const [graphDrives, setGraphDrives] = useState<GraphDrive[] | null>(null)
  const [graphSites, setGraphSites] = useState<GraphSite[] | null>(null)
  const [siteDrivesMap, setSiteDrivesMap] = useState<Record<string, GraphDrive[]>>({})
  const [loadingDrives, setLoadingDrives] = useState<Record<string, boolean>>({})

  // Load config on mount
  useEffect(() => {
    api.getConfig()
      .then(cfg => {
        if (cfg.root_local_folder) setFolder(cfg.root_local_folder)
        if (cfg.output_local_folder) setOutputFolder(cfg.output_local_folder)
        setIncludeHidden(!!cfg.include_hidden)
        setFollowSymlinks(!!cfg.follow_symlinks)
      })
      .catch(() => {})
    api.getGraphConfig()
      .then(cfg => {
        if (cfg.tenant_id) setTenantId(cfg.tenant_id)
        if (cfg.client_id) setClientId(cfg.client_id)
      })
      .catch(() => {})
  }, [])

  // Register push callbacks from Python
  useEffect(() => {
    window.__onRows__ = (newRows: Row[]) => {
      setRows(prev => [...prev, ...newRows])
    }
    window.__onScanDone__ = ({ output_path }) => {
      setOutputPath(output_path)
      setAppState('done')
    }
    window.__onScanError__ = (message: string) => {
      setErrorMsg(message)
      setAppState('error')
    }
    window.__onLog__ = (line: string) => {
      setLogs(prev => [...prev, line])
    }
  }, [])

  // Graph auth callbacks
  const loadGraphDrives = useCallback(() => {
    setGraphDrives(null)
    setGraphSites(null)
    // Fire-and-forget — result arrives via __onGraphDrivesDone__ callback
    api.listGraphDrives().catch(() => {})
  }, [])

  useEffect(() => {
    window.__onGraphAuthDone__ = ({ account }: GraphAuthResult) => {
      setGraphAccount(account)
      setGraphStep('picking_drive')
      loadGraphDrives()
    }
    window.__onGraphAuthError__ = (message: string) => {
      setGraphAuthLoading(false)
      setGraphAuthError(message)
      setGraphStep('config')
      setDeviceCodeInfo(null)
    }
    window.__onGraphDrivesDone__ = (result: GraphDrivesResult) => {
      if (result.error) {
        setGraphAuthError(result.error)
        setGraphStep('config')
        return
      }
      setGraphDrives(result.my_drive ?? [])
      setGraphSites(result.sites ?? [])
    }
    window.__onGraphDrivesError__ = (message: string) => {
      setGraphAuthError(message)
      setGraphStep('config')
    }
  }, [loadGraphDrives])

  // Fetch buffered startup logs once pywebview is ready
  useEffect(() => {
    api.getLogs().then(initial => {
      if (initial.length > 0) setLogs(initial)
    }).catch(() => {})
  }, [])

  // Global /ask slash command: pressing '/' when no input is focused opens chat
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement
      const tag = target.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable) return
      if (e.key === '/' && appState === 'done') {
        e.preventDefault()
        setChatOpen(true)
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [appState])

  const handleRun = useCallback(async () => {
    const normalizedFolder = folder.trim()
    const normalizedOutputFolder = outputFolder.trim()
    if (!normalizedFolder) return

    setRows([])
    setErrorMsg('')
    setActiveTab('tree')
    setCloudStatus(null)
    setAppState('checking')

    await api.saveConfig({
      root_local_folder: normalizedFolder,
      output_local_folder: normalizedOutputFolder,
      include_hidden: includeHidden,
      follow_symlinks: followSymlinks,
    })

    let status: OnedriveStatus
    try {
      status = await api.checkOnedriveStatus(normalizedFolder)
      setCloudStatus(status)
    } catch {
      // If the check itself fails, proceed with the scan anyway
      setAppState('scanning')
      await api.runScan(normalizedFolder, includeHidden, followSymlinks)
      return
    }

    if (status.cloud_count > 0) {
      setAppState('cloud_prompt')
    } else {
      setAppState('scanning')
      await api.runScan(normalizedFolder, includeHidden, followSymlinks)
    }
  }, [folder, outputFolder, includeHidden, followSymlinks])

  const handleDownloadAndScan = useCallback(async () => {
    const normalizedFolder = folder.trim()
    if (!normalizedFolder) return

    setAppState('hydrating')
    setHydrationProgress({ current: 0, total: cloudStatus?.cloud_count ?? 0 })

    // Register callbacks here so they capture current folder/options via closure
    window.__onHydrationProgress__ = (progress: HydrationProgress) => {
      setHydrationProgress(progress)
    }
    window.__onHydrationDone__ = async (_result: HydrationResult) => {
      setHydrationProgress(null)
      setAppState('scanning')
      await api.runScan(normalizedFolder, includeHidden, followSymlinks)
    }

    await api.startHydration(normalizedFolder)
  }, [folder, includeHidden, followSymlinks, cloudStatus])

  const handleScanAnyway = useCallback(async () => {
    const normalizedFolder = folder.trim()
    if (!normalizedFolder) return

    setAppState('scanning')
    await api.runScan(normalizedFolder, includeHidden, followSymlinks)
  }, [folder, includeHidden, followSymlinks])

  const handleReset = () => {
    setAppState('idle')
    setRows([])
    setOutputPath('')
    setErrorMsg('')
    setCloudStatus(null)
    setHydrationProgress(null)
  }

  const handleBackToChoose = () => {
    handleReset()
    setAppMode('choose')
    setGraphStep('config')
    setDeviceCodeInfo(null)
    setGraphAuthError('')
    setGraphAccount('')
    setGraphDrives(null)
    setGraphSites(null)
  }

  // ── Graph handlers ────────────────────────────────────────────────────

  const handleGraphSignIn = async () => {
    setGraphAuthLoading(true)
    setGraphAuthError('')
    await api.saveGraphConfig(tenantId, clientId)
    const info = await api.startGraphAuth(tenantId, clientId)
    setGraphAuthLoading(false)
    if (info.error) {
      setGraphAuthError(info.error)
      return
    }
    setGraphStep('authenticating')
  }

  const handleExpandSite = async (siteId: string) => {
    if (siteDrivesMap[siteId] || loadingDrives[siteId]) return
    setLoadingDrives(prev => ({ ...prev, [siteId]: true }))
    const result = await api.listSiteDrives(siteId)
    setLoadingDrives(prev => ({ ...prev, [siteId]: false }))
    if (result.drives) {
      setSiteDrivesMap(prev => ({ ...prev, [siteId]: result.drives! }))
    }
  }

  const handleSelectDrive = (drive: GraphDrive) => {
    setRows([])
    setErrorMsg('')
    setActiveTab('tree')
    setAppState('scanning')
    api.runGraphScan(drive.id, drive.name)
  }

  // ── Render helpers ─────────────────────────────────────────────────────
  const renderContent = (): JSX.Element => {
  // ── Mode chooser ──────────────────────────────────────────────────────
  if (appMode === 'choose') {
    return (
      <div className="min-h-screen bg-neutral-950 flex flex-col items-center justify-center p-8">
        <div className="w-full max-w-2xl space-y-10">
          <div className="text-center space-y-3">
            <div className="inline-flex items-center justify-center w-14 h-14 rounded-2xl bg-arcadis-orange/10 border border-arcadis-orange/20 mb-2">
              <FolderOpen className="w-7 h-7 text-arcadis-orange animate-breathing" />
            </div>
            <h1 className="text-3xl font-semibold text-white tracking-tight">Folder Inventory</h1>
            <p className="text-neutral-500 text-sm">Choose how you want to scan your files.</p>
          </div>

          <div className="grid grid-cols-2 gap-4">
            {/* Local scan card */}
            <button
              onClick={() => setAppMode('local')}
              className="group text-left bg-neutral-900 hover:bg-neutral-800 border border-neutral-800 hover:border-arcadis-orange/50 rounded-2xl p-6 space-y-4 transition-all"
            >
              <div className="flex items-center justify-between">
                <div className="inline-flex items-center justify-center w-10 h-10 rounded-xl bg-arcadis-orange/10 border border-arcadis-orange/20">
                  <FolderOpen className="w-5 h-5 text-arcadis-orange" />
                </div>
                <ArrowRight className="w-4 h-4 text-neutral-600 group-hover:text-arcadis-orange transition-colors" />
              </div>
              <div>
                <p className="text-white font-semibold text-sm mb-1">Local Folder Scan</p>
                <p className="text-neutral-500 text-xs leading-relaxed">
                  Scan any locally accessible folder, including OneDrive-synced directories. Detects and downloads cloud-only files before scanning.
                </p>
              </div>
            </button>

            {/* Graph / auth card */}
            <button
              onClick={() => setAppMode('graph')}
              className="group text-left bg-neutral-900 hover:bg-neutral-800 border border-neutral-800 hover:border-arcadis-orange/50 rounded-2xl p-6 space-y-4 transition-all"
            >
              <div className="flex items-center justify-between">
                <div className="inline-flex items-center justify-center w-10 h-10 rounded-xl bg-arcadis-orange/10 border border-arcadis-orange/20">
                  <Cloud className="w-5 h-5 text-arcadis-orange" />
                </div>
                <span className="text-[10px] font-medium text-amber-400 bg-amber-400/10 border border-amber-400/20 px-2 py-0.5 rounded-full">Preview</span>
              </div>
              <div>
                <p className="text-white font-semibold text-sm mb-1">Microsoft 365 via Graph API</p>
                <p className="text-neutral-500 text-xs leading-relaxed">
                  Connect directly to SharePoint or OneDrive via Microsoft Graph. No local sync required — scans the cloud directly.
                </p>
              </div>
            </button>
          </div>
        </div>
      </div>
    )
  }

  // ── Graph mode: config / authenticating / drive picker ───────────────
  if (appMode === 'graph' && appState === 'idle') {

    // Step 1 — credentials form
    if (graphStep === 'config') {
      return (
        <div className="min-h-screen bg-neutral-950 flex flex-col items-center justify-center p-8">
          <div className="w-full max-w-lg space-y-8">
            <div className="text-center space-y-3">
              <div className="inline-flex items-center justify-center w-14 h-14 rounded-2xl bg-arcadis-orange/10 border border-arcadis-orange/20 mb-2">
                <Cloud className="w-7 h-7 text-arcadis-orange" />
              </div>
              <h1 className="text-2xl font-semibold text-white tracking-tight">Microsoft 365</h1>
              <p className="text-neutral-500 text-sm">Connect to SharePoint or OneDrive via Microsoft Graph.</p>
            </div>

            <div className="bg-neutral-900 rounded-2xl border border-neutral-800 p-7 space-y-5">
              {graphAuthError && (
                <div className="flex items-start gap-2 p-3 rounded-lg bg-red-500/5 border border-red-500/20 text-xs text-red-400">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{graphAuthError}</span>
                </div>
              )}

              <div className="space-y-4">
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-neutral-400 uppercase tracking-wider">Tenant ID</label>
                  <input
                    type="text"
                    value={tenantId}
                    onChange={e => setTenantId(e.target.value)}
                    placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                    className="w-full bg-neutral-950 border border-neutral-700 rounded-lg px-3 py-2.5 text-sm text-white placeholder-neutral-600 focus:outline-none focus:border-arcadis-orange transition-colors font-mono"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-neutral-400 uppercase tracking-wider">Client ID (Application ID)</label>
                  <input
                    type="text"
                    value={clientId}
                    onChange={e => setClientId(e.target.value)}
                    placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                    className="w-full bg-neutral-950 border border-neutral-700 rounded-lg px-3 py-2.5 text-sm text-white placeholder-neutral-600 focus:outline-none focus:border-arcadis-orange transition-colors font-mono"
                  />
                </div>
              </div>

              <button
                onClick={handleGraphSignIn}
                disabled={!tenantId.trim() || !clientId.trim() || graphAuthLoading}
                className="w-full flex items-center justify-center gap-2.5 bg-arcadis-orange hover:bg-arcadis-orange-light disabled:bg-neutral-800 disabled:text-neutral-600 disabled:cursor-not-allowed text-white font-semibold py-3 rounded-xl transition-colors text-sm"
              >
                {graphAuthLoading
                  ? <><Loader2 className="w-4 h-4 animate-spin" /> Starting…</>
                  : <><LogIn className="w-4 h-4" /> Sign in with Microsoft</>
                }
              </button>

              <p className="text-xs text-neutral-600 text-center">
                Requires an Azure AD app with <code className="text-neutral-400">Files.Read.All</code> and <code className="text-neutral-400">Sites.Read.All</code> delegated permissions.
              </p>
            </div>

            <button onClick={handleBackToChoose} className="flex items-center gap-2 text-sm text-neutral-500 hover:text-white transition-colors mx-auto">
              <ArrowLeft className="w-4 h-4" /> Back
            </button>
          </div>
        </div>
      )
    }

    // Step 2 — interactive browser auth / waiting for completion
    if (graphStep === 'authenticating') {
      return (
        <div className="min-h-screen bg-neutral-950 flex flex-col items-center justify-center p-8">
          <div className="w-full max-w-md space-y-8">
            <div className="text-center space-y-3">
              <div className="inline-flex items-center justify-center w-12 h-12 rounded-2xl bg-arcadis-orange/10 border border-arcadis-orange/20">
                <Loader2 className="w-6 h-6 text-arcadis-orange animate-spin" />
              </div>
              <h2 className="text-xl font-semibold text-white">Waiting for sign-in…</h2>
              <p className="text-neutral-500 text-sm">A browser window has been opened. Complete sign-in there, then return here.</p>
            </div>

            <div className="bg-neutral-900 rounded-2xl border border-neutral-800 p-6">
              <p className="text-sm text-neutral-400 text-center">
                If no browser window appeared, check your taskbar or cancel and try again.
              </p>
            </div>

            <button
              onClick={() => setGraphStep('config')}
              className="flex items-center gap-2 text-sm text-neutral-500 hover:text-white transition-colors mx-auto"
            >
              <ArrowLeft className="w-4 h-4" /> Cancel
            </button>
          </div>
        </div>
      )
    }

    // Step 3 — drive / library picker
    if (graphStep === 'picking_drive') {
      return (
        <div className="min-h-screen bg-neutral-950 flex flex-col items-center justify-center p-8">
          <div className="w-full max-w-xl space-y-6">
            <div className="text-center space-y-2">
              <div className="inline-flex items-center justify-center w-12 h-12 rounded-2xl bg-emerald-600/10 border border-emerald-600/20 mb-1">
                <Check className="w-6 h-6 text-emerald-400" />
              </div>
              <h2 className="text-xl font-semibold text-white">Signed in</h2>
              <p className="text-neutral-500 text-sm">{graphAccount}</p>
            </div>

            <p className="text-xs font-medium text-neutral-500 uppercase tracking-wider text-center">Select a location to scan</p>

            <div className="space-y-3 max-h-[55vh] overflow-y-auto pr-1">
              {/* My OneDrive */}
              {graphDrives === null && (
                <div className="flex items-center justify-center py-10">
                  <Loader2 className="w-5 h-5 text-neutral-500 animate-spin" />
                </div>
              )}
              {graphDrives?.map(drive => (
                <button
                  key={drive.id}
                  onClick={() => handleSelectDrive(drive)}
                  className="group w-full flex items-center justify-between bg-neutral-900 hover:bg-neutral-800 border border-neutral-800 hover:border-arcadis-orange/40 rounded-xl px-4 py-3.5 transition-all"
                >
                  <div className="flex items-center gap-3">
                    <HardDrive className="w-4 h-4 text-arcadis-orange" />
                    <span className="text-sm text-white font-medium">{drive.name}</span>
                  </div>
                  <Play className="w-3.5 h-3.5 text-neutral-600 group-hover:text-arcadis-orange transition-colors" />
                </button>
              ))}

              {/* SharePoint Sites */}
              {graphSites && graphSites.length > 0 && (
                <div className="space-y-2 pt-1">
                  <p className="text-xs font-medium text-neutral-600 uppercase tracking-wider px-1">SharePoint Sites</p>
                  {graphSites.map(site => (
                    <div key={site.id} className="bg-neutral-900 border border-neutral-800 rounded-xl overflow-hidden">
                      <button
                        onClick={() => handleExpandSite(site.id)}
                        className="w-full flex items-center justify-between px-4 py-3 hover:bg-neutral-800 transition-colors"
                      >
                        <div className="flex items-center gap-3">
                          <Building2 className="w-4 h-4 text-arcadis-orange shrink-0" />
                          <span className="text-sm text-neutral-300 text-left truncate">{site.name}</span>
                        </div>
                        {loadingDrives[site.id]
                          ? <Loader2 className="w-3.5 h-3.5 text-neutral-500 animate-spin shrink-0" />
                          : siteDrivesMap[site.id]
                          ? <ChevronDown className="w-3.5 h-3.5 text-neutral-500 shrink-0" />
                          : <ChevronRight className="w-3.5 h-3.5 text-neutral-500 shrink-0" />
                        }
                      </button>

                      {siteDrivesMap[site.id] && (
                        <div className="border-t border-neutral-800">
                          {siteDrivesMap[site.id].map(drive => (
                            <button
                              key={drive.id}
                              onClick={() => handleSelectDrive(drive)}
                              className="group w-full flex items-center justify-between px-4 py-3 hover:bg-neutral-800/60 transition-colors border-b border-neutral-800/50 last:border-0"
                            >
                              <div className="flex items-center gap-3 pl-5">
                                <HardDrive className="w-3.5 h-3.5 text-arcadis-orange/70" />
                                <span className="text-sm text-neutral-400">{drive.name}</span>
                              </div>
                              <Play className="w-3 h-3 text-neutral-600 group-hover:text-arcadis-orange transition-colors shrink-0" />
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            <button onClick={handleBackToChoose} className="flex items-center gap-2 text-sm text-neutral-500 hover:text-white transition-colors mx-auto">
              <ArrowLeft className="w-4 h-4" /> Back
            </button>
          </div>
        </div>
      )
    }
  }

  // ── Local: idle ───────────────────────────────────────────────────────
  if (appState === 'idle') {
    return (
      <div className="min-h-screen bg-neutral-950 flex flex-col items-center justify-center p-8">
        <div className="w-full max-w-lg space-y-10">
          {/* Logo / heading */}
          <div className="text-center space-y-3">
            <div className="inline-flex items-center justify-center w-14 h-14 rounded-2xl bg-arcadis-orange/10 border border-arcadis-orange/20 mb-2">
              <FolderOpen className="w-7 h-7 text-arcadis-orange animate-breathing" />
            </div>
            <h1 className="text-3xl font-semibold text-white tracking-tight">
              Folder Inventory
            </h1>
            <p className="text-neutral-500 text-sm">
              Scan a local directory and export a structured Excel inventory.
            </p>
          </div>

          {/* Card */}
          <div className="bg-neutral-900 rounded-2xl border border-neutral-800 p-7 space-y-6">
            <DirectoryPicker value={folder} onChange={setFolder} />
            <DirectoryPicker
              value={outputFolder}
              onChange={setOutputFolder}
              label="Output folder"
              placeholder="C:\path\to\output (where Excel will be saved)"
            />

            {/* Options */}
            <div className="space-y-3 pt-1">
              <p className="text-xs font-medium text-neutral-400 uppercase tracking-wider">Options</p>
              {[
                { label: 'Include hidden files & folders', value: includeHidden, set: setIncludeHidden },
                { label: 'Follow symbolic links', value: followSymlinks, set: setFollowSymlinks },
              ].map(({ label, value, set }) => (
                <label key={label} className="flex items-center gap-3 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={value}
                    onChange={e => set(e.target.checked)}
                    className="w-4 h-4 rounded accent-arcadis-orange"
                  />
                  <span className="text-sm text-neutral-300">{label}</span>
                </label>
              ))}
            </div>

            {/* Buttons */}
            <div className="flex gap-3">
              <button
                onClick={handleRun}
                disabled={!folder.trim()}
                className="flex-1 flex items-center justify-center gap-2.5 bg-arcadis-orange hover:bg-arcadis-orange-light active:bg-arcadis-orange-dark disabled:bg-neutral-800 disabled:text-neutral-600 disabled:cursor-not-allowed text-white font-semibold py-3 rounded-xl transition-colors text-sm"
              >
                <Play className="w-4 h-4" />
                Run Scan
              </button>
            </div>
          </div>

          <button
            onClick={handleBackToChoose}
            className="flex items-center gap-2 text-sm text-neutral-500 hover:text-white transition-colors mx-auto"
          >
            <ArrowLeft className="w-4 h-4" />
            Back
          </button>
        </div>
      </div>
    )
  }

  // ── Local: checking cloud status ──────────────────────────────────────
  if (appState === 'checking') {
    return (
      <div className="min-h-screen bg-neutral-950 flex items-center justify-center p-8">
        <div className="text-center space-y-4">
          <div className="inline-flex items-center justify-center w-12 h-12 rounded-2xl bg-arcadis-orange/10 border border-arcadis-orange/20">
            <Cloud className="w-6 h-6 text-arcadis-orange animate-breathing" />
          </div>
          <p className="text-white font-medium">Checking for cloud-only files…</p>
          <p className="text-neutral-500 text-sm truncate max-w-sm">{folder}</p>
        </div>
      </div>
    )
  }

  // ── Local: cloud prompt ───────────────────────────────────────────────
  if (appState === 'cloud_prompt' && cloudStatus) {
    const { cloud_count, onedrive_running } = cloudStatus
    return (
      <div className="min-h-screen bg-neutral-950 flex flex-col items-center justify-center p-8">
        <div className="w-full max-w-lg space-y-6">
          <div className="text-center space-y-2">
            <div className="inline-flex items-center justify-center w-12 h-12 rounded-2xl bg-amber-500/10 border border-amber-500/20 mb-2">
              <CloudOff className="w-6 h-6 text-amber-400" />
            </div>
            <h2 className="text-xl font-semibold text-white">Cloud-only files detected</h2>
            <p className="text-neutral-400 text-sm">
              <span className="text-white font-medium">{cloud_count.toLocaleString()} {cloud_count === 1 ? 'file' : 'files'}</span> in this folder
              {cloud_count === 1 ? ' is' : ' are'} stored only in the cloud and not yet downloaded locally.
            </p>
          </div>

          <div className="bg-neutral-900 rounded-2xl border border-neutral-800 p-5 space-y-4">
            {/* OneDrive status indicator */}
            <div className={`flex items-center gap-2.5 text-xs ${onedrive_running ? 'text-emerald-400' : 'text-red-400'}`}>
              <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${onedrive_running ? 'bg-emerald-400' : 'bg-red-400'}`} />
              {onedrive_running
                ? 'OneDrive is running — downloads will start automatically'
                : 'OneDrive is not running — start OneDrive before downloading'}
            </div>

            <div className="border-t border-neutral-800" />

            <div className="space-y-2.5">
              <button
                onClick={handleDownloadAndScan}
                disabled={!onedrive_running}
                className="w-full flex items-center justify-center gap-2.5 bg-arcadis-orange hover:bg-arcadis-orange-light disabled:bg-neutral-800 disabled:text-neutral-600 disabled:cursor-not-allowed text-white font-semibold py-3 rounded-xl transition-colors text-sm"
              >
                <Download className="w-4 h-4" />
                Download {cloud_count.toLocaleString()} {cloud_count === 1 ? 'file' : 'files'}, then scan
              </button>
              <button
                onClick={handleScanAnyway}
                className="w-full flex items-center justify-center gap-2 bg-neutral-800 hover:bg-neutral-700 text-neutral-300 font-medium py-3 rounded-xl transition-colors text-sm"
              >
                Scan anyway — skip cloud-only files
              </button>
            </div>

            <p className="text-xs text-neutral-600 text-center">
              Cloud-only files will appear as errors in the scan results if skipped.
            </p>
          </div>

          <button
            onClick={handleReset}
            className="flex items-center gap-2 text-sm text-neutral-500 hover:text-white transition-colors mx-auto"
          >
            <ArrowLeft className="w-4 h-4" />
            Back
          </button>
        </div>
      </div>
    )
  }

  // ── Local: hydrating ──────────────────────────────────────────────────
  if (appState === 'hydrating') {
    const total = hydrationProgress?.total ?? cloudStatus?.cloud_count ?? 0
    const current = hydrationProgress?.current ?? 0
    const pct = total > 0 ? Math.round((current / total) * 100) : 0
    return (
      <div className="min-h-screen bg-neutral-950 flex flex-col items-center justify-center p-8">
        <div className="w-full max-w-md space-y-6 text-center">
          <div className="inline-flex items-center justify-center w-12 h-12 rounded-2xl bg-arcadis-orange/10 border border-arcadis-orange/20">
            <Download className="w-6 h-6 text-arcadis-orange animate-breathing" />
          </div>
          <div className="space-y-1">
            <p className="text-white font-semibold">Downloading files…</p>
            <p className="text-neutral-500 text-sm">{current.toLocaleString()} of {total.toLocaleString()} files</p>
          </div>
          <div className="w-full bg-neutral-800 rounded-full h-2 overflow-hidden">
            <div
              className="bg-arcadis-orange h-2 rounded-full transition-all duration-300"
              style={{ width: `${pct}%` }}
            />
          </div>
          <p className="text-neutral-600 text-xs">{pct}% — scan will start automatically when done</p>
        </div>
      </div>
    )
  }

  // ── Error state ───────────────────────────────────────────────────────
  if (appState === 'error') {
    return (
      <div className="min-h-screen bg-neutral-950 flex flex-col items-center justify-center p-8">
        <div className="w-full max-w-lg space-y-6 text-center">
          <AlertCircle className="w-10 h-10 text-red-400 mx-auto" />
          <h2 className="text-xl font-semibold text-white">Scan failed</h2>
          <pre className="text-left text-xs text-red-300 bg-red-950/30 border border-red-900/40 rounded-xl p-4 overflow-auto max-h-60 whitespace-pre-wrap">
            {errorMsg}
          </pre>
          <div className="flex items-center justify-center gap-3">
            <button onClick={handleReset} className="flex items-center gap-2 text-sm text-neutral-400 hover:text-white transition-colors">
              <RotateCcw className="w-4 h-4" /> Try again
            </button>
          </div>
        </div>
      </div>
    )
  }

  // ── Scanning / Done ───────────────────────────────────────────────────
  return (
    <div className="h-screen bg-neutral-950 text-white flex flex-col overflow-hidden">
      {/* Header */}
      <header className="shrink-0 flex items-center gap-4 px-5 py-3 border-b border-neutral-800/80 pr-32">
        <div className="flex items-center gap-2.5 shrink-0">
          <FolderOpen className="w-4.5 h-4.5 text-arcadis-orange" />
          <span className="font-semibold text-sm">Folder Inventory</span>
        </div>

        <div className="w-px h-4 bg-neutral-700 shrink-0" />

        <div className="flex items-center gap-4 text-sm min-w-0">
          <span className="text-neutral-500 text-xs truncate max-w-xs">{folder}</span>

          {appState === 'scanning' && (
            <span className="flex items-center gap-1.5 text-arcadis-orange text-xs shrink-0 animate-breathing">
              <span className="w-1.5 h-1.5 bg-arcadis-orange rounded-full" />
              Scanning
            </span>
          )}

          {appState === 'done' && (
            <button
              onClick={handleReset}
              className="flex items-center gap-1.5 text-xs text-neutral-400 hover:text-arcadis-orange border border-neutral-700 hover:border-arcadis-orange rounded-lg px-3 py-1.5 transition-colors shrink-0"
            >
              <RotateCcw className="w-3 h-3" />
              New scan
            </button>
          )}
        </div>
      </header>

      {/* Tab bar — only when done */}
      {appState === 'done' && (
        <div className="shrink-0 flex gap-1 px-5 pt-3 border-b border-neutral-800/80">
          {(
            [
              { id: 'tree', label: 'Tree View', Icon: List },
              { id: 'excel', label: 'Excel', Icon: Table },
            ] as const
          ).map(({ id, label, Icon }) => (
            <button
              key={id}
              onClick={() => setActiveTab(id)}
              className={`flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-t-md transition-colors ${
                activeTab === id
                  ? 'bg-neutral-800 text-arcadis-orange border-b-2 border-arcadis-orange'
                  : 'text-neutral-500 hover:text-neutral-300'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {label}
            </button>
          ))}
        </div>
      )}

      {/* Main content */}
      <main className="flex-1 overflow-hidden">
        {(appState === 'scanning' || activeTab === 'tree') && (
          <TreeView rows={rows} scanning={appState === 'scanning'} />
        )}
        {appState === 'done' && activeTab === 'excel' && (
          <ExcelViewer xlsxPath={outputPath} onHighlightedRowsChange={setHighlightedRows} />
        )}
      </main>

    </div>
  )
  } // end renderContent

  return (
    <>
      {renderContent()}
      {/* Global log toggle — always visible, upper-right */}
      <button
        onClick={() => setShowLogs(v => !v)}
        style={{ position: 'fixed', top: 14, right: 14, zIndex: 10000 }}
        className={`flex items-center gap-1.5 text-xs border rounded-lg px-3 py-1.5 transition-colors backdrop-blur-sm ${
          showLogs
            ? 'bg-arcadis-orange text-white border-arcadis-orange'
            : 'bg-neutral-900/90 border-neutral-700 text-neutral-400 hover:text-arcadis-orange hover:border-arcadis-orange'
        }`}
      >
        <Terminal className="w-3 h-3" />
        Logs {logs.length > 0 && <span className="text-neutral-500 ml-0.5">({logs.length})</span>}
      </button>
      {showLogs && <LogPanel lines={logs} onClose={() => setShowLogs(false)} />}

      {/* Chat bubble — visible after scan completes */}
      {appState === 'done' && !chatOpen && (
        <button
          onClick={() => setChatOpen(true)}
          title="Ask AI about your inventory (or press /)"
          style={{ position: 'fixed', bottom: 24, right: 24, zIndex: 15000 }}
          className="group flex items-center gap-2 bg-arcadis-orange hover:bg-arcadis-orange-light text-white font-semibold rounded-full shadow-lg shadow-arcadis-orange/30 transition-all px-4 py-3 hover:scale-105 active:scale-95"
        >
          <MessageSquare className="w-5 h-5" />
          <span className="text-sm">Ask AI</span>
          <span className="text-xs text-white/60 hidden group-hover:inline">(or press /)</span>
        </button>
      )}

      {/* Chat modal */}
      {chatOpen && (
        <ChatModal
          rows={rows}
          highlightedRows={highlightedRows}
          onClose={() => setChatOpen(false)}
        />
      )}
    </>
  )
}

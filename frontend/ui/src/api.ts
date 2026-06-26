// Type declarations for the pywebview bridge and real-time callbacks

declare global {
  interface Window {
    pywebview: {
      api: {
        pick_folder(): Promise<string | null>
        get_config(): Promise<AppConfig>
        save_config(cfg: Partial<AppConfig>): Promise<void>
        run_scan(path: string, include_hidden: boolean, follow_symlinks: boolean): Promise<boolean>
        read_xlsx(path: string): Promise<string>
        get_logs(): Promise<string[]>
        check_onedrive_status(path: string): Promise<OnedriveStatus>
        start_hydration(path: string): Promise<boolean>
        // Graph auth
        get_graph_config(): Promise<GraphConfig>
        save_graph_config(tenant_id: string, client_id: string): Promise<void>
        start_graph_auth(tenant_id: string, client_id: string): Promise<DeviceCodeInfo>
        open_url(url: string): Promise<void>
        // Graph resource listing
        list_graph_drives(): Promise<{ pending?: boolean; error?: string }>
        list_site_drives(site_id: string): Promise<{ drives?: GraphDrive[]; error?: string }>
        // Graph scan
        run_graph_scan(drive_id: string, drive_name: string): Promise<boolean>
        // AI chat
        chat_ai(prompt: string, tree_context: string, highlighted_rows: string): Promise<ChatAIResponse>
        chat_ai_stream(prompt: string, tree_context: string, highlighted_rows: string): Promise<ChatAIStreamResponse>
      }
    }
    __onRows__: (rows: Row[]) => void
    __onScanDone__: (result: ScanResult) => void
    __onScanError__: (message: string) => void
    __onLog__: (line: string) => void
    __onHydrationProgress__: (progress: HydrationProgress) => void
    __onHydrationDone__: (result: HydrationResult) => void
    __onGraphAuthDone__: (result: GraphAuthResult) => void
    __onGraphAuthError__: (message: string) => void
    __onGraphDrivesDone__: (result: GraphDrivesResult) => void
    __onGraphDrivesError__: (message: string) => void
    __onAIChunk__: (data: { stream_id: string; chunk: string }) => void
    __onAIDone__: (data: { stream_id: string; error: string }) => void
  }
}

export interface AppConfig {
  root_local_folder: string
  output_local_folder: string
  output_xlsx: string
  include_hidden: boolean
  follow_symlinks: boolean
}

export interface Row {
  FolderPath: string
  ItemType: 'File' | 'Folder'
  Name: string
  ChildItems: number | string
  Extension: string
  FileSizeBytes: number | string
  Modified: string
  Created: string
  FullPath: string
  IsHidden: boolean
  IsReadOnly: boolean | string
  Accessible: boolean
  Error: string
}

export interface ScanResult {
  output_path: string
}

export interface OnedriveStatus {
  total: number
  cloud_count: number
  onedrive_running: boolean
  is_onedrive_path: boolean
  error?: string
}

export interface HydrationProgress {
  current: number
  total: number
}

export interface HydrationResult {
  hydrated: number
  errors: number
  total: number
}

// Graph types
export interface GraphConfig {
  tenant_id: string
  client_id: string
}

export interface DeviceCodeInfo {
  pending?: boolean
  error?: string
}

export interface GraphAuthResult {
  account: string
}

export interface GraphDrive {
  id: string
  name: string
  driveType?: string
  webUrl: string
  siteId: string | null
}

export interface GraphSite {
  id: string
  name: string
  webUrl: string
}

export interface GraphDrivesResult {
  my_drive?: GraphDrive[]
  sites?: GraphSite[]
  error?: string
}

/** Resolves immediately if pywebview is already injected, otherwise waits for the ready event. */
const waitForApi = (): Promise<void> =>
  new Promise(resolve => {
    if (window.pywebview?.api) { resolve(); return }
    window.addEventListener('pywebviewready', () => resolve(), { once: true })
  })

export const api = {
  pickFolder: async (): Promise<string | null> => {
    await waitForApi(); return window.pywebview.api.pick_folder()
  },
  getConfig: async (): Promise<AppConfig> => {
    await waitForApi(); return window.pywebview.api.get_config()
  },
  saveConfig: async (cfg: Partial<AppConfig>): Promise<void> => {
    await waitForApi(); return window.pywebview.api.save_config(cfg)
  },
  runScan: async (path: string, includeHidden: boolean, followSymlinks: boolean): Promise<boolean> => {
    await waitForApi(); return window.pywebview.api.run_scan(path, includeHidden, followSymlinks)
  },
  readXlsx: async (path: string): Promise<string> => {
    await waitForApi(); return window.pywebview.api.read_xlsx(path)
  },
  getLogs: async (): Promise<string[]> => {
    await waitForApi(); return window.pywebview.api.get_logs()
  },
  checkOnedriveStatus: async (path: string): Promise<OnedriveStatus> => {
    await waitForApi(); return window.pywebview.api.check_onedrive_status(path)
  },
  startHydration: async (path: string): Promise<boolean> => {
    await waitForApi(); return window.pywebview.api.start_hydration(path)
  },
  // Graph
  getGraphConfig: async (): Promise<GraphConfig> => {
    await waitForApi(); return window.pywebview.api.get_graph_config()
  },
  saveGraphConfig: async (tenantId: string, clientId: string): Promise<void> => {
    await waitForApi(); return window.pywebview.api.save_graph_config(tenantId, clientId)
  },
  startGraphAuth: async (tenantId: string, clientId: string): Promise<DeviceCodeInfo> => {
    await waitForApi(); return window.pywebview.api.start_graph_auth(tenantId, clientId)
  },
  openUrl: async (url: string): Promise<void> => {
    await waitForApi(); return window.pywebview.api.open_url(url)
  },
  listGraphDrives: async (): Promise<{ pending?: boolean; error?: string }> => {
    await waitForApi(); return window.pywebview.api.list_graph_drives()
  },
  listSiteDrives: async (siteId: string): Promise<{ drives?: GraphDrive[]; error?: string }> => {
    await waitForApi(); return window.pywebview.api.list_site_drives(siteId)
  },
  runGraphScan: async (driveId: string, driveName: string): Promise<boolean> => {
    await waitForApi(); return window.pywebview.api.run_graph_scan(driveId, driveName)
  },
  chatAI: async (prompt: string, treeContext: string, highlightedRows: string): Promise<ChatAIResponse> => {
    await waitForApi(); return window.pywebview.api.chat_ai(prompt, treeContext, highlightedRows)
  },
  chatAIStream: async (prompt: string, treeContext: string, highlightedRows: string): Promise<ChatAIStreamResponse> => {
    await waitForApi(); return window.pywebview.api.chat_ai_stream(prompt, treeContext, highlightedRows)
  },
}

export interface ChatAIResponse {
  content?: string
  error?: string
}

export interface ChatAIStreamResponse {
  streaming?: boolean
  stream_id?: string
  error?: string
}


export interface AppConfig {
  root_local_folder: string
  output_local_folder: string
  output_xlsx: string
  include_hidden: boolean
  follow_symlinks: boolean
}

export interface Row {
  FolderPath: string
  ItemType: 'File' | 'Folder'
  Name: string
  ChildItems: number | string
  Extension: string
  FileSizeBytes: number | string
  Modified: string
  Created: string
  FullPath: string
  IsHidden: boolean
  IsReadOnly: boolean | string
  Accessible: boolean
  Error: string
}

export interface ScanResult {
  output_path: string
}

export interface OnedriveStatus {
  total: number
  cloud_count: number
  onedrive_running: boolean
  is_onedrive_path: boolean
  error?: string
}

export interface HydrationProgress {
  current: number
  total: number
}

export interface HydrationResult {
  hydrated: number
  errors: number
  total: number
}

// Graph types
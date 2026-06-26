# Project context for Claude

## What this project does

**Folder Inventory** is a Windows desktop app that scans a local folder tree and writes a structured Excel workbook. Each run appends a new dated sheet. Folder rows that have a direct file count (`ChildItems`) are compared against the previous sheet and highlighted green (increased), red (decreased), or yellow when they contain added or deleted files.

The app supports OneDrive-synced folders: it detects cloud-only (not locally downloaded) files via Windows file attributes and can hydrate (trigger download of) them before scanning. It also silently retries failed path operations with a `\\?\` extended-length prefix to bypass the Windows 260-char MAX_PATH limit.

---

## Architecture

```
PyWebView (Python host)  ←→  React/Vite (frontend UI in WebView2)
         ↕
   backend/ (scan logic, Excel writing)
```

- **PyWebView** creates a native window using the OS's built-in WebView2 (Edge engine). No Electron, no bundled browser.
- **React + Vite** is the UI. Built to `frontend/ui/dist/` and loaded as a `file://` URI by PyWebView at runtime. Node.js is only needed to rebuild the UI — not at runtime.
- **`window.pywebview.api`** exposes Python methods to JavaScript (synchronous bridge).
- **`window.evaluate_js()`** lets Python push data to JavaScript in real time (scan rows, log lines, completion signal).

---

## Folder structure

```
launch.py                        Root entry point — installs requirements, starts PyWebView
Run.bat                          Double-click launcher for end users
requirements.txt                 openpyxl, pywebview

backend/
    inventory_graph.py           Core scan engine + Excel writer (no UI dependency)
    install_requirements.py      pip wrapper — called by launch.py on startup
    config.json                  Persisted user settings (root_local_folder, output_xlsx, …)
    loggers/                     Unused legacy loggers (kept for reference)

frontend/
    app.py                       PyWebView host — creates window, exposes API class to JS
    ui/                          Vite/React project
        src/
            api.ts               TypeScript wrappers around window.pywebview.api + waitForApi()
            App.tsx              Root component — state machine (idle → scanning → done | error)
            components/
                DirectoryPicker.tsx   Folder input + native Browse dialog
                TreeView.tsx          Virtualised row list (@tanstack/react-virtual)
                ExcelViewer.tsx       In-app xlsx viewer (SheetJS)
                LogPanel.tsx          Floating draggable/resizable log terminal
        dist/                    Pre-built output — committed, loaded by PyWebView in production
        package.json / vite.config.ts / tailwind.config.js / …

docs/
    claude.md                    This file
```

---

## Key files explained

### `backend/inventory_graph.py`
- **`HEADERS`** — ordered list of Excel column names; `ChildItems` sits between `Name` and `Extension`
- **`_win_long_path(path)`** — prepends `\\?\` (or `\\?\UNC\` for UNC paths) to bypass the Windows 260-char MAX_PATH limit
- **`safe_stat(path, follow_symlinks)`** — wraps `path.stat()`; on Windows WinError 3/123/206 (path-too-long errors) automatically retries with `_win_long_path(path)`
- **`scan_entry(path, root_path, rows, include_hidden, follow_symlinks, on_row=None)`** — recursive DFS scan. Calls `on_row(row)` immediately for each item (used by PyWebView for real-time streaming). Also appends to `rows` list (used for final Excel write). `iterdir()` failures on long paths are retried with `_win_long_path`.
- **`is_cloud_only_file(path)`** — checks Windows file attributes `FILE_ATTRIBUTE_OFFLINE` and `FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS` to detect OneDrive cloud-only stubs
- **`is_onedrive_running()`** — uses `tasklist` to check if `OneDrive.exe` is running
- **`survey_cloud_files(root_path)`** — walks the tree with `os.walk` and returns `{total, cloud_count, onedrive_running, is_onedrive_path}`
- **`hydrate_cloud_files(root_path, on_progress)`** — walks and opens each cloud-only file (reads 1 byte) to trigger the OneDrive filter driver download; calls `on_progress(current, total)` per file
- **`write_xlsx(rows, output_path)`** — opens/creates workbook, adds a dated sheet, writes rows, then compares `ChildItems` against the previous sheet and applies `PatternFill` (green/red).

### `frontend/app.py`
- **`UILogHandler`** — `logging.Handler` subclass. Buffers all log records from startup; after the page loads (`window.events.loaded`), streams new lines live via `evaluate_js('window.__onLog__(...)')`.
- **`API`** — class exposed to JS via `js_api=api`. Key methods:
  - `get_config()` / `save_config(cfg)` — read/write `backend/config.json`
  - `pick_folder()` — native folder dialog via `webview.FileDialog.FOLDER`
  - `run_scan(path, include_hidden, follow_symlinks)` — starts scan in a daemon thread, batches rows every 100 ms and pushes via `__onRows__`, signals completion via `__onScanDone__`  - `check_onedrive_status(path)` — calls `ig.survey_cloud_files()` and returns `{total, cloud_count, onedrive_running, is_onedrive_path}`
  - `start_hydration(path)` — starts `_hydration_thread` as a daemon thread
  - `_hydration_thread(path)` — calls `ig.hydrate_cloud_files()`, streams `__onHydrationProgress__` per file, signals `__onHydrationDone__` when finished  - `read_xlsx(path)` — returns base64-encoded xlsx for SheetJS
  - `get_logs()` — returns buffered log lines (called once on startup by React)
- **`main()`** — installs `UILogHandler` on root logger, creates window with `ui_dist.as_uri()` (prod) or `http://localhost:5173` (dev, when `dist/` is absent), registers `on_loaded` to mark log handler ready.

### `frontend/ui/src/api.ts`
- **`waitForApi()`** — returns a promise that resolves immediately if `window.pywebview?.api` exists, otherwise waits for the `pywebviewready` event. All API calls go through this to avoid the timing race between page load and bridge injection.

### `frontend/ui/src/App.tsx`
- State machines:
  - `AppMode`: `choose | local | graph` — which top-level path the user selected
  - `AppState`: `idle | checking | cloud_prompt | hydrating | scanning | done | error`
- Starts at `AppMode = 'choose'` (mode-selector landing). User picks *Local Folder Scan* or *Microsoft 365 via Graph API*.
- **Local path flow:**
  1. `idle` — folder picker + options form
  2. On *Run Scan* → `checking` — calls `api.checkOnedriveStatus()`, shows spinner
  3. If `cloud_count > 0` → `cloud_prompt` — shows count, OneDrive running status, two action buttons
     - *Download & scan* → `hydrating` — progress bar, auto-transitions to `scanning` via `__onHydrationDone__`
     - *Scan anyway* → `scanning` directly
  4. If `cloud_count === 0` → `scanning` directly
- **Graph path:** stub card with Azure setup instructions; sign-in button disabled until implemented.
- Registers `window.__onRows__`, `window.__onScanDone__`, `window.__onScanError__`, `window.__onLog__` callbacks in `useEffect`.
- Registers `window.__onHydrationProgress__` and `window.__onHydrationDone__` inline in `handleDownloadAndScan` (captures current `folder`/`options` via closure, avoiding stale-state issues).
- Fetches buffered startup logs via `api.getLogs()` once after `pywebviewready`.

---

## Real-time data flow

```
Python scan thread
    └─ on_row(row) → _row_buffer (lock-protected)

Flush thread (every 100 ms)
    └─ evaluate_js('window.__onRows__([...batch...])')
        └─ React: setRows(prev => [...prev, ...newRows])
            └─ TreeView virtualiser renders visible slice

On completion:
    evaluate_js('window.__onScanDone__({output_path})')
        └─ React: setState('done'), show Excel tab

Hydration thread (when user chooses Download & Scan):
    └─ ig.hydrate_cloud_files() reads 1 byte per cloud-only file
        └─ on_progress(i, total) → evaluate_js('window.__onHydrationProgress__(...)')
            └─ React: setHydrationProgress(), updates progress bar
    └─ evaluate_js('window.__onHydrationDone__(...)')
        └─ React: transitions appState to 'scanning', calls api.runScan()
```

---

## Development workflow

### Rebuild UI after React changes
```powershell
$env:PATH = "C:\...\node;$env:PATH"   # add portable Node to PATH
cd frontend\ui
npm run build                          # outputs to dist/
python launch.py                       # pick up new dist
```

### Hot-reload dev mode
```powershell
# Terminal 1
cd frontend\ui && npm run dev          # Vite dev server on :5173

# Terminal 2
python launch.py                       # app.py detects no dist/, loads localhost:5173
```
Changes to React files reflect instantly without rebuilding.

### Run without UI rebuild (production)
```powershell
python launch.py     # or double-click Run.bat
```

---

## Configuration

`backend/config.json` — written by `API.save_config()` on each run:

```json
{
  "root_local_folder": "C:/path/to/scan",
  "output_local_folder": "C:/path/to/output",
  "output_xlsx": "output.xlsx",
  "include_hidden": false,
  "follow_symlinks": false
}
```

For local scans, if `output_local_folder` is set, Excel is written there and uses only the filename from `output_xlsx`.
If `output_local_folder` is blank, `output_xlsx` is resolved relative to `backend/` if not absolute.

---

## Distribution

Send users a zip containing everything **except**:
- `.venv/` (machine-specific — `Run.bat` creates it fresh)
- `node/` (only needed for UI dev)
- `frontend/ui/node_modules/` (only needed for UI dev)
- `frontend/ui/src/` (optional; source only)

**Must include** `frontend/ui/dist/` (pre-built UI).

Users double-click `Run.bat`. First run creates the venv and installs packages silently. Subsequent runs open the app directly with no console window.

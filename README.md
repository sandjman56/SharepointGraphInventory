# Folder Inventory

Scans a local folder tree and produces a structured Excel workbook — one dated sheet per run — with file/folder metadata and automatic change tracking (child-item counts highlighted red/green vs the previous run).

Supports OneDrive-synced folders: detects cloud-only (not-yet-downloaded) files and can trigger their download before scanning.

---

## Running the app

### First time
1. Install **Python 3.10 or later** from [python.org/downloads](https://python.org/downloads)
   - During installation, tick **"Add Python to PATH"**
2. Double-click **`Run.bat`**
   - A console window will appear briefly, install the required packages, then close
   - The app window opens automatically

### Every run after that
Double-click **`Run.bat`** — the app opens directly, no console.

---

## Using the app

### Choose a scan mode
The landing page offers two paths:

| Mode | Description |
|---|---|
| **Local Folder Scan** | Scan any locally accessible or OneDrive-synced folder. Detects and downloads cloud-only files before scanning. |
| **Microsoft 365 via Graph API** | *(Preview)* Scan SharePoint/OneDrive directly via Microsoft Graph — no local sync needed. Requires Azure app registration (see below). |

### Local Folder Scan
1. Click **Browse** or type a folder path in the *Root folder* field
2. Optionally toggle *Include hidden files* or *Follow symbolic links*
3. Click **Run Scan**
   - If the folder is an OneDrive-synced path, the app will check for cloud-only files
   - If any are found, you can choose **Download & scan** (OneDrive must be running) or **Scan anyway** (cloud-only files will appear as errors)
4. Watch the tree populate in real time
5. When the scan finishes, switch to the **Excel** tab to view the workbook in-app
6. The `.xlsx` file is saved to the selected **Output folder**
   - If **Output folder** is left blank, it falls back to `backend/output.xlsx` (or the configured `output_xlsx` path)

### Microsoft 365 via Graph API *(coming soon)*
Requires an Azure AD app registration with `Files.Read.All` and `Sites.Read.All` delegated permissions. Set the `client_id` and `tenant_id` in `backend/config.json`, then use the *Sign in with Microsoft* button.

### Log panel
Click **Logs** (available on every screen) to open a floating terminal window showing all backend output. Drag the title bar to move it, resize from the bottom-right corner, close with the **×** button or **Esc**.

---

## Output format

Each run appends a new sheet named `YYYY-MM-DD` to the workbook.

| Column | Description |
|---|---|
| FolderPath | Relative path of the item's parent folder |
| ItemType | `File` or `Folder` |
| Name | File or folder name |
| ChildItems | Direct file count (leaf folders only) |
| Extension | File extension without the dot |
| FileSizeBytes | Size in bytes (files only) |
| Modified / Created | ISO 8601 timestamps |
| FullPath | Absolute path on disk |
| IsHidden / IsReadOnly | Boolean flags |
| Accessible | `False` if the item could not be read |
| Error | Error message if inaccessible |

### Change highlighting
When a run is compared against the previous sheet, rows where **ChildItems changed** are highlighted:
- **Green** — more files than last run
- **Red** — fewer files than last run
- **Yellow** — the parent folder row for any added or deleted file

---

## System requirements

| Requirement | Minimum |
|---|---|
| Windows | 10 or 11 (WebView2 built-in) |
| Python | 3.10+ |
| Python packages | `openpyxl`, `pywebview` (auto-installed by `Run.bat`) |

Node.js is **not** required to run the app.

---

## OneDrive / long-path notes

- **Cloud-only files** — OneDrive's *Files On-Demand* feature keeps files as cloud stubs that are invisible to normal file access until downloaded. The app detects these via Windows file attributes and prompts you to download them before scanning.
- **Long paths** — Windows has a 260-character MAX_PATH limit. The app automatically retries failed path operations with the `\\?\` extended-path prefix to work around this silently.

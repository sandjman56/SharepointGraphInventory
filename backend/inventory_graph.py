import json
import logging
import os
import stat
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

HAS_OPENPYXL = True
try:
    from openpyxl import Workbook, load_workbook
    from openpyxl.utils import get_column_letter
    from openpyxl.styles import PatternFill, Font
except Exception:
    HAS_OPENPYXL = False
    Workbook = None
    load_workbook = None
    PatternFill = None
    Font = None
    def get_column_letter(col):
        return None


HEADERS = [
    "FolderPath",
    "ItemType",
    "Name",
    "ChildItems",
    "Extension",
    "FileSizeBytes",
    "Modified",
    "Created",
    "FullPath",
    "IsHidden",
    "IsReadOnly",
    "Accessible",
    "Error",
]


def setup_logging():
    logging.basicConfig(
        level=logging.INFO,
        format="%(message)s",
        handlers=[logging.StreamHandler(sys.stdout)],
    )


def load_config():
    script_dir = Path(__file__).resolve().parent
    config_path = script_dir / "config.json"

    if not config_path.exists():
        raise FileNotFoundError(f"config.json not found at: {config_path}")

    with open(config_path, "r", encoding="utf-8") as f:
        cfg = json.load(f)

    cfg.setdefault("output_xlsx", "output.xlsx")
    cfg.setdefault("output_local_folder", "")
    cfg["_script_dir"] = script_dir
    return cfg


def resolve_output_path(script_dir: Path, configured_path: str) -> Path:
    path = Path(configured_path).expanduser()
    if path.is_absolute():
        return path
    return script_dir / path


def normalize_root_path(root_path: Path) -> Path:
    return root_path.expanduser().resolve(strict=False)


def iso_datetime(ts: float) -> str:
    try:
        return datetime.fromtimestamp(ts, tz=timezone.utc).astimezone().isoformat()
    except Exception:
        return ""


def is_hidden(path: Path) -> bool:
    try:
        if path.name.startswith("."):
            return True

        if sys.platform == "win32":
            import ctypes

            FILE_ATTRIBUTE_HIDDEN = 0x2
            attrs = ctypes.windll.kernel32.GetFileAttributesW(str(path))
            if attrs == -1:
                return False
            return bool(attrs & FILE_ATTRIBUTE_HIDDEN)

        return False
    except Exception:
        return False


def is_read_only(mode: int) -> bool:
    return not bool(mode & stat.S_IWRITE)


def _win_long_path(path: Path) -> Path:
    """Return a Windows extended-length path (\\\\?\\) to bypass the 260-char MAX_PATH limit."""
    if sys.platform != "win32":
        return path
    s = str(path)
    if s.startswith("\\\\?\\"):
        return path
    if s.startswith("\\\\"):  # UNC path
        return Path("\\\\?\\UNC\\" + s[2:])
    return Path("\\\\?\\" + s)


def relative_folder_path(parent_path: Path, root_path: Path) -> str:
    try:
        rel = parent_path.relative_to(root_path)
        rel_str = rel.as_posix()
        return "/" if rel_str == "." or rel_str == "" else f"/{rel_str}"
    except Exception:
        return str(parent_path)


def safe_stat(path: Path, follow_symlinks: bool):
    try:
        return path.stat(follow_symlinks=follow_symlinks), None
    except OSError as e:
        # On Windows, retry with \\?\ prefix to bypass the 260-char MAX_PATH limit.
        # WinError 3 = PATH_NOT_FOUND, 123 = INVALID_NAME, 206 = FILENAME_EXCED_RANGE
        if sys.platform == "win32" and getattr(e, "winerror", 0) in (3, 123, 206):
            try:
                return _win_long_path(path).stat(follow_symlinks=follow_symlinks), None
            except Exception as e2:
                return None, str(e2)
        return None, str(e)
    except Exception as e:
        return None, str(e)


def build_row(path: Path, root_path: Path, st, accessible=True, error="") -> dict:
    item_type = "Folder" if path.is_dir() else "File"
    name = path.name
    extension = "" if item_type == "Folder" else path.suffix.lstrip(".")

    folder_path = relative_folder_path(path.parent, root_path)

    file_size = ""
    modified = ""
    created = ""
    is_ro = ""
    if st is not None:
        if item_type == "File":
            file_size = st.st_size
        modified = iso_datetime(st.st_mtime)
        created = iso_datetime(st.st_ctime)
        is_ro = is_read_only(st.st_mode)

    return {
        "FolderPath": folder_path,
        "ItemType": item_type,
        "Name": name,
        "ChildItems": "",
        "Extension": extension,
        "FileSizeBytes": file_size,
        "Modified": modified,
        "Created": created,
        "FullPath": str(path),
        "IsHidden": is_hidden(path),
        "IsReadOnly": is_ro,
        "Accessible": bool(accessible),
        "Error": error or "",
    }


def scan_entry(
    path: Path,
    root_path: Path,
    rows: list,
    include_hidden: bool,
    follow_symlinks: bool,
    on_row=None,
):
    def _emit(r):
        rows.append(r)
        if on_row is not None:
            on_row(r)

    if not include_hidden and is_hidden(path):
        return

    try:
        is_symlink = path.is_symlink()
    except Exception:
        is_symlink = False

    if is_symlink and not follow_symlinks:
        st, stat_error = safe_stat(path, follow_symlinks=False)
        row = build_row(
            path=path,
            root_path=root_path,
            st=st,
            accessible=False,
            error="Symlink skipped (follow_symlinks=false)" if not stat_error else stat_error,
        )
        _emit(row)
        return

    st, stat_error = safe_stat(path, follow_symlinks=follow_symlinks)
    if st is None:
        item_type = "Folder" if path.suffix == "" else "File"
        _r = {
            "FolderPath": relative_folder_path(path.parent, root_path),
            "ItemType": item_type,
            "Name": path.name,
            "ChildItems": "",
            "Extension": "" if item_type == "Folder" else path.suffix.lstrip("."),
            "FileSizeBytes": "",
            "Modified": "",
            "Created": "",
            "FullPath": str(path),
            "IsHidden": is_hidden(path),
            "IsReadOnly": "",
            "Accessible": False,
            "Error": stat_error,
        }
        _emit(_r)
        return

    try:
        is_dir = path.is_dir()
    except Exception as e:
        _emit(build_row(path, root_path, st, accessible=False, error=str(e)))
        return

    row = build_row(path, root_path, st, accessible=True, error="")
    _emit(row)

    if not is_dir:
        return

    try:
        children = list(path.iterdir())
    except OSError as e:
        # Retry with \\?\ prefix on Windows long-path errors
        if sys.platform == "win32" and getattr(e, "winerror", 0) in (3, 123, 206):
            try:
                children = list(_win_long_path(path).iterdir())
            except Exception as e2:
                row["Accessible"] = False
                row["Error"] = str(e2)
                return
        else:
            row["Accessible"] = False
            row["Error"] = str(e)
            return
    except Exception as e:
        row["Accessible"] = False
        row["Error"] = str(e)
        return

    # Deterministic depth-first order: directories first, then files; both alphabetical
    try:
        children.sort(key=lambda p: (0 if p.is_dir() else 1, p.name.lower()))
    except Exception:
        # Fallback to simple name-based sort if is_dir() raises
        children = sorted(children, key=lambda p: str(p).lower())

    # ChildItems: count direct file children (non-directories) for leaf-file folders
    try:
        direct_file_count = sum(
            1 for c in children
            if not c.is_dir() and (include_hidden or not is_hidden(c))
        )
        if direct_file_count > 0:
            row["ChildItems"] = direct_file_count
    except Exception:
        pass

    for child in children:
        scan_entry(
            path=child,
            root_path=root_path,
            rows=rows,
            include_hidden=include_hidden,
            follow_symlinks=follow_symlinks,
            on_row=on_row,
        )


def autosize_worksheet(ws):
    # skip if openpyxl not available
    if not HAS_OPENPYXL:
        return

    for col_cells in ws.columns:
        max_len = 0
        col_letter = get_column_letter(col_cells[0].column)

        for cell in col_cells:
            value = "" if cell.value is None else str(cell.value)
            if len(value) > max_len:
                max_len = len(value)

        ws.column_dimensions[col_letter].width = min(max_len + 2, 80)


def get_unique_sheet_name(wb, base_name: str) -> str:
    if base_name not in wb.sheetnames:
        return base_name

    counter = 2
    while True:
        candidate = f"{base_name}_{counter}"
        if candidate not in wb.sheetnames:
            return candidate
        counter += 1


def write_xlsx(rows: list, output_path: Path):
    if not HAS_OPENPYXL:
        logging.warning("openpyxl not installed; skipping Excel output")
        return

    output_path.parent.mkdir(parents=True, exist_ok=True)

    if output_path.exists():
        try:
            wb = load_workbook(output_path)
        except Exception as e:
            logging.warning(f"Failed to open existing workbook ({e}); creating a new workbook")
            wb = Workbook()
    else:
        wb = Workbook()

    # Remove default empty sheet if present
    if (
        wb.active is not None
        and wb.active.max_row == 1
        and wb.active.max_column == 1
        and wb.active["A1"].value is None
    ):
        wb.remove(wb.active)

    base_sheet_name = datetime.now().strftime("%Y-%m-%d")
    sheet_name = get_unique_sheet_name(wb, base_sheet_name)

    existing_sheets = wb.sheetnames[:]

    ws = wb.create_sheet(title=sheet_name)

    # --- Compute file-level diffs BEFORE appending rows ---
    added_files = set()
    deleted_files = set()
    folder_deleted_files = {}  # folder_path -> list of deleted row values
    folders_with_changes = set()
    prev_file_rows_map = {}

    if HAS_OPENPYXL and existing_sheets:
        prev_ws = wb[existing_sheets[-1]]
        prev_headers = [cell.value for cell in next(prev_ws.iter_rows(min_row=1, max_row=1))]
        try:
            prev_fp_col = prev_headers.index("FullPath")
            prev_item_type_col = prev_headers.index("ItemType")
            prev_folder_path_col = prev_headers.index("FolderPath")
        except ValueError:
            prev_fp_col = None
            prev_item_type_col = None
            prev_folder_path_col = None

        if prev_fp_col is not None and prev_item_type_col is not None:
            # Build set of current file FullPaths (files only)
            current_file_paths = set()
            for row in rows:
                if row.get("ItemType") == "File":
                    fp = row.get("FullPath")
                    if fp:
                        current_file_paths.add(fp)

            # Build set of previous file FullPaths (files only, excluding strikethrough rows)
            prev_file_paths = set()
            for prev_row_idx, prev_row_cells in enumerate(prev_ws.iter_rows(min_row=2), start=2):
                prev_row_values = [cell.value for cell in prev_row_cells]
                if len(prev_row_values) > max(prev_fp_col, prev_item_type_col):
                    fp = prev_row_values[prev_fp_col]
                    item_type = prev_row_values[prev_item_type_col]
                    if item_type == "File" and fp:
                        # Check if this row has strikethrough (was already deleted in a prior run)
                        has_strikethrough = any(
                            cell.font and cell.font.strike for cell in prev_row_cells if cell.font
                        )
                        if not has_strikethrough:
                            prev_file_paths.add(fp)
                            prev_file_rows_map[fp] = (prev_row_idx, prev_row_cells, prev_row_values)

            # Identify added and deleted files
            added_files = current_file_paths - prev_file_paths
            deleted_files = prev_file_paths - current_file_paths

            # Build folder -> deleted files map and folders_with_changes set
            for deleted_fp in deleted_files:
                if deleted_fp in prev_file_rows_map:
                    _, _, prev_row_values = prev_file_rows_map[deleted_fp]
                    if len(prev_row_values) > prev_folder_path_col:
                        folder_path = prev_row_values[prev_folder_path_col]
                        if folder_path:
                            if folder_path not in folder_deleted_files:
                                folder_deleted_files[folder_path] = []
                            folder_deleted_files[folder_path].append(prev_row_values[:len(HEADERS)])
                            folders_with_changes.add(folder_path)

            # Add folders with added files to folders_with_changes
            for added_fp in added_files:
                for row in rows:
                    if row.get("FullPath") == added_fp:
                        folder_path = row.get("FolderPath")
                        if folder_path:
                            folders_with_changes.add(folder_path)
                        break

    # --- Append headers and rows ---
    ws.append(HEADERS)
    for row in rows:
        ws.append([row.get(h, "") for h in HEADERS])

        # If this is a folder row that has deleted children, insert them immediately after
        if row.get("ItemType") == "Folder":
            _fp = row.get("FolderPath", "") or ""
            _name = row.get("Name", "") or ""
            _own_path = (_fp.rstrip("/") + "/" + _name) if _name else _fp
            if _own_path in folder_deleted_files:
                for deleted_row_values in folder_deleted_files[_own_path]:
                    ws.append(deleted_row_values)

    # --- Apply highlighting ---
    if HAS_OPENPYXL:
        light_green_fill = PatternFill(start_color="C6EFCE", end_color="C6EFCE", fill_type="solid")
        light_red_fill = PatternFill(start_color="FFC7CE", end_color="FFC7CE", fill_type="solid")
        yellow_fill = PatternFill(start_color="FFFF00", end_color="FFFF00", fill_type="solid")
        strikethrough_font = Font(strike=True)

        # Column indices
        fp_col_idx = HEADERS.index("FullPath") + 1
        item_type_col_idx = HEADERS.index("ItemType") + 1
        folder_path_col_idx = HEADERS.index("FolderPath") + 1
        name_col_idx = HEADERS.index("Name") + 1

        # Apply highlighting to all rows
        for data_row_idx, data_row_cells in enumerate(ws.iter_rows(min_row=2), start=2):
            fp = data_row_cells[fp_col_idx - 1].value
            item_type = data_row_cells[item_type_col_idx - 1].value
            folder_path = data_row_cells[folder_path_col_idx - 1].value
            name_val = data_row_cells[name_col_idx - 1].value

            if item_type == "File" and fp:
                # Highlight added files with light green
                if fp in added_files:
                    for cell in data_row_cells:
                        cell.fill = light_green_fill
                # Highlight deleted files with light red + strikethrough
                elif fp in deleted_files:
                    for cell in data_row_cells:
                        cell.fill = light_red_fill
                        cell.font = strikethrough_font
            # Highlight folders with changes with yellow
            # folders_with_changes holds the relative FolderPath of changed files,
            # which equals the folder's own relative path (parent_path/folder_name)
            elif item_type == "Folder" and folder_path is not None and name_val:
                own_path = (folder_path.rstrip("/") + "/" + name_val)
                if own_path in folders_with_changes:
                    for cell in data_row_cells:
                        cell.fill = yellow_fill

    autosize_worksheet(ws)
    try:
        wb.save(output_path)
        logging.info(f"Excel workbook saved: {output_path}")
    except Exception as e:
        alt_path = output_path.parent / f"{output_path.stem}_new.xlsx"
        try:
            wb.save(alt_path)
            logging.warning(f"Could not write to configured path ({e}); saved to alternative path: {alt_path}")
        except Exception as e2:
            logging.error(f"Failed to save workbook to both configured and alternative paths: {e}; {e2}")
            return


# ---------------------------------------------------------------------------
# OneDrive Files On-Demand helpers
# ---------------------------------------------------------------------------

def is_cloud_only_file(path: Path) -> bool:
    """Return True if *path* is an OneDrive cloud-only placeholder (not locally stored)."""
    if sys.platform != "win32":
        return False
    try:
        import ctypes
        FILE_ATTRIBUTE_OFFLINE = 0x00001000             # file data is not immediately available
        FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS = 0x00400000  # cloud-tiered stub
        attrs = ctypes.windll.kernel32.GetFileAttributesW(str(path))
        if attrs == 0xFFFFFFFF:  # INVALID_FILE_ATTRIBUTES
            return False
        return bool(attrs & (FILE_ATTRIBUTE_OFFLINE | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS))
    except Exception:
        return False


def is_onedrive_running() -> bool:
    """Return True if the OneDrive sync-client process is currently running."""
    if sys.platform != "win32":
        return False
    try:
        result = subprocess.run(
            ["tasklist", "/FI", "IMAGENAME eq OneDrive.exe", "/NH", "/FO", "CSV"],
            capture_output=True,
            text=True,
            timeout=5,
        )
        return "OneDrive.exe" in result.stdout
    except Exception:
        return False


def _is_onedrive_path(root_path: Path) -> bool:
    """Heuristic: True if any segment of *root_path* looks like a OneDrive folder."""
    return any("onedrive" in part.lower() for part in root_path.parts)


def survey_cloud_files(root_path: Path) -> dict:
    """
    Walk *root_path* and count OneDrive cloud-only placeholder files.

    Returns a dict with keys:
        total           – total file count encountered
        cloud_count     – number of cloud-only (not downloaded) files
        onedrive_running – whether the OneDrive client is currently running
        is_onedrive_path – heuristic: root path looks like an OneDrive folder
    """
    total = 0
    cloud_count = 0
    try:
        for dirpath, _dirnames, filenames in os.walk(str(root_path)):
            for fname in filenames:
                fpath = Path(dirpath) / fname
                total += 1
                if is_cloud_only_file(fpath):
                    cloud_count += 1
    except Exception:
        pass
    return {
        "total": total,
        "cloud_count": cloud_count,
        "onedrive_running": is_onedrive_running(),
        "is_onedrive_path": _is_onedrive_path(root_path),
    }


def hydrate_cloud_files(root_path: Path, on_progress=None) -> dict:
    """
    Walk *root_path* and trigger download of every OneDrive cloud-only file by
    reading its first byte, which causes the OneDrive filter driver to fetch it.

    *on_progress(current, total)* is called after each file attempt.

    Returns {hydrated, errors, total}.
    """
    cloud_files: list[Path] = []
    try:
        for dirpath, _dirnames, filenames in os.walk(str(root_path)):
            for fname in filenames:
                fpath = Path(dirpath) / fname
                if is_cloud_only_file(fpath):
                    cloud_files.append(fpath)
    except Exception:
        pass

    total = len(cloud_files)
    hydrated = 0
    errors = 0

    for i, fpath in enumerate(cloud_files):
        try:
            with open(fpath, "rb") as f:
                f.read(1)
            hydrated += 1
        except Exception:
            errors += 1
        if on_progress:
            on_progress(i + 1, total)

    return {"hydrated": hydrated, "errors": errors, "total": total}


# ---------------------------------------------------------------------------

def main():
    setup_logging()
    logging.info("=== Local Folder Inventory Started ===")

    cfg = load_config()

    root_local_folder = cfg["root_local_folder"]
    output_xlsx = resolve_output_path(cfg["_script_dir"], cfg["output_xlsx"])
    include_hidden = bool(cfg.get("include_hidden", False))
    follow_symlinks = bool(cfg.get("follow_symlinks", False))

    root_path = normalize_root_path(Path(root_local_folder))

    logging.info(f"Root folder: {root_path}")

    if not root_path.exists():
        raise FileNotFoundError(f"Configured root_local_folder does not exist: {root_path}")

    if not root_path.is_dir():
        raise NotADirectoryError(f"Configured root_local_folder is not a folder: {root_path}")

    rows = []

    logging.info("Scanning local folder tree...")
    scan_entry(
        path=root_path,
        root_path=root_path,
        rows=rows,
        include_hidden=include_hidden,
        follow_symlinks=follow_symlinks,
    )

    logging.info(f"Rows collected: {len(rows)}")

    # Keep traversal order (depth-first) — do not re-sort rows so nested structure remains intact

    logging.info(f"Writing Excel workbook: {output_xlsx}")
    write_xlsx(rows, output_xlsx)

    logging.info("=== DONE ===")
    logging.info(f"Excel workbook: {output_xlsx}")


if __name__ == "__main__":
    main()

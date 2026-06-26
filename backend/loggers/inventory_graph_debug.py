import json
import logging
import stat
import sys
from datetime import datetime, timezone
from pathlib import Path


HEADERS = [
    "FolderPath",
    "ItemType",
    "Name",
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
        level=logging.DEBUG,
        format="%(asctime)s | %(levelname)-8s | %(message)s",
        handlers=[logging.StreamHandler(sys.stdout)],
    )


def load_config():
    script_dir = Path(__file__).resolve().parent
    config_path = script_dir / "config.json"

    logging.info(f"Script directory: {script_dir}")
    logging.info(f"Looking for config at: {config_path}")

    if not config_path.exists():
        raise FileNotFoundError(f"config.json not found at: {config_path}")

    with open(config_path, "r", encoding="utf-8") as f:
        cfg = json.load(f)

    cfg["_script_dir"] = script_dir

    logging.info("Configuration loaded successfully")
    logging.debug(f"Config contents: {json.dumps(cfg, indent=2, default=str)}")
    return cfg


def normalize_root_path(root_path: Path) -> Path:
    resolved = root_path.expanduser().resolve(strict=False)
    logging.info(f"Resolved root path: {resolved}")
    return resolved


def iso_datetime(ts: float) -> str:
    try:
        return datetime.fromtimestamp(ts, tz=timezone.utc).astimezone().isoformat()
    except Exception as e:
        logging.debug(f"Failed to convert timestamp {ts}: {e}")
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
    except Exception as e:
        logging.debug(f"Failed to evaluate hidden status for '{path}': {e}")
        return False


def is_read_only(mode: int) -> bool:
    return not bool(mode & stat.S_IWRITE)


def relative_folder_path(parent_path: Path, root_path: Path) -> str:
    try:
        rel = parent_path.relative_to(root_path)
        rel_str = rel.as_posix()
        return "/" if rel_str == "." or rel_str == "" else f"/{rel_str}"
    except Exception:
        return str(parent_path)


def safe_stat(path: Path, follow_symlinks: bool):
    try:
        st = path.stat(follow_symlinks=follow_symlinks)
        return st, None
    except Exception as e:
        logging.warning(f"Stat failed for '{path}': {e}")
        return None, str(e)


def build_row(path: Path, root_path: Path, st, accessible=True, error="") -> dict:
    try:
        item_type = "Folder" if path.is_dir() else "File"
    except Exception:
        item_type = "File"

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

    row = {
        "FolderPath": folder_path,
        "ItemType": item_type,
        "Name": name,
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

    logging.debug(f"Built row: {json.dumps(row, indent=2, default=str)}")
    return row


def scan_entry(
    path: Path,
    root_path: Path,
    rows: list,
    include_hidden: bool,
    follow_symlinks: bool,
    depth: int = 0,
):
    indent = "  " * depth
    logging.debug(f"{indent}Inspecting path: {path}")

    hidden = is_hidden(path)
    if hidden and not include_hidden:
        logging.debug(f"{indent}Skipping hidden item: {path}")
        return

    try:
        is_symlink = path.is_symlink()
    except Exception as e:
        logging.warning(f"{indent}Failed to evaluate symlink status for '{path}': {e}")
        is_symlink = False

    if is_symlink and not follow_symlinks:
        logging.info(f"{indent}Skipping symlink: {path}")
        st, stat_error = safe_stat(path, follow_symlinks=False)
        row = build_row(
            path=path,
            root_path=root_path,
            st=st,
            accessible=False,
            error="Symlink skipped (follow_symlinks=false)" if not stat_error else stat_error,
        )
        rows.append(row)
        return

    st, stat_error = safe_stat(path, follow_symlinks=follow_symlinks)
    if st is None:
        logging.warning(f"{indent}Inaccessible item: {path} | Error: {stat_error}")
        item_type = "Folder" if path.suffix == "" else "File"
        rows.append(
            {
                "FolderPath": relative_folder_path(path.parent, root_path),
                "ItemType": item_type,
                "Name": path.name,
                "Extension": "" if item_type == "Folder" else path.suffix.lstrip("."),
                "FileSizeBytes": "",
                "Modified": "",
                "Created": "",
                "FullPath": str(path),
                "IsHidden": hidden,
                "IsReadOnly": "",
                "Accessible": False,
                "Error": stat_error,
            }
        )
        return

    try:
        is_dir = path.is_dir()
    except Exception as e:
        logging.warning(f"{indent}Failed to determine if directory: {path} | {e}")
        rows.append(build_row(path, root_path, st, accessible=False, error=str(e)))
        return

    row = build_row(path, root_path, st, accessible=True, error="")
    rows.append(row)

    if not is_dir:
        logging.info(f"{indent}File found: {path.name}")
        return

    logging.info(f"{indent}Entering folder: {path}")

    try:
        children = list(path.iterdir())
        logging.info(f"{indent}Children found: {len(children)}")
    except Exception as e:
        logging.warning(f"{indent}Failed to list folder '{path}': {e}")
        row["Accessible"] = False
        row["Error"] = str(e)
        return

    for child in children:
        scan_entry(
            path=child,
            root_path=root_path,
            rows=rows,
            include_hidden=include_hidden,
            follow_symlinks=follow_symlinks,
            depth=depth + 1,
        )

    logging.info(f"{indent}Leaving folder: {path}")


def log_summary(rows: list):
    total = len(rows)
    folders = sum(1 for r in rows if r.get("ItemType") == "Folder")
    files = sum(1 for r in rows if r.get("ItemType") == "File")
    inaccessible = sum(1 for r in rows if not r.get("Accessible", True))
    hidden = sum(1 for r in rows if r.get("IsHidden", False))

    logging.info("=== Scan Summary ===")
    logging.info(f"Total rows: {total}")
    logging.info(f"Folders: {folders}")
    logging.info(f"Files: {files}")
    logging.info(f"Hidden items included in results: {hidden}")
    logging.info(f"Inaccessible items: {inaccessible}")


def main():
    setup_logging()
    logging.info("=== Local Folder Inventory Logger Started ===")

    cfg = load_config()

    root_local_folder = cfg["root_local_folder"]
    include_hidden = bool(cfg.get("include_hidden", False))
    follow_symlinks = bool(cfg.get("follow_symlinks", False))

    logging.info(f"Configured root_local_folder: {root_local_folder}")
    logging.info(f"Configured include_hidden: {include_hidden}")
    logging.info(f"Configured follow_symlinks: {follow_symlinks}")

    root_path = normalize_root_path(Path(root_local_folder))

    if not root_path.exists():
        raise FileNotFoundError(f"Configured root_local_folder does not exist: {root_path}")

    if not root_path.is_dir():
        raise NotADirectoryError(f"Configured root_local_folder is not a folder: {root_path}")

    rows = []

    logging.info("Starting recursive local filesystem scan...")
    scan_entry(
        path=root_path,
        root_path=root_path,
        rows=rows,
        include_hidden=include_hidden,
        follow_symlinks=follow_symlinks,
        depth=0,
    )

    logging.info(f"Total inventory rows before sort: {len(rows)}")

    rows.sort(
        key=lambda r: (
            str(r.get("FolderPath", "")).lower(),
            0 if r.get("ItemType") == "Folder" else 1,
            str(r.get("Name", "")).lower(),
        )
    )

    logging.info("Rows sorted successfully")
    log_summary(rows)
    logging.info("=== DONE ===")


if __name__ == "__main__":
    main()
"""
Microsoft Graph API helpers — device-code auth, site/drive listing,
and delta-based recursive scanning.
"""

from __future__ import annotations

import logging
import time
from pathlib import PurePosixPath

# Optional dependencies — checked at call-time so the app still launches
# even if not yet installed.
HAS_MSAL = True
try:
    from msal import PublicClientApplication  # type: ignore
except ImportError:
    HAS_MSAL = False
    PublicClientApplication = None  # type: ignore

HAS_REQUESTS = True
try:
    import requests as _req  # type: ignore
except ImportError:
    HAS_REQUESTS = False
    _req = None  # type: ignore

SCOPES = ["Files.Read.All", "Sites.Read.All"]
GRAPH = "https://graph.microsoft.com/v1.0"


def check_dependencies() -> str | None:
    """Return a human-readable error if required packages are missing, else None."""
    missing = [pkg for pkg, ok in [("msal", HAS_MSAL), ("requests", HAS_REQUESTS)] if not ok]
    if missing:
        return (
            f"Missing packages: {', '.join(missing)}. "
            f"Run: pip install {' '.join(missing)}"
        )
    return None


# ---------------------------------------------------------------------------
# Auth helpers
# ---------------------------------------------------------------------------

def build_app(tenant_id: str, client_id: str) -> "PublicClientApplication":
    return PublicClientApplication(
        client_id,
        authority=f"https://login.microsoftonline.com/{tenant_id}",
    )


def start_interactive_auth(tenant_id: str, client_id: str):
    """
    Open the system browser for interactive sign-in.
    Blocks until the user completes authentication.
    Returns (app, result_dict) on success; raises RuntimeError on failure.
    """
    app = build_app(tenant_id, client_id)
    result = app.acquire_token_interactive(scopes=SCOPES)
    if "error" in result:
        raise RuntimeError(result.get("error_description", result["error"]))
    return app, result


def fresh_token(app: "PublicClientApplication", account) -> str:
    """Silently refresh and return an access token string."""
    result = app.acquire_token_silent(SCOPES, account=account)
    if not result or "error" in result:
        raise RuntimeError("Session expired — please sign in again.")
    return result["access_token"]


# ---------------------------------------------------------------------------
# HTTP helpers
# ---------------------------------------------------------------------------

def _headers(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


def _get_all(token: str, url: str, max_pages: int = 200) -> list[dict]:
    """Follow @odata.nextLink pagination and collect all items.

    max_pages caps the number of pages fetched to prevent infinite hangs in
    large tenants. A warning is logged and results are truncated if hit.
    """
    log = logging.getLogger(__name__)
    items: list[dict] = []
    page = 0
    t0 = time.monotonic()
    while url:
        page += 1
        if page > max_pages:
            log.warning(
                f"_get_all: reached max_pages={max_pages} after {len(items)} items "
                f"({time.monotonic() - t0:.1f}s) — truncating. "
                "Raise max_pages in the call site if you need more results."
            )
            break
        t_page = time.monotonic()
        resp = _req.get(url, headers=_headers(token), timeout=30)
        resp.raise_for_status()
        data = resp.json()
        page_items = data.get("value", [])
        items.extend(page_items)
        elapsed_page = time.monotonic() - t_page
        elapsed_total = time.monotonic() - t0
        url = data.get("@odata.nextLink")
        log.info(
            f"_get_all page {page}: +{len(page_items)} items "
            f"(total={len(items)}, page={elapsed_page:.1f}s, elapsed={elapsed_total:.1f}s)"
            + (", more pages follow" if url else ", last page")
        )
    return items


# ---------------------------------------------------------------------------
# Resource listing
# ---------------------------------------------------------------------------

def list_my_drive(token: str) -> list[dict]:
    """Return the signed-in user's OneDrive as a single-item list."""
    log = logging.getLogger(__name__)
    log.info("list_my_drive: fetching /me/drive…")
    t0 = time.monotonic()
    resp = _req.get(f"{GRAPH}/me/drive", headers=_headers(token), timeout=15)
    resp.raise_for_status()
    d = resp.json()
    log.info(f"list_my_drive: done in {time.monotonic() - t0:.1f}s")
    return [{
        "id": d["id"],
        "name": "My OneDrive",
        "driveType": d.get("driveType", "personal"),
        "webUrl": d.get("webUrl", ""),
        "siteId": None,
    }]


def list_sites(token: str) -> list[dict]:
    """Return SharePoint sites accessible to the signed-in user.

    Capped at 50 pages (5,000 sites) to avoid indefinite hangs in large
    enterprise tenants.  Increase max_pages here if you need more.
    """
    log = logging.getLogger(__name__)
    log.info(
        "list_sites: querying all SharePoint sites via search=* "
        "(this can be slow in large tenants — watch for page counts below)…"
    )
    t0 = time.monotonic()
    items = _get_all(
        token,
        f"{GRAPH}/sites?search=*&$select=id,displayName,webUrl&$top=100",
        max_pages=50,
    )
    log.info(f"list_sites: returned {len(items)} sites in {time.monotonic() - t0:.1f}s")
    return [
        {"id": s["id"], "name": s.get("displayName", s["id"]), "webUrl": s.get("webUrl", "")}
        for s in items
    ]


def list_site_drives(token: str, site_id: str) -> list[dict]:
    """Return document libraries (drives) for a specific SharePoint site."""
    log = logging.getLogger(__name__)
    log.info(f"list_site_drives: fetching drives for site {site_id}…")
    t0 = time.monotonic()
    items = _get_all(token, f"{GRAPH}/sites/{site_id}/drives?$select=id,name,webUrl")
    log.info(f"list_site_drives: found {len(items)} drive(s) in {time.monotonic() - t0:.1f}s")
    return [
        {"id": d["id"], "name": d.get("name", d["id"]), "webUrl": d.get("webUrl", ""), "siteId": site_id}
        for d in items
    ]


# ---------------------------------------------------------------------------
# Delta scan
# ---------------------------------------------------------------------------

def _item_to_row(item: dict) -> dict:
    """Convert a Graph DriveItem to the app's Row dict format."""
    is_folder = "folder" in item
    name = item.get("name", "")
    ext = "" if is_folder else PurePosixPath(name).suffix.lstrip(".")

    # Derive a relative folder path from parentReference.path
    # Graph format: /drives/{drive-id}/root:/Folder/Sub  or  /drives/{drive-id}/root:
    pr = item.get("parentReference", {})
    raw_path = pr.get("path", "")
    if ":/" in raw_path:
        parent_path = raw_path.split(":/", 1)[1]
    elif raw_path.endswith(":"):
        parent_path = ""
    else:
        parent_path = raw_path
    folder_path = "/" + parent_path if parent_path else "/"

    return {
        "FolderPath": folder_path,
        "ItemType": "Folder" if is_folder else "File",
        "Name": name,
        "ChildItems": item.get("folder", {}).get("childCount", "") if is_folder else "",
        "Extension": ext,
        "FileSizeBytes": item.get("size", "") if not is_folder else "",
        "Modified": item.get("lastModifiedDateTime", ""),
        "Created": item.get("createdDateTime", ""),
        "FullPath": item.get("webUrl", ""),
        "IsHidden": False,
        "IsReadOnly": False,
        "Accessible": True,
        "Error": "",
    }


def scan_drive(token: str, drive_id: str, on_row=None) -> list[dict]:
    """
    Enumerate every item in *drive_id* using the delta endpoint.
    Calls on_row(row) as each page of results arrives.
    Returns the full list of Row dicts.
    """
    rows: list[dict] = []
    url = (
        f"{GRAPH}/drives/{drive_id}/root/delta"
        f"?$select=id,name,size,createdDateTime,lastModifiedDateTime,"
        f"file,folder,parentReference,webUrl&$top=200"
    )
    while url:
        resp = _req.get(url, headers=_headers(token), timeout=30)
        resp.raise_for_status()
        data = resp.json()
        for item in data.get("value", []):
            # Skip the drive root itself — it has no parent
            if not item.get("parentReference", {}).get("id"):
                continue
            row = _item_to_row(item)
            rows.append(row)
            if on_row:
                on_row(row)
        url = data.get("@odata.nextLink")
    return rows

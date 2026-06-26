import base64
import json
import logging
import os
import shutil
import sys
import tempfile
import threading
import time
import webbrowser
from pathlib import Path

repo_root = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(repo_root))

import webview
import backend.inventory_graph as ig
import backend.graph_client as gc


class UILogHandler(logging.Handler):
    """Captures all Python log records and pushes them to the React frontend."""

    def __init__(self) -> None:
        super().__init__()
        self._buffer: list[str] = []
        self._lock = threading.Lock()
        self._window_ready = False
        self.setFormatter(
            logging.Formatter("%(asctime)s  %(levelname)-8s  %(message)s", datefmt="%H:%M:%S")
        )

    def mark_ready(self) -> None:
        """Call once the WebView window has finished loading the page."""
        self._window_ready = True

    def emit(self, record: logging.LogRecord) -> None:
        try:
            line = self.format(record)
            with self._lock:
                self._buffer.append(line)
            if self._window_ready:
                self._push(line)
        except Exception:
            pass

    def _push(self, line: str) -> None:
        try:
            if webview.windows:
                webview.windows[0].evaluate_js(f"window.__onLog__({json.dumps(line)})")
        except Exception:
            pass

    def get_all(self) -> list[str]:
        with self._lock:
            return list(self._buffer)


class API:
    """Python API exposed to the React frontend via window.pywebview.api."""

    def __init__(self, log_handler: UILogHandler) -> None:
        self._log_handler = log_handler
        self._row_buffer: list = []
        self._lock = threading.Lock()
        self._scan_done = False
        # Microsoft Graph auth state (in-memory; cleared on restart)
        self._graph_app = None
        self._graph_account = None

    # ------------------------------------------------------------------
    # Config
    # ------------------------------------------------------------------

    def get_config(self) -> dict:
        try:
            cfg = ig.load_config()
            cfg.setdefault("output_local_folder", "")
            cfg.pop("_script_dir", None)
            return cfg
        except Exception:
            return {
                "root_local_folder": "",
                "output_local_folder": "",
                "output_xlsx": "output.xlsx",
                "include_hidden": False,
                "follow_symlinks": False,
            }

    def get_logs(self) -> list[str]:
        return self._log_handler.get_all()

    def save_config(self, cfg: dict) -> None:
        config_path = repo_root / "backend" / "config.json"
        # Read existing config first so we preserve keys we don't own (e.g. tenant_id)
        try:
            with open(config_path, "r", encoding="utf-8") as f:
                existing = json.load(f)
        except Exception:
            existing = {}
        for k in ("root_local_folder", "output_local_folder", "output_xlsx", "include_hidden", "follow_symlinks"):
            if k in cfg:
                value = cfg[k]
                if k in ("root_local_folder", "output_local_folder") and isinstance(value, str):
                    value = value.strip()
                existing[k] = value
        with open(config_path, "w", encoding="utf-8") as f:
            json.dump(existing, f, indent=2)

    # ------------------------------------------------------------------
    # Folder picker (native dialog)
    # ------------------------------------------------------------------

    def pick_folder(self) -> str | None:
        result = webview.windows[0].create_file_dialog(webview.FileDialog.FOLDER)
        if result:
            return result[0]
        return None

    # ------------------------------------------------------------------
    # Scan
    # ------------------------------------------------------------------

    def run_scan(self, path: str, include_hidden: bool = False, follow_symlinks: bool = False) -> bool:
        threading.Thread(
            target=self._scan_thread,
            args=(path, include_hidden, follow_symlinks),
            daemon=True,
        ).start()
        return True

    def _scan_thread(self, path: str, include_hidden: bool, follow_symlinks: bool) -> None:
        root = ig.normalize_root_path(Path(path))
        rows: list = []

        self._row_buffer = []
        self._scan_done = False

        logging.info(f"Scan started: {root}")

        # Start flush thread — batches rows every 100 ms to avoid flooding the bridge
        flush_thread = threading.Thread(target=self._flush_loop, daemon=True)
        flush_thread.start()

        def on_row(row: dict) -> None:
            with self._lock:
                self._row_buffer.append(row)

        try:
            ig.scan_entry(
                path=root,
                root_path=root,
                rows=rows,
                include_hidden=include_hidden,
                follow_symlinks=follow_symlinks,
                on_row=on_row,
            )
        except Exception as e:
            logging.error(f"Scan error: {e}")
            self._push_js(f'window.__onScanError__({json.dumps(str(e))})')
            return
        finally:
            self._scan_done = True
            flush_thread.join(timeout=2)
            self._do_flush()  # send any remaining rows

        # Write Excel
        try:
            cfg = ig.load_config()
            output_local_folder = cfg.get("output_local_folder", "")
            if output_local_folder:
                output_dir = Path(output_local_folder).expanduser()
                output_dir.mkdir(parents=True, exist_ok=True)
                output_name = Path(cfg.get("output_xlsx", "output.xlsx")).name
                output_path = output_dir / output_name
            else:
                output_path = ig.resolve_output_path(cfg["_script_dir"], cfg["output_xlsx"])
            logging.info(f"Writing Excel: {output_path}")
            ig.write_xlsx(rows, output_path)
            logging.info(f"Scan complete — {len(rows)} items, saved to {output_path}")
            self._push_js(f'window.__onScanDone__({json.dumps({"output_path": str(output_path)})})')
        except Exception as e:
            logging.error(f"Excel write error: {e}")
            self._push_js(f'window.__onScanError__({json.dumps(str(e))})')

    def _flush_loop(self) -> None:
        while not self._scan_done:
            time.sleep(0.1)
            self._do_flush()

    def _do_flush(self) -> None:
        with self._lock:
            if not self._row_buffer:
                return
            batch = self._row_buffer[:]
            self._row_buffer.clear()
        try:
            payload = json.dumps(batch, default=str)
            self._push_js(f"window.__onRows__({payload})")
        except Exception:
            pass

    def _push_js(self, js: str) -> None:
        try:
            webview.windows[0].evaluate_js(js)
        except Exception:
            pass

    # ------------------------------------------------------------------
    # Microsoft Graph — auth
    # ------------------------------------------------------------------

    def get_graph_config(self) -> dict:
        """Return saved tenant_id / client_id from config."""
        try:
            cfg = ig.load_config()
            return {"tenant_id": cfg.get("tenant_id", ""), "client_id": cfg.get("client_id", "")}
        except Exception:
            return {"tenant_id": "", "client_id": ""}

    def save_graph_config(self, tenant_id: str, client_id: str) -> None:
        """Persist tenant_id and client_id into backend/config.json."""
        config_path = repo_root / "backend" / "config.json"
        try:
            with open(config_path, "r", encoding="utf-8") as f:
                cfg = json.load(f)
        except Exception:
            cfg = {}
        cfg["tenant_id"] = tenant_id
        cfg["client_id"] = client_id
        with open(config_path, "w", encoding="utf-8") as f:
            json.dump(cfg, f, indent=2)

    def start_graph_auth(self, tenant_id: str, client_id: str) -> dict:
        """
        Open the system browser for interactive sign-in. Returns {"pending": True}
        immediately; a background thread pushes __onGraphAuthDone__ or
        __onGraphAuthError__ when authentication completes.
        """
        dep_err = gc.check_dependencies()
        if dep_err:
            return {"error": dep_err}
        if not tenant_id.strip() or not client_id.strip():
            return {"error": "Tenant ID and Client ID are required."}
        threading.Thread(
            target=self._graph_auth_browser_thread,
            args=(tenant_id, client_id),
            daemon=True,
        ).start()
        return {"pending": True}

    def _graph_auth_browser_thread(self, tenant_id: str, client_id: str) -> None:
        try:
            app, result = gc.start_interactive_auth(tenant_id, client_id)
            self._graph_app = app
            account = result.get("account") or next(iter(app.get_accounts()), None)
            if not account:
                raise RuntimeError("Authentication succeeded but no account was found.")
            self._graph_account = account
            username = account.get("username", "Signed in")
            logging.info(f"Graph auth successful: {username}")
            self._push_js(
                f"window.__onGraphAuthDone__({json.dumps({'account': username})})"
            )
        except Exception as e:
            logging.error(f"Graph auth failed: {e}")
            self._push_js(f"window.__onGraphAuthError__({json.dumps(str(e))})")

    def open_url(self, url: str) -> None:
        """Open a URL in the system default browser."""
        webbrowser.open(url)

    # ------------------------------------------------------------------
    # Microsoft Graph — resource listing
    # ------------------------------------------------------------------

    def list_graph_drives(self) -> dict:
        """Kick off async loading of My OneDrive + SharePoint sites.

        Returns {"pending": True} immediately; the background thread pushes
        __onGraphDrivesDone__ or __onGraphDrivesError__ when finished.
        Listing all sites via search=* can be very slow in large tenants, so
        this must never block the JS bridge thread.
        """
        if not self._graph_app or not self._graph_account:
            return {"error": "Not signed in. Please sign in first."}
        threading.Thread(
            target=self._list_drives_thread,
            daemon=True,
        ).start()
        return {"pending": True}

    def _list_drives_thread(self) -> None:
        try:
            token = gc.fresh_token(self._graph_app, self._graph_account)
            logging.info("Drive listing: fetching My OneDrive…")
            my_drive = gc.list_my_drive(token)
            logging.info("Drive listing: fetching SharePoint sites (may take a while)…")
            sites = gc.list_sites(token)
            logging.info(
                f"Drive listing complete — {len(my_drive)} OneDrive, {len(sites)} site(s)"
            )
            result = {"my_drive": my_drive, "sites": sites}
            self._push_js(f"window.__onGraphDrivesDone__({json.dumps(result)})")
        except Exception as e:
            logging.error(f"Drive listing failed: {e}")
            self._push_js(f"window.__onGraphDrivesError__({json.dumps(str(e))})")

    def list_site_drives(self, site_id: str) -> dict:
        """Return document libraries for a specific SharePoint site."""
        if not self._graph_app or not self._graph_account:
            return {"error": "Not signed in."}
        try:
            token = gc.fresh_token(self._graph_app, self._graph_account)
            return {"drives": gc.list_site_drives(token, site_id)}
        except Exception as e:
            return {"error": str(e)}

    # ------------------------------------------------------------------
    # Microsoft Graph — scan
    # ------------------------------------------------------------------

    def run_graph_scan(self, drive_id: str, drive_name: str) -> bool:
        """Start a Graph-based drive scan in a background thread."""
        threading.Thread(
            target=self._graph_scan_thread,
            args=(drive_id, drive_name),
            daemon=True,
        ).start()
        return True

    def _graph_scan_thread(self, drive_id: str, drive_name: str) -> None:
        if not self._graph_app or not self._graph_account:
            self._push_js(f"window.__onScanError__({json.dumps('Not signed in')})")
            return

        self._row_buffer = []
        self._scan_done = False
        logging.info(f"Graph scan started: {drive_name} ({drive_id})")

        flush_thread = threading.Thread(target=self._flush_loop, daemon=True)
        flush_thread.start()

        def on_row(row: dict) -> None:
            with self._lock:
                self._row_buffer.append(row)

        rows: list = []
        try:
            token = gc.fresh_token(self._graph_app, self._graph_account)
            rows = gc.scan_drive(token, drive_id, on_row=on_row)
        except Exception as e:
            logging.error(f"Graph scan error: {e}")
            self._push_js(f"window.__onScanError__({json.dumps(str(e))})")
            return
        finally:
            self._scan_done = True
            flush_thread.join(timeout=2)
            self._do_flush()

        try:
            cfg = ig.load_config()
            output_path = ig.resolve_output_path(cfg["_script_dir"], cfg.get("output_xlsx", "output.xlsx"))
            logging.info(f"Writing Excel: {output_path}")
            ig.write_xlsx(rows, output_path)
            logging.info(f"Graph scan complete — {len(rows)} items, saved to {output_path}")
            self._push_js(
                f"window.__onScanDone__({json.dumps({'output_path': str(output_path)})})"
            )
        except Exception as e:
            logging.error(f"Excel write error: {e}")
            self._push_js(f"window.__onScanError__({json.dumps(str(e))})")

    # ------------------------------------------------------------------
    # OneDrive cloud-file detection & hydration
    # ------------------------------------------------------------------

    def check_onedrive_status(self, path: str) -> dict:
        """Return cloud-file survey data for *path* (called from JS before scanning)."""
        try:
            root = ig.normalize_root_path(Path(path))
            return ig.survey_cloud_files(root)
        except Exception as e:
            return {
                "total": 0,
                "cloud_count": 0,
                "onedrive_running": False,
                "is_onedrive_path": False,
                "error": str(e),
            }

    def start_hydration(self, path: str) -> bool:
        """Kick off OneDrive hydration in a background thread."""
        threading.Thread(
            target=self._hydration_thread,
            args=(path,),
            daemon=True,
        ).start()
        return True

    def _hydration_thread(self, path: str) -> None:
        root = ig.normalize_root_path(Path(path))
        logging.info(f"Hydration started: {root}")

        def on_progress(current: int, total: int) -> None:
            self._push_js(
                f"window.__onHydrationProgress__({json.dumps({'current': current, 'total': total})})"
            )

        result = ig.hydrate_cloud_files(root, on_progress=on_progress)
        logging.info(
            f"Hydration complete — {result['hydrated']} downloaded, {result['errors']} errors"
        )
        self._push_js(f"window.__onHydrationDone__({json.dumps(result)})")

    # ------------------------------------------------------------------
    # AI Gateway chat
    # ------------------------------------------------------------------

    def _load_env(self) -> dict:
        """Parse the .env file in the repo root and return key-value pairs."""
        env: dict = {}
        env_path = repo_root / ".env"
        if env_path.exists():
            try:
                with open(env_path, "r", encoding="utf-8") as f:
                    for line in f:
                        line = line.strip()
                        if not line or line.startswith("#") or "=" not in line:
                            continue
                        key, _, val = line.partition("=")
                        env[key.strip()] = val.strip().strip('"').strip("'")
            except Exception:
                pass
        return env

    def _get_env_var(self, key: str, default: str = "") -> str:
        """Return env var from process environment first, then .env file."""
        val = os.environ.get(key, "")
        if val:
            return val
        return self._load_env().get(key, default)

    def chat_ai(self, prompt: str, tree_context: str = "", highlighted_rows: str = "") -> dict:
        """Send a chat message to the Arcadis AI Gateway and return the response."""
        import requests as _req

        api_key = self._get_env_var("AI_GATEWAY_KEY")
        if not api_key or api_key == "your_api_key_here":
            return {"error": "AI Gateway API key not configured. Set AI_GATEWAY_KEY in the .env file."}

        model = self._get_env_var("AI_GATEWAY_MODEL", "gpt-41-mini")

        # Redact key for logging: show first 4 and last 4 chars only
        key_preview = f"{api_key[:4]}…{api_key[-4:]}" if len(api_key) >= 8 else "***"
        logging.info(f"AI chat request — model={model}, key={key_preview}, "
                     f"tree_rows={'yes' if tree_context else 'no'}, "
                     f"highlighted={'yes' if highlighted_rows else 'no'}")

        system = (
            "You are an assistant helping users analyse file and folder inventory data "
            "exported from SharePoint or a local drive. "
            "The user may ask questions about the directory tree structure or the Excel "
            "inventory sheet. Use the context provided to answer accurately and concisely. "
            "Format responses using Markdown: use ## for section headings, **bold** for key terms, "
            "bullet lists, and pipe tables for tabular data. "
            "Do not use bare asterisks or underscores as decoration — use proper Markdown syntax only."
        )

        context_parts: list[str] = []
        if tree_context:
            context_parts.append(f"DIRECTORY TREE DATA (up to 300 items shown):\n{tree_context}")
        if highlighted_rows:
            context_parts.append(f"HIGHLIGHTED / SELECTED ROWS IN EXCEL:\n{highlighted_rows}")

        full_prompt = prompt
        if context_parts:
            full_prompt = "\n\n".join(context_parts) + f"\n\nUSER QUESTION:\n{prompt}"

        url = f"https://ai-gateway.poweredby.arcadis.com/openai/deployments/{model}/chat/completions"
        logging.info(f"AI Gateway URL: {url}")

        # This key uses the native Azure OpenAI api-key header
        headers = {
            "Content-Type": "application/json",
            "api-key": api_key,
        }

        # gpt-55 (and future native-format models) use the standard OpenAI messages
        # array and max_completion_tokens.  Older gateway-wrapped models use the
        # custom prompt/system fields and max_tokens.
        is_native = model in ("gpt-55",)
        if is_native:
            body: dict = {
                "messages": [
                    {"role": "system", "content": system},
                    {"role": "user",   "content": full_prompt},
                ],
                "max_completion_tokens": 8192,
            }
        else:
            is_reasoning = model.startswith("gpt-5")
            body = {
                "prompt": full_prompt,
                "system": system,
                "max_tokens": 1024,
            }
            if is_reasoning:
                body["reasoning_token_buffer"] = 2048
            else:
                body["temperature"] = 0.4

        logging.info(f"AI request body keys: {list(body.keys())}, model_format={'native' if is_native else 'gateway'}, "
                     f"prompt_chars={len(full_prompt)}")

        try:
            # Use a fresh Session to avoid stale keep-alive connections
            with _req.Session() as session:
                resp = session.post(url, json=body, headers=headers, timeout=120)

            logging.info(f"AI Gateway response: HTTP {resp.status_code}, "
                         f"content-type={resp.headers.get('content-type', 'unknown')}, "
                         f"body_len={len(resp.text)} chars")

            if resp.status_code == 200:
                data = resp.json()
                # Native models return choices[0].message.content (standard OpenAI);
                # gateway-wrapped models return a top-level "content" field.
                if "choices" in data:
                    choice = data["choices"][0]
                    finish_reason = choice.get("finish_reason", "unknown")
                    content = choice.get("message", {}).get("content")
                    if content is None:
                        # Reasoning models return null content when tokens are
                        # exhausted or the response is filtered.
                        logging.warning(
                            f"AI returned null content — finish_reason={finish_reason}, "
                            f"raw={resp.text[:300]}"
                        )
                        if finish_reason == "content_filter":
                            return {"error": "The response was blocked by the content filter. Try rephrasing your question."}
                        return {"error": f"The model returned an empty response (finish_reason={finish_reason}). "
                                         "This usually means the token budget was exceeded — try a shorter question or switch to a smaller model."}
                    content = content or ""
                else:
                    content = data.get("content", "(no content returned)")
                    finish_reason = "n/a"
                logging.info(f"AI response received — {len(content)} chars, finish_reason={finish_reason}")
                return {"content": content}

            # Log full error details
            www_auth = resp.headers.get("WWW-Authenticate", "")
            logging.error(
                f"AI Gateway error {resp.status_code}: {resp.text[:500]}"
                + (f" | WWW-Authenticate: {www_auth}" if www_auth else "")
            )
            try:
                err_body = resp.json().get("error", resp.text)
            except Exception:
                err_body = resp.text
            return {"error": f"API error {resp.status_code}: {err_body}"}

        except Exception as e:
            logging.error(f"AI Gateway request failed: {type(e).__name__}: {e}")
            return {"error": f"{type(e).__name__}: {e}"}

    def chat_ai_stream(self, prompt: str, tree_context: str = "", highlighted_rows: str = "") -> dict:
        """Start a streaming AI chat — pushes chunks via window.__onAIChunk__ / __onAIDone__."""
        import requests as _req
        import uuid as _uuid

        stream_id = _uuid.uuid4().hex[:8]

        api_key = self._get_env_var("AI_GATEWAY_KEY")
        if not api_key or api_key == "your_api_key_here":
            return {"error": "AI Gateway API key not configured. Set AI_GATEWAY_KEY in the .env file."}

        model = self._get_env_var("AI_GATEWAY_MODEL", "gpt-41-mini")
        key_preview = f"{api_key[:4]}…{api_key[-4:]}" if len(api_key) >= 8 else "***"
        logging.info(f"AI stream request — model={model}, key={key_preview}, stream_id={stream_id}")

        system = (
            "You are an assistant helping users analyse file and folder inventory data "
            "exported from SharePoint or a local drive. "
            "The user may ask questions about the directory tree structure or the Excel "
            "inventory sheet. Use the context provided to answer accurately and concisely. "
            "Format responses using Markdown: use ## for section headings, **bold** for key terms, "
            "bullet lists, and pipe tables for tabular data. "
            "Do not use bare asterisks or underscores as decoration — use proper Markdown syntax only."
        )

        context_parts: list[str] = []
        if tree_context:
            context_parts.append(f"DIRECTORY TREE DATA (up to 300 items shown):\n{tree_context}")
        if highlighted_rows:
            context_parts.append(f"HIGHLIGHTED / SELECTED ROWS IN EXCEL:\n{highlighted_rows}")

        full_prompt = prompt
        if context_parts:
            full_prompt = "\n\n".join(context_parts) + f"\n\nUSER QUESTION:\n{prompt}"

        url = f"https://ai-gateway.poweredby.arcadis.com/openai/deployments/{model}/chat/completions"
        headers = {
            "Content-Type": "application/json",
            "api-key": api_key,
        }

        is_native = model in ("gpt-55",)
        if is_native:
            body: dict = {
                "messages": [
                    {"role": "system", "content": system},
                    {"role": "user",   "content": full_prompt},
                ],
                "max_completion_tokens": 8192,
                "stream": True,
            }
        else:
            is_reasoning = model.startswith("gpt-5")
            body = {
                "prompt": full_prompt,
                "system": system,
                "max_tokens": 1024,
                "stream": True,
            }
            if is_reasoning:
                body["reasoning_token_buffer"] = 2048
            else:
                body["temperature"] = 0.4

        def _push_chunk(chunk: str) -> None:
            try:
                if webview.windows:
                    payload = json.dumps({"stream_id": stream_id, "chunk": chunk})
                    webview.windows[0].evaluate_js(f"window.__onAIChunk__({payload})")
            except Exception:
                pass

        def _push_done(error: str = "") -> None:
            try:
                if webview.windows:
                    payload = json.dumps({"stream_id": stream_id, "error": error})
                    webview.windows[0].evaluate_js(f"window.__onAIDone__({payload})")
            except Exception:
                pass

        def _stream() -> None:
            try:
                with _req.Session() as session:
                    resp = session.post(url, json=body, headers=headers, timeout=120, stream=True)

                if resp.status_code != 200:
                    try:
                        err = resp.json().get("error", resp.text[:400])
                    except Exception:
                        err = resp.text[:400]
                    _push_done(error=f"API error {resp.status_code}: {err}")
                    return

                content_type = resp.headers.get("content-type", "")
                if "text/event-stream" in content_type or "stream" in content_type:
                    # SSE streaming path
                    for raw_line in resp.iter_lines():
                        if not raw_line:
                            continue
                        line = raw_line.decode("utf-8") if isinstance(raw_line, bytes) else raw_line
                        if not line.startswith("data: "):
                            continue
                        data_str = line[6:].strip()
                        if data_str == "[DONE]":
                            break
                        try:
                            data = json.loads(data_str)
                            choices = data.get("choices", [])
                            if choices:
                                delta = choices[0].get("delta", {})
                                chunk = delta.get("content") or ""
                            else:
                                chunk = (data.get("content")
                                         or data.get("delta", {}).get("content")
                                         or "")
                            if chunk:
                                _push_chunk(chunk)
                        except Exception:
                            pass
                else:
                    # Non-streaming fallback: treat full body as one chunk
                    try:
                        data = resp.json()
                        if "choices" in data:
                            content = data["choices"][0].get("message", {}).get("content") or ""
                        else:
                            content = data.get("content") or ""
                        if content:
                            _push_chunk(content)
                    except Exception:
                        pass

                _push_done()
            except Exception as e:
                logging.error(f"AI stream error: {type(e).__name__}: {e}")
                _push_done(error=str(e))

        threading.Thread(target=_stream, daemon=True).start()
        return {"streaming": True, "stream_id": stream_id}

    # ------------------------------------------------------------------
    # Excel reader (returns base64 for SheetJS)
    # ------------------------------------------------------------------

    def read_xlsx(self, path: str) -> str:
        # Copy to a temp file first so that OneDrive sync locks or an open
        # Excel instance on the original path don't cause PermissionError.
        src = Path(path)
        tmp_fd, tmp_path = tempfile.mkstemp(suffix=".xlsx")
        try:
            os.close(tmp_fd)
            shutil.copy2(src, tmp_path)
            with open(tmp_path, "rb") as f:
                return base64.b64encode(f.read()).decode()
        finally:
            try:
                os.unlink(tmp_path)
            except OSError:
                pass


# ----------------------------------------------------------------------
# Entry point
# ----------------------------------------------------------------------

def main() -> None:
    # Install log handler on root logger before anything else runs
    log_handler = UILogHandler()
    root_logger = logging.getLogger()
    root_logger.setLevel(logging.INFO)
    root_logger.addHandler(log_handler)

    logging.info("Folder Inventory starting up")

    api = API(log_handler)

    ui_dist = Path(__file__).parent / "ui" / "dist" / "index.html"
    dev_url = "http://localhost:5173"
    dev_mode = not ui_dist.exists()

    # Use a proper file:// URI so WebView2 resolves relative asset paths correctly
    url = dev_url if dev_mode else ui_dist.as_uri()

    window = webview.create_window(
        title="Folder Inventory",
        url=url,
        js_api=api,
        width=1280,
        height=820,
        min_size=(900, 600),
    )

    def on_loaded():
        log_handler.mark_ready()
        logging.info("UI loaded and ready")

    window.events.loaded += on_loaded

    webview.start(debug=True)  # keep True during development to surface console errors


if __name__ == "__main__":
    main()

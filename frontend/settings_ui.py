import json
import threading
import sys
from pathlib import Path
import tkinter as tk
from tkinter import filedialog, messagebox

script_dir = Path(__file__).resolve().parent
repo_root = script_dir.parent
backend_dir = repo_root / "backend"
config_path = backend_dir / "config.json"

# Ensure repo root on path
sys.path.append(str(repo_root))

# Delay importing inventory_graph until runtime, so requirements can be installed first.
inventory_graph = None
inventory_graph_import_error = None
from backend.install_requirements import ensure_requirements


def load_cfg():
    if config_path.exists():
        with open(config_path, "r", encoding="utf-8") as f:
            return json.load(f)
    return {
        "root_local_folder": "",
        "output_xlsx": "output.xlsx",
        "include_hidden": False,
        "follow_symlinks": False,
    }


def save_cfg(cfg):
    with open(config_path, "w", encoding="utf-8") as f:
        json.dump(cfg, f, indent=2)


class SettingsUI(tk.Frame):
    def __init__(self, master=None):
        super().__init__(master)
        self.master = master
        self.master.title("Inventory Settings")
        self.pack(padx=10, pady=10)
        self.cfg = load_cfg()
        self.create_widgets()

    def create_widgets(self):
        tk.Label(self, text="Root Folder:").grid(row=0, column=0, sticky="w")
        self.root_entry = tk.Entry(self, width=60)
        self.root_entry.grid(row=0, column=1, padx=5)
        self.root_entry.insert(0, self.cfg.get("root_local_folder", ""))
        tk.Button(self, text="Browse...", command=self.browse).grid(row=0, column=2)

        tk.Button(self, text="Save", command=self.on_save).grid(row=2, column=1, sticky="e", pady=8)
        tk.Button(self, text="Run Now", command=self.on_run).grid(row=2, column=2, sticky="w", pady=8)

    def browse(self):
        d = filedialog.askdirectory()
        if d:
            self.root_entry.delete(0, tk.END)
            self.root_entry.insert(0, d)

    def on_save(self):
        path = self.root_entry.get().strip()
        self.cfg["root_local_folder"] = path
        save_cfg(self.cfg)
        messagebox.showinfo("Saved", f"Settings saved to: {config_path}")

    def on_run(self):
        path = self.root_entry.get().strip()
        if not path:
            messagebox.showwarning("Missing", "Please choose a root folder before running.")
            return
        self.cfg["root_local_folder"] = path
        save_cfg(self.cfg)
        threading.Thread(target=self._run_thread, daemon=True).start()
        messagebox.showinfo("Running", "Scan started in background. See console for progress.")

    def _run_thread(self):
        global inventory_graph, inventory_graph_import_error
        try:
            # ensure requirements are installed before importing
            ok = ensure_requirements(repo_root)
            if not ok:
                messagebox.showerror("Error", "Failed to install requirements. See console for details.")
                return

            # import backend.inventory_graph now
            if inventory_graph is None:
                try:
                    import importlib
                    inventory_graph = importlib.import_module("backend.inventory_graph")
                    inventory_graph_import_error = None
                except Exception:
                    import traceback
                    inventory_graph_import_error = traceback.format_exc()
                    inventory_graph = None

            if inventory_graph:
                cfg = load_cfg()
                if hasattr(inventory_graph, "run_with_config"):
                    inventory_graph.run_with_config(cfg)
                elif hasattr(inventory_graph, "main"):
                    inventory_graph.main()
                else:
                    messagebox.showerror("Error", "inventory_graph module missing run_with_config() and main().")
            else:
                err = inventory_graph_import_error or "Unknown import error"
                display = err if len(err) <= 1000 else err[:1000] + "\n...[truncated]"
                messagebox.showerror("Error", f"inventory_graph module failed to import:\n{display}")
        except Exception as e:
            messagebox.showerror("Run error", str(e))


if __name__ == '__main__':
    root = tk.Tk()
    app = SettingsUI(master=root)
    app.mainloop()

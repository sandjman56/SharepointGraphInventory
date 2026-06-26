import sys
from pathlib import Path

repo_root = Path(__file__).resolve().parent
sys.path.insert(0, str(repo_root))

from backend.install_requirements import ensure_requirements

ensure_requirements(repo_root)

from frontend.app import main

main()

import subprocess
import sys
from pathlib import Path
import logging

logger = logging.getLogger(__name__)


def ensure_requirements(repo_root: Path | None = None) -> bool:
    """Install requirements from requirements.txt using the current Python interpreter.
    Returns True on success or if no requirements file found, False on failure.
    """
    try:
        if repo_root is None:
            repo_root = Path(__file__).resolve().parent.parent
        req_path = repo_root / "requirements.txt"
        if not req_path.exists():
            logger.debug("No requirements.txt found; skipping install")
            return True

        logger.info(f"Installing requirements from: {req_path}")
        cmd = [sys.executable, "-m", "pip", "install", "-r", str(req_path)]
        # run pip; let output stream so user sees progress in console
        proc = subprocess.run(cmd, check=False)
        if proc.returncode == 0:
            logger.info("Requirements installed successfully")
            return True
        else:
            logger.error(f"pip install returned code {proc.returncode}")
            return False
    except Exception as e:
        logger.exception("Failed to install requirements")
        return False

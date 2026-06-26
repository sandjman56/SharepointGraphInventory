import logging
import sys

_root_configured = False

def setup_logging(level=logging.INFO):
    """Configure root logger once. Subsequent calls update level only."""
    global _root_configured
    root = logging.getLogger()
    if _root_configured:
        root.setLevel(level)
        return

    handler = logging.StreamHandler(sys.stdout)
    formatter = logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s", "%Y-%m-%d %H:%M:%S")
    handler.setFormatter(formatter)

    root.setLevel(level)
    root.addHandler(handler)

    _root_configured = True


def get_logger(name=__name__):
    return logging.getLogger(name)

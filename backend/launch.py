import sys
from pathlib import Path

script_dir = Path(__file__).resolve().parent
repo_root = script_dir.parent
sys.path.append(str(repo_root))

from backend.install_requirements import ensure_requirements
# ensure dependencies installed (will be no-op if requirements.txt missing)
ensure_requirements()

try:
    import backend.inventory_graph as inventory_graph
except Exception as e:
    print(f"Unable to import backend.inventory_graph: {e}")
    raise


def main():
    cfg = inventory_graph.load_config()
    inventory_graph.run_with_config(cfg)


if __name__ == '__main__':
    main()

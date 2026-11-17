"""Entry point launched by the Electron app (and the PyInstaller target)."""
import os
import sys

# Make the package importable even when Python runs in isolated mode (-I)
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from mudra_planner.service import main  # noqa: E402

if __name__ == "__main__":
    main()

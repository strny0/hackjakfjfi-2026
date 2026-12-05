"""Run a notebook (default manual_levels1-3.ipynb) headless with *this* Python as the kernel, saving outputs in place.

Usage (from task4/): .venv/bin/python notebooks/run_notebook.py notebooks/<notebook>.ipynb  (.venv/Scripts/ on Windows)

`jupyter execute` would pick the kernel named "python3" from whatever Jupyter install comes
first (a system JupyterLab, for example), which may lack the packages of this venv.
"""
import sys
from pathlib import Path

import nbformat
from nbclient import NotebookClient

path = Path(sys.argv[1] if len(sys.argv) > 1 else Path(__file__).with_name("manual_levels1-3.ipynb"))
nb = nbformat.read(path, as_version=4)
client = NotebookClient(nb, timeout=1800, kernel_name="python3",
                        resources={"metadata": {"path": str(path.parent)}})
client.km = client.create_kernel_manager()
client.km.kernel_spec.argv[0] = sys.executable  # the kernel runs in this interpreter
try:
    client.execute()
finally:
    nbformat.write(nb, path)
print(f"executed {path}")

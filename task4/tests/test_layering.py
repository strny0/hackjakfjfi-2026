"""analysis, io, report and the top-level pipeline modules never depend on the web server."""
import ast
import subprocess
import sys
from pathlib import Path

import pytest

PKG = Path(__file__).resolve().parents[1] / "hotspots"
WEB = ("fastapi", "starlette", "uvicorn", "hotspots.server")
CORE = [p for d in ("analysis", "io", "report") for p in sorted((PKG / d).glob("*.py"))] + [
    PKG / "config.py", PKG / "geo.py", PKG / "pipeline.py"]


def _imports(path):
    package = ".".join(path.relative_to(PKG.parent).with_suffix("").parts[:-1])
    for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
        if isinstance(node, ast.Import):
            yield from (a.name for a in node.names)
        elif isinstance(node, ast.ImportFrom):
            base = node.module or ""
            if node.level:
                base = ".".join(package.split(".")[: len(package.split(".")) - node.level + 1] + ([base] if base else []))
            yield base
            yield from (f"{base}.{a.name}" for a in node.names)


@pytest.mark.parametrize("path", CORE, ids=lambda p: p.relative_to(PKG).as_posix())
def test_core_module_does_not_import_the_server(path):
    bad = [m for m in _imports(path) if any(m == w or m.startswith(w + ".") for w in WEB)]
    assert not bad, f"{path.name} imports {bad}"


def test_importing_the_core_loads_no_web_framework():
    code = ("import sys, hotspots.analysis, hotspots.io, hotspots.report, hotspots.config, hotspots.geo, "
            "hotspots.pipeline; print([m for m in sys.modules if m.split('.')[0] in ('fastapi', 'starlette', "
            "'uvicorn') or m.startswith('hotspots.server')])")
    r = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, cwd=PKG.parent, check=True)
    assert r.stdout.strip() == "[]"

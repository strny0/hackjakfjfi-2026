"""The committed hawk/_gen/*.py are exactly what kaitai-struct-compiler 0.11 produces from spec/*.ksy.
Skipped when ksc or its JRE are not installed (tools/get_ksc.sh installs both into ~/.cache)."""

import os
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
CACHE = Path(os.environ.get("XDG_CACHE_HOME", Path.home() / ".cache")) / "hawk-ksc"
KSC = CACHE / "kaitai-struct-compiler-0.11/bin/kaitai-struct-compiler"
JAVA = CACHE / "jre-21/bin/java"


@pytest.mark.skipif(not (KSC.is_file() and JAVA.is_file()), reason="ksc 0.11 / JRE not installed (tools/get_ksc.sh)")
def test_generated_code_is_current(tmp_path):
    subprocess.run([str(ROOT / "tools/get_ksc.sh"), "compile", str(tmp_path)], check=True, capture_output=True)
    for name in ("hawk1.py", "hawk2.py"):
        assert (tmp_path / name).read_bytes() == (ROOT / "hawk/_gen" / name).read_bytes(), name

"""Shared fixtures. Oracle tests skip cleanly when emu2 or the vendor EXEs are missing."""

import pytest

from validation import oracle

needs_oracle = pytest.mark.skipif(not oracle.available(), reason="emu2 or vendor EXEs not found (tools/build_emu2.sh, $EMU2)")
needs_cov = pytest.mark.skipif(not oracle.available(coverage=True),
                               reason="emu2-cov not found (tools/build_emu2.sh, $EMU2_COV_BIN)")

V2 = ("E0001011.200", "E1906211.222")
V1 = ("D2103241.243",)
N_RECORDS = {"E0001011.200": 390, "E1906211.222": 8}


@pytest.fixture(scope="session")
def hwk2dat_runs():
    """HWK2DAT result for every corpus file, run once per session."""
    if not oracle.available():
        pytest.skip("emu2 not available")
    files = V2 + V1
    return dict(zip(files, oracle.run_many([oracle.Job("hwk2dat", oracle.corpus(f)) for f in files])))

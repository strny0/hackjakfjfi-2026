"""The module paths from before the split into analysis/, io/, report/ and server/ still import and patch."""
import importlib
import subprocess
import sys

import pytest

from hotspots.io import readings as io_readings
from hotspots.io import survey
from hotspots.report import deliverables as report_deliverables
from hotspots.report import report
from hotspots.server import app
from hotspots.server import deliverables as server_deliverables
from hotspots.server import readings as server_readings

ALIASES = {
    "hotspots.l0_overview": "hotspots.analysis.dose",
    "hotspots.l1_isolines": "hotspots.analysis.isolines",
    "hotspots.l2_nuclides": "hotspots.analysis.nuclides",
    "hotspots.spectra": "hotspots.analysis.spectra",
    "hotspots.l3_unmix": "hotspots.analysis.unmix",
    "hotspots.hotspot_detect": "hotspots.analysis.hotspots",
    "hotspots.depth": "hotspots.analysis.depth",
    "hotspots.synth": "hotspots.analysis.synth",
    "hotspots.rasterio_io": "hotspots.io.raster",
    "hotspots.n42_export": "hotspots.io.n42",
    "hotspots.site_import": "hotspots.io.site_import",
    "hotspots.export_app": "hotspots.report.export_app",
    "hotspots.sites": "hotspots.server.sites",
    "hotspots.sessions": "hotspots.server.sessions",
    "hotspots.analytics": "hotspots.server.analytics",
    "hotspots.certs": "hotspots.server.certs",
}


@pytest.mark.parametrize("old,new", ALIASES.items())
def test_old_path_is_the_moved_module(old, new):
    assert importlib.import_module(old) is importlib.import_module(new)


def test_old_names_resolve_in_the_modules_that_hold_them():
    import hotspots.deliverables as old_deliverables
    import hotspots.io as old_io
    import hotspots.readings as old_readings
    import hotspots.report as old_report
    import hotspots.server as old_server
    from hotspots.io import detect_grid  # noqa: F401  (a hotspots.io name not in the new public API)
    from hotspots.report import build_report  # noqa: F401
    from hotspots.server import maps_api_key, read_dotenv  # noqa: F401

    assert old_io.detect_grid is survey.detect_grid and old_io.Grid is survey.Grid
    assert old_report.build_report is report.build_report
    assert old_server.read_dotenv is app.read_dotenv and old_server._RUN_LOCK is app._RUN_LOCK
    assert old_readings.add_readings_routes is server_readings.add_readings_routes
    assert old_readings.FORMULA_START is io_readings.FORMULA_START
    assert old_readings.MAX_UPLOAD_BYTES == server_readings.MAX_UPLOAD_BYTES
    assert old_deliverables.add_deliverables_routes is server_deliverables.add_deliverables_routes
    assert old_deliverables.collect is report_deliverables.collect


def test_monkeypatch_on_an_old_path_reaches_the_module_that_uses_the_name():
    import hotspots.readings as old_readings
    import hotspots.server as old_server

    before = (app.MAX_LOG_BYTES, server_readings.PARSE_RATE, server_readings.parse_readings)
    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(old_server, "MAX_LOG_BYTES", 7)
        mp.setattr(old_readings, "PARSE_RATE", (1, 1.0))
        mp.setattr(old_readings, "parse_readings", len)
        assert app.MAX_LOG_BYTES == 7 and server_readings.PARSE_RATE == (1, 1.0)
        assert server_readings.parse_readings is len
    assert (app.MAX_LOG_BYTES, server_readings.PARSE_RATE, server_readings.parse_readings) == before


def test_io_package_does_not_shadow_the_stdlib_io():
    assert io_readings.io is sys.modules["io"]
    assert hasattr(io_readings.io, "BytesIO")


@pytest.mark.parametrize("module", ["hotspots.site_import", "hotspots.io.site_import"])
def test_site_import_runs_as_a_module(module):
    r = subprocess.run([sys.executable, "-W", "error", "-m", module], capture_output=True, text=True)
    assert r.returncode == 2 and "usage: python -m hotspots.io.site_import" in r.stderr + r.stdout

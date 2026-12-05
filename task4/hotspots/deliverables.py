"""Split into hotspots.report.deliverables (the zip) and hotspots.server.deliverables (the routes); this module
keeps old imports working, and setting a name (monkeypatch) sets it where it is used."""
from hotspots._compat import forward
from hotspots.report import deliverables as _zip
from hotspots.server import deliverables as _routes

forward(__name__, _routes, _zip)

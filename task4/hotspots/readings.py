"""Split into hotspots.io.readings (parsers, exports) and hotspots.server.readings (the route); this module keeps
old imports working, and setting a name (monkeypatch) sets it where it is used."""
from hotspots._compat import forward
from hotspots.io import readings as _parsers
from hotspots.server import readings as _routes

forward(__name__, _routes, _parsers)

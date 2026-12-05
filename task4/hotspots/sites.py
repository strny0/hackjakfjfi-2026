"""Moved to hotspots.server.sites; this alias keeps old imports working."""
import sys

from hotspots.server import sites as _m

sys.modules[__name__] = _m

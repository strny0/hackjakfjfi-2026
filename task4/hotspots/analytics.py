"""Moved to hotspots.server.analytics; this alias keeps old imports working."""
import sys

from hotspots.server import analytics as _m

sys.modules[__name__] = _m

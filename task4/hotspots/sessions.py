"""Moved to hotspots.server.sessions; this alias keeps old imports working."""
import sys

from hotspots.server import sessions as _m

sys.modules[__name__] = _m

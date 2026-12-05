"""Moved to hotspots.server.certs; this alias keeps old imports working."""
import sys

from hotspots.server import certs as _m

sys.modules[__name__] = _m

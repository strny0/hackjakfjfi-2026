"""Moved to hotspots.io.n42; this alias keeps old imports working."""
import sys

from hotspots.io import n42 as _m

sys.modules[__name__] = _m

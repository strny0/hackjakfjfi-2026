"""Moved to hotspots.analysis.hotspots; this alias keeps old imports working."""
import sys

from hotspots.analysis import hotspots as _m

sys.modules[__name__] = _m

"""Moved to hotspots.analysis.depth; this alias keeps old imports working."""
import sys

from hotspots.analysis import depth as _m

sys.modules[__name__] = _m

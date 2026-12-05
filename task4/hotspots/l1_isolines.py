"""Moved to hotspots.analysis.isolines; this alias keeps old imports working."""
import sys

from hotspots.analysis import isolines as _m

sys.modules[__name__] = _m

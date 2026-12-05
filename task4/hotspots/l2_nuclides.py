"""Moved to hotspots.analysis.nuclides; this alias keeps old imports working."""
import sys

from hotspots.analysis import nuclides as _m

sys.modules[__name__] = _m

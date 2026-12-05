"""Moved to hotspots.analysis.unmix; this alias keeps old imports working."""
import sys

from hotspots.analysis import unmix as _m

sys.modules[__name__] = _m

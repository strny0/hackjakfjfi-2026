"""Moved to hotspots.analysis.dose; this alias keeps old imports working."""
import sys

from hotspots.analysis import dose as _m

sys.modules[__name__] = _m

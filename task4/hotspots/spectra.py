"""Moved to hotspots.analysis.spectra; this alias keeps old imports working."""
import sys

from hotspots.analysis import spectra as _m

sys.modules[__name__] = _m

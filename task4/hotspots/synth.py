"""Moved to hotspots.analysis.synth; this alias keeps old imports working."""
import sys

from hotspots.analysis import synth as _m

sys.modules[__name__] = _m

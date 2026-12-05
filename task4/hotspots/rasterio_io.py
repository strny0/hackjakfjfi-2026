"""Moved to hotspots.io.raster; this alias keeps old imports working."""
import sys

from hotspots.io import raster as _m

sys.modules[__name__] = _m

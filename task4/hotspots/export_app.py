"""Moved to hotspots.report.export_app; this alias keeps old imports working."""
import sys

from hotspots.report import export_app as _m

sys.modules[__name__] = _m

"""Outputs of a run (business logic: no web framework).

    write_report                        REPORT.md (report.py)
    write_manifest, pack_results        the AR app's manifest.json and layers, the results zip (export_app.py)
    collect, stream_zip                 a site's deliverables and their zip (deliverables.py)

The other names of the old hotspots.report module (now report.py) still resolve here.
"""
from .._compat import forward
from . import report
from .deliverables import collect, stream_zip
from .export_app import pack_results, write_manifest
from .report import write_report

__all__ = ["collect", "pack_results", "stream_zip", "write_manifest", "write_report"]

forward(__name__, report)

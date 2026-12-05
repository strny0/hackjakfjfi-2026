"""Moved to hotspots.io.site_import; this alias keeps old imports and `python -m hotspots.site_import` working."""
import sys

if __name__ == "__main__":
    import runpy

    runpy.run_module("hotspots.io.site_import", run_name="__main__", alter_sys=True)
else:
    from hotspots.io import site_import as _m

    sys.modules[__name__] = _m

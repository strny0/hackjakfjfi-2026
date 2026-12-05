"""Survey analysis (business logic: no web framework). The pipeline steps, in the order pipeline.run calls them:

    render_rough                L0 overview raster (rough.png)
    run_l1                      L1 isolines of the total H*(10) rate
    run_l2                      L2 verdict per nuclide
    estimate_injection_recovery L2 detection power (injected sources)
    run_l3                      L3 per-nuclide maps (unmixing)
    map_low_energy_excess, append_low_energy_report
    find_hotspots, write_hotspots_geojson, append_consistency_reports
    estimate_hotspot_depths     burial depth per hotspot (find_hotspots calls it)
    generate                    a synthetic survey (python -m hotspots synth)
"""
from .depth import estimate_hotspot_depths
from .dose import render_rough
from .hotspots import append_consistency_reports, find_hotspots, write_hotspots_geojson
from .isolines import run_l1
from .nuclides import estimate_injection_recovery, run_l2
from .synth import generate
from .unmix import append_low_energy_report, map_low_energy_excess, run_l3

__all__ = ["append_consistency_reports", "append_low_energy_report", "estimate_hotspot_depths",
           "estimate_injection_recovery", "find_hotspots", "generate", "map_low_energy_excess", "render_rough",
           "run_l1", "run_l2", "run_l3", "write_hotspots_geojson"]

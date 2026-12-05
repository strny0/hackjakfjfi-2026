"""Level 0: rough log-scaled dose-rate overview over an OSM basemap."""
from __future__ import annotations

import logging
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402
from matplotlib.colors import LogNorm  # noqa: E402
from pyproj import Transformer  # noqa: E402

from ..io.survey import Survey  # noqa: E402

log = logging.getLogger(__name__)
_TO_MERC = Transformer.from_crs("EPSG:3045", "EPSG:3857", always_xy=True)
_TO_LL = Transformer.from_crs("EPSG:3045", "EPSG:4326", always_xy=True)
_LL_MERC = Transformer.from_crs("EPSG:4326", "EPSG:3857", always_xy=True)


def render_rough(survey: Survey, out_png: Path, basemap: bool = True, place=None) -> None:
    """Plot H10 (uSv/h, log colour scale) in Web Mercator; Esri World Imagery tiles if reachable.
    place: (lon, lat) -> (lon, lat), the survey drawn moved there (an export at a site's placement)."""
    g = survey.grid
    xe = np.append(g.xs - g.dx / 2, g.xs[-1] + g.dx / 2)
    ye = np.append(g.ys - g.dy / 2, g.ys[-1] + g.dy / 2)
    if place is None:
        mx, my = _TO_MERC.transform(*np.meshgrid(xe, ye))
    else:
        mx, my = _LL_MERC.transform(*place(*_TO_LL.transform(*np.meshgrid(xe, ye))))
    uSv = np.where(survey.h10 > 0, survey.h10 * 1e6, np.nan)
    fin = uSv[np.isfinite(uSv)]
    vmin, vmax = (fin.min(), fin.max()) if fin.size else (0.01, 1.0)
    if vmax <= vmin:
        vmax = vmin * 10

    fig, ax = plt.subplots(figsize=(9, 8))
    mesh = ax.pcolormesh(mx, my, np.ma.masked_invalid(uSv),
                         norm=LogNorm(vmin=vmin, vmax=vmax), cmap="turbo",
                         alpha=0.7, zorder=2)
    ax.set_aspect("equal")
    ax.set_xlim(mx.min(), mx.max())
    ax.set_ylim(my.min(), my.max())
    if basemap:
        try:
            import contextily as cx
            cx.add_basemap(ax, crs="EPSG:3857", source=cx.providers.Esri.WorldImagery,
                           attribution_size=6, timeout=(5, 15))
        except Exception as exc:  # network / tile errors: plot without basemap
            log.warning("basemap unavailable (%s); plotting without it", exc)
    fig.colorbar(mesh, ax=ax, label="H*(10) [µSv/h]", shrink=0.8)
    ax.set_title("Gamma survey: ambient dose rate H*(10)")
    ax.set_xlabel("Web Mercator x [m]")
    ax.set_ylabel("Web Mercator y [m]")
    out_png = Path(out_png)
    out_png.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(out_png, dpi=150, bbox_inches="tight")
    plt.close(fig)

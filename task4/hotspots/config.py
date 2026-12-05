"""YAML configuration with defaults; paths resolve relative to the config file."""
from __future__ import annotations

import dataclasses
from dataclasses import dataclass, field
import math
from pathlib import Path

import yaml


def _default_nuclides() -> dict[str, list[float]]:
    return {
        "Co-57": [122.1, 136.5],
        "Co-60": [1173.2, 1332.5],
        "Cs-137": [661.7],
        "Ir-192": [316.5, 468.1, 296.0, 308.5],  # first = main line
    }


@dataclass
class Config:
    name: str
    input: Path
    out_dir: Path
    live_time_s: float = 180
    isoline_levels_uSv_h: list[float] = field(default_factory=lambda: [1, 10, 100])
    smoothing_sigma_cells: float = 1.0
    fwhm_rel_662: float = 0.07
    fwhm_power: float = 0.5
    window_k: float = 1.25
    significance_sigma: float = 5.0
    hot_percentile: float = 90.0   # L2 global hot set: H10 >= this percentile
    cold_percentile: float = 50.0  # L2 cold (background) set: H10 <= this percentile
    local_smoothing_m: float = 1.0  # L2 per-nuclide hot set: Gaussian sigma of the map, metres
    nuclides: dict[str, list[float]] = field(default_factory=_default_nuclides)
    force: dict[str, bool] = field(default_factory=dict)
    hotspot_threshold_uSv_h: float = 1.0
    hotspot_min_separation_m: float = 5.0
    detector_height_m: float = 1.05  # detector height above ground (fallback if CSV has no Z)
    soil_density_g_cm3: float = 1.6  # nominal soil bulk density for burial-depth attenuation
    off_limits_uSv_h: float = 10.0
    sites: dict[str, dict] = field(default_factory=dict)
    default_site: str = "original"
    eye_height_m: float = 1.6
    synth: dict = field(default_factory=dict)
    l3_smoothing_sigma_cells: float = 1.0  # L3 per-nuclide maps: Gaussian sigma, cells
    # Directory of the config file (set by load_config; used for data/ cache).
    base_dir: Path = Path(".")


def validate_config(cfg: Config) -> None:
    """Validate cross-field config invariants before running the pipeline."""
    if cfg.live_time_s <= 0:
        raise ValueError(f"live_time_s must be positive, got {cfg.live_time_s!r}")
    levels = list(cfg.isoline_levels_uSv_h)
    if not levels or any(lvl <= 0 for lvl in levels):
        raise ValueError(
            f"isoline_levels_uSv_h must contain positive numbers, got {levels!r}"
        )
    if cfg.off_limits_uSv_h <= 0:
        raise ValueError(
            f"off_limits_uSv_h must be positive, got {cfg.off_limits_uSv_h!r}"
        )
    if not any(math.isclose(cfg.off_limits_uSv_h, lvl, rel_tol=1e-9, abs_tol=1e-12)
               for lvl in levels):
        raise ValueError(
            f"off_limits_uSv_h ({cfg.off_limits_uSv_h:g}) must be one of "
            f"isoline_levels_uSv_h ({levels}) so the off-limits polygon is emitted "
            "in isolines_total.geojson"
        )


def load_config(path: str | Path, overrides: dict | None = None) -> Config:
    """Load a YAML config; `overrides` win over the file. Unknown keys raise."""
    path = Path(path)
    raw = yaml.safe_load(path.read_text()) or {}
    raw.update(overrides or {})
    known = {f.name for f in dataclasses.fields(Config)} - {"base_dir"}
    unknown = sorted(set(raw) - known)
    if unknown:
        raise ValueError(f"unknown config key(s) in {path}: {', '.join(unknown)}")
    base = path.parent
    for key in ("input", "out_dir"):
        if key in raw:
            p = Path(raw[key])
            # normalise ../ segments without requiring the path to exist
            raw[key] = p if p.is_absolute() else _norm(base / p)
    cfg = Config(base_dir=base, **raw)
    validate_config(cfg)
    return cfg


def _norm(p: Path) -> Path:
    """Collapse '..' lexically (keeps symlinked tmp dirs comparable)."""
    import os
    return Path(os.path.normpath(p))

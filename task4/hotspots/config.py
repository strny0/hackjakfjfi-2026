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


# Gamma emission probabilities (%) of the default candidate lines (NNDC).
DEFAULT_LINE_INTENSITY: dict[float, float] = {
    122.1: 85.6, 136.5: 10.7, 1173.2: 99.9, 1332.5: 100.0, 661.7: 85.1,
    316.5: 82.9, 468.1: 47.8, 308.5: 30.0, 296.0: 28.7,
}


def _default_line_intensities() -> dict[float, float]:
    return dict(DEFAULT_LINE_INTENSITY)


@dataclass
class Config:
    name: str
    input: Path
    out_dir: Path
    live_time_s: float = 180
    isoline_levels_uSv_h: list[float] = field(default_factory=lambda: [1, 10, 100])
    isoline_fine_step_m: float = 0.25  # L1: bilinear resampling step for drawing the polygons
    isoline_interpolation: str = "log"  # L1: bilinear in log10(H10) ("log") or in H10 ("linear")
    smoothing_sigma_cells: float = 1.0  # L1 smoothing check and hotspot detection (H10 only)
    fwhm_rel_662: float = 0.07
    fwhm_power: float = 0.5
    peak_k_sigma: float = 2.0       # photopeak window mu +- k sigma
    side_gap_sigma: float = 1.0     # gap between window and side band, in sigma
    side_width_sigma: float = 2.0   # side band width, in sigma
    significance_sigma: float = 5.0  # L2 presence: 3x3 z in every window of the nuclide
    hot_percentile: float = 90.0   # L2 hot set (hot-minus-cold spectrum): H10 >= this percentile
    cold_percentile: float = 50.0  # L2 cold set: H10 <= this percentile
    bg_percentile: float = 2.0     # natural-background reference inside windows: H10 <= this percentile
    strip_pure_n: int = 50         # brightest points of a present nuclide used for stripping ratios
    strip_highpass_m: float = 9.0  # median filter size [m] removing the slow field of far sources
    nuclides: dict[str, list[float]] = field(default_factory=_default_nuclides)
    line_intensities: dict[float, float] = field(default_factory=_default_line_intensities)
    force: dict[str, bool] = field(default_factory=dict)
    hotspot_threshold_uSv_h: float = 1.0
    hotspot_min_separation_m: float = 5.0
    detector_height_m: float = 1.05  # detector height above ground (fallback if CSV has no Z)
    soil_density_g_cm3: float = 1.6  # nominal soil bulk density for burial-depth attenuation
    off_limits_uSv_h: float = 10.0
    # 1-sigma relative dosimeter calibration/energy/angular uncertainty for the off-limits band
    # (IEC 60846-1 typical field H*(10) survey-meter assumption: 15 %).
    dose_cal_rel_uncertainty: float = 0.15
    off_limits_band_k: float = 2.0  # coverage factor (k=2, ~95 % interval)
    off_limits_pos_cells: int = 1   # positional uncertainty radius in grid cells (erosion/dilation)
    sites: dict[str, dict] = field(default_factory=dict)
    default_site: str = "original"
    eye_height_m: float = 1.6
    synth: dict = field(default_factory=dict)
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
    if cfg.isoline_interpolation not in ("log", "linear"):
        raise ValueError(
            f"isoline_interpolation must be 'log' or 'linear', got {cfg.isoline_interpolation!r}"
        )
    for key in ("isoline_fine_step_m", "peak_k_sigma", "side_width_sigma", "strip_highpass_m"):
        v = getattr(cfg, key)
        if not (isinstance(v, (int, float)) and math.isfinite(v) and v > 0):
            raise ValueError(f"{key} must be a positive number, got {v!r}")
    if not (0 <= cfg.side_gap_sigma and 0 < cfg.bg_percentile < cfg.cold_percentile < cfg.hot_percentile < 100):
        raise ValueError("need side_gap_sigma >= 0 and 0 < bg_percentile < cold_percentile "
                         "< hot_percentile < 100")
    if int(cfg.strip_pure_n) < 1:
        raise ValueError(f"strip_pure_n must be >= 1, got {cfg.strip_pure_n!r}")
    if cfg.off_limits_uSv_h <= 0:
        raise ValueError(
            f"off_limits_uSv_h must be positive, got {cfg.off_limits_uSv_h!r}"
        )
    if cfg.dose_cal_rel_uncertainty < 0 or not math.isfinite(cfg.dose_cal_rel_uncertainty):
        raise ValueError(
            f"dose_cal_rel_uncertainty must be finite and >= 0, got {cfg.dose_cal_rel_uncertainty!r}"
        )
    if cfg.off_limits_band_k <= 0 or not math.isfinite(cfg.off_limits_band_k):
        raise ValueError(
            f"off_limits_band_k must be positive, got {cfg.off_limits_band_k!r}"
        )
    if cfg.off_limits_pos_cells < 0:
        raise ValueError(
            f"off_limits_pos_cells must be >= 0, got {cfg.off_limits_pos_cells!r}"
        )
    if not any(math.isclose(cfg.off_limits_uSv_h, lvl, rel_tol=1e-9, abs_tol=1e-12)
               for lvl in levels):
        raise ValueError(
            f"off_limits_uSv_h ({cfg.off_limits_uSv_h:g}) must be one of "
            f"isoline_levels_uSv_h ({levels}) so the off-limits polygon is emitted "
            "in isolines_total.geojson"
        )
    # Finding 18: 'scale' is permitted only for the tabletop 'room' site (outdoor sites must be 1:1).
    for sid, site in (cfg.sites or {}).items():
        if isinstance(site, dict) and "scale" in site:
            if str(sid).strip().lower() != "room":
                raise ValueError(
                    f"site {sid!r} sets 'scale' ({site['scale']!r}), which is only permitted "
                    "for the 'room' site (outdoor sites must use 1:1 scale)"
                )
            sc = site["scale"]
            if isinstance(sc, bool) or not isinstance(sc, (int, float)) or not math.isfinite(sc) or sc <= 0:
                raise ValueError(f"site {sid!r} 'scale' must be a positive number, got {sc!r}")
    # Finding 19: every configured nuclide line must have a known positive emission intensity.
    intens = {float(k): float(v) for k, v in (cfg.line_intensities or {}).items()}
    for name, lines in (cfg.nuclides or {}).items():
        if not lines:
            raise ValueError(f"nuclide {name!r} must list at least one line energy [keV]")
        for e in lines:
            ef = float(e)
            if ef not in intens or intens[ef] <= 0:
                raise ValueError(
                    f"unknown or non-positive line intensity for {name} {ef:g} keV: "
                    "add its emission probability (%) to 'line_intensities' in config"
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
    if "line_intensities" in raw:
        merged = _default_line_intensities()
        for k, v in (raw["line_intensities"] or {}).items():
            merged[float(k)] = float(v)
        raw["line_intensities"] = merged
    cfg = Config(base_dir=base, **raw)
    validate_config(cfg)
    return cfg


def _norm(p: Path) -> Path:
    """Collapse '..' lexically (keeps symlinked tmp dirs comparable)."""
    import os
    return Path(os.path.normpath(p))

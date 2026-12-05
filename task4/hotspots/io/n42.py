"""ANSI/IEEE N42.42-2012 XML export of hotspot foreground and cold background spectra."""
from __future__ import annotations

from pathlib import Path
import re
import uuid
import xml.etree.ElementTree as ET

import numpy as np

from ..config import Config
from .survey import CH_WIDTH_KEV, Survey

N42_NS = "http://physics.nist.gov/N42/2011/N42"
_UUID_NAMESPACE = uuid.uuid5(uuid.NAMESPACE_URL, "https://hotspots.local/n42/2012")

ET.register_namespace("", N42_NS)


def _q(tag: str) -> str:
    return f"{{{N42_NS}}}{tag}"


def _iso_duration(seconds: float) -> str:
    """Format duration in seconds as ISO-8601 xs:duration (e.g. PT2340S)."""
    s = float(seconds)
    if abs(s - round(s)) < 1e-9:
        return f"PT{int(round(s))}S"
    return "PT" + f"{s:.6f}".rstrip("0").rstrip(".") + "S"


def _fmt_channels(counts: np.ndarray) -> str:
    """Space-separated channel counts (exact integers when integral, else compact floats)."""
    arr = np.asarray(counts, dtype=np.float64)
    if arr.size and np.all(np.abs(arr - np.rint(arr)) < 1e-6):
        return " ".join(str(int(round(v))) for v in arr)
    return " ".join(f"{v:.6g}" for v in arr)


def _linear_energy_coeffs(survey: Survey) -> tuple[float, float]:
    """Return linear energy-calibration coefficients (c0, c1) in keV from survey.e_lo."""
    e_lo = np.asarray(survey.e_lo, dtype=np.float64)
    if e_lo.size >= 2:
        c0 = float(e_lo[0])
        c1 = float(np.median(np.diff(e_lo)))
        return c0, c1
    return 0.0, float(CH_WIDTH_KEV)


def cold_background_mask(survey: Survey, cfg: Config) -> np.ndarray:
    """Boolean mask (ny, nx) of cold background cells matching L2's cold definition."""
    valid = np.isfinite(survey.h10) & np.isfinite(survey.spectra).all(-1)
    if not valid.any():
        return valid
    h10 = survey.h10
    hot = valid & (h10 >= np.nanpercentile(h10[valid], cfg.hot_percentile))
    cold = valid & (h10 <= np.nanpercentile(h10[valid], cfg.cold_percentile)) & ~hot
    return cold if cold.any() else valid


def hotspot_cells_mask(survey: Survey, hs: dict) -> np.ndarray:
    """Boolean mask (ny, nx) of valid survey cells within the hotspot's radius."""
    valid = np.isfinite(survey.h10) & np.isfinite(survey.spectra).all(-1)
    if not valid.any():
        return valid
    g = survey.grid
    r_m = np.hypot(g.ys[:, None] - float(hs["n"]), g.xs[None, :] - float(hs["e"]))
    radius = float(hs.get("radius_m", 0.0))
    mask = valid & (r_m <= radius + 1e-9)
    if not mask.any():
        # Guarantee at least the hotspot's nearest valid cell is included.
        r_valid = np.where(valid, r_m, np.inf)
        iy, ix = np.unravel_index(int(np.argmin(r_valid)), r_valid.shape)
        mask = np.zeros_like(valid)
        mask[iy, ix] = True
    return mask


def _add_measurement(parent: ET.Element, *, meas_id: str, spec_id: str,
                     class_code: str, counts: np.ndarray, live_time_s: float,
                     remark: str, start_datetime: str | None = None,
                     lat_lon: tuple[float, float] | None = None) -> None:
    meas = ET.SubElement(parent, _q("RadMeasurement"), {"id": meas_id})
    ET.SubElement(meas, _q("Remark")).text = remark
    ET.SubElement(meas, _q("MeasurementClassCode")).text = class_code
    if start_datetime:
        ET.SubElement(meas, _q("StartDateTime")).text = start_datetime
    dur = _iso_duration(live_time_s)
    ET.SubElement(meas, _q("RealTimeDuration")).text = dur

    spec = ET.SubElement(
        meas,
        _q("Spectrum"),
        {
            "id": spec_id,
            "radDetectorInformationReference": "RadDetectorInformation-1",
            "energyCalibrationReference": "EnergyCalibration-1",
        },
    )
    ET.SubElement(spec, _q("LiveTimeDuration")).text = dur
    ch = ET.SubElement(spec, _q("ChannelData"), {"compressionCode": "None"})
    ch.text = _fmt_channels(counts)

    if lat_lon is not None:
        state = ET.SubElement(meas, _q("RadInstrumentState"))
        vec = ET.SubElement(state, _q("StateVector"))
        gp = ET.SubElement(vec, _q("GeographicPoint"))
        ET.SubElement(gp, _q("LatitudeValue")).text = f"{lat_lon[0]:.6f}"
        ET.SubElement(gp, _q("LongitudeValue")).text = f"{lat_lon[1]:.6f}"


def build_n42_xml(*, doc_key: str, c0_kev: float, c1_kev: float,
                  bg_counts: np.ndarray, bg_live_time_s: float, bg_remark: str,
                  fg_counts: np.ndarray | None = None, fg_live_time_s: float | None = None,
                  fg_remark: str | None = None, fg_lat_lon: tuple[float, float] | None = None,
                  start_datetime: str | None = None) -> str:
    """Build a deterministic ANSI/IEEE N42.42-2012 XML document string (LF newlines)."""
    doc_uuid = str(uuid.uuid5(_UUID_NAMESPACE, doc_key))
    root = ET.Element(_q("RadInstrumentData"), {"n42DocUUID": doc_uuid})

    ET.SubElement(root, _q("RadInstrumentDataCreatorName")).text = "hotspots"

    inst = ET.SubElement(root, _q("RadInstrumentInformation"), {"id": "RadInstrumentInformation-1"})
    ET.SubElement(inst, _q("RadInstrumentManufacturerName")).text = "Survey"
    ET.SubElement(inst, _q("RadInstrumentModelName")).text = "NaI(Tl) Gamma Survey"
    ET.SubElement(inst, _q("RadInstrumentClassCode")).text = "Radionuclide Identifier"
    ver = ET.SubElement(inst, _q("RadInstrumentVersion"))
    ET.SubElement(ver, _q("RadInstrumentComponentName")).text = "Software"
    ET.SubElement(ver, _q("RadInstrumentComponentVersion")).text = "hotspots-pipeline"

    det = ET.SubElement(root, _q("RadDetectorInformation"), {"id": "RadDetectorInformation-1"})
    ET.SubElement(det, _q("RadDetectorCategoryCode")).text = "Gamma"
    ET.SubElement(det, _q("RadDetectorKindCode")).text = "NaI"

    cal = ET.SubElement(root, _q("EnergyCalibration"), {"id": "EnergyCalibration-1"})
    ET.SubElement(cal, _q("CoefficientValues")).text = f"{c0_kev:g} {c1_kev:g}"

    if fg_counts is not None and fg_live_time_s is not None:
        _add_measurement(
            root,
            meas_id="RadMeasurement-Foreground",
            spec_id="Spectrum-Foreground",
            class_code="Foreground",
            counts=fg_counts,
            live_time_s=fg_live_time_s,
            remark=fg_remark or "Hotspot summed foreground spectrum",
            start_datetime=start_datetime,
            lat_lon=fg_lat_lon,
        )

    _add_measurement(
        root,
        meas_id="RadMeasurement-Background",
        spec_id="Spectrum-Background",
        class_code="Background",
        counts=bg_counts,
        live_time_s=bg_live_time_s,
        remark=bg_remark,
        start_datetime=start_datetime,
    )

    ET.indent(root, space="  ")
    body = ET.tostring(root, encoding="unicode")
    return '<?xml version="1.0" encoding="UTF-8"?>\n' + body + "\n"


def _slug(text: str) -> str:
    s = re.sub(r"[^A-Za-z0-9._-]+", "_", str(text).strip()).strip("_")
    return s or "unknown"


def export_n42_spectra(out_dir: Path, survey: Survey, hotspots: list[dict],
                       cfg: Config) -> list[Path]:
    """Write ANSI N42.42-2012 XML spectra to `<out_dir>/` (one file per hotspot).

    Each hotspot `.n42` file contains two `RadMeasurement` blocks:
    - `Foreground`: sum of spectra over cells within the hotspot radius, with
      RealTimeDuration = LiveTimeDuration = n_hot * cfg.live_time_s.
    - `Background`: sum of spectra over cold background cells, with
      RealTimeDuration = LiveTimeDuration = n_cold * cfg.live_time_s (so InterSpec
      rate-based background subtraction uses the exact cold/background mean spectrum).

    When no hotspots are detected, writes `background.n42` if any valid cells exist.
    """
    spec_dir = Path(out_dir)
    spec_dir.mkdir(parents=True, exist_ok=True)
    for old in spec_dir.glob("*.n42"):
        old.unlink()

    cold_mask = cold_background_mask(survey, cfg)
    n_cold = int(cold_mask.sum())
    if n_cold == 0:
        return []

    c0, c1 = _linear_energy_coeffs(survey)
    lt = float(cfg.live_time_s)
    bg_counts = survey.spectra[cold_mask].sum(axis=0, dtype=np.float64)
    bg_lt = n_cold * lt
    bg_remark = (
        f"Cold background spectrum summed over {n_cold} cells "
        f"(bottom {cfg.cold_percentile:g}% H*(10), LiveTime = {n_cold} x {lt:g} s; "
        "count rate equals cold mean spectrum)"
    )

    written: list[Path] = []
    if not hotspots:
        xml_text = build_n42_xml(
            doc_key=f"{cfg.name}|background|{n_cold}|{bg_lt:g}|{bg_counts.sum():.3f}",
            c0_kev=c0,
            c1_kev=c1,
            bg_counts=bg_counts,
            bg_live_time_s=bg_lt,
            bg_remark=bg_remark,
            start_datetime=survey.start_datetime,
        )
        p = spec_dir / "background.n42"
        p.write_text(xml_text, encoding="utf-8", newline="\n")
        written.append(p)
        return written

    for hs in hotspots:
        hs_id = int(hs["id"])
        nuc = str(hs.get("nuclide") or "unknown")
        hot_mask = hotspot_cells_mask(survey, hs)
        n_hot = int(hot_mask.sum())
        fg_counts = survey.spectra[hot_mask].sum(axis=0, dtype=np.float64)
        fg_lt = n_hot * lt
        fg_remark = (
            f"Hotspot #{hs_id} ({nuc}, peak {float(hs['peak_uSv_h']):.2f} uSv/h, "
            f"r={float(hs['radius_m']):.2f} m, {n_hot} cells summed, "
            f"LiveTime = {n_hot} x {lt:g} s)"
        )
        lat_lon = (float(hs["lat"]), float(hs["lon"])) if ("lat" in hs and "lon" in hs) else None
        doc_key = (
            f"{cfg.name}|hotspot|{hs_id}|{nuc}|{float(hs['e']):.3f}|{float(hs['n']):.3f}|"
            f"{n_hot}|{fg_lt:g}|{fg_counts.sum():.3f}|{n_cold}|{bg_counts.sum():.3f}"
        )
        xml_text = build_n42_xml(
            doc_key=doc_key,
            c0_kev=c0,
            c1_kev=c1,
            bg_counts=bg_counts,
            bg_live_time_s=bg_lt,
            bg_remark=bg_remark,
            fg_counts=fg_counts,
            fg_live_time_s=fg_lt,
            fg_remark=fg_remark,
            fg_lat_lon=lat_lon,
            start_datetime=survey.start_datetime,
        )
        p = spec_dir / f"hotspot_{hs_id:02d}_{_slug(nuc)}.n42"
        p.write_text(xml_text, encoding="utf-8", newline="\n")
        written.append(p)
    return written

"""A site's assignment deliverables (assignments/4/ASSIGNMENT.md, "What to submit") as one zip:

  GET /api/sites/<id>/deliverables      what the zip holds and what is missing, and why (JSON)
  GET /api/sites/<id>/deliverables.zip  the zip, streamed: results/rough.png (L0), results/isolines_total.geojson
                                        (+ isolines.md, L1), results/summary_spectrum.png + results/nuclides.md
                                        (L2), results/maps/<nuclide>_cps.geojson + .tif (L3), results/tabletop.mp4
                                        (L4, when one was recorded) and README.txt

<id> is "ntk" (the server's own results directory) or an uploaded site whose job is done. Read-only, the same
access as /results. The files are copied as the run wrote them: original coordinates (GeoJSON in WGS 84, GeoTIFF in
the survey's CRS); a placement (relocation) lives only in manifest.json and is never applied here.
"""
from __future__ import annotations

import json
import re
import zipfile
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.responses import StreamingResponse

from .sites import BUILTIN_NAME, SiteStore

CHUNK = 1 << 20
STORED = (".png", ".mp4", ".zip", ".kmz")  # already compressed

# (file in the results directory, level, what it is), in the assignment's order; maps/ are added per nuclide.
FIXED = (
    ("rough.png", "L0", "H*(10) rate raster over an aerial basemap (Level 0 overview)"),
    ("isolines_total.geojson", "L1", "isodose polygons, property level_uSv_h"),
    ("isolines.md", "L1", "levels reached and not reached, interpolation and smoothing choice"),
    ("summary_spectrum.png", "L2", "summary spectrum with the identified peaks labelled"),
    ("nuclides.md", "L2", "verdict per nuclide and the evaluation method"),
)
TABLETOP = ("tabletop.mp4", "L4", "tabletop 3D demonstration (screen recording)")


def _manifest(root: Path) -> dict:
    try:
        m = json.loads((root / "manifest.json").read_text(encoding="utf-8"))
        return m if isinstance(m, dict) else {}
    except (OSError, ValueError):
        return {}


def site_kind(meta: dict | None) -> str:
    """pipeline (the main dataset or an uploaded survey with spectra), dose-only, or results-only."""
    if meta is None or meta.get("mode", "pipeline") == "pipeline":
        return "pipeline"
    return "results-only" if meta.get("kind") == "results" else "dose-only"


def _nuclides(root: Path, manifest: dict) -> list[tuple[str, bool | None]]:
    """(name, present per the manifest layer or None) of each maps/<name>_cps.geojson / .tif the manifest shows."""
    stems = sorted({p.name[:-len(p.suffix) - 4] for p in (root / "maps").glob("*_cps.*")
                    if p.suffix in (".geojson", ".tif") and p.is_file()})
    layers = {l.get("id"): l for l in manifest.get("layers") or [] if isinstance(l, dict)}
    out = []
    for n in stems:
        lay = layers.get(f"{n}-lines") or layers.get(n)
        if layers and lay is None:
            continue  # not a nuclide map (e.g. the pipeline's excess_100_150_kev_cps.tif)
        present = lay.get("present") if lay else None
        out.append((n, present if isinstance(present, bool) else None))
    return out


def _missing_reason(name: str, kind: str, crs: str) -> str:
    if name == "tabletop.mp4":
        return "a hand-made screen recording (Level 4); none is stored with this site's results"
    if kind == "results-only":
        if name == "isolines_total.geojson":
            return "results-only import: the uploaded files have no isolines and no dose raster to compute them from"
        return "results-only import of finished layers: no analysis was run on this site"
    if kind == "dose-only":
        if name == "isolines_total.geojson":
            return "no isoline level is reached in the dose data"
        if name == "rough.png":
            return "dose-only import: only a full pipeline run (survey CSV with spectra) writes it"
        return "dose-only import: no spectra, so no nuclide analysis (Levels 2 and 3)"
    if name == "rough.png" and crs not in ("", "EPSG:3045"):
        return (f"left out: the overview is drawn as if the survey were in EPSG:3045, but it is in {crs[:40]}, so "
                "the basemap would sit at the wrong place")
    return "the pipeline run did not write it"


def collect(root: Path, meta: dict | None) -> dict:
    """What the zip of the results directory root holds. meta: the uploaded site's site.json, None for ntk."""
    root = root.resolve()
    manifest = _manifest(root)
    kind = site_kind(meta)
    crs = str(manifest.get("crs") or (meta or {}).get("crs") or "EPSG:3045")
    files, missing = [], []

    def add(rel: str, level: str, what: str) -> bool:
        p = (root / rel).resolve()
        if p.is_relative_to(root) and p.is_file():
            files.append({"path": f"results/{rel}", "level": level, "what": what, "bytes": p.stat().st_size,
                          "src": p})
            return True
        return False

    for rel, level, what in FIXED:
        skip_rough = rel == "rough.png" and kind == "pipeline" and crs not in ("", "EPSG:3045")
        if skip_rough or not add(rel, level, what):
            if rel != "isolines.md" or kind == "pipeline":  # a supporting file: only missed on a pipeline site
                missing.append({"path": f"results/{rel}", "level": level, "reason": _missing_reason(rel, kind, crs)})
    nucs = _nuclides(root, manifest)
    for n, present in nucs:
        verdict = "" if present is None else " (present)" if present else " (not detected, see nuclides.md)"
        add(f"maps/{n}_cps.geojson", "L3", f"{n} net count-rate contours (polygons){verdict}")
        add(f"maps/{n}_cps.tif", "L3", f"{n} net count rate per grid cell [cps]{verdict}")
    if not nucs:
        reason = {"dose-only": "dose-only import: no spectra, so no per-nuclide maps (Level 3)",
                  "results-only": "results-only import: the uploaded files have no per-nuclide layers"}.get(
            kind, "the pipeline run wrote no per-nuclide maps")
        missing.append({"path": "results/maps/<nuclide>_cps.geojson", "level": "L3", "reason": reason})
    if not add(*TABLETOP):
        missing.append({"path": f"results/{TABLETOP[0]}", "level": TABLETOP[1],
                        "reason": _missing_reason(TABLETOP[0], kind, crs)})
    sites = manifest.get("sites") if isinstance(manifest.get("sites"), dict) else {}
    placed = sites.get(manifest.get("default_site")) if manifest.get("default_site") not in (None, "original") else None
    if not (isinstance(placed, dict) and all(isinstance(placed.get(k), (int, float)) for k in ("center_lat", "center_lon"))):
        placed = None
    return {"kind": kind, "crs": crs, "name": manifest.get("name"), "files": files, "missing": missing,
            "placement": placed and {k: placed.get(k) or 0 for k in ("center_lat", "center_lon", "rotation_deg")}}


def readme(site_id: str, site_name: str, info: dict, files: list[dict]) -> str:
    """README.txt of the zip: the files, the coordinate systems and what is missing, and why."""
    kind = {"pipeline": "full pipeline run (python -m hotspots run)",
            "dose-only": "dose-only import (a dose map without spectra; isolines and dose peaks only)",
            "results-only": "results-only import (finished layers converted, no analysis run)"}[info["kind"]]
    lines = [f"Hotspots deliverables: {site_name} (site {site_id})", "",
             "HackFJFI 2026 Task 4, the files 'What to submit' lists under results/, with the assignment's names.",
             f"Source: {kind}.", "", "Files", "-----"]
    for f in files:
        lines.append(f"{f['path']}  [{f['level']}]  {f['what']}")
    lines += ["", "Coordinates", "-----------",
              "All results are in the survey's original coordinates.",
              "GeoJSON: WGS 84 longitude / latitude (RFC 7946).",
              f"GeoTIFF: the survey's original projected coordinates, {info['crs'][:200]}."]
    p = info.get("placement")
    if p:
        lines.append(f"The AR app shows this site relocated (centre {p['center_lat']:.6f}, {p['center_lon']:.6f}, "
                     f"rotated {p['rotation_deg']:g} deg). That placement is stored only in the app's "
                     "manifest.json and is not applied to any file here.")
    lines += ["", "Not included", "------------"]
    lines += [f"{m['path']}  [{m['level']}]  {m['reason']}" for m in info["missing"]] or ["Nothing: every deliverable is here."]
    return "\n".join(lines) + "\n"


class _Sink:
    """Write-only, unseekable file for zipfile: collects the bytes until the generator hands them on."""
    def __init__(self):
        self.parts: list[bytes] = []

    def write(self, b) -> int:
        self.parts.append(bytes(b))
        return len(b)

    def flush(self) -> None:
        pass

    def take(self) -> bytes:
        out = b"".join(self.parts)
        self.parts.clear()
        return out


def stream_zip(site_id: str, site_name: str, info: dict):
    """The zip as chunks of about CHUNK bytes; each file is read in CHUNK pieces (never whole in memory). A file
    that vanished since collect() (a re-run swapped the results) is left out and listed as missing."""
    sink = _Sink()
    written = []
    with zipfile.ZipFile(sink, "w", compression=zipfile.ZIP_DEFLATED) as z:
        for f in info["files"]:
            try:
                src = f["src"].open("rb")
            except OSError:
                info["missing"].append({"path": f["path"], "level": f["level"],
                                        "reason": "removed while the zip was being made; download it again"})
                continue
            with src:
                zi = zipfile.ZipInfo.from_file(f["src"], f["path"])
                zi.compress_type = zipfile.ZIP_STORED if f["src"].suffix.lower() in STORED else zipfile.ZIP_DEFLATED
                with z.open(zi, "w") as dst:
                    while chunk := src.read(CHUNK):
                        dst.write(chunk)
                        yield sink.take()
            written.append(f)
            yield sink.take()
        z.writestr("README.txt", readme(site_id, site_name, info, written))
    yield sink.take()


def public(info: dict) -> dict:
    return {**info, "files": [{k: v for k, v in f.items() if k != "src"} for f in info["files"]]}


def add_deliverables_routes(app: FastAPI, store: SiteStore) -> None:
    def site(sid: str) -> tuple[str, dict]:
        if store.is_builtin(sid):  # a named placement shows the same results elsewhere
            return store.placements().get(sid, BUILTIN_NAME), collect(store.results_dir, None)
        meta = store.meta(sid)  # store.path: 404 unless sid is a well-formed id (no path traversal)
        if meta is None:
            raise HTTPException(404, "no such site")
        if meta.get("state") != "done":
            raise HTTPException(409, f"the site has no results yet ({meta.get('state') or 'unknown state'})")
        return str(meta.get("name") or sid), collect(store.path(sid) / "results", meta)

    @app.get("/api/sites/{sid}/deliverables")
    def deliverables(sid: str):
        name, info = site(sid)
        return {"id": sid, "name": name, "zip": f"/api/sites/{sid}/deliverables.zip", **public(info)}

    @app.get("/api/sites/{sid}/deliverables.zip")
    def deliverables_zip(sid: str):
        name, info = site(sid)
        fname = re.sub(r"[^A-Za-z0-9._-]", "_", f"{sid}-deliverables.zip")
        return StreamingResponse(stream_zip(sid, name, info), media_type="application/zip",
                                 headers={"Content-Disposition": f'attachment; filename="{fname}"',
                                          "Cache-Control": "no-store"})

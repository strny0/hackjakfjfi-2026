"""Site management: uploaded files + a placement -> a job -> a results set the AR app opens with
?results=/results/sites/<id>/.

Two kinds of site (site_import.plan_site recognises the files and picks one when `kind` is not given):
  dataset  a survey CSV (X, Y, H10 [+ 1024 spectrum channels]) and / or a dose GeoTIFF. With spectra the job is
           the pipeline (plus site_import.fix_crs when the CRS is not EPSG:3045); without, site_import converts
           the dose map (isolines, dose peaks, no nuclides).
  results  finished layers (GeoJSON, KML, KMZ, GeoTIFF) converted by site_import, no pipeline run.

Storage, one directory per site in sites_dir (outside the deployed app tree, so it survives deploys):
  <id>/site.json     name, placement, nuclides, kind, mode, crs, per-file report, job state
                     (queued|running|done|failed), times, error
  <id>/input/        the validated upload, flattened (allowed suffixes only)
  <id>/config.yaml   the server's config with input / out_dir / sites / nuclides overridden
  <id>/job.log       the job's stdout + stderr
  <id>/results/      the output (written to results.tmp, renamed when the job succeeds)
Only results/ is served (GET /results/sites/<id>/<path>). The built-in "ntk" site is the server's own results
directory. Anyone may create a site (no token; at most CREATE_RATE uploads per client address, the admin token
is not limited; MAX_SITES and the upload limit evict the oldest). One pipeline run at a time (a queue, one worker thread, a subprocess per run).

Per-device ownership, no login: site.json records owner = the uploading device's anonymous uid (sessions.uid_of:
X-Hotspots-User header or hs_uid cookie; a random id, nothing personal). The owner device or the admin token may
delete a site; the owner uid is never sent out (listings say mine: true/false). GET /api/me lists the caller's sites
and sessions with their bytes on disk.

Share key: each uploaded site has one, HMAC(server secret in <sites_dir>/.share-secret, id + share_nonce); site.json
holds the nonce and the key's sha256, never the key. The owner or the admin reads it (GET /api/sites/<id>/share: the
key and the QR link carrying it) or rotates it (POST .../share/rotate: earlier links stop working). A device that
presents it (POST /api/sites/<id>/join) is added to the site's editors (uids, never sent out): it sees the site as
shared: true and may edit it (check_edit). Only the owner or the admin deletes or rotates.

Listing: GET /api/sites shows a device the built-in site, its own sites and the ones it joined; the admin token
sees all. An unlisted site stays readable by URL (/results/sites/<id>/, its job, QR, deliverables), so a new id
ends in 48 random bits (<name slug>-<12 hex>) to keep that URL from being guessed.

Disk limit: uploaded sites (every file in <id>/, results included) count against HOTSPOTS_UPLOAD_LIMIT_GB
(default 10). Session files do not (anyone may create a session, so they must not push sites out); sessions.py
caps them on its own (MAX_SESSIONS, the per-request size limits). used_bytes still reports both. An upload that
would go over it, or over MAX_SITES, first deletes the oldest uploaded sites (by upload time; never the built-in one
or a running one), and again after its run when its results grew past it. The evicted ids are logged and listed in
the upload reply and in the site's job (`evicted`).
"""
from __future__ import annotations

import base64
import dataclasses
import hmac
import json
import logging
import math
import mmap
import os
import queue
import re
import secrets
import shutil
import subprocess
import sys
import threading
import time
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable
from urllib.parse import urlencode

import yaml
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, Response
from starlette.concurrency import run_in_threadpool

from ..config import Config
from .sessions import RateLimiter, _origin, chooser_url, client_addr, key_hash, uid_of
from ..io.site_import import plan_site

log = logging.getLogger(__name__)

TASK_DIR = Path(__file__).resolve().parents[2]
BUILTIN_ID = "ntk"
BUILTIN_NAME = "NTK site"
PLACED_SITE = "placed"            # the manifest's site for the chosen placement
MAX_UPLOAD_BYTES = 300 * 1024 * 1024
MAX_UNZIPPED_BYTES = 1024 * 1024 * 1024  # all extracted members together (zip bomb guard)
MAX_FILES = 20                  # uploaded files / zip members
MAX_PARTS = 30                  # multipart parts
MAX_FIELD_BYTES = 4096
MAX_LANDMARKS = 20              # landmarks (calibration points) per upload
CREATE_RATE = (10, 3600.0)       # site uploads per client address per window (no token needed)
MAX_SITES = 20                  # uploaded sites (the built-in one not counted)
JOB_TIMEOUT_S = 15 * 60
LOG_TAIL_BYTES = 4096
ALLOWED_SUFFIXES = (".tif", ".tiff", ".csv", ".txt", ".geojson", ".json", ".kml", ".kmz")
ID_RE = re.compile(r"[a-z0-9][a-z0-9-]{0,47}")
WIN_RETRIES = 10  # site.json reads / replaces that meet each other on Windows (PermissionError)
MAX_EDITORS = 50  # devices joined to one site with its share key
CHILD_ENV_DROP = ("HOTSPOTS_ADMIN_TOKEN", "HOTSPOTS_LOG_TOKEN")
UPLOAD_LIMIT_GB = 10.0          # default of HOTSPOTS_UPLOAD_LIMIT_GB


def upload_limit_bytes() -> int:
    """HOTSPOTS_UPLOAD_LIMIT_GB (GiB, default UPLOAD_LIMIT_GB) in bytes; read on every call."""
    v = os.environ.get("HOTSPOTS_UPLOAD_LIMIT_GB", "").strip()
    try:
        gb = float(v) if v else UPLOAD_LIMIT_GB
    except ValueError:
        gb = math.nan
    if not (math.isfinite(gb) and gb > 0):
        log.warning("HOTSPOTS_UPLOAD_LIMIT_GB=%r is not a positive number; using %g", v, UPLOAD_LIMIT_GB)
        gb = UPLOAD_LIMIT_GB
    return int(gb * (1 << 30))


def dir_bytes(path: Path) -> int:
    """Bytes of every file under path (0 when it is gone)."""
    total = 0
    try:
        with os.scandir(path) as it:
            for e in it:
                try:
                    if e.is_dir(follow_symlinks=False):
                        total += dir_bytes(Path(e.path))
                    else:
                        total += e.stat(follow_symlinks=False).st_size
                except OSError:
                    pass
    except OSError:
        pass
    return total


def pipeline_cmd(config_path: Path) -> list[str]:
    """The run command (tests replace it): this interpreter, i.e. task4/.venv's python."""
    return [sys.executable, "-m", "hotspots", "run", "--config", str(config_path)]


def convert_cmd(site_dir: Path) -> list[str]:
    """The site_import step (convert, or fix_crs after the pipeline); tests may replace it."""
    return [sys.executable, "-m", "hotspots.io.site_import", str(site_dir)]


def job_steps(meta: dict, d: Path) -> list[tuple[str, list[str]]]:
    """(what, command) of a site's run in d (d/config.yaml, d/site.json): an old site.json (no mode) is a pipeline
    site in EPSG:3045."""
    steps = []
    if meta.get("mode", "pipeline") == "pipeline":
        steps.append(("the pipeline", pipeline_cmd(d / "config.yaml")))
    if meta.get("mode") == "convert" or meta.get("crs", "EPSG:3045") != "EPSG:3045":
        steps.append(("the import", convert_cmd(d)))
    return steps


def run_steps(steps: list[tuple[str, list[str]]], log_path: Path, out: Path) -> str | None:
    """Run the steps one after another in task4 (output in log_path, JOB_TIMEOUT_S for all); each must leave
    out/manifest.json. -> the error, None when every step succeeded."""
    env = {k: v for k, v in os.environ.items() if k not in CHILD_ENV_DROP}
    env["PYTHONIOENCODING"] = "utf-8"
    deadline = time.monotonic() + JOB_TIMEOUT_S
    with log_path.open("wb") as logf:
        for what, cmd in steps:
            try:
                rc = subprocess.run(cmd, cwd=TASK_DIR, env=env, stdin=subprocess.DEVNULL, stdout=logf,
                                    stderr=subprocess.STDOUT, timeout=max(1.0, deadline - time.monotonic())).returncode
            except subprocess.TimeoutExpired:
                return f"{what} did not finish within {JOB_TIMEOUT_S // 60} min"
            logf.flush()
            if rc != 0:
                return f"{what} failed (exit code {rc}); see the log"
            if not (out / "manifest.json").is_file():
                return f"{what} finished without writing manifest.json"
    return None


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _slug(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:24].strip("-") or "site"


def _landmarks(v: str | None) -> list[dict]:
    """The landmarks field: a JSON list of {lat, lon, label} (the placement's calibration points), or []."""
    if not (v or "").strip():
        return []
    try:
        pts = json.loads(v)
    except ValueError:
        raise HTTPException(400, "landmarks: a JSON list of {lat, lon, label}") from None
    if not isinstance(pts, list) or len(pts) > MAX_LANDMARKS:
        raise HTTPException(400, f"landmarks: a JSON list of at most {MAX_LANDMARKS} points")
    out = []
    for i, p in enumerate(pts):
        if not isinstance(p, dict):
            raise HTTPException(400, "landmarks: each point is {lat, lon, label}")
        lat = _float(None if p.get("lat") is None else str(p["lat"]), "landmark lat", -90, 90)
        lon = _float(None if p.get("lon") is None else str(p["lon"]), "landmark lon", -180, 180)
        if lat is None or lon is None:
            raise HTTPException(400, "landmarks: each point needs lat and lon")
        label = re.sub(r"\s+", " ", str(p.get("label") or "")).strip()[:60] or f"Point {i + 1}"
        out.append({"lat": lat, "lon": lon, "label": label})
    return out


def _float(v: str | None, what: str, lo: float, hi: float) -> float | None:
    if v is None or not v.strip():
        return None
    try:
        x = float(v)
    except ValueError:
        raise HTTPException(400, f"{what} must be a number")
    if not math.isfinite(x) or not lo <= x <= hi:
        raise HTTPException(400, f"{what} must be between {lo:g} and {hi:g}")
    return x


# Upload: the multipart body is spooled to disk and parsed through mmap (never the whole body in memory).

def iter_parts(buf, content_type: str):
    """multipart/form-data -> (name, filename or None, start, end) of each part's content in buf."""
    m = re.search(r'boundary=(?:"([^"]{1,200})"|([^;\s]{1,200}))', content_type)
    if not m:
        raise HTTPException(400, "multipart boundary missing")
    delim = b"--" + (m.group(1) or m.group(2)).encode("latin-1")
    pos = buf.find(delim)
    if pos < 0:
        raise HTTPException(400, "malformed multipart body")
    for _ in range(MAX_PARTS):
        pos += len(delim)
        if buf[pos:pos + 2] == b"--":
            return
        hdr_end = buf.find(b"\r\n\r\n", pos)
        end = buf.find(b"\r\n" + delim, hdr_end + 4) if hdr_end >= 0 else -1
        if end < 0 or hdr_end - pos > 4096:
            raise HTTPException(400, "malformed multipart body")
        headers = bytes(buf[pos:hdr_end]).decode("utf-8", "replace")
        disp = next((ln for ln in headers.split("\r\n") if ln.lower().startswith("content-disposition:")), "")
        name = re.search(r';\s*name="([^"]*)"', disp)
        fname = re.search(r';\s*filename="([^"]*)"', disp)
        yield (name.group(1) if name else ""), (fname.group(1) if fname else None), hdr_end + 4, end
        pos = end + 2
    raise HTTPException(400, f"at most {MAX_PARTS} multipart parts")


def _safe_name(filename: str) -> str:
    """Basename of an uploaded file / zip member; the suffix must be allowed."""
    base = filename.replace("\\", "/").rsplit("/", 1)[-1].strip()
    if not base or base in (".", "..") or base.startswith(".") or "\x00" in base:
        raise HTTPException(400, f"bad file name {filename!r}")
    if not base.lower().endswith(ALLOWED_SUFFIXES):
        raise HTTPException(400, f"{filename!r}: only {', '.join(ALLOWED_SUFFIXES)} files (or a zip of them)")
    return base


def extract_zip(zpath: Path, dest: Path, budget: list[int]) -> list[str]:
    """Validated, flattened extraction: no absolute / .. paths, only allowed suffixes, byte budget counted on
    the actual data (not the declared sizes). macOS metadata (__MACOSX/, ._*) and directory entries are skipped."""
    out = []
    try:
        z = zipfile.ZipFile(zpath)
    except zipfile.BadZipFile:
        raise HTTPException(400, "the zip file is damaged or not a zip")
    with z:
        for info in z.infolist():
            n = info.filename.replace("\\", "/")
            if n.startswith("/") or re.match(r"[A-Za-z]:", n) or ".." in n.split("/"):
                raise HTTPException(400, f"zip member {info.filename!r}: unsafe path")
            if info.is_dir() or n.startswith("__MACOSX/") or n.rsplit("/", 1)[-1].startswith("._"):
                continue
            base = _safe_name(n)
            if (dest / base).exists():
                raise HTTPException(400, f"two files named {base!r}")
            if len(out) >= MAX_FILES:
                raise HTTPException(400, f"at most {MAX_FILES} files")
            with z.open(info) as src, (dest / base).open("wb") as dst:
                while chunk := src.read(1 << 20):
                    budget[0] -= len(chunk)
                    if budget[0] < 0:
                        raise HTTPException(413, f"the dataset unpacks to more than {MAX_UNZIPPED_BYTES >> 20} MB")
                    dst.write(chunk)
            out.append(base)
    return out


def plan(inp: Path, kind: str | None, crs: str | None) -> dict:
    """site_import.plan_site with its ValueErrors as 400s; a survey .txt is renamed .csv (the pipeline reads *.csv)."""
    try:
        out = plan_site(inp, kind, crs)
    except ValueError as e:
        raise HTTPException(400, str(e))
    for f in out["files"]:
        if "survey" in f["roles"] and f["name"].lower().endswith(".txt"):
            new = f["name"][:-4] + ".csv"
            if (inp / new).exists():
                raise HTTPException(400, f"two files named {new!r}")
            os.replace(inp / f["name"], inp / new)
            f["name"] = new
    return out


def site_config(cfg: Config, input_dir: Path, out_dir: Path, sid: str, placed: dict,
                nuclides: list[str] | None) -> dict:
    """The server's config as a YAML-able dict with the per-site overrides."""
    raw = {f.name: getattr(cfg, f.name) for f in dataclasses.fields(Config) if f.name != "base_dir"}
    raw.update(name=sid, input=str(input_dir.resolve()), out_dir=str(out_dir.resolve()))
    raw["sites"] = {"original": {}, **({PLACED_SITE: placed} if placed else {})}
    raw["default_site"] = PLACED_SITE if placed else "original"
    if nuclides:
        raw["nuclides"] = {n: cfg.nuclides[n] for n in nuclides}
    raw["line_intensities"] = {float(k): float(v) for k, v in raw["line_intensities"].items()}
    raw["synth"] = {}
    return {k: str(v) if isinstance(v, Path) else v for k, v in raw.items()}


def plan_of(meta: dict) -> dict:
    """What plan_site made of the upload: {kind, mode, crs, files: [{name, format, roles, recognised, ...}]}."""
    files = meta.get("files")
    return {"kind": meta.get("kind", "dataset"), "mode": meta.get("mode", "pipeline"),
            "crs": meta.get("crs", "EPSG:3045"),
            "files": files if isinstance(files, list) and all(isinstance(f, dict) for f in files) else []}


class SiteStore:
    def __init__(self, cfg: Config, sites_dir: Path, results_dir: Path):
        self.cfg, self.dir, self.results_dir = cfg, Path(sites_dir), Path(results_dir)
        self.dir.mkdir(parents=True, exist_ok=True)
        self.lock = threading.Lock()
        self.q: queue.Queue[str] = queue.Queue()
        self.running: str | None = None
        self.worker: threading.Thread | None = None
        self.sessions = None  # the SessionStore (server.py sets it): /api/me and used_bytes count its files
        self.tasks: dict[str, Callable[[str], None]] = {}  # other jobs on the queue, "<kind>:<id>" (deliverables.py)
        self._sizes: dict[str, tuple[tuple, int]] = {}  # sid -> (job state stamp, bytes on disk)
        self._share_secret: bytes | None = None
        for p in self.dir.glob(".upload-*"):  # left by a crash mid-upload
            shutil.rmtree(p, ignore_errors=True) if p.is_dir() else p.unlink(missing_ok=True)
        for sid in self.ids():  # a restart: a run that was in progress is lost, queued ones run now
            meta = self.meta(sid)
            if meta and meta.get("state") == "running":
                self.update(sid, state="failed", finished=_now(), error="interrupted by a server restart")
            elif meta and meta.get("state") == "queued":
                self.enqueue(sid)

    def ids(self) -> list[str]:
        return sorted(p.name for p in self.dir.iterdir() if p.is_dir() and ID_RE.fullmatch(p.name)
                      and (p / "site.json").is_file())

    def path(self, sid: str) -> Path:
        if not ID_RE.fullmatch(sid or ""):
            raise HTTPException(404, "no such site")
        return self.dir / sid

    def results_url(self, sid: str) -> str | None:
        """/results/sites/<id>/ when sid names an uploaded site (a session's `site`), else None."""
        return (f"/results/sites/{sid}/" if ID_RE.fullmatch(sid or "") and (self.dir / sid / "site.json").is_file()
                else None)

    def meta(self, sid: str) -> dict | None:
        p = self.path(sid) / "site.json"
        for attempt in range(WIN_RETRIES):
            try:
                return json.loads(p.read_text(encoding="utf-8"))
            except PermissionError:  # Windows: write_meta is replacing the file right now
                time.sleep(0.02 * (attempt + 1))
            except (OSError, ValueError):
                return None
        return None

    def write_meta(self, sid: str, meta: dict) -> None:
        p = self.path(sid) / "site.json"
        tmp = p.with_suffix(".tmp")
        tmp.write_text(json.dumps(meta, indent=1), encoding="utf-8")
        for attempt in range(WIN_RETRIES):
            try:
                os.replace(tmp, p)
                return
            except PermissionError:  # Windows: a reader (meta(), unlocked) has site.json open
                if attempt == WIN_RETRIES - 1:
                    raise
                time.sleep(0.02 * (attempt + 1))

    def update(self, sid: str, **kw) -> dict | None:
        with self.lock:
            meta = self.meta(sid)
            if meta is None:
                return None
            meta.update(kw)
            self.write_meta(sid, meta)
            return meta

    def builtin(self) -> dict:
        try:
            m = json.loads((self.results_dir / "manifest.json").read_text(encoding="utf-8"))
            s = m["sites"][m["default_site"]]
            center, rot = {"lat": s["center_lat"], "lon": s["center_lon"]}, s.get("rotation_deg", 0)
        except (OSError, ValueError, KeyError, TypeError):
            s = (self.cfg.sites or {}).get(self.cfg.default_site) or {}
            center = {"lat": s["lat"], "lon": s["lon"]} if "lat" in s and "lon" in s else None
            rot = s.get("rotation_deg", 0)
        return {"id": BUILTIN_ID, "name": BUILTIN_NAME, "builtin": True, "results_url": "/results/",
                "center": center, "rotation_deg": rot, "created": None, "state": "done"}

    def default_placement(self) -> str:
        """The manifest site the built-in results are shown at (default_site, e.g. fjfi): what a link to the
        built-in site names as ?site=. The start page reads ?site= as a manifest site, so the built-in id would
        put the data at the NTK placement whatever the default is."""
        try:
            m = json.loads((self.results_dir / "manifest.json").read_text(encoding="utf-8"))
            if isinstance(m.get("default_site"), str) and m["default_site"] in m.get("sites", {}):
                return m["default_site"]
        except (OSError, ValueError, TypeError, AttributeError):
            pass
        return self.cfg.default_site or BUILTIN_ID

    def placements(self) -> dict[str, str]:
        """Named placements of the built-in results (manifest sites with a name, config.yaml sites.<id>.name):
        id -> name. Site management lists each as a built-in site of its own (same results, other place)."""
        try:
            m = json.loads((self.results_dir / "manifest.json").read_text(encoding="utf-8"))
            return {sid: s["name"] for sid, s in m["sites"].items()
                    if sid != BUILTIN_ID and isinstance(s, dict) and isinstance(s.get("name"), str)}
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            return {}

    def is_builtin(self, sid: str) -> bool:
        """The built-in site or one of its named placements (no site.json, no share key)."""
        return sid == BUILTIN_ID or sid in self.placements()

    def is_owner(self, sid: str, uid: str | None, meta: dict | None = None) -> bool:
        """uid (the caller's sessions.uid_of) uploaded site sid."""
        owner = (meta if meta is not None else self.meta(sid) or {}).get("owner")
        return bool(uid and isinstance(owner, str) and hmac.compare_digest(owner.encode(), uid.encode()))

    def is_editor(self, sid: str, uid: str | None, meta: dict | None = None) -> bool:
        """uid joined site sid with its share key."""
        editors = (meta if meta is not None else self.meta(sid) or {}).get("editors") or []
        return bool(uid) and any(isinstance(e, str) and hmac.compare_digest(e.encode(), uid.encode()) for e in editors)

    def _share_key(self, sid: str, nonce: str) -> str:
        if self._share_secret is None:  # made with the first share key; outside every site, never served
            secret = self.dir / ".share-secret"
            try:
                with secret.open("x", encoding="ascii") as f:
                    f.write(secrets.token_hex(32))
                os.chmod(secret, 0o600)
            except FileExistsError:
                pass
            self._share_secret = bytes.fromhex(secret.read_text(encoding="ascii").strip())
        mac = hmac.new(self._share_secret, f"{sid}:{nonce}".encode(), "sha256").digest()[:16]
        return base64.urlsafe_b64encode(mac).rstrip(b"=").decode()

    def share_key(self, sid: str, rotate: bool = False, revoke: bool = False) -> str:
        """The site's share key; rotate: a new one, earlier links stop working (revoke: and the joined devices lose
        access). A site from before share keys gets its first one here."""
        with self.lock:
            meta = self.meta(sid)
            if meta is None:
                raise HTTPException(404, "no such site")
            if rotate or not meta.get("share_nonce"):
                meta["share_nonce"] = secrets.token_hex(8)
                meta["share_key_hash"] = key_hash(self._share_key(sid, meta["share_nonce"]))
                if revoke:
                    meta["editors"] = []
                self.write_meta(sid, meta)
            return self._share_key(sid, meta["share_nonce"])

    def join(self, sid: str, uid: str, key: str) -> dict:
        """Add uid to the site's editors when key is its current share key; -> the site.json."""
        with self.lock:
            meta = self.meta(sid)
            if meta is None:
                raise HTTPException(404, "no such site")
            h = meta.get("share_key_hash")
            if not (h and key and hmac.compare_digest(key_hash(key), h)):
                raise HTTPException(403, "this share link is not valid (any more); ask the owner for a new one")
            if not self.is_owner(sid, uid, meta) and not self.is_editor(sid, uid, meta):
                editors = [e for e in meta.get("editors") or [] if isinstance(e, str)]
                if len(editors) >= MAX_EDITORS:
                    raise HTTPException(409, f"at most {MAX_EDITORS} devices per site; the owner can rotate the key")
                meta["editors"] = editors + [uid]
                self.write_meta(sid, meta)
            return meta

    def site_bytes(self, sid: str, meta: dict | None = None) -> int:
        """Bytes on disk of the site (input, results, log, ...); cached until its job state changes."""
        meta = meta if meta is not None else self.meta(sid) or {}
        stamp = (meta.get("state"), meta.get("started"), meta.get("finished"))
        hit = self._sizes.get(sid)
        if hit and hit[0] == stamp and stamp[0] != "running":
            return hit[1]
        n = dir_bytes(self.dir / sid)
        self._sizes[sid] = (stamp, n)
        return n

    def session_bytes(self) -> dict[str, int]:
        return self.sessions.sizes() if self.sessions is not None else {}

    def used_bytes(self) -> int:
        """Disk used by every uploaded site plus the session files (only the sites count against the limit)."""
        return sum(self.site_bytes(sid) for sid in self.ids()) + sum(self.session_bytes().values())

    def summary(self, sid: str, meta: dict, uid: str | None = None) -> dict:
        center, rot = meta.get("center"), meta.get("rotation_deg") or 0
        if meta.get("state") == "done":  # the placement the run actually wrote (original coordinates if none)
            try:
                m = json.loads((self.path(sid) / "results" / "manifest.json").read_text(encoding="utf-8"))
                s = m["sites"][m["default_site"]]
                center, rot = {"lat": s["center_lat"], "lon": s["center_lon"]}, s.get("rotation_deg", 0)
            except (OSError, ValueError, KeyError, TypeError):
                pass
        return {"id": sid, "name": meta.get("name", sid), "builtin": False, "results_url": f"/results/sites/{sid}/",
                "center": center, "rotation_deg": rot, "created": meta.get("created"), "state": meta.get("state"),
                "nuclides": meta.get("nuclides"), "error": meta.get("error"), "kind": meta.get("kind", "dataset"),
                "files": meta.get("files") if meta.get("files") and isinstance(meta["files"][0], dict) else None,
                "mine": (mine := self.is_owner(sid, uid, meta)),
                "shared": not mine and self.is_editor(sid, uid, meta),
                "n_editors": len(meta.get("editors") or []), "bytes": self.site_bytes(sid, meta)}

    def job(self, sid: str, meta: dict) -> dict:
        tail = ""
        try:
            with (self.path(sid) / "job.log").open("rb") as f:
                f.seek(0, os.SEEK_END)
                f.seek(max(0, f.tell() - LOG_TAIL_BYTES))
                tail = f.read().decode("utf-8", "replace")
        except OSError:
            pass
        out = {"state": meta.get("state"), "log_tail": tail, "started": meta.get("started"),
               "finished": meta.get("finished"), "error": meta.get("error"), "plan": plan_of(meta),
               "evicted": meta.get("evicted") or []}
        if meta.get("state") == "queued":
            with self.q.mutex:
                pending = list(self.q.queue)
            out["queue_position"] = pending.index(sid) + 1 if sid in pending else 1
        return out

    def enqueue(self, sid: str) -> None:
        self.q.put(sid)
        with self.lock:
            if self.worker is None or not self.worker.is_alive():
                self.worker = threading.Thread(target=self._work, name="sites-worker", daemon=True)
                self.worker.start()

    def _work(self) -> None:
        while True:
            sid = self.q.get()
            kind, _, sid = sid.rpartition(":")  # "<kind>:<id>": another job on this queue (self.tasks[kind])
            try:
                if kind:
                    self.running = sid  # the site is busy: not deleted or evicted meanwhile
                    self.tasks[kind](sid)
                    continue
                meta = self.meta(sid)
                if meta is None or meta.get("state") != "queued":  # deleted while queued
                    continue
                self.running = sid
                self.run(sid)
            except Exception as e:  # never kill the worker
                log.exception("site %s: %s run failed", sid, kind or "site")
                if kind:
                    continue
                try:
                    self.update(sid, state="failed", finished=_now(), error=f"internal error: {e}")
                except Exception:
                    log.exception("site %s: could not record the failure", sid)
            finally:
                self.running = None

    def run(self, sid: str) -> None:
        d = self.path(sid)
        tmp = d / "results.tmp"
        shutil.rmtree(tmp, ignore_errors=True)
        self.update(sid, state="running", started=_now(), finished=None, error=None)
        error = run_steps(job_steps(self.meta(sid) or {}, d), d / "job.log", tmp)
        if error:
            shutil.rmtree(tmp, ignore_errors=True)
            self.update(sid, state="failed", finished=_now(), error=error)
            return
        shutil.rmtree(d / "results", ignore_errors=True)
        os.replace(tmp, d / "results")
        meta = self.update(sid, state="done", finished=_now(), error=None) or {}
        with self.lock:  # the results may have grown past the limit
            evicted, _ = self.make_room(0, keep=sid)
        if evicted:
            self.update(sid, evicted=(meta.get("evicted") or []) + evicted)

    def make_room(self, need: int, keep: str | None = None, new_sites: int = 0) -> tuple[list[str], bool]:
        """Delete the oldest uploaded sites (by upload time; never keep or a running one) until need more bytes fit
        under the upload limit and new_sites more fit under MAX_SITES. Call with self.lock held.
        -> (evicted ids, whether it fits now)."""
        limit = upload_limit_bytes()
        metas = {sid: self.meta(sid) or {} for sid in self.ids()}
        sizes = {sid: self.site_bytes(sid, m) for sid, m in metas.items()}
        used = sum(sizes.values())  # sites only: open session creation must not evict uploads
        count = len(metas)
        evicted = []
        for sid in sorted(metas, key=lambda k: (str(metas[k].get("created") or ""), k)):
            if used + need <= limit and count + new_sites <= MAX_SITES:
                break
            if sid == keep or sid == self.running or metas[sid].get("state") == "running":
                continue
            for attempt in range(WIN_RETRIES):
                try:
                    shutil.rmtree(self.dir / sid)
                    break
                except PermissionError:  # Windows: a reader (meta(), unlocked) has site.json open
                    time.sleep(0.02 * (attempt + 1))
                except OSError:
                    break
            if (self.dir / sid).exists():
                log.error("site %s: could not delete it to make room", sid)
                continue
            self._sizes.pop(sid, None)
            used -= sizes[sid]
            count -= 1
            evicted.append(sid)
            log.warning("site %s (%r, uploaded %s, %d bytes) deleted to make room: uploads over %d of %d bytes or "
                        "over %d sites", sid, metas[sid].get("name"), metas[sid].get("created"), sizes[sid],
                        used + sizes[sid] + need, limit, MAX_SITES)
        return evicted, used + need <= limit and count + new_sites <= MAX_SITES

    def create(self, staging: Path, fields: dict[str, str], files: list[tuple[str, Path]],
               owner: str | None = None) -> str:
        """files: (uploaded name, spooled path). Validates everything, then moves staging/input into a new site,
        deleting the oldest sites first when it would not fit (site.json `evicted`). owner: the uploader's uid."""
        name = re.sub(r"\s+", " ", fields.get("name", "")).strip()
        if not name:
            raise HTTPException(400, "name is required")
        if len(name) > 80:
            raise HTTPException(400, "name: at most 80 characters")
        lat = _float(fields.get("lat"), "lat", -90, 90)
        lon = _float(fields.get("lon"), "lon", -180, 180)
        if (lat is None) != (lon is None):
            raise HTTPException(400, "give both lat and lon, or neither (original coordinates)")
        rot = _float(fields.get("rotation_deg"), "rotation_deg", -360, 360)
        landmarks = _landmarks(fields.get("landmarks"))
        if landmarks and lat is None:
            raise HTTPException(400, "landmarks need a placement (lat and lon)")
        kind = (fields.get("kind") or "").strip().lower() or None
        if kind not in (None, "auto", "dataset", "results"):
            raise HTTPException(400, "kind must be dataset or results (or empty: detected from the files)")
        nuclides = None
        if (fields.get("nuclides") or "").strip():
            known = {n.lower(): n for n in self.cfg.nuclides}
            nuclides = []
            for n in fields["nuclides"].split(","):
                key = n.strip().lower()
                if not key:
                    continue
                if key not in known:
                    raise HTTPException(400, f"unknown nuclide {n.strip()!r}; known: {', '.join(self.cfg.nuclides)}")
                if known[key] not in nuclides:
                    nuclides.append(known[key])
        if not files:
            raise HTTPException(400, "no files: upload a zip, a survey CSV and / or a GeoTIFF, or results files "
                                     "(GeoJSON, KML, KMZ, GeoTIFF)")
        if len(files) > MAX_FILES:
            raise HTTPException(400, f"at most {MAX_FILES} files")
        inp = staging / "input"
        inp.mkdir()
        budget = [MAX_UNZIPPED_BYTES]
        for fname, p in files:
            if fname.lower().endswith(".zip"):
                extract_zip(p, inp, budget)
                continue
            base = _safe_name(fname)
            if (inp / base).exists():
                raise HTTPException(400, f"two files named {base!r}")
            budget[0] -= p.stat().st_size
            if budget[0] < 0:
                raise HTTPException(413, f"the dataset is larger than {MAX_UNZIPPED_BYTES >> 20} MB")
            os.replace(p, inp / base)
        info = plan(inp, kind, fields.get("crs"))
        if info["mode"] != "pipeline":
            nuclides = None  # no spectra: no nuclide analysis

        placed = {**({"lat": lat, "lon": lon} if lat is not None else {}), **({"rotation_deg": rot} if rot else {}),
                  **({"calibration_points": landmarks} if landmarks else {})}
        need, limit = dir_bytes(inp), upload_limit_bytes()
        if need > limit:
            raise HTTPException(413, f"the dataset ({need / (1 << 30):.2f} GB) is larger than the "
                                     f"{limit / (1 << 30):g} GB upload limit")
        with self.lock:
            evicted, fits = self.make_room(need, new_sites=1)
            if not fits:
                raise HTTPException(507, "not enough upload space: the remaining sites are running; try again later")
            sid = f"{_slug(name)}-{secrets.token_hex(6)}"  # 48 random bits: the unlisted URL is not a guess away
            nonce = secrets.token_hex(8)
            d = self.dir / sid
            d.mkdir()
            os.replace(inp, d / "input")
            conf = site_config(self.cfg, d / "input", d / "results.tmp", sid, placed, nuclides)
            (d / "config.yaml").write_text(yaml.safe_dump(conf, sort_keys=False, allow_unicode=True), encoding="utf-8")
            self.write_meta(sid, {
                "id": sid, "name": name, "created": _now(), "center": {"lat": lat, "lon": lon} if lat is not None
                else None, "rotation_deg": rot or 0, "landmarks": landmarks, "nuclides": nuclides, "kind": info["kind"], "mode": info["mode"],
                "crs": info["crs"], "files": info["files"], "state": "queued", "started": None, "finished": None,
                "error": None, "owner": owner, "editors": [], "share_nonce": nonce,
                "share_key_hash": key_hash(self._share_key(sid, nonce)), "evicted": evicted})
        self.enqueue(sid)
        return sid

    def delete(self, sid: str) -> None:
        if sid == BUILTIN_ID:
            raise HTTPException(400, "the built-in NTK site cannot be deleted")
        d = self.path(sid)
        with self.lock:
            meta = self.meta(sid)
            if meta is None:
                raise HTTPException(404, "no such site")
            if self.running == sid:
                raise HTTPException(409, "the pipeline is running for this site; delete it when the run ends")
            # A queued id stays in the queue; the worker skips it (no site.json any more).
            shutil.rmtree(d)
            self._sizes.pop(sid, None)


def site_start_url(origin: str, sid: str, key: str | None = None, builtin: bool | None = None,
                   place: str | None = None) -> str:
    """The field app's start page with site sid preselected (manage-sites.js siteShareUrl builds the same link);
    key: the site's share key (the page joins the site with it); builtin: sid is the built-in site or one of its
    named placements (default: sid is the built-in id); place: the manifest site to name instead of sid (the
    built-in site's default placement, SiteStore.default_placement)."""
    if sid == BUILTIN_ID if builtin is None else builtin:
        return f"{origin}/web/?" + urlencode({"site": place or sid})
    return f"{origin}/web/?" + urlencode({"results": f"/results/sites/{sid}/", "site": sid,
                                          **({"key": key} if key else {})})


def add_site_routes(app: FastAPI, cfg: Config, sites_dir: Path, results_dir: Path,
                    admin_token: Callable[[], str | None]) -> SiteStore:
    store = SiteStore(cfg, sites_dir, results_dir)

    create_limit = RateLimiter(*CREATE_RATE)

    def is_admin(request: Request) -> bool:
        token = admin_token()
        return bool(token) and hmac.compare_digest(request.headers.get("X-Hotspots-Admin", "").encode(), token.encode())

    def check_admin(request: Request) -> None:
        if not admin_token():
            raise HTTPException(403, "site management is disabled on this server (HOTSPOTS_ADMIN_TOKEN is not set)")
        if not is_admin(request):
            raise HTTPException(401, "bad or missing X-Hotspots-Admin token")

    def check_owner(request: Request, sid: str) -> None:
        """Deleting a site, reading or rotating its share key: its owner device, else the admin token."""
        if not store.is_owner(sid, uid_of(request)):
            check_admin(request)

    def check_edit(request: Request, sid: str) -> None:
        """Editing a site: its owner, a device joined with its share key, else the admin token."""
        uid = uid_of(request)
        meta = store.meta(sid) or {}
        if not (store.is_owner(sid, uid, meta) or store.is_editor(sid, uid, meta)):
            check_admin(request)

    store.check_owner, store.check_edit, store.is_admin = check_owner, check_edit, is_admin  # for routes elsewhere

    def share_reply(request: Request, sid: str, key: str | None, origin: str | None) -> dict:
        start = site_start_url(_origin(request, origin), sid, key, builtin=store.is_builtin(sid),
                               place=store.default_placement() if sid == BUILTIN_ID else None)
        return {"id": sid, "key": key, "url": chooser_url(start), "start_url": start,
                "qr": f"/api/sites/{sid}/qr.svg" + ("?" + urlencode({"key": key}) if key else "")}

    @app.get("/api/sites")
    def sites_list(request: Request):
        """The built-in site, then the caller's own (mine) and joined (shared) sites; the admin token sees all.
        Other devices' sites stay reachable by URL (/results/sites/<id>/), they are just not listed."""
        uid, admin = uid_of(request), is_admin(request)
        items = [store.builtin()]
        for sid in store.ids():
            meta = store.meta(sid)
            if meta and (admin or (uid and (store.is_owner(sid, uid, meta) or store.is_editor(sid, uid, meta)))):
                items.append(store.summary(sid, meta, uid))
        return {"sites": items, "creation_enabled": True, "max_sites": MAX_SITES,
                "max_upload_mb": MAX_UPLOAD_BYTES >> 20, "nuclides": list(cfg.nuclides),
                "upload_limit_bytes": upload_limit_bytes(), "used_bytes": store.used_bytes()}

    @app.get("/api/me")
    def me(request: Request):
        """This device (its anonymous uid): the sites it uploaded (mine) or joined (shared) and the sessions it
        created, with bytes on disk."""
        uid = uid_of(request)
        mine = []
        for sid in store.ids() if uid else ():
            meta = store.meta(sid)
            if meta and (store.is_owner(sid, uid, meta) or store.is_editor(sid, uid, meta)):
                mine.append(store.summary(sid, meta, uid))
        sessions = store.sessions.mine(uid) if uid and store.sessions is not None else []
        sizes = store.session_bytes()
        for s in sessions:
            s["bytes"] = sizes.get(s["id"], 0)
        site_b, sess_b = sum(s["bytes"] for s in mine), sum(s["bytes"] for s in sessions)
        return {"uid": uid, "sites": mine, "sessions": sessions,
                "bytes": {"sites": site_b, "sessions": sess_b, "total": site_b + sess_b},
                "upload_limit_bytes": upload_limit_bytes(), "used_bytes": store.used_bytes()}

    @app.post("/api/sites", status_code=202)
    async def sites_create(request: Request):
        if not is_admin(request) and not create_limit.allow(client_addr(request)):
            raise HTTPException(429, "too many uploads from this address, try again later")
        if int(request.headers.get("content-length") or 0) > MAX_UPLOAD_BYTES + 64 * 1024:
            raise HTTPException(413, f"upload larger than {MAX_UPLOAD_BYTES >> 20} MB")
        ctype = request.headers.get("content-type") or ""
        if not ctype.lower().startswith("multipart/form-data"):
            raise HTTPException(400, "send multipart/form-data (files[] + name, kind, crs, lat, lon, rotation_deg, "
                                     "nuclides)")
        staging = store.dir / f".upload-{secrets.token_hex(8)}"
        staging.mkdir()
        try:
            body = staging / "body"
            n = 0
            with body.open("wb") as f:
                async for chunk in request.stream():
                    n += len(chunk)
                    if n > MAX_UPLOAD_BYTES + 64 * 1024:
                        raise HTTPException(413, f"upload larger than {MAX_UPLOAD_BYTES >> 20} MB")
                    f.write(chunk)
            if not n:
                raise HTTPException(400, "empty body")
            fields: dict[str, str] = {}
            files: list[tuple[str, Path]] = []
            with body.open("rb") as f, mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) as buf:
                for name, fname, start, end in iter_parts(buf, ctype):
                    if fname is not None:
                        if not fname:
                            continue  # an empty file input
                        if len(files) >= MAX_FILES:
                            raise HTTPException(400, f"at most {MAX_FILES} files")
                        p = staging / f"part{len(files)}"
                        with p.open("wb") as out:
                            for i in range(start, end, 1 << 20):
                                out.write(buf[i:min(end, i + (1 << 20))])
                        files.append((fname, p))
                    elif end - start <= MAX_FIELD_BYTES:
                        fields.setdefault(name, bytes(buf[start:end]).decode("utf-8", "replace"))
                    else:
                        raise HTTPException(400, f"field {name!r} too long")
            body.unlink()
            sid = await run_in_threadpool(store.create, staging, fields, files, uid_of(request))
        finally:
            shutil.rmtree(staging, ignore_errors=True)
        meta = store.meta(sid) or {}
        return {"id": sid, "kind": meta.get("kind"), "mode": meta.get("mode"), "crs": meta.get("crs"),
                "files": meta.get("files"), "plan": plan_of(meta), "job": store.job(sid, meta),
                "site": store.summary(sid, meta, uid_of(request)), "evicted": meta.get("evicted") or []}

    @app.get("/api/sites/{sid}/qr.svg")
    def sites_qr(sid: str, request: Request, origin: str | None = None, key: str | None = None):
        """QR code of the landing chooser on this site (manage.html's Share): no login, no install. It carries the
        share key for the owner, the admin, or a caller giving the current key (?key=)."""
        builtin = store.is_builtin(sid)
        meta = None if builtin else store.meta(sid)
        if not builtin and meta is None:
            raise HTTPException(404, "no such site")
        if meta is not None:
            h = meta.get("share_key_hash")
            if not (key and h and hmac.compare_digest(key_hash(key), h)):
                key = store.share_key(sid) if store.is_owner(sid, uid_of(request), meta) or is_admin(request) else None
        import qrcode
        import qrcode.image.svg
        img = qrcode.make(share_reply(request, sid, key, origin)["url"], image_factory=qrcode.image.svg.SvgPathImage,
                          border=2)
        return Response(img.to_string(encoding="unicode"), media_type="image/svg+xml",
                        headers={"Cache-Control": "no-store"})

    @app.get("/api/sites/{sid}/job")
    def sites_job(sid: str):
        meta = store.meta(sid)
        if meta is None:
            raise HTTPException(404, "no such site")
        return store.job(sid, meta)

    @app.get("/api/sites/{sid}/share")
    def sites_share(sid: str, request: Request, origin: str | None = None):
        """The share key and the link carrying it (owner or admin); the built-in site needs none."""
        if store.is_builtin(sid):
            return share_reply(request, sid, None, origin)
        check_owner(request, sid)
        return share_reply(request, sid, store.share_key(sid), origin)

    @app.post("/api/sites/{sid}/share/rotate")
    def sites_share_rotate(sid: str, request: Request, origin: str | None = None, revoke: int = 0):
        """A new share key: earlier links stop working; with ?revoke=1 the joined devices lose access too."""
        if store.is_builtin(sid):
            raise HTTPException(400, "the built-in site has no share key")
        check_owner(request, sid)
        return share_reply(request, sid, store.share_key(sid, rotate=True, revoke=bool(revoke)), origin)

    @app.post("/api/sites/{sid}/join")
    async def sites_join(sid: str, request: Request):
        """This device joins the site with its share key ({"key": ...} or X-Share-Key): the site is then in its
        list (shared: true) and it may edit it."""
        uid = uid_of(request)
        if uid is None:
            raise HTTPException(400, "X-Hotspots-User header (or the hs_uid cookie) required")
        if store.is_builtin(sid):
            return {"ok": True, "site": store.builtin()}
        key = request.headers.get("X-Share-Key") or ""
        if not key and int(request.headers.get("content-length") or 0) <= MAX_FIELD_BYTES:
            try:
                body = json.loads(await request.body() or b"{}")
                key = str(body.get("key") or "") if isinstance(body, dict) else ""
            except ValueError:
                raise HTTPException(400, 'send {"key": "..."}') from None
        meta = await run_in_threadpool(store.join, sid, uid, key)
        return {"ok": True, "site": store.summary(sid, meta, uid)}

    @app.delete("/api/sites/{sid}")
    def sites_delete(sid: str, request: Request):
        check_owner(request, sid)
        store.delete(sid)
        return {"ok": True}

    @app.get("/results/sites/{sid}/{path:path}", include_in_schema=False)
    def sites_results(sid: str, path: str):
        root = (store.path(sid) / "results").resolve()
        f = (root / (path or "index.html")).resolve()
        if not f.is_relative_to(root) or not f.is_file():
            raise HTTPException(404, "not found")
        return FileResponse(f, headers={"Cache-Control": "no-store"})

    return store

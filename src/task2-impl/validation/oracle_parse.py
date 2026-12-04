"""Parse HWK2DAT and SPECT2 text output into structured data.

Every parsed item keeps its raw text next to the parsed value. Lines the parser does not recognise go
to ``unparsed`` (with their line number), so nothing is dropped silently.

Normalisation used by evidence level 2 (golden output)
-----------------------------------------------------
1. stdout is decoded as CP437 and CRLF is turned into LF (done by ``oracle.run``).
2. Lines that echo the DOS input file name are excluded from comparisons: HWK2DAT
   ``=> attempting to open Data File =<NAME>`` and SPECT2 ``File : <NAME>`` and the ``spect2 ...``
   command echo. ``[TEXT ]`` records are compared verbatim (they come from the file itself).
3. HWK2DAT record lines are split on ``,``; each field is compared as its text with surrounding
   blanks stripped. ``Record.raw`` holds exactly these strings, and they are the level-2 comparands.
   The parsed numbers (``Record.values``) are for physics checks only, never for level 2.
4. Doses are printed with an SI prefix chosen by the tool (``pG``, ``nG``, ``uG``, ``pS`` ...).
   ``Record.values`` also carries them converted to nGy / nSv (p = 1e-3, n = 1, u = 1e3, m = 1e6).
5. HWK2DAT cuts the last record short: "Ready to Close Data File" follows its first 20 fields on the
   same line. That line is kept as ``Hwk2datOutput.partial`` (fields before the cut) and is not counted
   as a record. SPECT2 likewise lists that minute but does not accumulate it.
6. SPECT2 spectra are compared as integer count lists (``hi`` 256 channels, ``lo`` 1024 channels); the
   bin-width headers (``l``: "@ 1.5 keV/um", ``t``: 1-keV/um edges) are kept verbatim, not interpreted.
"""

from __future__ import annotations

import json
import re
from dataclasses import asdict, dataclass, field
from typing import Any

from .oracle import REJECT_MARKERS, OracleResult, classify

PREFIX = {"p": 1e-3, "n": 1.0, "u": 1e3, "m": 1e6}

# HWK2DAT record line: 39 comma-separated fields, the first one empty.
RECORD_FIELDS = (
    "", "time", "date", "elapsed", "hv", "hv_unit", "current", "current_unit", "temp", "temp_unit",
    "gps_status1", "gps_status2", "gps_time", "gps_date", "lat", "ns", "lon", "ew", "alt", "alt_unit",
    "error_codes", "total_cpm", "gamma_cpm", "dose", "dose_unit", "gamma_dose", "gamma_dose_unit",
    "dose_eq", "dose_eq_unit", "q", "deadtime", "mpeak_status", "mpeak_est", "mpeak_counts", "mpeak_adj",
    "cpeak_status", "cpeak_est", "cpeak_counts", "cpeak_adj",
)
INT_FIELDS = ("hv", "temp", "total_cpm", "gamma_cpm", "mpeak_est", "mpeak_counts", "cpeak_est", "cpeak_counts")
FLOAT_FIELDS = ("current", "dose", "gamma_dose", "dose_eq", "q", "deadtime", "mpeak_adj", "cpeak_adj")
DOSE_FIELDS = {"dose": "dose_ngy", "gamma_dose": "gamma_dose_ngy", "dose_eq": "dose_eq_nsv"}


def _num(s: str, kind: type) -> int | float | None:
    try:
        return kind(s)
    except ValueError:
        return None


@dataclass
class Record:
    line: int                    # 1-based line number in stdout
    raw: dict[str, str]          # field name -> stripped text (level-2 comparand)
    values: dict[str, Any]       # parsed numbers; doses also as *_ngy / *_nsv


@dataclass
class Hwk2datOutput:
    banner: str = ""
    file_name: str | None = None
    bod: list[dict[str, str]] = field(default_factory=list)    # {"time","date","run_id","raw"}
    texts: list[str] = field(default_factory=list)              # [TEXT ] payloads, verbatim
    eod: list[str] = field(default_factory=list)                # [ EOD ] lines, verbatim
    version_ok: bool = False                                    # " *** Version 2.0 Data File Ok ***"
    column_headers: list[str] = field(default_factory=list)
    records: list[Record] = field(default_factory=list)
    partial: dict[str, str] | None = None                       # last record, cut by "Ready to Close"
    ready_to_close: bool = False
    errors: tuple[str, ...] = ()                                # oracle.classify codes
    error_lines: list[str] = field(default_factory=list)
    unparsed: list[tuple[int, str]] = field(default_factory=list)

    def to_json(self) -> dict:
        return asdict(self)


def _is_error(s: str) -> bool:
    return any(m in s for m in REJECT_MARKERS) or any(m in s for m in ("ERROR", "Runtime error"))


_BOD = re.compile(r"^\[BOD  \] (\d\d:\d\d:\d\d) (\d\d[A-Z]{3}\d\d),\s+RunId \$([0-9A-F]+)\s*$")
_CLOSE = "Ready to Close Data File"


def _record(fields: list[str], line: int) -> Record:
    raw = {name: f.strip() for name, f in zip(RECORD_FIELDS, fields) if name}
    values: dict[str, Any] = {}
    for k in INT_FIELDS:
        values[k] = _num(raw.get(k, ""), int)
    for k in FLOAT_FIELDS:
        values[k] = _num(raw.get(k, ""), float)
    for k, norm in DOSE_FIELDS.items():
        unit = raw.get(f"{k}_unit", "")
        v = values.get(k)
        values[norm] = v * PREFIX[unit[0]] if v is not None and unit[:1] in PREFIX else None
    return Record(line, raw, values)


def parse_hwk2dat(stdout: str | OracleResult) -> Hwk2datOutput:
    if isinstance(stdout, OracleResult):
        stdout = stdout.stdout
    out = Hwk2datOutput(errors=classify(stdout))
    lines = stdout.split("\n")
    i = 0
    while i < len(lines):
        ln, s = i + 1, lines[i]
        i += 1
        if not s.strip():
            continue
        if s.startswith("Program HawkData"):
            out.banner = s
        elif s == "=> Open Data File for read mode" or s == "--- Display All Data in File ":
            pass
        elif s.startswith("=> attempting to open Data File ="):
            out.file_name = s.split("=", 2)[2]
        elif m := _BOD.match(s):
            out.bod.append({"time": m[1], "date": m[2], "run_id": m[3], "raw": s})
        elif s.startswith("[TEXT ] "):
            out.texts.append(s[8:])
        elif s.startswith("[ EOD ]"):
            out.eod.append(s)
        elif s == " *** Version 2.0 Data File Ok ***":
            out.version_ok = True
        elif s.startswith(",Local,") or s.startswith(",Time,"):
            out.column_headers.append(s)
        elif s.startswith(", "):
            fields = s.split(",")
            if len(fields) == len(RECORD_FIELDS):
                out.records.append(_record(fields, ln))
            elif _CLOSE in s:
                head = s[: s.index(_CLOSE)]
                out.partial = {n: f.strip() for n, f in zip(RECORD_FIELDS, head.split(",")) if n}
                out.ready_to_close = True
            else:
                out.unparsed.append((ln, s))
        elif s == _CLOSE:
            out.ready_to_close = True
        elif _is_error(s):
            out.error_lines.append(s)
        else:
            out.unparsed.append((ln, s))
    return out


@dataclass
class Spect2Output:
    banner: str = ""
    file_name: str | None = None
    command: str | None = None                                  # "spect2 01JAN00 00:00 ..." echo
    events: list[str] = field(default_factory=list)             # "*Power On*" and similar, in order
    minutes: list[str] = field(default_factory=list)            # "01JAN00 12:01" lines, in order
    ready_to_close: bool = False
    accumulated_minutes: int | None = None
    hi_header: str | None = None
    lo_header: str | None = None
    hi: list[int] = field(default_factory=list)                 # 256 high-gain counts
    lo: list[int] = field(default_factory=list)                 # 1024 low-gain counts
    hi_edges: list[tuple[str, str]] = field(default_factory=list)  # "t" format only, raw strings
    lo_edges: list[tuple[str, str]] = field(default_factory=list)
    table_header: list[str] = field(default_factory=list)
    errors: tuple[str, ...] = ()
    error_lines: list[str] = field(default_factory=list)
    unparsed: list[tuple[int, str]] = field(default_factory=list)

    def to_json(self) -> dict:
        return asdict(self)


_MINUTE = re.compile(r"^\d\d[A-Z]{3}\d\d \d\d:\d\d$")
_ACC = re.compile(r"^Accumulated\s+(\d+)\s+minutes\s+of data\s*$")
_TROW = re.compile(r"^\s*(\d+)\s+(\d+)\s+to\s+(\d+)\s+(\d+)(?:\s+\|\s+(\d+)\s+([\d.]+)\s+to\s+([\d.]+)\s+(\d+))?\s*$")
_COUNTS = re.compile(r"^[\d ]+$")
_TABLE_HDR = ("Table of Accumulated Spectrum", "------", " Lo-Gain Data", " Chn#")


def parse_spect2(stdout: str | OracleResult) -> Spect2Output:
    if isinstance(stdout, OracleResult):
        stdout = stdout.stdout
    out = Spect2Output(errors=classify(stdout))
    block: list[int] | None = None
    usage = False  # everything after "Usage:" is the usage text
    for ln, s in enumerate(stdout.split("\n"), 1):
        if not s.strip():
            continue
        if usage or s.startswith("Usage:"):
            usage = True
            out.error_lines.append(s)
        elif s.startswith("Program SPECT2"):
            out.banner = s
        elif s.startswith("File : "):
            out.file_name = s[7:]
        elif s.startswith("spect2 "):
            out.command = s
        elif s.startswith("Accumulating Spectrum"):
            pass
        elif _MINUTE.match(s):
            out.minutes.append(s)
        elif s.startswith("*") and s.endswith("*") and "ERROR" not in s:
            out.events.append(s)
        elif s == "Ready to Close Data File":
            out.ready_to_close = True
        elif m := _ACC.match(s):
            out.accumulated_minutes = int(m[1])
        elif s.startswith("Magnified Spectrum"):
            out.hi_header, block = s, out.hi
        elif s.startswith("Spectrum 0 to"):
            out.lo_header, block = s, out.lo
        elif block is not None and _COUNTS.match(s):
            block.extend(int(x) for x in s.split())
        elif m := _TROW.match(s):
            out.lo_edges.append((m[2], m[3]))
            out.lo.append(int(m[4]))
            if m[5] is not None:
                out.hi_edges.append((m[6], m[7]))
                out.hi.append(int(m[8]))
        elif s.startswith(_TABLE_HDR):
            out.table_header.append(s)
        elif _is_error(s):
            out.error_lines.append(s)
        else:
            out.unparsed.append((ln, s))
    return out


def parse(result: OracleResult) -> Hwk2datOutput | Spect2Output:
    return parse_hwk2dat(result) if result.tool == "hwk2dat" else parse_spect2(result)


def dumps(obj: Hwk2datOutput | Spect2Output) -> str:
    return json.dumps(obj.to_json(), indent=1)

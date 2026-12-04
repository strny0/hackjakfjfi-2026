"""Rendering: what HWK2DAT and SPECT2 print for a file, computed from ``hawk.model`` values alone.

The vendor tools are never called here; tests compare this text with the oracle (evidence level 2 on the
corpus, level 3 on synthesised files). Every rule below was seen in oracle output; the probe that shows it is
named in brackets (corpus file, or a synthesised case of tests/test_level2_*.py / tests/test_level3_*.py).

Normalisations (the only places where this text may differ from the tools' stdout)
-------------------------------------------------------------------------------
N1. stdout is CP437 with CRLF; ``validation.oracle.run`` decodes it and turns CRLF into LF. This module
    produces the decoded LF text.
N2. The DOS file name is echoed by both tools (HWK2DAT ``=> attempting to open Data File =NAME``, SPECT2
    ``File : NAME`` and the lower-cased name at the end of the ``spect2 ...`` command echo). Pass the same
    ``name`` as the oracle run to get identical text; comparisons of parsed output ignore these lines.
N3. Comparisons of parsed output go through ``validation.oracle_parse`` on both sides: HWK2DAT row fields are
    compared as text with surrounding blanks stripped (its rule 3); no numeric reformatting anywhere.
N4. Tool constants (banners, column headers, the 1.5 keV/um / 0.1 keV/um spectrum headers) are copied
    verbatim from the tools' output; they do not depend on the file.
N5. SPECT2 sums counts as Python ints; the tools' accumulator width is not modelled (counts that would
    overflow 32 bits are outside what this module claims).

HWK2DAT (v2 only; v1 is rejected by both tools with "not version 2"):
* BOD: ``[BOD  ] {time} {date},  RunId ${run_id:02X}`` and `` *** Version 2.0 Data File Ok ***``.
* ea (TEXT): ``[TEXT ] {text}`` while no 5a has been read; silent afterwards [E1906211: 44 ea in data].
* 6b, 6a: text appended to the current line, no separator [corpus rows; case I: before the first 5a too].
* 5a: prints a newline (ending the current line; after a ``[TEXT ]`` line this gives a blank line), the
  first 5a then the two column-header lines, and every 5a starts ``, {time}, {date}, {elapsed}, ``
  [cases A, B, F, I, O].
  A row therefore ends at the next 5a, not at its 1a [case A: 6b after the 1a lands in the same row].
* 1a, short items: print nothing [case H]. Several 1a in a minute: nothing [case G].
* ff (EOD): ``[ EOD ]`` right after the current text, newline, then the run ends (later records are not
  read) [cases C, D, J, N].
* End: ``Ready to Close Data File`` right after the current text, newline, blank line. The last row is
  thus "partial" in oracle_parse terms when the file ends inside a minute [corpus; case E].
* The 5a fields are printed from fixed offsets (Pascal string[10], word, string[8], string[7]); only
  minute headers of len 37 with field widths 10/8/7 render as below [case M]. ``hawk.writer`` refuses
  others unless ``allow_invalid``.

SPECT2 (``spect2 fmt sdate stime edate etime file``; v2 only):
* Each BOD prints a blank line and ``*Power On*`` [corpus; case two_bod].
* 5a: key = (yy, month, dd, hh, mm) of its date and time (seconds ignored; two-digit year compared as
  00..99). key > end: the run stops at once. key >= start: prints ``DDMMMYY HH:MM`` and arms the minute.
  Otherwise the minute is skipped (not armed) [cases unordered, before_after, months].
* 1a: accumulated only if the current minute is armed, which disarms it: one 1a per in-window 5a; a 1a
  before any 5a is ignored [cases two_1a, 1a_before_5a, no_1a_mid].
* ff: ``[ EOD ]`` and the run ends [case eod].
* End: blank, ``Ready to Close Data File``, ``Accumulated N minutes  of data`` (N = 1a accumulated), blank,
  then the spectra: ``l`` 8 counts per line (%9d), hi 256 then lo 1024; ``t`` a table with
  low-gain channel j as "j to j+1" (integers, RE_NOTES.md §3) and high-gain channel i as i*0.1 edges.
"""

from __future__ import annotations

from dataclasses import dataclass, field

from . import model as m

HWK2DAT_BANNER = "Program HawkData Version 2.0 01Jul03"
HWK2DAT_HEADERS = (
    ",Local, Local, Elapsed, High   , Units, HV     , Units    , Temp., Temp., GPS    ,     GPS, GPS , GPS ,"
    " GPS      , North, GPS     , East,  GPS    , Units, Error, Total      , Gamma Counts, Total, Dose,"
    " Gamma Dose, Units     , Total    , Units   , Q     , DeadTime , Cal Status, Estimated, Counts, Cal. Adj.,"
    "  Cal Status, Estimated, Counts, Cal. Adj.",
    ",Time,   Date,    Time, Voltage, Volts, Current, microAmps, Inside, Units, Status1, Status2, Time, Date,"
    " Latitude, South, Longitude, West, Altitude, meter, Codes, Counts (cpm), < cutoff , Dose , Units,"
    " < cutoff, Gamma Dose, Dose Equ., Dose Equ., Factor, Correction, mPeak    , mPeak , mPeak , mPeak ,"
    " cPeak , cPeak , cPeak , cPeak",
)
CLOSE = "Ready to Close Data File"
EOD = "[ EOD ]"

SPECT2_BANNER = "Program SPECT2 10Dec04 Version 2.01"
SPECT2_HI_HEADER = "Magnified Spectrum 0 to  25.50 keV/um @ 0.1000 keV/um"
SPECT2_LO_HEADER = "Spectrum 0 to 1024 keV/um @ 1.5 keV/um"
SPECT2_TABLE_HEADER = (
    "Table of Accumulated Spectrum",
    "--------------------------------|----------------------------",
    " Lo-Gain Data                   |    Hi-Gain Data            ",
    " Chn#   keV/um           Counts |    Chn#  keV/um      Counts",
    "--------------------------------|----------------------------",
)
MONTHS = ("JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC")


def _kind(r: m.Record, version: int) -> str | None:
    return m.kind_name(r.tag, version)


# ---- HWK2DAT -------------------------------------------------------------------------------------

def hwk2dat_text(f: m.File, name: str = "INPUT.DAT") -> str:
    """HWK2DAT stdout for ``f`` (v2), decoded as by ``validation.oracle.run``."""
    if f.version != 2:
        raise ValueError("HWK2DAT output is modelled for v2 files only")
    out = [HWK2DAT_BANNER, "\n\n=> Open Data File for read mode\n",
           f"=> attempting to open Data File ={name}\n", "--- Display All Data in File \n"]
    seen_5a = False
    for r in f.records:
        k = _kind(r, 2)
        if k == "bod":
            out.append(f"[BOD  ] {r.payload.time} {r.payload.date},  RunId ${r.run_id:02X}\n"
                       " *** Version 2.0 Data File Ok ***\n")
        elif k == "text":
            if not seen_5a:
                out.append(f"[TEXT ] {r.payload.value}\n")
        elif k in ("row_text", "gps_text"):
            out.append(r.payload.value)
        elif k == "minute_header":
            out.append("\n")
            if not seen_5a:
                out.append(HWK2DAT_HEADERS[0] + "\n" + HWK2DAT_HEADERS[1] + "\n")
                seen_5a = True
            p = r.payload
            out.append(f", {p.time}, {p.date}, {p.elapsed}, ")
        elif k == "eod":
            out.append(EOD + "\n")
            break
    out.append(CLOSE + "\n\n")
    return "".join(out)


# ---- SPECT2 --------------------------------------------------------------------------------------

def _date_key(date: str) -> tuple[int, int, int]:
    d = date.upper()
    return int(d[5:7]), MONTHS.index(d[2:5]) + 1, int(d[0:2])


def _key(date: str, hhmm: str) -> tuple[int, ...]:
    return _date_key(date) + (int(hhmm[0:2]), int(hhmm[3:5]))


@dataclass
class Spect2Result:
    lines: list[str] = field(default_factory=list)   # "*Power On*", minute lines, "[ EOD ]" in order
    minutes: list[str] = field(default_factory=list)
    events: list[str] = field(default_factory=list)
    accumulated: int = 0
    hi: list[int] = field(default_factory=lambda: [0] * m.N_HI)
    lo: list[int] = field(default_factory=lambda: [0] * m.N_LO)
    eod: bool = False


def spect2(f: m.File, sdate: str, stime: str, edate: str, etime: str) -> Spect2Result:
    """What SPECT2 accumulates and lists for the window [sdate stime, edate etime] (rules in module doc)."""
    if f.version != 2:
        raise ValueError("SPECT2 output is modelled for v2 files only")
    start, end = _key(sdate, stime), _key(edate, etime)
    res = Spect2Result()
    armed = False
    for r in f.records:
        k = _kind(r, 2)
        if k == "bod":
            res.lines += ["", "*Power On*"]
            res.events.append("*Power On*")
        elif k == "minute_header":
            p = r.payload
            key = _key(p.date, p.time)
            if key > end:
                break
            armed = key >= start
            if armed:
                line = f"{p.date} {p.time[:5]}"
                res.lines.append(line)
                res.minutes.append(line)
        elif k == "spectrum" and armed:
            armed = False
            res.accumulated += 1
            s = r.payload
            res.hi = [a + b for a, b in zip(res.hi, s.hi)]
            res.lo = [a + b for a, b in zip(res.lo, s.lo)]
        elif k == "eod":
            res.lines.append(EOD)
            res.eod = True
            break
    return res


def _rows8(counts: list[int]) -> list[str]:
    return ["".join(f"{c:9d}" for c in counts[i:i + 8]) for i in range(0, len(counts), 8)]


def spect2_text(f: m.File, fmt: str, sdate: str, stime: str, edate: str, etime: str,
                name: str = "INPUT.DAT") -> str:
    """SPECT2 stdout for ``spect2 fmt sdate stime edate etime name`` (fmt "l" or "t")."""
    res = spect2(f, sdate, stime, edate, etime)
    out = [SPECT2_BANNER, f"File : {name}",
           f"spect2 {sdate.upper()} {stime} {edate.upper()} {etime} {name.lower()}",
           "Accumulating Spectrum .... please wait... ", ""]
    out += res.lines
    out += ["", CLOSE, f"Accumulated {res.accumulated} minutes  of data", ""]
    if fmt == "l":
        out += [SPECT2_HI_HEADER, *_rows8(res.hi), "", SPECT2_LO_HEADER, *_rows8(res.lo), ""]
    elif fmt == "t":
        out += list(SPECT2_TABLE_HEADER)
        for j in range(m.N_LO):
            line = f"{j:4d}    {j:4d} to {j + 1:4d} {res.lo[j]:10d}"
            if j < m.N_HI:
                line += f" | {j:4d} {j * 0.1:6.3f} to {(j + 1) * 0.1:6.3f} {res.hi[j]:10d}"
            out.append(line)
    else:
        raise ValueError(f"format {fmt!r} (l or t)")
    return "\n".join(out) + "\n"

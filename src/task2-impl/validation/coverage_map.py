"""Address map of the oracle's parse routines, for level-5 coverage (see docs/coverage.md).

Addresses are **image offsets**: offset into the EXE load image (file offset minus the MZ header size),
equal to linear address minus (PSP segment + 0x10) * 16 at run time. They are the same in every run.

Each routine is ``R(name, role, entry, end, instructions, branches)``:
- ``[entry, end)`` is the routine's code range; ``instructions`` is the number of instructions reachable
  from ``entry`` by recursive descent (Turbo Pascal keeps string constants between routines, so the
  range is not all code; executed addresses only ever fall on instructions).
- ``branches`` maps the address of each conditional jump (Jcc / LOOPcc / JCXZ) to
  ``(taken_when, why, ref)``: when the jump is taken, how the branch is explained, and where.

``why`` is one of
- ``spec``: the condition is a property of the format that ``spec/hawk2.ksy`` (or ``spec/RE_NOTES.md``)
  states; ``ref`` names the element.
- ``gap``: the condition depends on the file but the spec does not state it (``ref`` says what is missing).
- ``tool``: depends only on the command line, the SPECT2 time window or printing state, not on the format.
- ``infeasible``: no input file can take this side (``ref`` gives the reason).

The table was derived by reading only these routines (EU Software Directive 2009/24/EC Art. 6); the
listings stay outside the repository. Only addresses and the meaning of each condition are recorded here.
"""

from __future__ import annotations

from typing import NamedTuple


class R(NamedTuple):
    name: str
    role: str          # loop | handler | decode | io
    entry: int
    end: int
    instructions: int
    branches: dict[int, tuple[str, str, str]]


_EOF = "RE_NOTES §1 step 1: EOF at any point ends the loop silently; hawk2.ksy records: repeat eos"


def _loop(eof0, eof_tag, short, eof_hdr, dispatch, eod, stop):
    """The record loop is the same in both tools; only the addresses differ."""
    b = {eof0: ("not EOF before the tag (continue)", "spec", _EOF),
         eof_tag: ("not EOF after the tag byte (else the record is dropped)", "spec", _EOF)}
    for a, t in zip(short, ("aa", "9a", "4a")):
        b[a] = (f"tag == 0x{t}: short item", "spec", "hawk2.ksy record.body / is_short")
    b[short[3]] = ("tag != 0x3a: long record (read run_id, seq, len)", "spec", "hawk2.ksy record.body / is_short")
    for a, f in zip(eof_hdr, ("run_id", "seq", "len low byte", "len high byte")):
        b[a] = (f"not EOF after {f} (else the record is dropped)", "spec", _EOF)
    for a, t in zip(dispatch, ("0a", "5a", "aa", "9a", "4a", "3a", "1a", "ea", "6a", "6b")):
        b[a] = (f"tag != 0x{t} (dispatch)", "spec", "hawk2.ksy enum rec_type")
    b[eod] = ("tag != 0xff: unknown tag -> 'Bad Record Type found' and stop", "spec",
              "hawk2.ksy enum rec_type (eod layout unverified)")
    b[stop] = ("stop flag set (EOD or bad tag)", "spec", "hawk2.ksy enum rec_type")
    return b


_CLAMP_REF = "hawk2.ksy spectrum has no maximum record length; widest possible 1a record is 5449 B"


def _spectrum(clamp, hi, hi_end, lo, lo_end, over):
    b = {clamp: (f"record len <= 5446 (fits the read buffer); else {over}", "gap", _CLAMP_REF)}
    for (a1, a2, a3), gain, end, n in ((hi, "high", hi_end, 255), (lo, "low", lo_end, 1023)):
        b[a1] = (f"{gain}-gain channel width code != 0", "spec", "hawk2.ksy channel.code / value")
        b[a2] = (f"{gain}-gain channel width code != 1", "spec", "hawk2.ksy channel.code / value")
        b[a3] = (f"{gain}-gain channel width code != 2 (code 3: u4)", "spec", "hawk2.ksy channel.code / value")
        b[end] = (f"{gain}-gain channel index == {n} (loop end)", "spec", "hawk2.ksy spectrum.channels")
    return b


_PSTR = "hawk2.ksy pstr (u1 length + chars)"

MAP: dict[str, dict] = {
    "hwk2dat": {"exe": "HWK2DAT.EXE",
                "sha256": "f60f1f269f985957865a397544cdf78101ac02adfcd4c2708e5577b1e63e23e3",
                "routines": [
        R("record_loop", "loop", 0x0a4f, 0x0c76, 236, _loop(
            0x0a66, 0x0a8e, (0x0a97, 0x0a9d, 0x0aa3, 0x0aa9), (0x0af2, 0x0b1a, 0x0b42, 0x0b6a),
            (0x0ba6, 0x0bb3, 0x0bc0, 0x0bca, 0x0bd4, 0x0bde, 0x0be8, 0x0bf4, 0x0c00, 0x0c0c), 0x0c18, 0x0c6d)),
        R("bod_0a", "handler", 0x0075, 0x0191, 114, {
            0x0116: ("BOD len != 25 -> 'not version 2.0'", "spec", "hawk2.ksy bod doc (len must be 25)"),
            0x011d: ("byte 24 of the BOD != 2 -> 'not version 2.0'", "spec", "hawk2.ksy bod.version valid: 2"),
        }),
        R("minute_5a", "handler", 0x0444, 0x05d8, 168, {
            0x0465: ("first minute header: print the column header row once, switch to the data section",
                     "tool", "printing state; RE_NOTES §6 flag [0xd0]"),
        }),
        R("text_ea", "handler", 0x05e1, 0x069f, 70, {
            0x0602: ("still in the header section: print the TEXT", "tool",
                     "RE_NOTES §2: TEXT is silent inside the data section"),
            0x061d: ("pstr length == 0: copy loop skipped", "spec", _PSTR),
            0x066a: ("more pstr characters to copy", "spec", _PSTR),
        }),
        R("text_6a_6b", "handler", 0x069f, 0x073e, 59, {
            0x06d1: ("pstr length == 0: copy loop skipped", "spec", _PSTR),
            0x071e: ("more pstr characters to copy", "spec", _PSTR),
        }),
        R("short_item", "handler", 0x0750, 0x07d8, 56, {
            0x07a2: ("tag == 0xaa: label [DOS2]", "spec", "hawk2.ksy short_item doc (labels; nothing printed)"),
            0x07a8: ("tag != 0x9a: label [DOSEQ2]", "spec", "hawk2.ksy short_item doc (labels; nothing printed)"),
        }),
        R("spectrum_1a", "handler", 0x07d8, 0x0a2a, 194, _spectrum(
            0x07e4, (0x087b, 0x0894, 0x08b6), 0x0912, (0x0988, 0x09a1, 0x09c3), 0x0a1f,
            "5446 bytes are decoded and the rest is framed as the next record")),
        R("read_block", "io", 0x0f10, 0x0f32, 17, {}),
        R("open_file", "io", 0x0d3c, 0x0e54, 115, {
            0x0d62: ("exactly one argument", "tool", "command line ('Need to include data file name')"),
            0x0dde: ("file opened", "tool", "file system ('Cannot Open file')"),
        }),
        R("dose_decode", "decode", 0x1480, 0x1515, 49, {}),
    ]},
    "spect2": {"exe": "SPECT2.EXE",
               "sha256": "9c9991de22c11d642e955147050f9a0452b6a55333c8d64b021970e9a2319338",
               "routines": [
        R("record_loop", "loop", 0x12b7, 0x14e5, 238, {**_loop(
            0x12ce, 0x12f6, (0x12ff, 0x1305, 0x130b, 0x1311), (0x135a, 0x1382, 0x13aa, 0x13d2),
            (0x140e, 0x141b, 0x1428, 0x1432, 0x143c, 0x1446, 0x1450, 0x145c, 0x1468, 0x1474), 0x1480, 0x14d5),
            0x14dc: ("a minute after the window end was seen: stop", "tool", "SPECT2 time window")}),
        R("bod_0a", "handler", 0x0d6e, 0x0e1b, 70, {
            0x0db7: ("len argument != the len field read back into the buffer: only for 1 <= len <= 4, "
                     "where the read stops before the len field", "spec",
                     "hawk2.ksy record len counts the 7-byte header, so len < 7 is malformed; "
                     "both sides end in 'not version 2'"),
            0x0dbe: ("byte 24 of the BOD != 2 -> 'not version 2'", "spec", "hawk2.ksy bod.version valid: 2"),
        }),
        R("minute_5a", "handler", 0x0e1d, 0x0f42, 127, {
            0x0ecb: ("minute outside the window (not listed, spectrum not accumulated)", "tool", "SPECT2 time window"),
            0x0f35: ("minute not after the window end", "tool", "SPECT2 time window"),
        }),
        R("month_index", "decode", 0x0071, 0x0455, 413, {
            a: (f"month != {m}", "spec", "hawk2.ksy minute_header.date 'DDMMMYY'")
            for a, m in zip((0x00f1, 0x0130, 0x016f, 0x01ae, 0x01ed, 0x022c, 0x026b, 0x02aa, 0x02e9, 0x0328,
                             0x0367, 0x03a5),
                            ("JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV",
                             "DEC (unknown month -> '??')"))
        }),
        R("minute_in_window", "decode", 0x0455, 0x058f, 132, {
            0x0565: ("minute before the window start", "tool", "SPECT2 time window"),
            0x0578: ("minute after the window end", "tool", "SPECT2 time window"),
        }),
        R("minute_past_end", "decode", 0x058f, 0x06b6, 124, {
            0x069f: ("minute not after the window end", "tool", "SPECT2 time window"),
        }),
        R("skip_text", "handler", 0x0f42, 0x0f64, 15, {}),
        R("skip_short", "handler", 0x0f64, 0x0f84, 16, {}),
        R("spectrum_1a", "handler", 0x0f84, 0x1292, 257, {**_spectrum(
            0x0f90, (0x104c, 0x1065, 0x1087), 0x10e3, (0x1159, 0x1172, 0x1194), 0x11f0,
            "the minute is not accumulated and framing continues after the whole record"),
            0x11fa: ("the preceding minute header was in the window: accumulate", "tool", "SPECT2 time window"),
            0x1248: ("low-gain accumulate index != 1023", "tool", "accumulation loop over the decoded spectrum"),
            0x128a: ("high-gain accumulate index != 255", "tool", "accumulation loop over the decoded spectrum")}),
        R("read_block", "io", 0x1f20, 0x1f42, 17, {}),
        R("open_file", "io", 0x154b, 0x1611, 80, {
            0x155a: ("exactly six arguments", "infeasible",
                     "main prints the usage text and stops before open_file for any other count "
                     "(checked with 0, 4 and 7 arguments)"),
            0x15a8: ("file opened", "tool", "file system ('Cannot Open file')"),
        }),
    ]},
}

WHY = ("spec", "gap", "tool", "infeasible")

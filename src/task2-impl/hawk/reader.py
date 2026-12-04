"""Reader: the Kaitai parsers generated from spec/hawk2.ksy and spec/hawk1.ksy (``hawk._gen``),
wrapped into the typed values of ``hawk.model``.

Kaitai parses the structure. This module adds what Kaitai cannot express and the spec asks a decoder
to check ("format" problems, see ``hawk.checks.format_problems``): long-record checksums, payload bytes
left unparsed inside ``len``, ``len_values`` of spectra, tags outside ``rec_type``, and the BOD position.
``strict=True`` (default) raises ``HawkFormatError`` on any of them; ``strict=False`` returns the file
with the problems in ``ParseResult.problems`` (the bytes still round-trip through ``hawk.writer``).
Structural errors (EOF inside a record, BOD version, non-ASCII text, ``len`` < 7) always raise.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

from . import model as m


class HawkFormatError(ValueError):
    def __init__(self, msg: str, offset: int | None = None):
        super().__init__(msg if offset is None else f"{msg} (at offset {offset})")
        self.offset = offset


def _kaitai(version: int):
    try:
        from ._gen import hawk1, hawk2
    except ImportError as e:  # pragma: no cover - kaitaistruct missing
        raise ImportError("hawk needs the Kaitai runtime: kaitaistruct==0.11") from e
    return hawk2.Hawk2 if version == 2 else hawk1.Hawk1


def _as_bytes(src: bytes | bytearray | memoryview | str | os.PathLike) -> bytes:
    if isinstance(src, (bytes, bytearray, memoryview)):
        return bytes(src)
    return Path(src).read_bytes()


def detect_version(data: bytes) -> int:
    """1 or 2, from the first BOD found by walking the shared framing: len 25 is v2 (version byte),
    any other len is v1. Without a BOD: 1 if a 0xba record occurs before any 0x1a, else 2."""
    pos, n = 0, len(data)
    while pos < n:
        tag = data[pos]
        if tag in m.SHORT_TAGS:
            pos += 3
            continue
        if pos + 5 > n:
            break
        ln = data[pos + 3] | data[pos + 4] << 8
        if tag == 0x0A:
            return 2 if ln == 25 else 1
        if tag == 0xBA:
            return 1
        if tag == 0x1A:
            return 2
        if ln < m.HEADER_LEN:
            break
        pos += ln
    return 2


def checksum(rec: bytes) -> int:
    """Long-record checksum: sum of all record bytes except bytes 5..6, & 0xffff."""
    return (sum(rec) - rec[5] - rec[6]) & 0xFFFF


@dataclass
class ParseResult:
    file: m.File
    problems: list[str]


def _pstr(p) -> str:
    return p.value


def _payload(tag: int, version: int, body):
    kind = m.kind_name(tag, version)
    p = body.payload
    if kind in ("text", "row_text", "gps_text"):
        return m.Text(_pstr(p)), p._io
    if kind == "bod":
        return m.Bod(_pstr(p.time), _pstr(p.date), p.version if version == 2 else None), p._io
    if kind == "minute_header":
        return m.MinuteHeader(_pstr(p.elapsed), p.unknown, _pstr(p.time), _pstr(p.date)), p._io
    if kind == "spectrum":
        codes = m.width_map_to_codes(p.width_map)
        counts = tuple(c.value if code else 0 for c, code in zip(p.channels, codes))
        return m.Spectrum(codes, counts, p.len_values), p._io
    return m.Raw(bytes(p)), None


def read(src, *, version: int | None = None, strict: bool = True) -> ParseResult:
    """Parse and return the file plus the list of format problems (see module doc)."""
    data = _as_bytes(src)
    if version is None:
        version = detect_version(data)
    if version not in (1, 2):
        raise ValueError(f"version must be 1 or 2, not {version!r}")
    cls = _kaitai(version)
    from kaitaistruct import KaitaiStream, BytesIO

    k = cls(KaitaiStream(BytesIO(data)))
    try:
        k._read()
    except Exception as e:  # noqa: BLE001 - any Kaitai/decoding error is a format error
        done = sum(3 if r.tag in m.SHORT_TAGS else r.body.len for r in k.records[:-1]) if k.records else 0
        raise HawkFormatError(f"v{version}: {type(e).__name__}: {e}", done) from None

    records: list[m.Record] = []
    pos = 0
    for r in k.records:
        tag = int(r.tag)
        if tag in m.SHORT_TAGS:
            records.append(m.ShortItem(tag, r.body.raw, offset=pos))
            pos += 3
            continue
        b = r.body
        payload, pio = _payload(tag, version, b)
        extra = b""
        if pio is not None and not pio.is_eof():
            extra = bytes(pio.read_bytes_full())
        records.append(m.LongRecord(tag, b.run_id, b.seq_no, b.len, b.checksum, payload, extra, offset=pos))
        pos += b.len
    f = m.File(version, tuple(records))

    from .checks import format_problems
    problems = format_problems(f, data)
    if strict and problems:
        raise HawkFormatError(f"v{version}: {problems[0]}" + (f" (+{len(problems) - 1} more)" if len(problems) > 1 else ""))
    return ParseResult(f, problems)


def parse(src, *, version: int | None = None, strict: bool = True) -> m.File:
    """Parse a HAWK file (bytes or path). ``version``: 1, 2 or None (detect)."""
    return read(src, version=version, strict=strict).file

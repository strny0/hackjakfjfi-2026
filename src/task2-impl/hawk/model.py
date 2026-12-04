"""Typed, immutable values of a HAWK v1/v2 file, independent of the Kaitai object tree.

A file is a flat list of records (spec/hawk2.ksy, spec/hawk1.ksy):

* ``ShortItem``: 3 bytes, tag (aa, 9a, 4a, 3a) + u2 ``raw`` (4-s dose sample).
* ``LongRecord``: 7-byte header [tag][run_id][seq_no][len u2][checksum u2], then the payload
  (``Bod``, ``Text``, ``MinuteHeader``, ``Spectrum`` or ``Raw``), then ``extra``: bytes inside
  ``len`` that the payload type does not consume. The spec has no such bytes; the strict reader
  rejects them and the lenient reader keeps them so that every file round-trips.

Equality ignores ``offset`` (where the record was read), so records built by ``hawk.writer`` compare
equal to the same records read back from bytes.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import IntEnum
from typing import Union

N_HI = 256
N_LO = 1024
N_CHANNELS = N_HI + N_LO          # 1280
N_WIDTH_WORDS = N_CHANNELS // 8   # 160
HEADER_LEN = 7                    # long-record header
SPECTRUM_FIXED = 320 + 2          # width map + len_values
TOOL_SPECTRUM_LIMIT = 5446        # largest 1a record both vendor tools read (spec/hawk2.ksy spectrum doc)
CODE_BYTES = (0, 1, 2, 4)         # value bytes per width code 0..3
CODE_MAX = (0, 0xFF, 0xFFFF, 0xFFFFFFFF)


class Tag(IntEnum):
    """``enums.rec_type`` of both specs (``spectrum`` is 0x1a in v2, 0xba in v1)."""
    bod = 0x0A
    text = 0xEA
    minute_header = 0x5A
    row_text = 0x6B
    gps_text = 0x6A
    spectrum = 0x1A
    spectrum_v1 = 0xBA
    dose_sample_a = 0xAA
    dose_sample_b = 0x9A
    doseq_sample_a = 0x4A
    doseq_sample_b = 0x3A
    eod = 0xFF


SHORT_TAGS = frozenset({0xAA, 0x9A, 0x4A, 0x3A})
TEXT_TAGS = frozenset({0xEA, 0x6B, 0x6A})


def spectrum_tag(version: int) -> int:
    return 0x1A if version == 2 else 0xBA


def kind_name(tag: int, version: int = 2) -> str | None:
    """Enum member name of ``tag`` in the spec of ``version`` (None if the spec has none)."""
    if tag == spectrum_tag(version):
        return "spectrum"
    if tag in (0x1A, 0xBA):
        return None
    try:
        return Tag(tag).name
    except ValueError:
        return None


@dataclass(frozen=True)
class Bod:
    time: str
    date: str
    version: int | None = 2   # v2: u1, must be 2; v1: no version byte (None)


@dataclass(frozen=True)
class Text:
    """A pstr filling the payload (tags ea, 6b, 6a). Length byte = len(value)."""
    value: str


@dataclass(frozen=True)
class MinuteHeader:
    elapsed: str
    unknown: int
    time: str
    date: str


@dataclass(frozen=True)
class Spectrum:
    """1280 channel counts with the 2-bit width code of each channel (0: count 0, no bytes;
    1: u1; 2: u2; 3: u4) and the stored ``len_values``. Build with ``hawk.writer.spectrum``."""
    codes: tuple[int, ...]     # 1280 width codes
    counts: tuple[int, ...]    # 1280 counts
    len_values: int

    @property
    def hi(self) -> tuple[int, ...]:
        return self.counts[:N_HI]

    @property
    def lo(self) -> tuple[int, ...]:
        return self.counts[N_HI:]

    @property
    def width_map(self) -> tuple[int, ...]:
        return codes_to_width_map(self.codes)

    @property
    def value_bytes(self) -> int:
        """Number of value bytes the width map implies."""
        return sum(CODE_BYTES[c] for c in self.codes)


@dataclass(frozen=True)
class Raw:
    """Payload of a record type with no payload layout in the spec (eod, unknown tags)."""
    data: bytes


Payload = Union[Bod, Text, MinuteHeader, Spectrum, Raw]


@dataclass(frozen=True)
class ShortItem:
    tag: int
    raw: int
    offset: int | None = field(default=None, compare=False)

    is_short = True

    @property
    def decade(self) -> int:
        return self.raw >> 11

    @property
    def mantissa(self) -> int:
        return self.raw & 0x7FF

    @property
    def log10_dose_gy(self) -> float:
        return self.decade + self.mantissa / 2048.0 - 15

    @property
    def dose_gy(self) -> float:
        return 10.0 ** self.log10_dose_gy

    @property
    def size(self) -> int:
        return 3


@dataclass(frozen=True)
class LongRecord:
    tag: int
    run_id: int
    seq_no: int
    len: int
    checksum: int
    payload: Payload
    extra: bytes = b""
    offset: int | None = field(default=None, compare=False)

    is_short = False

    @property
    def size(self) -> int:
        return self.len


Record = Union[ShortItem, LongRecord]


@dataclass(frozen=True)
class File:
    version: int                 # 1 or 2
    records: tuple[Record, ...]

    def __iter__(self):
        return iter(self.records)

    def __len__(self) -> int:
        return len(self.records)

    @property
    def long_records(self) -> list[LongRecord]:
        return [r for r in self.records if not r.is_short]

    @property
    def short_items(self) -> list[ShortItem]:
        return [r for r in self.records if r.is_short]

    def of_kind(self, kind: str) -> list[Record]:
        return [r for r in self.records if kind_name(r.tag, self.version) == kind]

    @property
    def spectra(self) -> list[LongRecord]:
        return self.of_kind("spectrum")

    def minutes(self) -> list[Minute]:
        """Records grouped by minute: each group starts at a minute header (5a) and runs to the
        next one. Records before the first 5a are not part of any minute."""
        out: list[Minute] = []
        for r in self.records:
            if kind_name(r.tag, self.version) == "minute_header":
                out.append(Minute(r, []))
            elif out:
                out[-1].records.append(r)
        return out


@dataclass
class Minute:
    header: LongRecord
    records: list[Record]

    def of_kind(self, kind: str, version: int = 2) -> list[Record]:
        return [r for r in self.records if kind_name(r.tag, version) == kind]


def code_at(width_map: tuple[int, ...] | list[int], index: int) -> int:
    """Width code of channel ``index`` (spec: channel.code)."""
    return (width_map[index // 8] >> (14 - 2 * (index % 8))) & 3


def width_map_to_codes(width_map) -> tuple[int, ...]:
    return tuple(code_at(width_map, i) for i in range(N_CHANNELS))


def codes_to_width_map(codes) -> tuple[int, ...]:
    words = []
    for j in range(N_WIDTH_WORDS):
        w = 0
        for k in range(8):
            w |= (codes[8 * j + k] & 3) << (14 - 2 * k)
        words.append(w)
    return tuple(words)


def y_low_kev_um(index: int, version: int = 2) -> float:
    """Lower bin edge (spec: channel.y_low_kev_um); low-gain width 1.5 (v2) or 1.0 (v1)."""
    return index * 0.1 if index < N_HI else (index - N_HI) * bin_width_kev_um(index, version)


def bin_width_kev_um(index: int, version: int = 2) -> float:
    return 0.1 if index < N_HI else (1.5 if version == 2 else 1.0)

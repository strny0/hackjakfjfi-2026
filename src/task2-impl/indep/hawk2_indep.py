"""Independent plain-Python reader for HAWK TEPC v2 binary data files.

Written directly from the specification documents (`spec/hawk2.ksy` and
`spec/RE_NOTES.md`) using only the Python standard library.
"""

from __future__ import annotations

from dataclasses import dataclass
from enum import IntEnum
from pathlib import Path
import struct
from typing import Union


LONG_HEADER_SIZE = 7
SHORT_ITEM_SIZE = 3
BOD_RECORD_LEN = 25
BOD_VERSION = 2
SPECTRUM_WIDTH_MAP_WORDS = 160
SPECTRUM_WIDTH_MAP_BYTES = SPECTRUM_WIDTH_MAP_WORDS * 2
SPECTRUM_HEADER_BYTES = SPECTRUM_WIDTH_MAP_BYTES + 2  # 320 + 2 = 322
SPECTRUM_HIGH_GAIN_CHANNELS = 256
# Bin widths in keV/um (hawk2.ksy channel.bin_width_kev_um). Low gain 1.5 is 'consistent'
# (instrument Q-table text), not oracle-confirmed; SPECT2's t-table labels are the channel index.
HIGH_GAIN_BIN_WIDTH_KEV_UM = 0.1
LOW_GAIN_BIN_WIDTH_KEV_UM = 1.5
SPECTRUM_LOW_GAIN_CHANNELS = 1024
SPECTRUM_TOTAL_CHANNELS = SPECTRUM_HIGH_GAIN_CHANNELS + SPECTRUM_LOW_GAIN_CHANNELS  # 1280


class Hawk2FormatError(ValueError):
    """Raised when a HAWK v2 binary stream is malformed or violates the spec."""

    def __init__(self, message: str, *, offset: int | None = None) -> None:
        self.offset = offset
        full_message = f"offset {offset} (0x{offset:x}): {message}" if offset is not None else message
        super().__init__(full_message)


class RecType(IntEnum):
    """Record tags defined in `enums.rec_type` of `hawk2.ksy`."""

    BOD = 0x0A
    TEXT = 0xEA
    MINUTE_HEADER = 0x5A
    ROW_TEXT = 0x6B
    GPS_TEXT = 0x6A
    SPECTRUM = 0x1A
    DOSE_SAMPLE_A = 0xAA
    DOSE_SAMPLE_B = 0x9A
    DOSEQ_SAMPLE_A = 0x4A
    DOSEQ_SAMPLE_B = 0x3A
    EOD = 0xFF

    @property
    def spec_name(self) -> str:
        """Exact enum member name from `hawk2.ksy`."""
        return self.name.lower()


SHORT_ITEM_TAGS: frozenset[RecType] = frozenset(
    {
        RecType.DOSE_SAMPLE_A,
        RecType.DOSE_SAMPLE_B,
        RecType.DOSEQ_SAMPLE_A,
        RecType.DOSEQ_SAMPLE_B,
    }
)


@dataclass(frozen=True)
class Pstr:
    """Turbo Pascal short string (`pstr` in `hawk2.ksy`): u1 length + ASCII bytes."""

    len: int
    value: str


@dataclass(frozen=True)
class ShortItem:
    """3-byte 4-second dose / dose-equivalent sample (`short_item` in `hawk2.ksy`)."""

    raw: int

    @property
    def decade(self) -> int:
        return self.raw >> 11

    @property
    def mantissa(self) -> int:
        return self.raw & 0x7FF

    @property
    def log10_dose_gy(self) -> float:
        return self.decade + self.mantissa / 2048.0 - 15.0

    @property
    def dose_gy(self) -> float:
        return 10.0 ** self.log10_dose_gy


@dataclass(frozen=True)
class Bod:
    """Beginning-of-data payload (`bod` in `hawk2.ksy`, tag 0x0a)."""

    time: Pstr
    date: Pstr
    version: int


@dataclass(frozen=True)
class MinuteHeader:
    """Minute header payload (`minute_header` in `hawk2.ksy`, tag 0x5a)."""

    elapsed: Pstr
    unknown: int
    time: Pstr
    date: Pstr


@dataclass(frozen=True)
class Spectrum:
    """One-minute pulse-height spectrum payload (`spectrum` in `hawk2.ksy`, tag 0x1a)."""

    width_map: tuple[int, ...]
    len_values: int
    channels: tuple[int, ...]

    @property
    def high_gain(self) -> tuple[int, ...]:
        """Channels 0..255 (0.1 keV/um per channel)."""
        return self.channels[:SPECTRUM_HIGH_GAIN_CHANNELS]

    @property
    def low_gain(self) -> tuple[int, ...]:
        """Channels 256..1279 (1.5 keV/um per channel from 0)."""
        return self.channels[SPECTRUM_HIGH_GAIN_CHANNELS:]

    def channel_code(self, index: int) -> int:
        """2-bit width code for channel `index` (0..1279)."""
        if not 0 <= index < SPECTRUM_TOTAL_CHANNELS:
            raise IndexError(f"channel index out of range: {index}")
        return (self.width_map[index >> 3] >> (14 - 2 * (index & 7))) & 0x3

    @staticmethod
    def channel_is_high_gain(index: int) -> bool:
        if not 0 <= index < SPECTRUM_TOTAL_CHANNELS:
            raise IndexError(f"channel index out of range: {index}")
        return index < SPECTRUM_HIGH_GAIN_CHANNELS

    @staticmethod
    def channel_y_low_kev_um(index: int) -> float:
        if not 0 <= index < SPECTRUM_TOTAL_CHANNELS:
            raise IndexError(f"channel index out of range: {index}")
        if index < SPECTRUM_HIGH_GAIN_CHANNELS:
            return index * HIGH_GAIN_BIN_WIDTH_KEV_UM
        return (index - SPECTRUM_HIGH_GAIN_CHANNELS) * LOW_GAIN_BIN_WIDTH_KEV_UM

    @staticmethod
    def channel_bin_width_kev_um(index: int) -> float:
        if not 0 <= index < SPECTRUM_TOTAL_CHANNELS:
            raise IndexError(f"channel index out of range: {index}")
        if index < SPECTRUM_HIGH_GAIN_CHANNELS:
            return HIGH_GAIN_BIN_WIDTH_KEV_UM
        return LOW_GAIN_BIN_WIDTH_KEV_UM


LongPayload = Union[Bod, Pstr, MinuteHeader, Spectrum]


@dataclass(frozen=True)
class LongRecord:
    """Long record body (`long_record` in `hawk2.ksy`)."""

    run_id: int
    seq_no: int
    len: int
    checksum: int
    payload: LongPayload


@dataclass(frozen=True)
class Record:
    """One record in a HAWK v2 stream (`record` in `hawk2.ksy`)."""

    offset: int
    size: int
    tag: RecType
    body: Union[ShortItem, LongRecord]

    @property
    def is_short(self) -> bool:
        return self.tag in SHORT_ITEM_TAGS

    @property
    def kind(self) -> str:
        return self.tag.spec_name


@dataclass(frozen=True)
class Hawk2File:
    """Parsed HAWK v2 file."""

    records: tuple[Record, ...]
    total_bytes: int


def compute_long_record_checksum(record_bytes: bytes | bytearray | memoryview) -> int:
    """Compute the 16-bit checksum for a long record.

    Per `hawk2.ksy` and `RE_NOTES.md`:
    `(sum of all record bytes except the two checksum bytes at offsets 5..6) & 0xffff`.
    """
    if len(record_bytes) < LONG_HEADER_SIZE:
        raise ValueError(f"long record must be at least {LONG_HEADER_SIZE} bytes, got {len(record_bytes)}")
    return (sum(record_bytes[:5]) + sum(record_bytes[7:])) & 0xFFFF


def _read_pstr(buf: memoryview, pos: int, *, record_offset: int, field_name: str) -> tuple[Pstr, int]:
    if pos + 1 > len(buf):
        raise Hawk2FormatError(
            f"truncated pstr length byte for '{field_name}'",
            offset=record_offset + LONG_HEADER_SIZE + pos,
        )
    str_len = buf[pos]
    pos += 1
    end = pos + str_len
    if end > len(buf):
        raise Hawk2FormatError(
            f"truncated pstr '{field_name}': expected {str_len} bytes, only {len(buf) - pos} available",
            offset=record_offset + LONG_HEADER_SIZE + pos,
        )
    raw_bytes = bytes(buf[pos:end])
    try:
        value = raw_bytes.decode("ascii")
    except UnicodeDecodeError as exc:
        raise Hawk2FormatError(
            f"non-ASCII byte in pstr '{field_name}': {exc}",
            offset=record_offset + LONG_HEADER_SIZE + pos + exc.start,
        ) from exc
    return Pstr(len=str_len, value=value), end


def _parse_bod(payload: memoryview, rec_len: int, record_offset: int) -> Bod:
    if rec_len != BOD_RECORD_LEN:
        raise Hawk2FormatError(
            f"invalid BOD record length: expected {BOD_RECORD_LEN}, got {rec_len}",
            offset=record_offset,
        )
    time_pstr, pos = _read_pstr(payload, 0, record_offset=record_offset, field_name="bod.time")
    date_pstr, pos = _read_pstr(payload, pos, record_offset=record_offset, field_name="bod.date")
    if pos + 1 > len(payload):
        raise Hawk2FormatError("truncated BOD version byte", offset=record_offset + LONG_HEADER_SIZE + pos)
    version = payload[pos]
    pos += 1
    if version != BOD_VERSION:
        raise Hawk2FormatError(
            f"unsupported BOD version: expected {BOD_VERSION}, got {version}",
            offset=record_offset + LONG_HEADER_SIZE + pos - 1,
        )
    if pos != len(payload):
        raise Hawk2FormatError(
            f"unexpected trailing bytes in BOD payload: consumed {pos} of {len(payload)}",
            offset=record_offset + LONG_HEADER_SIZE + pos,
        )
    return Bod(time=time_pstr, date=date_pstr, version=version)


def _parse_pstr_payload(payload: memoryview, record_offset: int, field_name: str) -> Pstr:
    pstr, pos = _read_pstr(payload, 0, record_offset=record_offset, field_name=field_name)
    if pos != len(payload):
        raise Hawk2FormatError(
            f"pstr '{field_name}' does not fill payload: len={pstr.len} (+1={pos}), payload={len(payload)}",
            offset=record_offset + LONG_HEADER_SIZE + pos,
        )
    return pstr


def _parse_minute_header(payload: memoryview, record_offset: int) -> MinuteHeader:
    elapsed, pos = _read_pstr(payload, 0, record_offset=record_offset, field_name="minute_header.elapsed")
    if pos + 2 > len(payload):
        raise Hawk2FormatError(
            "truncated minute_header.unknown u2 field",
            offset=record_offset + LONG_HEADER_SIZE + pos,
        )
    (unknown,) = struct.unpack_from("<H", payload, pos)
    pos += 2
    time_pstr, pos = _read_pstr(payload, pos, record_offset=record_offset, field_name="minute_header.time")
    date_pstr, pos = _read_pstr(payload, pos, record_offset=record_offset, field_name="minute_header.date")
    if pos != len(payload):
        raise Hawk2FormatError(
            f"unexpected trailing bytes in minute_header payload: consumed {pos} of {len(payload)}",
            offset=record_offset + LONG_HEADER_SIZE + pos,
        )
    return MinuteHeader(elapsed=elapsed, unknown=unknown, time=time_pstr, date=date_pstr)


def _parse_spectrum(payload: memoryview, record_offset: int) -> Spectrum:
    if len(payload) < SPECTRUM_HEADER_BYTES:
        raise Hawk2FormatError(
            f"truncated spectrum payload: need at least {SPECTRUM_HEADER_BYTES} bytes, got {len(payload)}",
            offset=record_offset,
        )
    width_map = struct.unpack_from("<160H", payload, 0)
    (len_values,) = struct.unpack_from("<H", payload, SPECTRUM_WIDTH_MAP_BYTES)
    expected_len_values = len(payload) - SPECTRUM_HEADER_BYTES
    if len_values != expected_len_values:
        raise Hawk2FormatError(
            f"spectrum len_values mismatch: field says {len_values}, payload has {expected_len_values} value bytes",
            offset=record_offset + LONG_HEADER_SIZE + SPECTRUM_WIDTH_MAP_BYTES,
        )

    channels: list[int] = [0] * SPECTRUM_TOTAL_CHANNELS
    pos = SPECTRUM_HEADER_BYTES
    payload_len = len(payload)

    for word_idx, word in enumerate(width_map):
        base_ch = word_idx << 3
        if word == 0:
            continue
        for k in range(8):
            code = (word >> (14 - 2 * k)) & 0x3
            if code == 0:
                continue
            elif code == 1:
                if pos + 1 > payload_len:
                    raise Hawk2FormatError(
                        f"truncated spectrum channel {base_ch + k} (code=1, need 1 byte)",
                        offset=record_offset + LONG_HEADER_SIZE + pos,
                    )
                channels[base_ch + k] = payload[pos]
                pos += 1
            elif code == 2:
                if pos + 2 > payload_len:
                    raise Hawk2FormatError(
                        f"truncated spectrum channel {base_ch + k} (code=2, need 2 bytes)",
                        offset=record_offset + LONG_HEADER_SIZE + pos,
                    )
                channels[base_ch + k] = struct.unpack_from("<H", payload, pos)[0]
                pos += 2
            else:  # code == 3
                if pos + 4 > payload_len:
                    raise Hawk2FormatError(
                        f"truncated spectrum channel {base_ch + k} (code=3, need 4 bytes)",
                        offset=record_offset + LONG_HEADER_SIZE + pos,
                    )
                channels[base_ch + k] = struct.unpack_from("<I", payload, pos)[0]
                pos += 4

    if pos != payload_len:
        raise Hawk2FormatError(
            f"spectrum channel data did not match payload end: consumed {pos} of {payload_len} bytes",
            offset=record_offset + LONG_HEADER_SIZE + pos,
        )

    return Spectrum(width_map=width_map, len_values=len_values, channels=tuple(channels))


def parse_bytes(data: bytes | bytearray | memoryview) -> Hawk2File:
    """Parse a complete HAWK v2 binary buffer to EOF.

    Verifies framing, record tags, long-record checksums, BOD version/length,
    exact payload consumption, and spectrum packing consistency.
    """
    view = memoryview(data).cast("B")
    total_len = len(view)
    offset = 0
    records: list[Record] = []

    while offset < total_len:
        raw_tag = view[offset]
        try:
            tag = RecType(raw_tag)
        except ValueError as exc:
            raise Hawk2FormatError(
                f"unknown record tag 0x{raw_tag:02x}",
                offset=offset,
            ) from exc

        if tag in SHORT_ITEM_TAGS:
            if offset + SHORT_ITEM_SIZE > total_len:
                raise Hawk2FormatError(
                    f"truncated short item (tag 0x{raw_tag:02x}): need {SHORT_ITEM_SIZE} bytes, "
                    f"only {total_len - offset} remaining",
                    offset=offset,
                )
            (raw_val,) = struct.unpack_from("<H", view, offset + 1)
            records.append(
                Record(
                    offset=offset,
                    size=SHORT_ITEM_SIZE,
                    tag=tag,
                    body=ShortItem(raw=raw_val),
                )
            )
            offset += SHORT_ITEM_SIZE
            continue

        if tag == RecType.EOD:
            raise Hawk2FormatError(
                "encountered EOD tag (0xff), whose binary layout is unverified in the spec",
                offset=offset,
            )

        # Long record: [tag u1][run_id u1][seq_no u1][len u2 LE][checksum u2 LE][payload (len - 7)]
        if offset + LONG_HEADER_SIZE > total_len:
            raise Hawk2FormatError(
                f"truncated long-record header (tag 0x{raw_tag:02x}): need {LONG_HEADER_SIZE} bytes, "
                f"only {total_len - offset} remaining",
                offset=offset,
            )

        run_id, seq_no, rec_len, checksum = struct.unpack_from("<BBHH", view, offset + 1)
        if rec_len < LONG_HEADER_SIZE:
            raise Hawk2FormatError(
                f"invalid long-record length {rec_len} (< {LONG_HEADER_SIZE}) for tag 0x{raw_tag:02x}",
                offset=offset,
            )

        rec_end = offset + rec_len
        if rec_end > total_len:
            raise Hawk2FormatError(
                f"truncated long record (tag 0x{raw_tag:02x}): length is {rec_len} bytes, "
                f"only {total_len - offset} remaining",
                offset=offset,
            )

        rec_view = view[offset:rec_end]
        computed_checksum = compute_long_record_checksum(rec_view)
        if computed_checksum != checksum:
            raise Hawk2FormatError(
                f"checksum mismatch on tag 0x{raw_tag:02x} (seq_no={seq_no}): "
                f"stored 0x{checksum:04x}, computed 0x{computed_checksum:04x}",
                offset=offset,
            )

        payload_view = rec_view[LONG_HEADER_SIZE:]
        if tag == RecType.BOD:
            payload: LongPayload = _parse_bod(payload_view, rec_len, offset)
        elif tag in (RecType.TEXT, RecType.ROW_TEXT, RecType.GPS_TEXT):
            payload = _parse_pstr_payload(payload_view, offset, tag.spec_name)
        elif tag == RecType.MINUTE_HEADER:
            payload = _parse_minute_header(payload_view, offset)
        elif tag == RecType.SPECTRUM:
            payload = _parse_spectrum(payload_view, offset)
        else:
            raise Hawk2FormatError(
                f"unhandled long-record tag 0x{raw_tag:02x}",
                offset=offset,
            )

        records.append(
            Record(
                offset=offset,
                size=rec_len,
                tag=tag,
                body=LongRecord(
                    run_id=run_id,
                    seq_no=seq_no,
                    len=rec_len,
                    checksum=checksum,
                    payload=payload,
                ),
            )
        )
        offset = rec_end

    return Hawk2File(records=tuple(records), total_bytes=total_len)


def parse_file(path: str | Path) -> Hawk2File:
    """Read and parse a HAWK v2 binary file from disk."""
    raw = Path(path).read_bytes()
    return parse_bytes(raw)

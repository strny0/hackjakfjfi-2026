"""Pytest suite for the independent HAWK TEPC v2 reader and JSONL dumper."""

from __future__ import annotations

from collections import Counter
import json
from pathlib import Path
import re
import struct
import pytest

from indep.dump import dump_file, format_record_jsonl, record_to_dict
from indep.hawk2_indep import (
    BOD_RECORD_LEN,
    LONG_HEADER_SIZE,
    SPECTRUM_HIGH_GAIN_CHANNELS,
    SPECTRUM_LOW_GAIN_CHANNELS,
    SPECTRUM_TOTAL_CHANNELS,
    SPECTRUM_WIDTH_MAP_WORDS,
    Bod,
    Hawk2FormatError,
    LongRecord,
    MinuteHeader,
    Pstr,
    RecType,
    ShortItem,
    Spectrum,
    compute_long_record_checksum,
    parse_bytes,
    parse_file,
)


REPO_ROOT = Path(__file__).resolve().parents[3]
DATA_DIR = REPO_ROOT / "assignments" / "2"
FILE_E0001011 = DATA_DIR / "E0001011.200"
FILE_E1906211 = DATA_DIR / "E1906211.222"
FILE_V1 = DATA_DIR / "D2103241.243"

CORPUS_EXPECTATIONS = {
    FILE_E0001011: {
        "size": 370_173,
        "total_records": 11_894,
        "long_records": 6_032,
        "short_records": 5_862,
        "run_id": 0x68,
        "bod_time": "12:00:14",
        "bod_date": "01JAN00",
        "complete_minutes": 390,
        "tag_counts": {
            RecType.BOD: 1,
            RecType.TEXT: 1_738,
            RecType.MINUTE_HEADER: 391,
            RecType.ROW_TEXT: 3_121,
            RecType.GPS_TEXT: 391,
            RecType.SPECTRUM: 390,
            RecType.DOSE_SAMPLE_A: 2_919,
            RecType.DOSE_SAMPLE_B: 2_943,
        },
    },
    FILE_E1906211: {
        "size": 24_390,
        "total_records": 442,
        "long_records": 310,
        "short_records": 132,
        "run_id": 0x81,
        "bod_time": "12:22:46",
        "bod_date": "21JUN19",
        "complete_minutes": 8,
        "tag_counts": {
            RecType.BOD: 1,
            RecType.TEXT: 218,
            RecType.MINUTE_HEADER: 9,
            RecType.ROW_TEXT: 65,
            RecType.GPS_TEXT: 9,
            RecType.SPECTRUM: 8,
            RecType.DOSE_SAMPLE_A: 63,
            RecType.DOSE_SAMPLE_B: 69,
        },
    },
}

UNIT_SCALE_GY = {"pG": 1e-12, "nG": 1e-9, "uG": 1e-6, "mG": 1e-3, "G": 1.0}


def _build_long_record(tag: int, payload: bytes, *, run_id: int = 0x68, seq_no: int = 0, bad_checksum: bool = False) -> bytes:
    rec_len = LONG_HEADER_SIZE + len(payload)
    header_no_cksum = struct.pack("<BBBH", tag, run_id, seq_no, rec_len)
    draft = header_no_cksum + b"\x00\x00" + payload
    cksum = compute_long_record_checksum(draft)
    if bad_checksum:
        cksum ^= 0x0001
    return header_no_cksum + struct.pack("<H", cksum) + payload


def _encode_pstr(text: str) -> bytes:
    raw = text.encode("ascii")
    return bytes([len(raw)]) + raw


def _build_bod(time_s: str = "12:00:14", date_s: str = "01JAN00", version: int = 2) -> bytes:
    payload = _encode_pstr(time_s) + _encode_pstr(date_s) + bytes([version])
    return _build_long_record(RecType.BOD, payload)


@pytest.mark.parametrize("path", [FILE_E0001011, FILE_E1906211], ids=["E0001011.200", "E1906211.222"])
def test_corpus_parses_to_eof_and_contiguous_offsets(path: Path) -> None:
    expected = CORPUS_EXPECTATIONS[path]
    raw = path.read_bytes()
    assert len(raw) == expected["size"]

    parsed = parse_bytes(raw)
    assert parsed.total_bytes == len(raw)
    assert len(parsed.records) == expected["total_records"]

    cursor = 0
    for rec in parsed.records:
        assert rec.offset == cursor
        assert rec.size > 0
        cursor += rec.size
    assert cursor == len(raw)


@pytest.mark.parametrize("path", [FILE_E0001011, FILE_E1906211], ids=["E0001011.200", "E1906211.222"])
def test_corpus_record_counts_per_tag(path: Path) -> None:
    expected = CORPUS_EXPECTATIONS[path]
    parsed = parse_file(path)

    counts = Counter(rec.tag for rec in parsed.records)
    assert dict(counts) == expected["tag_counts"]

    long_recs = [r for r in parsed.records if not r.is_short]
    short_recs = [r for r in parsed.records if r.is_short]
    assert len(long_recs) == expected["long_records"]
    assert len(short_recs) == expected["short_records"]


@pytest.mark.parametrize("path", [FILE_E0001011, FILE_E1906211], ids=["E0001011.200", "E1906211.222"])
def test_corpus_checksums_run_id_seq_and_bod(path: Path) -> None:
    expected = CORPUS_EXPECTATIONS[path]
    raw = path.read_bytes()
    parsed = parse_bytes(raw)

    # First record is BOD
    first = parsed.records[0]
    assert first.offset == 0
    assert first.tag == RecType.BOD
    assert isinstance(first.body, LongRecord)
    assert first.body.len == BOD_RECORD_LEN
    assert isinstance(first.body.payload, Bod)
    assert first.body.payload.version == 2
    assert first.body.payload.time.value == expected["bod_time"]
    assert first.body.payload.date.value == expected["bod_date"]

    long_idx = 0
    for rec in parsed.records:
        if rec.is_short:
            continue
        assert isinstance(rec.body, LongRecord)
        rec_bytes = raw[rec.offset : rec.offset + rec.size]
        assert len(rec_bytes) == rec.body.len
        expected_cksum = (sum(rec_bytes[:5]) + sum(rec_bytes[7:])) & 0xFFFF
        assert rec.body.checksum == expected_cksum
        assert rec.body.run_id == expected["run_id"]
        assert rec.body.seq_no == (long_idx & 0xFF)
        long_idx += 1

    assert long_idx == expected["long_records"]


@pytest.mark.parametrize("path", [FILE_E0001011, FILE_E1906211], ids=["E0001011.200", "E1906211.222"])
def test_spectrum_count_equals_complete_minutes(path: Path) -> None:
    expected = CORPUS_EXPECTATIONS[path]
    parsed = parse_file(path)

    mh_positions = [i for i, r in enumerate(parsed.records) if r.tag == RecType.MINUTE_HEADER]
    assert len(mh_positions) == expected["complete_minutes"] + 1

    # No short items or spectra appear before the first minute header
    prefix = parsed.records[: mh_positions[0]]
    assert all(not r.is_short and r.tag != RecType.SPECTRUM for r in prefix)

    complete_minutes = 0
    spectra_total = 0

    for idx, start in enumerate(mh_positions):
        end = mh_positions[idx + 1] if idx + 1 < len(mh_positions) else len(parsed.records)
        block = parsed.records[start:end]
        block_spectra = [r for r in block if r.tag == RecType.SPECTRUM]
        block_shorts = [r for r in block if r.is_short]
        spectra_total += len(block_spectra)

        if idx < len(mh_positions) - 1:
            assert len(block_spectra) == 1
            assert block[-1].tag == RecType.SPECTRUM
            assert len(block_shorts) == 15
            complete_minutes += 1
        else:
            # Final trailing minute is incomplete and has no spectrum record
            assert len(block_spectra) == 0
            assert len(block_shorts) == 12

    assert spectra_total == complete_minutes == expected["complete_minutes"]


@pytest.mark.parametrize("path", [FILE_E0001011, FILE_E1906211], ids=["E0001011.200", "E1906211.222"])
def test_spectrum_and_row_text_physical_identities(path: Path) -> None:
    parsed = parse_file(path)
    mh_positions = [i for i, r in enumerate(parsed.records) if r.tag == RecType.MINUTE_HEADER]

    per_min_ratios: list[float] = []
    total_short_gy = 0.0
    total_row_gy = 0.0

    for idx in range(len(mh_positions) - 1):
        block = parsed.records[mh_positions[idx] : mh_positions[idx + 1]]
        spec_rec = block[-1]
        assert isinstance(spec_rec.body, LongRecord)
        spec = spec_rec.body.payload
        assert isinstance(spec, Spectrum)
        assert len(spec.width_map) == SPECTRUM_WIDTH_MAP_WORDS
        assert len(spec.channels) == SPECTRUM_TOTAL_CHANNELS
        assert len(spec.high_gain) == SPECTRUM_HIGH_GAIN_CHANNELS
        assert len(spec.low_gain) == SPECTRUM_LOW_GAIN_CHANNELS

        hi_sum = sum(spec.high_gain)
        lo_sum = sum(spec.low_gain)
        gamma_sum = sum(spec.high_gain[:100])
        assert hi_sum == lo_sum

        row_texts = [
            r.body.payload.value
            for r in block
            if r.tag == RecType.ROW_TEXT and isinstance(r.body, LongRecord) and isinstance(r.body.payload, Pstr)
        ]
        match = None
        for text in row_texts:
            match = re.match(r"^\s*(\d+),\s*(\d+),\s*([0-9.]+),\s*([pnum]?G),", text)
            if match:
                break
        assert match is not None, f"counts/dose row_text missing in minute {idx}"

        assert int(match.group(1)) == hi_sum
        assert int(match.group(2)) == gamma_sum

        row_dose_gy = float(match.group(3)) * UNIT_SCALE_GY[match.group(4)]
        short_dose_gy = sum(r.body.dose_gy for r in block if isinstance(r.body, ShortItem))
        total_short_gy += short_dose_gy
        total_row_gy += row_dose_gy
        per_min_ratios.append(short_dose_gy / row_dose_gy)

    if path == FILE_E1906211:
        assert all(0.995 <= r <= 1.005 for r in per_min_ratios)
    else:
        assert 0.99 <= (total_short_gy / total_row_gy) <= 1.02


def test_v1_file_is_rejected() -> None:
    if not FILE_V1.exists():
        pytest.skip("v1 file not present")
    with pytest.raises(Hawk2FormatError):
        parse_file(FILE_V1)


def test_empty_buffer_parses_cleanly() -> None:
    parsed = parse_bytes(b"")
    assert parsed.total_bytes == 0
    assert parsed.records == ()


def test_synthetic_all_short_item_tags_and_channel_helpers() -> None:
    # Raw value: decade = 9, mantissa = 1024 -> log10_dose_gy = 9 + 0.5 - 15 = -5.5
    raw_val = (9 << 11) | 1024
    buf = b"".join(
        struct.pack("<BH", int(tag), raw_val)
        for tag in (
            RecType.DOSE_SAMPLE_A,
            RecType.DOSE_SAMPLE_B,
            RecType.DOSEQ_SAMPLE_A,
            RecType.DOSEQ_SAMPLE_B,
        )
    )
    parsed = parse_bytes(buf)
    assert len(parsed.records) == 4
    for rec in parsed.records:
        assert rec.is_short
        assert isinstance(rec.body, ShortItem)
        assert rec.body.decade == 9
        assert rec.body.mantissa == 1024
        assert rec.body.log10_dose_gy == -5.5
        assert rec.body.dose_gy == pytest.approx(10.0 ** -5.5)

    assert Spectrum.channel_is_high_gain(0) is True
    assert Spectrum.channel_is_high_gain(255) is True
    assert Spectrum.channel_is_high_gain(256) is False
    assert Spectrum.channel_y_low_kev_um(0) == 0.0
    assert Spectrum.channel_y_low_kev_um(100) == pytest.approx(10.0)
    assert Spectrum.channel_y_low_kev_um(256) == 0.0
    assert Spectrum.channel_y_low_kev_um(385) == 193.5
    assert Spectrum.channel_y_low_kev_um(1279) == 1534.5
    assert Spectrum.channel_bin_width_kev_um(0) == 0.1
    assert Spectrum.channel_bin_width_kev_um(256) == 1.5


def test_synthetic_spectrum_all_width_codes() -> None:
    # Populate channels:
    # ch 0 -> code 0 (0)
    # ch 1 -> code 1 (42, u1)
    # ch 2 -> code 2 (5000, u2)
    # ch 3 -> code 3 (100000, u4)
    # ch 256 (word 32, slot 0) -> code 2 (1234, u2)
    words = [0] * SPECTRUM_WIDTH_MAP_WORDS
    words[0] = (0 << 14) | (1 << 12) | (2 << 10) | (3 << 8)
    words[32] = 2 << 14
    values = struct.pack("<BHIH", 42, 5000, 100_000, 1234)
    payload = struct.pack("<160H", *words) + struct.pack("<H", len(values)) + values
    buf = _build_long_record(RecType.SPECTRUM, payload)

    parsed = parse_bytes(buf)
    assert len(parsed.records) == 1
    spec = parsed.records[0].body.payload
    assert isinstance(spec, Spectrum)
    assert spec.high_gain[0] == 0
    assert spec.high_gain[1] == 42
    assert spec.high_gain[2] == 5000
    assert spec.high_gain[3] == 100_000
    assert spec.low_gain[0] == 1234
    assert sum(spec.high_gain) == 105_042
    assert sum(spec.low_gain) == 1234
    assert spec.channel_code(0) == 0
    assert spec.channel_code(1) == 1
    assert spec.channel_code(2) == 2
    assert spec.channel_code(3) == 3
    assert spec.channel_code(256) == 2


@pytest.mark.parametrize(
    ("name", "bad_bytes", "match"),
    [
        ("unknown_tag", b"\x6f\x00\x00", "unknown record tag"),
        ("eod_unverified", b"\xff\x68\x00\x07\x00\x00\x00", "EOD"),
        ("truncated_short", b"\xaa\x01", "truncated short item"),
        ("truncated_long_header", b"\xea\x68\x00\x0a", "truncated long-record header"),
        ("short_len_lt_7", struct.pack("<BBBHH", RecType.TEXT, 1, 0, 6, 0), "invalid long-record length"),
        ("truncated_long_payload", struct.pack("<BBBHH", RecType.TEXT, 1, 0, 20, 0) + b"\x00" * 5, "truncated long record"),
        ("bad_checksum", _build_long_record(RecType.TEXT, _encode_pstr("hi"), bad_checksum=True), "checksum mismatch"),
        ("bod_bad_version", _build_bod(version=1), "unsupported BOD version"),
        ("bod_bad_length", _build_long_record(RecType.BOD, _encode_pstr("12:00") + _encode_pstr("01JAN00") + b"\x02"), "invalid BOD record length"),
        ("non_ascii_pstr", _build_long_record(RecType.TEXT, b"\x02A\xff"), "non-ASCII"),
        ("pstr_trailing_bytes", _build_long_record(RecType.TEXT, b"\x02ABX"), "does not fill payload"),
        ("minute_header_trailing", _build_long_record(RecType.MINUTE_HEADER, _encode_pstr("0000:00:00") + struct.pack("<H", 0) + _encode_pstr("12:00:00") + _encode_pstr("01JAN00") + b"\x00"), "trailing bytes"),
        ("spectrum_too_short", _build_long_record(RecType.SPECTRUM, b"\x00" * 100), "truncated spectrum payload"),
        ("spectrum_len_values_mismatch", _build_long_record(RecType.SPECTRUM, b"\x00" * 320 + struct.pack("<H", 5)), "len_values mismatch"),
        ("spectrum_truncated_code3", _build_long_record(RecType.SPECTRUM, struct.pack("<H", 3 << 14) + b"\x00" * 318 + struct.pack("<H", 2) + b"\x01\x02"), "truncated spectrum channel"),
        ("spectrum_trailing_bytes", _build_long_record(RecType.SPECTRUM, b"\x00" * 320 + struct.pack("<H", 1) + b"\x99"), "did not match payload end"),
    ],
)
def test_malformed_inputs_raise_clear_errors(name: str, bad_bytes: bytes, match: str) -> None:
    with pytest.raises(Hawk2FormatError, match=match) as exc_info:
        parse_bytes(bad_bytes)
    assert exc_info.value.offset is not None


@pytest.mark.parametrize("path", [FILE_E1906211, FILE_E0001011], ids=["E1906211.222", "E0001011.200"])
def test_canonical_jsonl_dump(path: Path, tmp_path: Path) -> None:
    expected = CORPUS_EXPECTATIONS[path]
    out_file = tmp_path / f"{path.stem}.jsonl"

    emitted = dump_file(path, out_file)
    assert emitted == expected["total_records"]

    raw_text = out_file.read_bytes()
    assert b"\r" not in raw_text
    assert raw_text.endswith(b"\n")

    lines = raw_text.decode("utf-8").splitlines()
    assert len(lines) == expected["total_records"]

    prev_offset = -1
    spec_count = 0
    for line in lines:
        obj = json.loads(line)
        # Canonical format check: round-tripping produces byte-identical line
        assert line == json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=True)
        assert obj["offset"] > prev_offset
        prev_offset = obj["offset"]

        if obj["is_short"]:
            assert set(obj.keys()) == {
                "offset",
                "tag",
                "kind",
                "is_short",
                "raw",
                "decade",
                "mantissa",
                "log10_dose_gy",
                "dose_gy",
            }
        else:
            assert set(obj.keys()) == {
                "offset",
                "tag",
                "kind",
                "is_short",
                "run_id",
                "seq_no",
                "len",
                "checksum",
                "payload",
            }
            if obj["kind"] == "spectrum":
                spec_count += 1
                payload = obj["payload"]
                assert set(payload.keys()) == {"width_map", "len_values", "high_gain", "low_gain"}
                assert len(payload["width_map"]) == SPECTRUM_WIDTH_MAP_WORDS
                assert len(payload["high_gain"]) == SPECTRUM_HIGH_GAIN_CHANNELS
                assert len(payload["low_gain"]) == SPECTRUM_LOW_GAIN_CHANNELS

    assert spec_count == expected["complete_minutes"]

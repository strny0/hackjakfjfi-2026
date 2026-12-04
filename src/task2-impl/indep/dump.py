"""Canonical JSON Lines dumper for HAWK TEPC v2 binary files.

Emits one JSON object per record in file order for level-6 cross-reader
comparison. Uses only the Python standard library.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys
from typing import Any, Iterator

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
    from indep.hawk2_indep import (
        Bod,
        Hawk2File,
        LongRecord,
        MinuteHeader,
        Pstr,
        Record,
        ShortItem,
        Spectrum,
        parse_file,
    )
else:
    from .hawk2_indep import (
        Bod,
        Hawk2File,
        LongRecord,
        MinuteHeader,
        Pstr,
        Record,
        ShortItem,
        Spectrum,
        parse_file,
    )


def _pstr_to_dict(p: Pstr) -> dict[str, Any]:
    return {
        "len": p.len,
        "value": p.value,
    }


def _payload_to_dict(payload: Bod | Pstr | MinuteHeader | Spectrum) -> dict[str, Any]:
    if isinstance(payload, Bod):
        return {
            "time": _pstr_to_dict(payload.time),
            "date": _pstr_to_dict(payload.date),
            "version": payload.version,
        }
    if isinstance(payload, Pstr):
        return _pstr_to_dict(payload)
    if isinstance(payload, MinuteHeader):
        return {
            "elapsed": _pstr_to_dict(payload.elapsed),
            "unknown": payload.unknown,
            "time": _pstr_to_dict(payload.time),
            "date": _pstr_to_dict(payload.date),
        }
    if isinstance(payload, Spectrum):
        return {
            "width_map": list(payload.width_map),
            "len_values": payload.len_values,
            "high_gain": list(payload.high_gain),
            "low_gain": list(payload.low_gain),
        }
    raise TypeError(f"unsupported payload type: {type(payload).__name__}")


def record_to_dict(record: Record) -> dict[str, Any]:
    """Convert a parsed `Record` into its canonical JSON-serializable dict."""
    base: dict[str, Any] = {
        "offset": record.offset,
        "tag": int(record.tag),
        "kind": record.kind,
        "is_short": record.is_short,
    }
    body = record.body
    if isinstance(body, ShortItem):
        base["raw"] = body.raw
        base["decade"] = body.decade
        base["mantissa"] = body.mantissa
        base["log10_dose_gy"] = body.log10_dose_gy
        base["dose_gy"] = body.dose_gy
        return base
    if isinstance(body, LongRecord):
        base["run_id"] = body.run_id
        base["seq_no"] = body.seq_no
        base["len"] = body.len
        base["checksum"] = body.checksum
        base["payload"] = _payload_to_dict(body.payload)
        return base
    raise TypeError(f"unsupported record body type: {type(body).__name__}")


def format_record_jsonl(record: Record) -> str:
    """Serialize one `Record` as a canonical single-line JSON string (no newline)."""
    return json.dumps(
        record_to_dict(record),
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=True,
    )


def iter_jsonl_lines(parsed: Hawk2File) -> Iterator[str]:
    """Yield canonical JSON lines (without trailing newlines) in file order."""
    for record in parsed.records:
        yield format_record_jsonl(record)


def dump_file(input_path: str | Path, output_path: str | Path | None = None) -> int:
    """Parse `input_path` and write canonical JSONL to `output_path` or stdout.

    Returns the number of records emitted.
    """
    parsed = parse_file(input_path)
    if output_path is None:
        out = sys.stdout
        for line in iter_jsonl_lines(parsed):
            out.write(line)
            out.write("\n")
    else:
        dest = Path(output_path)
        dest.parent.mkdir(parents=True, exist_ok=True)
        with dest.open("w", encoding="utf-8", newline="\n") as fh:
            for line in iter_jsonl_lines(parsed):
                fh.write(line)
                fh.write("\n")
    return len(parsed.records)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Dump a HAWK TEPC v2 binary file as canonical JSON Lines.",
    )
    parser.add_argument(
        "input",
        type=Path,
        help="Path to the HAWK v2 binary file (e.g. assignments/2/E0001011.200).",
    )
    parser.add_argument(
        "-o",
        "--output",
        type=Path,
        default=None,
        help="Output .jsonl path (default: write to stdout).",
    )
    args = parser.parse_args(argv)
    dump_file(args.input, args.output)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

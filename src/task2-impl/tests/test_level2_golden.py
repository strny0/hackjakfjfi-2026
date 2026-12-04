"""Evidence level 2: hawk.render's text equals the oracle's stdout for the two v2 corpus files, and so does
every field validation.oracle_parse extracts from it. v1 (D2103241) has no oracle: both tools reject it
(test_v1_has_no_oracle), so level 2 is not claimed for v1.

SPECT2 windows: whole file in both formats, every record minute on its own (start == end), and a few
multi-minute windows, including empty ones and one ending before the first minute."""

from dataclasses import asdict

import pytest

import hawk
from hawk import checks
from hawk import render
from tests.conftest import V2, needs_oracle
from validation import oracle, oracle_parse as op

pytestmark = needs_oracle

EXTRA_WINDOWS = {
    "E0001011.200": [("01jan00", "12:10", "01jan00", "12:12"), ("01jan00", "12:12", "01jan00", "12:10"),
                     ("01jan00", "00:00", "01jan00", "12:00"), ("01jan00", "18:00", "02jan00", "00:00"),
                     ("31dec99", "00:00", "01jan00", "12:05")],
    "E1906211.222": [("21jun19", "12:24", "21jun19", "12:26"), ("21jun19", "12:31", "31dec99", "23:59"),
                     ("20jun19", "00:00", "21jun19", "12:22")],
}


def _windows(f: hawk.File, name: str) -> list[tuple[str, tuple[str, ...]]]:
    """(fmt, window) of every SPECT2 run compared for this file."""
    out = [("l", oracle.WHOLE_WINDOW), ("t", oracle.WHOLE_WINDOW)]
    keys = dict.fromkeys((mi.header.payload.date, mi.header.payload.time[:5]) for mi in f.minutes())
    out += [("l", (d.lower(), t, d.lower(), t)) for d, t in keys]
    out += [("l", w) for w in EXTRA_WINDOWS[name]] + [("t", EXTRA_WINDOWS[name][0])]
    return out


@pytest.fixture(scope="module")
def runs():
    """{file: (parsed File, hwk2dat result, [(fmt, window, spect2 result)])}, oracle run once (8 workers)."""
    files = {n: hawk.parse(oracle.corpus(n)) for n in V2}
    jobs, keys = [], []
    for n, f in files.items():
        jobs.append(oracle.Job("hwk2dat", oracle.corpus(n)))
        keys.append((n, "hwk2dat", None, None))
        for fmt, w in _windows(f, n):
            jobs.append(oracle.Job("spect2", oracle.corpus(n), (fmt, *w)))
            keys.append((n, "spect2", fmt, w))
    out = {n: [f, None, []] for n, f in files.items()}
    for (n, tool, fmt, w), r in zip(keys, oracle.run_many(jobs, workers=8)):
        if tool == "hwk2dat":
            out[n][1] = r
        else:
            out[n][2].append((fmt, w, r))
    return out


@pytest.mark.parametrize("name", V2)
def test_hwk2dat_text_identical(runs, name):
    f, r, _ = runs[name]
    assert r.outcome == "accept", (r.outcome, r.fault, r.errors)
    assert render.hwk2dat_text(f, name) == r.stdout


@pytest.mark.parametrize("name", V2)
def test_hwk2dat_parsed_fields_equal(runs, name):
    """Every field oracle_parse extracts (BOD, TEXT lines, rows field by field, partial row, flags)."""
    f, r, _ = runs[name]
    want, got = op.parse_hwk2dat(r.stdout), op.parse_hwk2dat(render.hwk2dat_text(f, name))
    assert want.unparsed == [] and want.error_lines == []
    for k in ("banner", "file_name", "bod", "texts", "eod", "version_ok", "column_headers", "partial",
              "ready_to_close", "errors"):
        assert getattr(got, k) == getattr(want, k), k
    assert len(got.records) == len(want.records) == len(f.spectra)
    for g, w in zip(got.records, want.records):
        assert (g.line, g.raw) == (w.line, w.raw)


@pytest.mark.parametrize("name", V2)
def test_hwk2dat_rows_from_records(runs, name):
    """Columns 1-3 come from the 5a fields, the rest from the minute's 6b/6a texts (hawk.checks.row_fields)."""
    f, r, _ = runs[name]
    want = op.parse_hwk2dat(r.stdout)
    for mi, rec in zip(f.minutes(), want.records):
        p = mi.header.payload
        assert (rec.raw["time"], rec.raw["date"], rec.raw["elapsed"]) == (p.time, p.date, p.elapsed)
        fields = [s.strip() for s in checks.row_fields(mi)]
        assert [rec.raw[k] for k in op.RECORD_FIELDS[4:]] == fields


@pytest.mark.parametrize("name", V2)
def test_spect2_text_identical(runs, name):
    f, _, results = runs[name]
    bad = []
    for fmt, w, r in results:
        assert r.outcome == "accept", (fmt, w, r.outcome, r.fault)
        if render.spect2_text(f, fmt, *w, name=name) != r.stdout:
            bad.append((fmt, w))
    assert bad == []
    assert len(results) == len(_windows(f, name))


@pytest.mark.parametrize("name", V2)
def test_spect2_parsed_fields_equal(runs, name):
    f, _, results = runs[name]
    for fmt, w, r in results:
        want = asdict(op.parse_spect2(r.stdout))
        got = asdict(op.parse_spect2(render.spect2_text(f, fmt, *w, name=name)))
        assert want["unparsed"] == [] and want["error_lines"] == []
        assert got == want, (fmt, w)


@pytest.mark.parametrize("name", V2)
def test_spect2_per_minute_equals_record(runs, name):
    """A one-minute window gives exactly that minute's 1a counts (the last minute has none)."""
    f, _, results = runs[name]
    by_key = {(mi.header.payload.date.lower(), mi.header.payload.time[:5]): mi for mi in f.minutes()}
    n = 0
    for fmt, w, r in results:
        if w[0] != w[2] or w[1] != w[3] or (w[0], w[1]) not in by_key:
            continue
        o = op.parse_spect2(r.stdout)
        sp = by_key[(w[0], w[1])].of_kind("spectrum")
        assert o.accumulated_minutes == len(sp)
        if sp:
            assert (tuple(o.hi), tuple(o.lo)) == (sp[0].payload.hi, sp[0].payload.lo)
        n += 1
    assert n == len(f.minutes())


def test_v1_has_no_oracle():
    """Both tools reject the v1 file, so no level-2 claim is made for v1."""
    p = oracle.corpus("D2103241.243")
    for r in oracle.run_many([oracle.Job("hwk2dat", p), oracle.Job("spect2", p, ("l", *oracle.WHOLE_WINDOW))]):
        assert r.outcome == "reject" and "not_v2" in r.errors, (r.tool, r.outcome, r.errors)
    with pytest.raises(ValueError):
        render.hwk2dat_text(hawk.parse(p))

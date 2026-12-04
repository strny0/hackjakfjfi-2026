"""Oracle harness (stream A): the vendor tools run under emu2, repeatably, and their output parses."""

import random

import pytest

from conftest import N_RECORDS, V1, V2, needs_cov, needs_oracle
from validation import oracle
from validation.oracle_parse import parse_hwk2dat, parse_spect2

pytestmark = needs_oracle


def test_known_hash(hwk2dat_runs):
    import hashlib
    r = hwk2dat_runs["E0001011.200"]
    assert len(r.stdout_raw) == 105630
    assert hashlib.sha256(r.stdout_raw).hexdigest() == "a0098950ddacbc397d840f898a631e9cf89c1f7e94a359e245ef52059cff48f9"


@pytest.mark.parametrize("tool", ["hwk2dat", "spect2"])
def test_deterministic(tool):
    args = ("l", *oracle.WHOLE_WINDOW) if tool == "spect2" else ()
    rs = oracle.run_many([oracle.Job(tool, oracle.corpus(f), args) for f in V2 for _ in range(3)], workers=6)
    for i in range(0, len(rs), 3):
        assert rs[i].stdout_raw == rs[i + 1].stdout_raw == rs[i + 2].stdout_raw
        assert rs[i].returncode == rs[i + 1].returncode == rs[i + 2].returncode


def test_bytes_input_equals_path_input():
    p = oracle.corpus("E1906211.222")
    a = oracle.hwk2dat(p)
    b = oracle.hwk2dat(p.read_bytes(), name=p.name)
    assert a.stdout_raw == b.stdout_raw


@pytest.mark.parametrize("f", V2)
def test_v2_accepted(f, hwk2dat_runs):
    r = hwk2dat_runs[f]
    assert r.accepted and r.errors == () and r.returncode == 0 and not r.timed_out
    for fmt in "lt":
        s = oracle.spect2_whole(oracle.corpus(f), fmt)
        assert s.accepted, s.errors


@pytest.mark.parametrize("f", V1)
def test_v1_rejected(f, hwk2dat_runs):
    assert not hwk2dat_runs[f].accepted
    assert hwk2dat_runs[f].errors == ("not_v2",)
    s = oracle.spect2_whole(oracle.corpus(f))
    assert not s.accepted and s.errors == ("not_v2",)


@pytest.mark.parametrize("f", V2)
def test_record_counts(f, hwk2dat_runs):
    h = parse_hwk2dat(hwk2dat_runs[f])
    assert len(h.records) == N_RECORDS[f]
    assert h.unparsed == []
    assert h.version_ok and h.ready_to_close
    s = parse_spect2(oracle.spect2_whole(oracle.corpus(f)))
    assert s.accumulated_minutes == N_RECORDS[f]
    assert len(s.hi) == 256 and len(s.lo) == 1024 and s.unparsed == []
    assert sum(s.hi) == sum(s.lo) == sum(r.values["total_cpm"] for r in h.records)


@pytest.mark.parametrize("f", V2)
def test_per_record_identities(f, hwk2dat_runs):
    """total_cpm == sum(hi) == sum(lo) and gamma_cpm == sum(hi[0:100]) for every per-minute record."""
    p = oracle.corpus(f)
    recs = parse_hwk2dat(hwk2dat_runs[f]).records
    jobs = [oracle.Job("spect2", p, ("l", *(r.raw["date"].lower(), r.raw["time"][:5]) * 2)) for r in recs]
    bad = []
    for r, res in zip(recs, oracle.iter_many(jobs, workers=8)):
        s = parse_spect2(res)
        t, g = r.values["total_cpm"], r.values["gamma_cpm"]
        if not (s.accumulated_minutes == 1 and t == sum(s.hi) == sum(s.lo) and g == sum(s.hi[:100])):
            bad.append((r.raw["time"], s.accumulated_minutes, t, sum(s.hi), sum(s.lo), g, sum(s.hi[:100])))
    assert bad == []


def test_truncated_and_random_inputs_do_not_hang():
    data = oracle.corpus("E0001011.200").read_bytes()
    rng = random.Random(1234)
    inputs = [data[:n] for n in (0, 1, 2, 4, 5, 6, 64, 1000, 12244, 29054, 29055, len(data) // 2, len(data) - 1)]
    inputs += [bytes(rng.randrange(256) for _ in range(rng.choice((10, 300, 5000)))) for _ in range(8)]
    inputs += [data[:2] + bytes(rng.randrange(256) for _ in range(3000)) for _ in range(4)]
    jobs = [oracle.Job(t, d, ("l", *oracle.WHOLE_WINDOW) if t == "spect2" else (), "FUZZ.200")
            for d in inputs for t in oracle.TOOLS]
    rs = oracle.run_many(jobs, workers=8, timeout=15)
    assert [r for r in rs if r.timed_out] == []
    assert all(r.returncode is not None for r in rs)


def test_missing_file_is_rejected():
    assert oracle.run("hwk2dat", None).errors == ("no_file_name",)
    assert oracle.run("spect2", None).errors == ("usage",)


@needs_cov
def test_coverage_nonempty():
    r = oracle.run("hwk2dat", oracle.corpus("E1906211.222"), coverage=True)
    assert r.accepted and r.coverage is not None
    c = r.coverage.counts()
    assert c["executed"] > 1000 and c["taken"] > 50 and c["not_taken"] > 50
    # Taken/not-taken addresses are a subset of the executed ones (they mark the jump instruction).
    import numpy as np
    assert np.all((r.coverage.taken & ~r.coverage.executed) == 0)
    assert np.all((r.coverage.not_taken & ~r.coverage.executed) == 0)


@needs_cov
def test_coverage_same_output_as_plain():
    p = oracle.corpus("E1906211.222")
    assert oracle.run("hwk2dat", p, coverage=True).stdout_raw == oracle.run("hwk2dat", p).stdout_raw

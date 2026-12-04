"""Oracle harness: the vendor tools run under emu2, repeatably, and their output parses; every run gets one
outcome (accept / reject / hang / abnormal). The outcome classifier tests need no emu2."""

import os
import random
import re
import subprocess

import pytest

from conftest import N_RECORDS, V1, V2, needs_cov, needs_oracle
from validation import oracle
from validation.oracle_parse import parse_hwk2dat, parse_spect2


@needs_oracle
def test_known_hash(hwk2dat_runs):
    import hashlib
    r = hwk2dat_runs["E0001011.200"]
    assert len(r.stdout_raw) == 105630
    assert hashlib.sha256(r.stdout_raw).hexdigest() == "a0098950ddacbc397d840f898a631e9cf89c1f7e94a359e245ef52059cff48f9"


@needs_oracle
@pytest.mark.parametrize("tool", ["hwk2dat", "spect2"])
def test_deterministic(tool):
    args = ("l", *oracle.WHOLE_WINDOW) if tool == "spect2" else ()
    rs = oracle.run_many([oracle.Job(tool, oracle.corpus(f), args) for f in V2 for _ in range(3)], workers=6)
    for i in range(0, len(rs), 3):
        assert rs[i].stdout_raw == rs[i + 1].stdout_raw == rs[i + 2].stdout_raw
        assert rs[i].returncode == rs[i + 1].returncode == rs[i + 2].returncode


@needs_oracle
def test_bytes_input_equals_path_input():
    p = oracle.corpus("E1906211.222")
    a = oracle.hwk2dat(p)
    b = oracle.hwk2dat(p.read_bytes(), name=p.name)
    assert a.stdout_raw == b.stdout_raw


@needs_oracle
@pytest.mark.parametrize("f", V2)
def test_v2_accepted(f, hwk2dat_runs):
    r = hwk2dat_runs[f]
    assert r.accepted and r.errors == () and r.returncode == 0 and not r.timed_out
    for fmt in "lt":
        s = oracle.spect2_whole(oracle.corpus(f), fmt)
        assert s.accepted, s.errors


@needs_oracle
@pytest.mark.parametrize("f", V1)
def test_v1_rejected(f, hwk2dat_runs):
    assert not hwk2dat_runs[f].accepted
    assert hwk2dat_runs[f].errors == ("not_v2",)
    s = oracle.spect2_whole(oracle.corpus(f))
    assert not s.accepted and s.errors == ("not_v2",)


@needs_oracle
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


@needs_oracle
@pytest.mark.parametrize("f", V2)
def test_per_record_identities(f, hwk2dat_runs):
    """total_cpm == sum(hi) == sum(lo) and gamma_cpm == sum(hi[0:100]) for every per-minute record."""
    p = oracle.corpus(f)
    recs = parse_hwk2dat(hwk2dat_runs[f]).records
    jobs = [oracle.Job("spect2", p, ("l", *(r.raw["date"].lower(), r.raw["time"][:5]) * 2)) for r in recs]
    bad = []
    for r, res in zip(recs, oracle.iter_many(jobs, workers=6)):
        s = parse_spect2(res)
        t, g = r.values["total_cpm"], r.values["gamma_cpm"]
        if not (s.accumulated_minutes == 1 and t == sum(s.hi) == sum(s.lo) and g == sum(s.hi[:100])):
            bad.append((r.raw["time"], s.accumulated_minutes, t, sum(s.hi), sum(s.lo), g, sum(s.hi[:100])))
    assert bad == []


@needs_oracle
def test_truncated_and_random_inputs_do_not_hang():
    data = oracle.corpus("E0001011.200").read_bytes()
    rng = random.Random(1234)
    inputs = [data[:n] for n in (0, 1, 2, 4, 5, 6, 64, 1000, 12244, 29054, 29055, len(data) // 2, len(data) - 1)]
    inputs += [bytes(rng.randrange(256) for _ in range(rng.choice((10, 300, 5000)))) for _ in range(8)]
    inputs += [data[:2] + bytes(rng.randrange(256) for _ in range(3000)) for _ in range(4)]
    jobs = [oracle.Job(t, d, ("l", *oracle.WHOLE_WINDOW) if t == "spect2" else (), "FUZZ.200")
            for d in inputs for t in oracle.TOOLS]
    rs = oracle.run_many(jobs, workers=6, timeout=15)
    assert [r for r in rs if r.timed_out] == []
    assert all(r.returncode is not None for r in rs)


@needs_oracle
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


# ---------------------------------------------------------------- outcomes: hang and abnormal runs

def _rec(tag: int, body: bytes, n: int | None = None) -> bytes:
    """A long record (tag, run_id, seq, len, checksum, body); len defaults to the true length."""
    head = bytes([tag, 1, 1]) + (7 + len(body) if n is None else n).to_bytes(2, "little")
    return head + ((sum(head) + sum(body)) & 0xFFFF).to_bytes(2, "little") + body


BOD = _rec(0x0A, bytes(17) + b"\x02")    # 25 B, version 2


def _text(n: int, fill: bytes) -> bytes:
    """BOD, an ea text record of n body bytes (pstr length 4), EOD."""
    return BOD + _rec(0xEA, b"\x04abcd" + fill * (n - 5)) + b"\xff"


@pytest.mark.parametrize("stdout,stderr,rc,timed_out,errors,expect", [
    ("ok\n", "", 0, False, (), ("accept", None)),
    ("File is not version 2 Data Format\n", "", 0, False, ("not_v2",), ("reject", None)),
    ("Runtime error 100 at 0000:1234\n", "", 100, False, ("runtime_error_100",), ("reject", None)),
    ("partial", "", None, True, (), ("hang", "timeout")),
    ("x\nHALT instruction!\n", "", 0, False, (), ("abnormal", "emu2 HALT instruction (stray code)")),
    ("Bad Record Type found\nHALT instruction!\n", "", 0, False, ("bad_record_type",), ("abnormal", None)),
    ("", "/x y/emu2-cov: error, unimplemented opcode FF at cs:ip = 0097:2034\n", 1, False, (),
     ("abnormal", "emu2 fault: error, unimplemented opcode FF at cs:ip = 0097:2034")),
    ("", "", -9, False, (), ("abnormal", "emu2 killed by signal 9")),
    ("", "", 3, False, (), ("abnormal", "emu2 exit status 3")),
])
def test_outcome_classifier(stdout, stderr, rc, timed_out, errors, expect):
    oc, fault = oracle.outcome(stdout, stderr, rc, timed_out, errors)
    assert oc == expect[0] and oc in oracle.OUTCOMES
    if expect[1] is not None:
        assert fault == expect[1]
    assert (fault is None) == (oc in ("accept", "reject"))


def test_generated_inputs_are_well_formed():
    assert len(BOD) == 25 and BOD[24] == 2 and BOD[3:5] == b"\x19\x00"
    d = _text(600, b"\0")
    assert len(d) == 25 + 607 + 1 and d[28:30] == (607).to_bytes(2, "little")


def _name(tag: str) -> str:
    """An 8.3 name unique to this pytest process, so concurrent sessions cannot confuse _alive."""
    return f"{tag}{os.getpid() % 100000:05d}.DAT"


def _alive(name: str) -> bool:
    """An emu2 process with this input file name is still running (the name is the last argument)."""
    pat = "emu2.* " + re.escape(name) + "$"
    return subprocess.run(["pgrep", "-f", pat], capture_output=True).returncode == 0


@needs_oracle
@pytest.mark.parametrize("tool", list(oracle.TOOLS))
def test_hang_is_bounded_and_reported(tool, monkeypatch):
    """A long record with len 0 never advances the read position: both tools loop forever."""
    monkeypatch.setattr(oracle, "MAX_OUTPUT", 1 << 40)   # only the timeout may stop it here
    data = BOD + bytes([0xEA, 1, 2, 0, 0]) + bytes(8)
    args = ("l", *oracle.WHOLE_WINDOW) if tool == "spect2" else ()
    name = _name("H" + tool[0].upper())
    r = oracle.run(tool, data, args, name=name, timeout=2)
    assert (r.outcome, r.accepted, r.timed_out, r.returncode) == ("hang", False, True, None)
    assert r.fault == "timeout after 2 s" and 2 <= r.duration < 6
    assert not _alive(name), "the emu2 process group was not killed"


@needs_oracle
def test_runaway_output_is_bounded(monkeypatch):
    """HWK2DAT prints '[TEXT ]' forever on the len-0 record; the output cap stops it before the timeout."""
    monkeypatch.setattr(oracle, "MAX_OUTPUT", 1 << 16)
    name = _name("HO")
    r = oracle.run("hwk2dat", BOD + bytes([0xEA, 1, 2, 0, 0]) + bytes(8), name=name, timeout=60)
    assert (r.outcome, r.accepted, r.returncode) == ("hang", False, None)
    assert r.fault.startswith("output over") and r.duration < 30 and len(r.stdout_raw) <= 1 << 16
    assert not _alive(name)


@needs_oracle
@pytest.mark.parametrize("n,fill,rc,fault", [
    (600, b"\0", 0, "emu2 HALT instruction (stray code)"),
    (600, b" ", 1, "emu2 fault: error, unimplemented opcode"),
])
def test_stray_code_is_abnormal(n, fill, rc, fault):
    """An ea record of 600 B overflows SPECT2's text buffer; it then runs into stray code."""
    r = oracle.spect2_whole(_text(n, fill))
    assert (r.outcome, r.accepted, r.returncode, r.errors) == ("abnormal", False, rc, ())
    assert r.fault.startswith(fault)


@needs_oracle
def test_short_text_record_is_accepted():
    """Control for the test above: the same record with 300 B is read normally."""
    for fill in (b"\0", b" "):
        r = oracle.spect2_whole(_text(300, fill))
        assert (r.outcome, r.accepted, r.fault) == ("accept", True, None)

"""Level-5 coverage tooling (validation/coverage.py, validation/coverage_map.py).

The map, recipe and classification tests need nothing external; the corpus tests skip without
assignments/2, the oracle tests without emu2-cov.
"""

import numpy as np
import pytest

from conftest import needs_cov
from validation import coverage as C
from validation import oracle
from validation.coverage_map import MAP, WHY

needs_corpus = pytest.mark.skipif(not oracle.corpus("E1906211.222").is_file(), reason="corpus not found")


# ---------------------------------------------------------------- the map

@pytest.mark.parametrize("tool", list(MAP))
def test_map_consistent(tool):
    rs = MAP[tool]["routines"]
    assert len({r.name for r in rs}) == len(rs)
    spans = sorted((r.entry, r.end) for r in rs)
    for (a0, a1), (b0, _) in zip(spans, spans[1:]):
        assert a1 <= b0, "routine ranges overlap"
    for r in rs:
        assert 0 <= r.entry < r.end <= C.IMAGE
        assert 0 < r.instructions <= r.end - r.entry
        for a, (when, why, ref) in r.branches.items():
            assert r.entry <= a < r.end, f"{r.name} branch {a:#x} outside the routine"
            assert why in WHY and when and ref


def test_map_branch_totals():
    assert {t: sum(len(r.branches) for r in m["routines"]) for t, m in MAP.items()} == {"hwk2dat": 43, "spect2": 56}


# ---------------------------------------------------------------- classification and reporting

@pytest.mark.parametrize("taken,not_taken,state", [(True, True, "both"), (True, False, "taken"),
                                                   (False, True, "not_taken"), (False, False, "never")])
def test_branch_state(taken, not_taken, state):
    assert C.branch_state(taken, not_taken) == state


@pytest.mark.parametrize("state,why,listed", [("both", "spec", False), ("both", "tool", False),
                                              ("both", "gap", True), ("taken", "infeasible", True),
                                              ("never", "spec", True), ("not_taken", "tool", True)])
def test_is_open(state, why, listed):
    assert C.is_open({"state": state, "why": why}) is listed


def _fake(tool, executed=(), taken=(), not_taken=(), psp=0x87, stdout="", timed_out=False):
    """An OracleResult whose coverage marks the given image offsets."""
    base = (psp + 0x10) * 16
    maps = np.zeros((3, oracle.COV_SIZE), bool)
    for k, addrs in enumerate((executed, taken, not_taken)):
        maps[k, [base + a for a in addrs]] = True
    cov = oracle.Coverage(*(np.packbits(m) for m in maps), psp_seg=psp)
    oc, fault = oracle.outcome(stdout, "", None if timed_out else 0, timed_out, ())
    return oracle.OracleResult(tool, (), None, stdout, "", None if timed_out else 0, timed_out, 0.0,
                               oc == "accept", (), cov, b"", oc, fault)


def test_measurement_merges_and_records_first_hits():
    r = next(x for x in MAP["hwk2dat"]["routines"] if x.name == "bod_0a")
    a = sorted(r.branches)[0]
    m = C.Measurement()
    m.add(C.Case("one", "hwk2dat", None), _fake("hwk2dat", [r.entry, a], taken=[a]))
    m.add(C.Case("two", "hwk2dat", None), _fake("hwk2dat", [r.entry, a], taken=[a], not_taken=[a]))
    m.add(C.Case("three", "hwk2dat", None), _fake("hwk2dat", [r.entry, a], not_taken=[a]))
    rep = C.report(m, "t")
    bod = next(x for x in rep["tools"]["hwk2dat"]["routines"] if x["name"] == "bod_0a")
    b = next(x for x in bod["branch_list"] if x["addr"] == f"0x{a:04x}")
    assert (bod["covered"], b["state"], b["first_taken"], b["first_not_taken"]) == (2, "both", "one", "two")
    assert [x["new_branch_sides"] for x in m.runs] == [1, 1, 0]
    assert rep["tools"]["spect2"]["covered"] == 0 and not rep["abnormal"]
    assert "| bod_0a |" in C.markdown(rep)


def test_abnormal_runs_are_not_merged():
    r = next(x for x in MAP["hwk2dat"]["routines"] if x.name == "read_block")
    m = C.Measurement()
    m.add(C.Case("halt", "hwk2dat", None), _fake("hwk2dat", [r.entry], stdout="x\nHALT instruction!\n"))
    m.add(C.Case("hang", "hwk2dat", None), _fake("hwk2dat", [r.entry], timed_out=True))
    m.add(C.Case("ok", "hwk2dat", None), _fake("hwk2dat", range(r.entry, r.entry + r.instructions)))
    m.add(C.Case("stray", "hwk2dat", None), _fake("hwk2dat", [r.entry + r.instructions]))
    assert [x.get("abnormal", "")[:14] for x in m.runs] == ["abnormal: emu2", "hang: timeout", "",
                                                          "executed more "]
    assert m.maps["hwk2dat"][0].sum() == r.instructions


# ---------------------------------------------------------------- recipes

def _decode_spectrum(rec: bytes) -> list[int]:
    """Decode a 1a record per spec/hawk2.ksy (independently of build_spectrum)."""
    words = [int.from_bytes(rec[7 + 2 * j:9 + 2 * j], "little") for j in range(160)]
    pos, out = 7 + 320 + 2, []
    for ch in range(1280):
        size = (0, 1, 2, 4)[(words[ch // 8] >> (14 - 2 * (ch % 8))) & 3]
        out.append(int.from_bytes(rec[pos:pos + size], "little"))
        pos += size
    assert pos == len(rec)
    return out


@pytest.mark.parametrize("code,value,length", [(0, 0, 329), (1, 7, 1609), (2, 300, 2889), (3, 70000, 5449)])
def test_build_spectrum(code, value, length):
    rec = C.build_spectrum(b"\x1a\x81\x05", code, value)
    assert len(rec) == length == int.from_bytes(rec[3:5], "little")
    assert int.from_bytes(rec[5:7], "little") == (sum(rec) - rec[5] - rec[6]) & 0xFFFF
    assert int.from_bytes(rec[327:329], "little") == length - 329
    assert _decode_spectrum(rec) == [value] * 1280


def test_recipe_ops_without_corpus():
    assert C.materialise(C.Recipe(None)) == b""
    r = C.Recipe(None, (("splice", 0, 0, "0a0b0c0d"), ("set", 1, "ff"), ("trunc", 3)))
    assert C.materialise(r) == b"\x0a\xff\x0c"
    with pytest.raises(ValueError):
        C.materialise(C.Recipe(None, (("nope",),)))


@needs_corpus
def test_recipes_deterministic_and_json_roundtrip():
    cases = C.grow_cases(flips=4)
    assert len({c.id for c in cases}) == len(cases)
    for c in cases:
        if c.recipe:
            again = C.Recipe(**{"seed": c.to_json()["recipe"]["seed"],
                                "ops": tuple(tuple(o) for o in c.to_json()["recipe"]["ops"])})
            assert C.materialise(c.recipe) == C.materialise(again)


@needs_corpus
def test_flip_changes_only_count_bytes():
    seed = oracle.corpus("E1906211.222").read_bytes()
    data = C.materialise(C.Recipe("E1906211.222", (("flip", 3, 4),)))
    assert len(data) == len(seed) and 1 <= sum(x != y for x, y in zip(data, seed)) <= 4


@needs_corpus
@pytest.mark.parametrize("f", ["E0001011.200", "E1906211.222"])
def test_walk_frames_corpus(f):
    recs = list(C.walk(oracle.corpus(f).read_bytes()))
    assert recs[0][1] == 0x0A and all(o2 == o1 + n for (o1, _, n), (o2, _, _) in zip(recs, recs[1:]))


@needs_cov
def test_measure_small_set():
    f = "E1906211.222"
    cases = [C.Case("h", "hwk2dat", C.Recipe(f)), C.Case("s", "spect2", C.Recipe(f), C.whole("l")),
             C.Case("cut", "hwk2dat", C.Recipe(f, (("trunc", 26),)))]
    rep = C.report(C.measure(cases, workers=3), "test")
    h = {r["name"]: r for r in rep["tools"]["hwk2dat"]["routines"]}
    assert 0 < h["bod_0a"]["covered"] < h["bod_0a"]["instructions"]   # the reject path needs a bad BOD
    assert 0 < rep["tools"]["spect2"]["covered"] <= rep["tools"]["spect2"]["instructions"]
    assert not rep["abnormal"]
    loop = {b["addr"]: b for b in h["record_loop"]["branch_list"]}
    assert loop["0x0a8e"]["first_not_taken"] == "cut"   # EOF right after a tag: only the truncated input


def test_build_spectrum_partial():
    rec = C.build_spectrum(b"\x1a\x81\x05", 3, 70000, 8)
    assert len(rec) == 329 + 32 and _decode_spectrum(rec) == [70000] * 8 + [0] * 1272

"""validation/cli.py: golden compares outcomes (a hang or an emulator fault is never a correct reject), and
summary.json records outcome and fault. The tests with fake oracle results need no emu2."""

import json

import pytest

from conftest import needs_oracle
from validation import cli, oracle


def _result(tool: str, stdout: str = "", rc: int | None = 0, timed_out: bool = False,
            stderr: str = "") -> oracle.OracleResult:
    errors = oracle.classify(stdout)
    oc, fault = oracle.outcome(stdout, stderr, rc, timed_out, errors)
    raw = stdout.encode("cp437")
    return oracle.OracleResult(tool, (), "X.DAT", stdout, stderr, rc, timed_out, 0.1, oc == "accept", errors,
                               None, raw, oc, fault)


def _summary(outcomes: dict[str, str], records: int = 0) -> dict[str, dict]:
    return {label: {"outcome": oc, "fault": None, "records": records if label == "hwk2dat" else None,
                    "unparsed_lines": 0, "stdout_bytes": 0, "stdout_sha256": ""}
            for label, oc in outcomes.items()}


V1 = "D2103241.243"   # expected: every run rejects
LABELS = ("hwk2dat", "spect2_l", "spect2_t")


def test_golden_passes_on_expected_reject():
    assert all(cli.golden_checks(V1, _summary(dict.fromkeys(LABELS, "reject"))).values())


@pytest.mark.parametrize("label", LABELS)
@pytest.mark.parametrize("bad", ["hang", "abnormal", "accept"])
def test_golden_fails_when_a_reject_is_not_a_reject(label, bad):
    """Under the old 'accepted == False' check, a hang or abnormal run passed as a correct reject."""
    checks = cli.golden_checks(V1, _summary({**dict.fromkeys(LABELS, "reject"), label: bad}))
    assert [k for k, v in checks.items() if not v] == [f"{label} outcome reject"]


@pytest.mark.parametrize("bad", ["hang", "abnormal", "reject"])
def test_golden_fails_when_an_accept_is_not_an_accept(bad):
    f = "E1906211.222"
    s = _summary({**dict.fromkeys(LABELS, "accept"), "spect2_t": bad}, records=cli.EXPECT[f][1])
    assert [k for k, v in cli.golden_checks(f, s).items() if not v] == ["spect2_t outcome accept"]


def test_summary_json_has_outcome_and_fault(tmp_path, monkeypatch):
    fake = [_result("hwk2dat", "partial", rc=None, timed_out=True),
            _result("spect2", "x\nHALT instruction!\n"),
            _result("spect2", "File is not version 2 Data Format\n")]
    monkeypatch.setattr(oracle, "run_many", lambda jobs, workers: fake)
    s = cli.write_runs(tmp_path, tmp_path / "X.DAT", 1)
    on_disk = json.loads((tmp_path / "summary.json").read_text())
    assert on_disk == s
    assert [(v["outcome"], v["fault"], v["accepted"]) for v in s.values()] == [
        ("hang", "timeout", False),
        ("abnormal", "emu2 HALT instruction (stray code)", False),
        ("reject", None, False)]


@needs_oracle
def test_summary_json_real_abnormal_run(tmp_path):
    """A generated input (BOD + a 600 B ea record) that makes SPECT2 run into stray code."""
    def rec(tag, body):
        head = bytes([tag, 1, 1]) + (7 + len(body)).to_bytes(2, "little")
        return head + ((sum(head) + sum(body)) & 0xFFFF).to_bytes(2, "little") + body
    f = tmp_path / "GEN.DAT"
    f.write_bytes(rec(0x0A, bytes(17) + b"\x02") + rec(0xEA, b"\x04abcd" + bytes(595)) + b"\xff")
    s = json.loads(json.dumps(cli.write_runs(tmp_path / "out", f, 3)))
    assert s["spect2_l"]["outcome"] == s["spect2_t"]["outcome"] == "abnormal"
    assert s["spect2_l"]["fault"].startswith("emu2 HALT") and not s["spect2_l"]["accepted"]
    assert json.loads((tmp_path / "out" / "summary.json").read_text()) == s

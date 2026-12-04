"""Run the vendor DOS tools (HWK2DAT.EXE, SPECT2.EXE) under emu2 as a test oracle.

Each run gets a fresh temp dir (``$HAWK_TMP``, default ``/tmp``, a tmpfs) holding a copy of the EXE and
an 8.3 copy of the input; the dir is the emu2 cwd (``C:``), stdin is ``/dev/null``, and the dir is
deleted as soon as the result is read. The EXEs are only ever used here, by the test suite; the
decoder must never call them.

Paths:
- emu2: ``$EMU2``, else ``.cache/emu2/emu2`` (built by ``tools/build_emu2.sh``).
- emu2 with coverage: ``$EMU2_COV_BIN``, else ``.cache/emu2/emu2-cov``.
- vendor EXEs and corpus: ``$HAWK_ASSIGN``, else ``<repo>/assignments/2``.

Every run has one ``outcome`` (``OUTCOMES``):
- ``accept``: the tool ran to completion with no reject marker;
- ``reject``: the tool gave up on the file by itself (a ``REJECT_MARKERS`` message or a Turbo Pascal runtime
  error; codes in ``errors``);
- ``hang``: still running after ``timeout`` seconds, or past ``MAX_OUTPUT`` bytes of output; the whole process
  group is killed;
- ``abnormal``: the emulated program did not end normally: emu2 executed a HLT (``HALT instruction!``, the
  guest ran into stray code), emu2 reported a fault on stderr (``emu2: ...``, e.g. an unimplemented opcode),
  emu2 died on a signal or exited non-zero. ``fault`` says which.
``accepted`` is ``outcome == "accept"``. A hang or abnormal run is neither accept nor reject.

The input file name matters only cosmetically: both tools echo it (HWK2DAT as given, SPECT2 in lower
case), and the output is otherwise byte-identical. Use the same ``name`` when comparing outputs.

Usage::

    from validation import oracle
    r = oracle.run("hwk2dat", oracle.corpus("E0001011.200"))
    r.accepted, r.stdout[:80]
    rs = oracle.run_many([oracle.Job("hwk2dat", p) for p in paths], workers=8)
    oracle.spect2_whole(path, "l"); oracle.spect2_record(path, "01JAN00", "12:05")
"""

from __future__ import annotations

import os
import re
import shutil
import signal
import subprocess
import tempfile
import time
from collections.abc import Iterable, Iterator, Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent  # src/task2-impl
REPO = ROOT.parent.parent
TOOLS = {"hwk2dat": "HWK2DAT.EXE", "spect2": "SPECT2.EXE"}
CORPUS = ("E0001011.200", "E1906211.222", "D2103241.243")

# Messages after which the tool gives up on the file (found in the outputs and with `strings`).
# Each maps to a short code.
REJECT_MARKERS = {
    "This file is not version 2.0 data format": "not_v2",       # HWK2DAT
    "File is not version 2 Data Format": "not_v2",              # SPECT2
    "Bad Record Type found": "bad_record_type",                 # both
    "Cannot Open file": "cannot_open",                          # both
    "Need to include data file name": "no_file_name",           # HWK2DAT
    "Error missing file name or incorrect number of arguments": "usage",  # SPECT2
    "Error: incorrect time format": "bad_time",                 # SPECT2
    "Error: incorrect date format": "bad_date",                 # SPECT2
    "Error bad parameter": "bad_parameter",                     # SPECT2
}
# emu2 9d8698d fault exits: cpu.c i_halt() prints this on stdout and exits 0; dbg.c print_error() prints
# "<prog>: <message>" on stderr and exits 1.
EMU_HALT = "HALT instruction!"
EMU_ERROR = re.compile(r"^.*?emu2[^:\n]*: (.+)$", re.M)
OUTCOMES = ("accept", "reject", "hang", "abnormal")
MAX_OUTPUT = 64 << 20   # bytes of stdout before a run counts as a hang (largest corpus output: ~0.1 MB)
RUNTIME_ERROR = re.compile(r"Runtime error (\d+) at ([0-9A-F]{4}:[0-9A-F]{4})")  # Turbo Pascal RTL

# Coverage dump written by emu2-cov to $EMU2_COV (see tools/emu2-cov.patch):
#   16-byte header: magic b"EMU2COV1", u32 LE first-program PSP segment, u32 LE reserved,
#   then three 1 MiB byte maps indexed by linear address: executed, jump taken, jump not taken.
COV_MAGIC = b"EMU2COV1"
COV_SIZE = 1 << 20


def _env_path(var: str, default: Path) -> Path:
    v = os.environ.get(var)
    return Path(v) if v else default


def emu2_path(coverage: bool = False) -> Path | None:
    """The emu2 (or emu2-cov) binary, or None if it is not built."""
    p = (_env_path("EMU2_COV_BIN", ROOT / ".cache/emu2/emu2-cov") if coverage
         else _env_path("EMU2", ROOT / ".cache/emu2/emu2"))
    if not p.is_absolute() and not p.exists():
        found = shutil.which(str(p))
        p = Path(found) if found else p
    return p if p.is_file() and os.access(p, os.X_OK) else None


def assign_dir() -> Path:
    return _env_path("HAWK_ASSIGN", REPO / "assignments/2")


def corpus(name: str) -> Path:
    """Path of a corpus file or vendor EXE in assignments/2 (never copied into this tree)."""
    return assign_dir() / name


def available(coverage: bool = False) -> bool:
    """True if emu2 (or emu2-cov) and both vendor EXEs are present."""
    return emu2_path(coverage) is not None and all((assign_dir() / e).is_file() for e in TOOLS.values())


@dataclass(frozen=True)
class Coverage:
    """Bit-packed linear-address maps (1 MiB address space): executed, jump taken, jump not taken."""

    executed: np.ndarray
    taken: np.ndarray
    not_taken: np.ndarray
    psp_seg: int = 0

    @classmethod
    def from_bytes(cls, raw: bytes) -> Coverage:
        if len(raw) != 16 + 3 * COV_SIZE or raw[:8] != COV_MAGIC:
            raise ValueError(f"bad coverage dump ({len(raw)} B, magic {raw[:8]!r})")
        psp = int.from_bytes(raw[8:12], "little")
        maps = np.frombuffer(raw, np.uint8, 3 * COV_SIZE, 16).reshape(3, COV_SIZE) != 0
        return cls(*(np.packbits(m) for m in maps), psp_seg=psp)

    @classmethod
    def empty(cls) -> Coverage:
        z = np.zeros(COV_SIZE // 8, np.uint8)
        return cls(z, z.copy(), z.copy())

    def __or__(self, other: Coverage) -> Coverage:
        return Coverage(self.executed | other.executed, self.taken | other.taken,
                        self.not_taken | other.not_taken, self.psp_seg or other.psp_seg)

    @staticmethod
    def _addrs(bits: np.ndarray) -> np.ndarray:
        return np.flatnonzero(np.unpackbits(bits))

    def executed_addrs(self) -> np.ndarray:
        return self._addrs(self.executed)

    def taken_addrs(self) -> np.ndarray:
        return self._addrs(self.taken)

    def not_taken_addrs(self) -> np.ndarray:
        return self._addrs(self.not_taken)

    def counts(self) -> dict[str, int]:
        pc = lambda b: int(np.unpackbits(b).sum())
        return {"executed": pc(self.executed), "taken": pc(self.taken), "not_taken": pc(self.not_taken)}


@dataclass(frozen=True)
class OracleResult:
    tool: str
    args: tuple[str, ...]
    input_name: str | None
    stdout: str          # CP437-decoded, CRLF -> LF
    stderr: str
    returncode: int | None
    timed_out: bool
    duration: float      # seconds, wall clock
    accepted: bool       # outcome == "accept"
    errors: tuple[str, ...] = ()  # reject codes found, e.g. ("not_v2",), ("runtime_error_100",)
    coverage: Coverage | None = field(default=None, repr=False)
    stdout_raw: bytes = field(default=b"", repr=False)
    outcome: str = "accept"       # one of OUTCOMES
    fault: str | None = None      # why a run is "hang" or "abnormal"


@dataclass(frozen=True)
class Job:
    tool: str
    input: Path | str | bytes | None
    args: tuple[str, ...] = ()
    name: str | None = None


def classify(stdout: str) -> tuple[str, ...]:
    """Reject codes found in a tool's output, in order of first appearance, without duplicates."""
    hits = [(stdout.find(m), code) for m, code in REJECT_MARKERS.items() if m in stdout]
    hits += [(m.start(), f"runtime_error_{m.group(1)}") for m in RUNTIME_ERROR.finditer(stdout)]
    out: list[str] = []
    for _, code in sorted(hits):
        if code not in out:
            out.append(code)
    return tuple(out)


_83 = re.compile(r"^[A-Z0-9_$~!#%&'(){}^@-]{1,8}(\.[A-Z0-9_$~!#%&'(){}^@-]{1,3})?$")


def dos_name(name: str | None) -> str:
    """The 8.3 name used inside DOS: the upper-cased name if it is valid 8.3, else INPUT.DAT."""
    if name and _83.match(name.upper()):
        return name.upper()
    return "INPUT.DAT"


def _decode(raw: bytes) -> str:
    return raw.decode("cp437").replace("\r\n", "\n")


def outcome(stdout: str, stderr: str, returncode: int | None, timed_out: bool, errors: Sequence[str],
            fault: str | None = None) -> tuple[str, str | None]:
    """(outcome, fault) of a finished run; see the module docstring."""
    if timed_out:
        return "hang", fault or "timeout"
    if EMU_HALT in stdout:
        return "abnormal", "emu2 HALT instruction (stray code)"
    if (m := EMU_ERROR.search(stderr)):
        return "abnormal", f"emu2 fault: {m.group(1).strip()}"
    if returncode is None or returncode < 0:
        return "abnormal", f"emu2 killed by signal {-returncode if returncode else '?'}"
    if returncode != 0 and not errors:
        return "abnormal", f"emu2 exit status {returncode}"
    return ("reject" if errors else "accept"), None


def _run_bounded(cmd: list[str], cwd: Path, env: dict, timeout: float, out_path: Path, err_path: Path
                 ) -> tuple[int | None, bool, str | None]:
    """Run cmd with stdout/stderr to files in the (tmpfs) work dir; kill its process group on timeout or
    when stdout passes MAX_OUTPUT. Returns (returncode, hung, why)."""
    with open(out_path, "wb") as out, open(err_path, "wb") as err:
        p = subprocess.Popen(cmd, cwd=cwd, env=env, stdin=subprocess.DEVNULL, stdout=out, stderr=err,
                             start_new_session=True)
        deadline = time.monotonic() + timeout
        wait, why = 0.002, None
        try:
            while True:
                try:
                    rc = p.wait(timeout=wait)
                except subprocess.TimeoutExpired:
                    rc = None
                if out_path.stat().st_size > MAX_OUTPUT:
                    why = f"output over {MAX_OUTPUT} bytes"
                elif rc is not None:
                    return rc, False, None
                elif time.monotonic() >= deadline:
                    why = f"timeout after {timeout:g} s"
                if why:
                    return None, True, why
                wait = min(wait * 2, 0.05)
        finally:   # also on KeyboardInterrupt etc.: emu2 is in its own session and would outlive us
            if p.poll() is None or why:
                try:
                    os.killpg(p.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                p.wait()


def run(tool: str, input_path: Path | str | bytes | None, args: Sequence[str] = (), *,
        coverage: bool = False, timeout: float = 20, name: str | None = None) -> OracleResult:
    """Run one vendor tool on one input under emu2.

    tool: "hwk2dat" or "spect2". input_path: a file, raw bytes, or None (no file argument).
    args: arguments before the file name (SPECT2: format sdate stime edate etime).
    name: the DOS file name; default is the input's own name if 8.3, else INPUT.DAT.
    """
    exe = TOOLS[tool.lower()]
    emu = emu2_path(coverage)
    if emu is None:
        raise FileNotFoundError(f"emu2{'-cov' if coverage else ''} not found; run tools/build_emu2.sh "
                                f"or set {'EMU2_COV_BIN' if coverage else 'EMU2'}")
    if isinstance(input_path, bytes):
        data, dname = input_path, dos_name(name)
    elif input_path is None:
        data, dname = None, None
    else:
        data, dname = Path(input_path).read_bytes(), dos_name(name or Path(input_path).name)

    with tempfile.TemporaryDirectory(prefix="hawk-oracle-", dir=os.environ.get("HAWK_TMP", "/tmp")) as tmp:
        work = Path(tmp)
        shutil.copyfile(assign_dir() / exe, work / exe)
        if data is not None:
            (work / dname).write_bytes(data)
        env = dict(os.environ)
        env.pop("EMU2_DEBUG", None)  # never write a CPU trace
        cov_file = work / "cov.bin"
        if coverage:
            env["EMU2_COV"] = str(cov_file)
        cmd = [str(emu), exe, *args, *([dname] if dname else [])]
        t0 = time.perf_counter()
        rc, timed_out, why = _run_bounded(cmd, work, env, timeout, work / "stdout.bin", work / "stderr.bin")
        duration = time.perf_counter() - t0
        with open(work / "stdout.bin", "rb") as f:
            out = f.read(min(MAX_OUTPUT, os.fstat(f.fileno()).st_size))
        with open(work / "stderr.bin", "rb") as f:
            err = f.read(1 << 20)
        cov = None
        if coverage and cov_file.is_file():
            cov = Coverage.from_bytes(cov_file.read_bytes())

    stdout, stderr = _decode(out), _decode(err)
    errors = classify(stdout)
    oc, fault = outcome(stdout, stderr, rc, timed_out, errors, why)
    return OracleResult(tool.lower(), tuple(args), dname, stdout, stderr, rc, timed_out,
                        duration, oc == "accept", errors, cov, out, oc, fault)


def _as_job(j: Job | tuple) -> Job:
    return j if isinstance(j, Job) else Job(*j)


def iter_many(jobs: Iterable[Job | tuple], *, workers: int = 8, coverage: bool = False,
              timeout: float = 20) -> Iterator[OracleResult]:
    """Like run_many, but yields results in job order as they finish, so callers can merge
    coverage or write results incrementally without holding them all."""
    jobs = iter(jobs)
    with ThreadPoolExecutor(max_workers=max(1, workers)) as ex:
        pending = []
        def submit(n: int) -> None:
            for j in jobs:
                j = _as_job(j)
                pending.append(ex.submit(run, j.tool, j.input, j.args, coverage=coverage,
                                         timeout=timeout, name=j.name))
                if len(pending) >= n:
                    break
        submit(2 * workers)
        while pending:
            yield pending.pop(0).result()
            submit(len(pending) + 1)


def run_many(jobs: Iterable[Job | tuple], *, workers: int = 8, coverage: bool = False,
             timeout: float = 20) -> list[OracleResult]:
    """Run many jobs (Job or (tool, input, args, name) tuples) on a thread pool; results in job order.
    Keep workers <= 8 while other streams share the CPU (WORKPLAN "Compute")."""
    return list(iter_many(jobs, workers=workers, coverage=coverage, timeout=timeout))


# SPECT2 date window that covers every record of both v2 corpus files (00..99 two-digit years).
WHOLE_WINDOW = ("01jan00", "00:00", "31dec99", "23:59")


def hwk2dat(input_path: Path | str | bytes, **kw) -> OracleResult:
    return run("hwk2dat", input_path, **kw)


def spect2_whole(input_path: Path | str | bytes, fmt: str = "l", **kw) -> OracleResult:
    """SPECT2 over the whole file: fmt "l" (256 + 1024 count lists) or "t" (table)."""
    return run("spect2", input_path, (fmt, *WHOLE_WINDOW), **kw)


def spect2_record(input_path: Path | str | bytes, date: str, hhmm: str, fmt: str = "l", **kw) -> OracleResult:
    """SPECT2 for one record minute (start == end). date like "01JAN00", hhmm like "12:05"."""
    return run("spect2", input_path, (fmt, date.lower(), hhmm, date.lower(), hhmm), **kw)

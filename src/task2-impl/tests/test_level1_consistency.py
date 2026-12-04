"""Evidence level 1: internal consistency of the three corpus files, read with hawk/ (generated from
spec/hawk2.ksy, spec/hawk1.ksy). Every check of hawk.checks.consistency must pass with a non-zero count."""

import pytest

pytest.importorskip("kaitaistruct", reason="needs kaitaistruct==0.11 (requested in docs/status/C.md)")

import hawk  # noqa: E402
from hawk import checks, model as m  # noqa: E402
from validation import oracle  # noqa: E402

CORPUS = {"E0001011.200": 2, "E1906211.222": 2, "D2103241.243": 1}
# Counts from spec/RE_NOTES.md §1-2 and RE_NOTES_v1.md §2.
EXPECTED = {
    "E0001011.200": dict(records=11894, long=6032, spectra=390, minutes=391, short=5862),
    "E1906211.222": dict(records=442, long=310, spectra=8, minutes=9, short=132),
    "D2103241.243": dict(records=10689, long=4842, spectra=389, minutes=390, short=5847),
}
ALWAYS = {"format", "tiles_file", "write_back_identical", "checksum", "len_matches_payload", "bod_len",
          "pstr_fills_payload", "minute_header_len_37", "spectrum_len_values", "spectrum_code0_is_zero",
          "spectrum_within_tool_limit", "spectrum_hi_sum_eq_lo_sum", "run_id_eq_bod", "seq_plus_1",
          "short_items_per_minute", "spectrum_per_minute", "spectrum_last_in_minute",
          "total_cpm_eq_sum_hi", "total_cpm_eq_sum_lo", "gamma_cpm_eq_sum_hi_0_100"}


@pytest.fixture(scope="module", params=list(CORPUS))
def corpus_file(request):
    p = oracle.corpus(request.param)
    if not p.is_file():
        pytest.skip(f"{p} missing")
    data = p.read_bytes()
    return request.param, data, hawk.parse(data)


def test_version_detected(corpus_file):
    name, data, f = corpus_file
    assert hawk.detect_version(data) == f.version == CORPUS[name]


def test_counts(corpus_file):
    name, data, f = corpus_file
    e = EXPECTED[name]
    assert (len(f), len(f.long_records), len(f.spectra), len(f.minutes()), len(f.short_items)) == \
        (e["records"], e["long"], e["spectra"], e["minutes"], e["short"])


def test_all_checks_pass(corpus_file):
    name, data, f = corpus_file
    rep = checks.consistency(f, data)
    assert rep.failures() == {}
    summary = rep.summary()
    want = ALWAYS | ({"bod_version_2", "bod_seq_0"} if f.version == 2 else set())
    assert want <= set(summary), want - set(summary)
    assert all(summary[k] > 0 for k in want)


def test_no_unparsed_bytes(corpus_file):
    name, data, f = corpus_file
    assert sum(r.size for r in f.records) == len(data)
    assert all(not r.extra for r in f.long_records)


def test_write_back_identical(corpus_file):
    name, data, f = corpus_file
    assert hawk.write(f, fix=False) == data
    assert hawk.write(f, fix=True) == data          # recomputing len/checksum/len_values changes nothing


def test_kaitai_write_back_identical(corpus_file):
    """The generated --read-write code itself writes the file back byte for byte."""
    from kaitaistruct import BytesIO, KaitaiStream
    from hawk._gen import hawk1, hawk2
    name, data, f = corpus_file
    k = (hawk2.Hawk2 if f.version == 2 else hawk1.Hawk1)(KaitaiStream(BytesIO(data)))
    k._read()
    io = KaitaiStream(BytesIO(bytearray(len(data))))
    k._write(io)
    assert bytes(io.to_byte_array()) == data


def test_spectrum_codes_minimal(corpus_file):
    """The instrument uses the smallest width code for every count (RE_NOTES.md §3 ranges)."""
    from hawk.writer import min_code
    name, data, f = corpus_file
    for r in f.spectra:
        assert r.payload.codes == tuple(min_code(n) for n in r.payload.counts)


# Sum of the short-item doses over the complete minutes / sum of the row's D (spec/hawk2.ksy
# short_item doc, RE_NOTES.md §4, RE_NOTES_v1.md §2): E1906211 per minute 0.998..1.003;
# E0001011 and D2103241 whole file 1.009.
DOSE_RATIO = {"E0001011.200": (1.009, 0.001), "E1906211.222": (1.0005, 0.003), "D2103241.243": (1.009, 0.001)}  # RE_NOTES_v1.md §2


def test_short_item_dose_sum(corpus_file):
    """The 15 samples of a complete minute sum to that minute's D in the row text."""
    name, data, f = corpus_file
    prefix = {"p": 1e-12, "n": 1e-9, "u": 1e-6, "m": 1e-3}
    total = d_text = 0.0
    per_minute = []
    for mi in f.minutes():
        if not mi.of_kind("spectrum", f.version):
            continue
        fields = checks.row_fields(mi)
        d = float(fields[19]) * prefix[fields[20].strip()[0]]
        s = sum(r.dose_gy for r in mi.records if r.is_short)
        total, d_text = total + s, d_text + d
        per_minute.append(s / d)
    want, tol = DOSE_RATIO[name]
    assert total / d_text == pytest.approx(want, abs=tol)
    if name == "E1906211.222":
        assert all(0.998 <= r <= 1.003 for r in per_minute), per_minute


def test_strict_rejects_bad_checksum():
    data = bytearray(oracle.corpus("E1906211.222").read_bytes())
    data[30] ^= 0x01                                  # inside the first TEXT record after the BOD
    with pytest.raises(hawk.HawkFormatError, match="checksum"):
        hawk.parse(bytes(data))
    res = hawk.read(bytes(data), strict=False)
    assert any("checksum" in p for p in res.problems)
    assert hawk.write(res.file, fix=False) == bytes(data)


@pytest.mark.parametrize("cut", [1, 4, 6, 20, 24389])
def test_truncated_raises(cut):
    data = oracle.corpus("E1906211.222").read_bytes()[:cut]
    with pytest.raises(hawk.HawkFormatError):
        hawk.parse(data)


def test_v1_rejected_as_v2():
    with pytest.raises(hawk.HawkFormatError):
        hawk.parse(oracle.corpus("D2103241.243"), version=2)


def test_unknown_tag_rejected():
    fb = hawk.FileBuilder()
    fb.bod()
    fb.raw_record(0x7B, b"xyz")
    with pytest.raises(hawk.HawkFormatError, match="not in rec_type"):
        hawk.parse(fb.bytes())
    assert hawk.read(fb.bytes(), strict=False).file == fb.file()


def test_extra_payload_bytes_flagged():
    fb = hawk.FileBuilder()
    fb.bod()
    fb.long(0xEA, m.Text("abc"), extra=b"\x00\x01")
    with pytest.raises(hawk.HawkFormatError, match="not parsed"):
        hawk.parse(fb.bytes())
    assert hawk.read(fb.bytes(), strict=False).file == fb.file()


@pytest.mark.parametrize("version,lo_width", [(2, 1.5), (1, 1.0)])
def test_channel_geometry(version, lo_width):
    """channel.is_high_gain / y_low_kev_um / bin_width_kev_um as the spec expressions define them.
    The cut gamma_cpm == sum(hi[0:100]) (check gamma_cpm_eq_sum_hi_0_100) sits at 10 keV/um."""
    assert m.y_low_kev_um(checks.GAMMA_CUT_CHANNEL, version) == pytest.approx(10.0)
    for i in (0, 1, 255):
        assert m.bin_width_kev_um(i, version) == 0.1 and m.y_low_kev_um(i, version) == pytest.approx(i * 0.1)
    for i in (256, 257, 1279):
        assert m.bin_width_kev_um(i, version) == lo_width
        assert m.y_low_kev_um(i, version) == pytest.approx((i - 256) * lo_width)
    assert (m.N_HI, m.N_LO) == (256, 1024)


def test_width_map_bit_order():
    """channel.code = (width_map[i/8] >> (14 - 2*(i%8))) & 3; codes_to_width_map is its inverse."""
    codes = tuple((i * 7 + i // 9) % 4 for i in range(m.N_CHANNELS))
    wm = m.codes_to_width_map(codes)
    assert m.code_at(wm, 0) == wm[0] >> 14 and m.code_at(wm, 7) == wm[0] & 3
    assert m.width_map_to_codes(wm) == codes

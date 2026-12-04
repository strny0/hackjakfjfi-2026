"""oracle_parse on fixed text; needs no emu2."""

from validation.oracle_parse import parse_hwk2dat, parse_spect2

HW = """Program HawkData Version 2.0 01Jul03

=> Open Data File for read mode
=> attempting to open Data File =X.DAT
--- Display All Data in File 
[BOD  ] 12:00:14 01JAN00,  RunId $68
 *** Version 2.0 Data File Ok ***
[TEXT ] --Hawk Startup 
, 12:01:12, 01JAN00, 0000:00:00, -698 , V ,  1.5 , uA , 22 , C , NoGpsTim, Bram    , , , , , , , , ,_________, 64, 62, 2.374, nG,  964.9, pG, 32.81, nS, 13.82,  1.00007, No mPeak,   60,     1,  0.61224, cPeakOk,    0,     0,  0.00000
, 18:31:20, 01JAN00, 0006:30:04, -725 , V ,  1.2 , uA , 23 , C , No Sats , Bram    , , , , , , , , ,Ready to Close Data File
zzz
"""


def test_hwk2dat_record_and_partial():
    h = parse_hwk2dat(HW)
    assert h.file_name == "X.DAT" and h.version_ok and h.ready_to_close
    assert h.bod[0]["run_id"] == "68" and h.texts == ["--Hawk Startup "]
    (r,) = h.records
    assert r.raw["dose_unit"] == "nG" and r.raw["gamma_dose"] == "964.9"
    assert r.values["total_cpm"] == 64 and abs(r.values["gamma_dose_ngy"] - 0.9649) < 1e-12
    assert h.partial["time"] == "18:31:20"
    assert h.unparsed == [(11, "zzz")]


def test_spect2_lists_and_reject():
    s = parse_spect2("Program SPECT2 10Dec04 Version 2.01\nAccumulated 2 minutes  of data\n"
                     "Magnified Spectrum 0 to  25.50 keV/um @ 0.1000 keV/um\n  1  2\n  3\n"
                     "Spectrum 0 to 1024 keV/um @ 1.5 keV/um\n  4 5\n")
    assert (s.accumulated_minutes, s.hi, s.lo) == (2, [1, 2, 3], [4, 5])
    r = parse_spect2(" *** ERROR ***\n File is not version 2 Data Format\n")
    assert r.errors == ("not_v2",) and r.unparsed == []

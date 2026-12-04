meta:
  id: hawk1
  title: HAWK TEPC data file, version 1 (Hawk 2.20 05Aug02 firmware)
  file-extension: ["243"]
  endian: le
  encoding: ASCII
  -status-legend: >
    unverified = guessed, nothing checked;
    consistent = holds on every record of D2103241.243, and/or the v2 tools' parsing code
    decodes it the same way once the file is patched to v2 (see RE_NOTES_v1.md, §4), but
    no oracle accepts the unpatched v1 file;
    oracle-confirmed = not used: both vendor tools reject v1, so no v1 field is oracle-confirmed;
    unresolved = open question, see RE_NOTES_v1.md.
  -evidence-legend: >
    "corpus" = checked on every record of D2103241.243;
    "patch" = HWK2DAT/SPECT2 run on a patched copy (BOD version byte added, ba retagged 1a,
    checksums re-fixed), output compared with this spec (RE_NOTES_v1.md, §4);
    "code 0xNNN" = HWK2DAT.EXE image offset (as in hawk2.ksy / RE_NOTES.md);
    "instr" = the instrument's own TEXT records in the same file;
    "v2" = same layout as hawk2.ksy.
doc: |
  A v1 file has the same framing as v2 (hawk2.ksy): a flat stream of records, no file
  header, no padding, records to EOF. The first byte (tag) selects the shape:

  * short item (tags 0xaa, 0x9a, 0x4a, 0x3a): 3 bytes, tag + u2 value;
  * long record (any other tag): 7-byte header [tag][run_id][seq][len u2][cksum u2] then
    `len - 7` payload bytes.

  Differences from v2 (RE_NOTES_v1.md, §3):
  * BOD (0a) is 24 bytes long and has no version byte (v2: 25 bytes, version = 2). This is
    what both vendor tools reject.
  * The spectrum record has tag 0xba (v2: 0x1a); its payload layout is identical.
  * The file starts with 2 TEXT records that carry the previous run's run_id and seq
    (0x66, seq 0x67 and 0x68); seq restarts at 0 with the BOD.
  * Low-gain channels are 1.0 keV/um wide (instrument Q table text), not 1.5 as the
    instrument states for the v2 files.
doc-ref: src/task2-impl/spec/RE_NOTES_v1.md

seq:
  - id: records
    type: record
    repeat: eos
    -status: consistent
    -evidence: corpus (10 689 records, 326 867 / 326 867 B, 0 left over, 0 bad checksums); patch (HWK2DAT walks the whole file)

types:
  record:
    seq:
      - id: tag
        type: u1
        enum: rec_type
        -status: consistent
        -evidence: corpus (tags 0a ea 5a 6b 6a ba aa 9a only); v2; patch (HWK2DAT stops with "Bad Record Type found -> BA" until ba is retagged)
      - id: body
        type:
          switch-on: tag
          cases:
            'rec_type::dose_sample_a': short_item
            'rec_type::dose_sample_b': short_item
            'rec_type::doseq_sample_a': short_item
            'rec_type::doseq_sample_b': short_item
            _: long_record
        -status: consistent
        -evidence: corpus (3-byte aa/9a items and checksummed long records tokenise to EOF); v2 code 0xa4f
    instances:
      is_short:
        value: >-
          tag == rec_type::dose_sample_a or tag == rec_type::dose_sample_b
          or tag == rec_type::doseq_sample_a or tag == rec_type::doseq_sample_b
        -status: consistent
        -evidence: corpus; v2 code 0xa4f (4a/3a absent from v1 corpus, taken over from v2)

  short_item:
    doc: |
      4-second dose sample, as in v2. 15 per minute (12 in the last, incomplete minute).
      526 of 5 847 values are 0.
    seq:
      - id: raw
        type: u2
        -status: consistent
        -evidence: corpus (whole-file sum of samples / sum of D text = 1.009); v2; patch (HWK2DAT reads and discards them)
    instances:
      decade:
        value: raw >> 11
        -status: consistent
        -evidence: v2 code 0x1480
      mantissa:
        value: raw & 0x7ff
        -status: consistent
        -evidence: v2 code 0x1480
      log10_dose_gy:
        value: decade + mantissa / 2048.0 - 15
        doc: |
          Dose of the sample in Gy is 10 ** log10_dose_gy (v2 formula, code 0x1480).
          Summed over the file: 2.960e-6 Gy against 2.933e-6 Gy from the minute D texts
          (ratio 1.009; E0001011 gives 1.009 with the same formula). Per minute the ratio
          scatters 0.25..1.42 (median 0.72) at a median D of 1.3 nGy/min, as on E0001011. Whether raw
          == 0 means zero dose or 1e-15 Gy is not determined (the difference is negligible).
        -status: consistent
        -evidence: corpus sum vs 6b D text; v2 code 0x1480

  long_record:
    seq:
      - id: run_id
        type: u1
        doc: |
          0x5e (the BOD run id) in every record from the BOD on. The 2 TEXT records before
          the BOD carry 0x66, presumably the previous run's id.
        -status: consistent
        -evidence: corpus; patch (HWK2DAT prints "RunId $5E" from the BOD)
      - id: seq_no
        type: u1
        doc: +1 mod 256 per long record; 0x67, 0x68 in the 2 pre-BOD records, 0 at the BOD.
        -status: consistent
        -evidence: corpus (one break, at the BOD; short items not counted)
      - id: len
        type: u2
        -status: consistent
        -evidence: corpus (counts the whole record; walk ends exactly at EOF); v2 code 0xa4f
      - id: checksum
        type: u2
        doc: (sum of all record bytes except these two) & 0xffff. The decoder validates it.
        -status: consistent
        -evidence: corpus (4 842 long records, 0 bad)
      - id: payload
        size: len - 7
        type:
          switch-on: _parent.tag
          cases:
            'rec_type::bod': bod
            'rec_type::text': pstr
            'rec_type::minute_header': minute_header
            'rec_type::row_text': pstr
            'rec_type::gps_text': pstr
            'rec_type::spectrum': spectrum
        -status: consistent
        -evidence: corpus; patch

  bod:
    doc: |
      Beginning of data, len 24. It is the v2 BOD without the trailing version byte.
      HWK2DAT's BOD handler (code 0x75) requires len == 25 and a byte 2 at record offset 24,
      and prints "This file is not version 2.0 data format" for this record. With a byte 2
      appended (len 25) it prints "[BOD  ] 12:43:07 24MAR21,  RunId $5E".
    seq:
      - id: time
        type: pstr
        -status: consistent
        -evidence: patch (HWK2DAT [BOD] line); code 0x75 reads it at record offset 7
      - id: date
        type: pstr
        -status: consistent
        -evidence: patch (HWK2DAT [BOD] line); code 0x75 reads it at record offset 16
    instances:
      has_version_byte:
        value: _parent.len == 25
        doc: Always false in v1; true is the v2 layout (hawk2.ksy).
        -status: consistent
        -evidence: corpus (len 24); code 0x75 (len and version check)

  minute_header:
    doc: Start of a one-minute block, same layout as v2 (len 37).
    seq:
      - id: elapsed
        type: pstr
        doc: '"HHHH:MM:SS" since start of run'
        -status: consistent
        -evidence: patch (HWK2DAT row column 3, 390 of 390 rows incl. the partial last row)
      - id: unknown
        type: u2
        doc: |
          Not printed. Values: 0x0eb2 in 361 minutes, 0xf0xx (0xf003, 0xf007, 0xf013,
          0xf017, 0xf083, 0xf087, 0xf093) in 24, 0xfe00 in 3, 0x0040 once, and 0x5b08 in
          the first minute. v2 has 0x10fd almost always.
        -status: unresolved
        -evidence: corpus only
      - id: time
        type: pstr
        doc: '"HH:MM:SS" instrument clock'
        -status: consistent
        -evidence: patch (HWK2DAT row column 1)
      - id: date
        type: pstr
        doc: '"DDMMMYY"'
        -status: consistent
        -evidence: patch (HWK2DAT row column 2)

  spectrum:
    doc: |
      One minute of pulse-height counts (tag 0xba), same layout as v2's 0x1a record:
      channels 0..255 high gain (0.1 keV/um), channels 256..1279 low gain (1.0 keV/um).
      The v2 tools' 5446-byte record limit (hawk2.ksy spectrum doc) applies to a patched
      copy; the largest ba record here is 450 B.
    seq:
      - id: width_map
        type: u2
        repeat: expr
        repeat-expr: 160
        doc: 2-bit width code per channel, 8 channels per word, MSB first (channel 8*j+k at bits 15-2k..14-2k of word j).
        -status: consistent
        -evidence: >-
          corpus (sum(hi) == sum(lo) == #Cnts and sum(hi[0:100]) == #GammaCnts of the
          minute's 6b text, 389 of 389); patch (SPECT2 per-minute l output equals the
          decode, 389 of 389)
      - id: len_values
        type: u2
        doc: Number of value bytes that follow (= payload length - 322).
        -status: consistent
        -evidence: corpus (389 of 389)
      - id: channels
        type: channel(_index)
        repeat: expr
        repeat-expr: 1280
        -status: consistent
        -evidence: corpus (last value ends at the record end, 389 of 389); patch (SPECT2 per minute and whole file)

  channel:
    params:
      - id: index
        type: u2
    seq:
      - id: value
        type:
          switch-on: code
          cases:
            1: u1
            2: u2
            3: u4
        if: code != 0
        -status: consistent
        -evidence: patch (SPECT2 per-minute spectra 389 of 389); corpus count identities
    instances:
      code:
        value: (_parent.width_map[index / 8] >> (14 - 2 * (index % 8))) & 3
        -status: consistent
        -evidence: patch (SPECT2 per-minute spectra)
      counts:
        value: 'code == 0 ? 0 : value'
        -status: consistent
        -evidence: patch (SPECT2 per-minute spectra)
      is_high_gain:
        value: index < 256
        -status: consistent
        -evidence: corpus (sum(hi) == sum(lo) == #Cnts; sum(hi[0:100]) == #GammaCnts)
      y_low_kev_um:
        value: 'index < 256 ? index * 0.1 : (index - 256) * 1.0'
        doc: |
          Lower bin edge in keV/um; the bin is [y_low, y_low + bin_width). The instrument
          writes its Q tables into this file as TEXT: "Table 1, for hi gain 0 to 25kev/um
          0.1 keV/um steps" and "Table 2, for low gain 0 to 1023 kev/um 1 keV/um steps".
          The tabulated values equal ICRP-60 Q(L) at the bin centres (j + 0.5) * width
          within 0.005 for width 0.1 (256 values) and 1.0 (1024 values); width 1.5 misses
          by up to 10.6. The v2 files state 1.5 keV/um for the low gain, and hawk2.ksy uses
          1.5 (RE_NOTES_v1.md, §5). No oracle output depends on the width: SPECT2's "t"
          labels are the integer channel index (RE_NOTES.md §3). The hi/lo tail overlap on
          this file (1 345 counts above 8 keV/um) prefers 1.0 to 1.5 but is too thin to decide.
        -status: consistent
        -evidence: instr (Q table text and values, ICRP-60 fit); corpus (gamma cut at hi channel 100 = 10 keV/um)
      bin_width_kev_um:
        value: 'index < 256 ? 0.1 : 1.0'
        -status: consistent
        -evidence: instr (see y_low_kev_um)

  pstr:
    doc: |
      Turbo Pascal short string (length byte + chars). As the whole payload of ea/6a/6b it
      fills the payload exactly; inside bod and minute_header it is one field of several.
    seq:
      - id: len
        type: u1
        -status: consistent
        -evidence: corpus (len + 1 == payload size for every ea/6a/6b record)
      - id: value
        type: str
        size: len
        -status: consistent
        -evidence: patch (6a/6b text equals the HWK2DAT rows, 390 of 390; the 168 ea records before the first 5a equal the [TEXT] lines)

enums:
  rec_type:
    0x0a: bod
    0xea: text
    0x5a: minute_header
    0x6b: row_text
    0x6a: gps_text
    0xba: spectrum
    0xaa: dose_sample_a
    0x9a: dose_sample_b
    0x4a: doseq_sample_a   # absent from the v1 corpus; short per the v2 tools
    0x3a: doseq_sample_b   # absent from the v1 corpus; short per the v2 tools
    0xff: eod              # absent from the v1 corpus; the v2 tools print "[ EOD ]" and stop. Parsed as a long record with a raw payload (unverified)

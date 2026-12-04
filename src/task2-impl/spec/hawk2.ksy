meta:
  id: hawk2
  title: HAWK TEPC data file, version 2.0 (Hawk2 firmware 2.11)
  file-extension: ["200", "222"]
  endian: le
  encoding: ASCII
  -status-legend: >
    unverified = guessed, nothing checked;
    consistent = holds on every record of both corpus files and/or follows from the
    HWK2DAT record-parsing code, but no oracle output depends on it;
    oracle-confirmed = a HWK2DAT/SPECT2 output depends on it and matches (or a mutation
    run through the oracle changes the output as predicted);
    unresolved = open question, see RE_NOTES.md.
  -evidence-legend: >
    "code 0xNNN" = HWK2DAT.EXE image offset of the routine (image = file offset - 0x3a0);
    "corpus" = checked on every record of E0001011.200 and E1906211.222;
    "mut" = mutation experiment run through the oracle (RE_NOTES.md, Experiments);
    "instr" = the instrument's own TEXT records in the same file;
    "ext" = outside source listed in docs/research/2/findings.md.
doc: |
  A v2 file is a flat stream of records written by the instrument. There is no file
  header and no padding; records follow each other to EOF (both corpus files tokenise to
  EOF with no leftover byte). Two record shapes exist, selected by the first byte (tag):

  * short item (tags 0xaa, 0x9a, 0x4a, 0x3a): 3 bytes, tag + u2 value;
  * long record (any other tag): 7-byte header [tag][run_id][seq][len u2][cksum u2] then
    `len - 7` payload bytes.

  Within one minute the instrument writes: 5a minute header, ea texts, 6b/6a text
  fragments of the CSV row, 15 short items (4-s dose samples) interleaved, and finally a
  1a spectrum record. The last minute of a file is incomplete: 12 short items and no 1a
  record (both corpus files).
doc-ref: src/task2-impl/spec/RE_NOTES.md

seq:
  - id: records
    type: record
    repeat: eos
    -status: oracle-confirmed
    -evidence: corpus (11 894 + 442 records, 0 bytes left over); code 0xa4f main loop reads tag until EOF

types:
  record:
    seq:
      - id: tag
        type: u1
        enum: rec_type
        -status: oracle-confirmed
        -evidence: code 0xa4f dispatch; mut (unknown tag -> "Bad Record Type found ->" and stop)
      - id: body
        type:
          switch-on: tag
          cases:
            'rec_type::dose_sample_a': short_item
            'rec_type::dose_sample_b': short_item
            'rec_type::doseq_sample_a': short_item
            'rec_type::doseq_sample_b': short_item
            _: long_record
        -status: oracle-confirmed
        -evidence: code 0xa4f (len := 3 for aa/9a/4a/3a, else len read from bytes 3..4)
    instances:
      is_short:
        value: >-
          tag == rec_type::dose_sample_a or tag == rec_type::dose_sample_b
          or tag == rec_type::doseq_sample_a or tag == rec_type::doseq_sample_b
        -status: oracle-confirmed
        -evidence: code 0xa4f

  short_item:
    doc: |
      4-second dose sample. HWK2DAT reads it (code 0x750), converts the value with the
      routine at code 0x1480 and builds the label "[DOS2] " (aa, 9a) or "[DOSEQ2] "
      (4a, 3a), but prints nothing. The 15 samples of a minute sum to that minute's D.
    seq:
      - id: raw
        type: u2
        -status: consistent
        -evidence: >-
          code 0x750 (BlockRead 3 bytes, word at offset 1 passed to 0x1480);
          mut (zeroing or dropping items leaves HWK2DAT output unchanged)
    instances:
      decade:
        value: raw >> 11
        -status: consistent
        -evidence: code 0x1480 (shr 11)
      mantissa:
        value: raw & 0x7ff
        -status: consistent
        -evidence: code 0x1480 (and 0x7ff)
      log10_dose_gy:
        value: decade + mantissa / 2048.0 - 15
        doc: |
          Dose of the sample in Gy is 10 ** log10_dose_gy (Kaitai has no pow(), so the
          exponent is exposed). Code 0x1480 computes exp(ln(10) * (e + m/2048 - 15)) with
          6-byte Reals. The 15 samples of a minute sum to the HWK2DAT D of that minute:
          ratio 0.998..1.003 on E1906211 (8 minutes); on E0001011 the 390 complete minutes
          sum to 4.608e-6 Gy against 4.564e-6 Gy of D (ratio 1.009; 4.609e-6 Gy if the 12
          items of the incomplete last minute, which has no D, are included). Per-minute
          ratio on E0001011: 0.37..1.59 at ~1 nGy/min, unexplained.
          Whether 4a/3a hold dose equivalent in Sv is not checked (absent from corpus).
        -status: consistent
        -evidence: code 0x1480 disassembly; corpus sum vs oracle D (RE_NOTES.md)

  long_record:
    seq:
      - id: run_id
        type: u1
        -status: consistent
        -evidence: >-
          corpus (equals BOD run_id in every long record); HWK2DAT prints it as "RunId $xx"
          from the BOD only; mut (changing it on a data record leaves output unchanged)
      - id: seq_no
        type: u1
        -status: consistent
        -evidence: corpus (0,1,2,... mod 256 over long records; short items not counted); mut (seq+7 -> no output change)
      - id: len
        type: u2
        -status: oracle-confirmed
        -evidence: code 0xa4f (len = hi<<8|lo, then BlockRead len bytes); counts the whole record incl. tag
      - id: checksum
        type: u2
        doc: |
          (sum of all record bytes except these two) & 0xffff. HWK2DAT does not check it.
          Kaitai cannot sum a byte range, so the decoder validates it.
        -status: consistent
        -evidence: corpus (holds for all long records, 0 bad); mut (bad checksum -> no output change)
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
        -status: oracle-confirmed
        -evidence: code 0xa4f dispatch to handlers; corpus

  bod:
    doc: |
      Beginning of data. HWK2DAT requires len == 25 and version == 2, else "This file is
      not version 2.0 data format". `version` checks both. It is the first record in both
      corpus files; the spec does not enforce that position (a decoder should).
    seq:
      - id: time
        type: pstr
        -status: oracle-confirmed
        -evidence: HWK2DAT "[BOD] 12:00:14 01JAN00" line
      - id: date
        type: pstr
        -status: oracle-confirmed
        -evidence: HWK2DAT "[BOD]" line
      - id: version
        type: u1
        valid:
          expr: _ == 2 and _parent.len == 25
        -status: oracle-confirmed
        -evidence: code (BOD handler compares len with 0x19 and this byte with 2)

  minute_header:
    doc: Start of a one-minute block. Gives the Local time / date / elapsed columns of the HWK2DAT row (code 0x444).
    seq:
      - id: elapsed
        type: pstr
        doc: '"HHHH:MM:SS" since start of run'
        -status: oracle-confirmed
        -evidence: HWK2DAT row column 3
      - id: unknown
        type: u2
        doc: |
          Not printed. E0001011 (391 minutes, 10 distinct values): 0x10fd x362, 0xf083 x8,
          0xf007 x7, 0xf003 x7, 0xf087 x2, and once each 0x0cc6 (minute 0), 0x000d (82),
          0x0040 (118), 0xfe00 (127), 0x000e (147). E1906211: 0x0cc6 (minute 0), 0x10fd x8.
        -status: unresolved
        -evidence: corpus only
      - id: time
        type: pstr
        doc: '"HH:MM:SS" instrument clock'
        -status: oracle-confirmed
        -evidence: HWK2DAT row column 1
      - id: date
        type: pstr
        doc: '"DDMMMYY"'
        -status: oracle-confirmed
        -evidence: HWK2DAT row column 2

  spectrum:
    doc: |
      One minute of pulse-height counts: channels 0..255 high gain (0.1 keV/um per
      channel), channels 256..1279 low gain (1.5 keV/um per channel, see y_low_kev_um).
      Variable-width packing.

      Length limit of the vendor tools: record len (header included) is 329 + value bytes,
      at most 5449 (all 1280 channels code 3). Both tools handle at most 5446: for a longer
      record HWK2DAT decodes the first 5446 bytes and frames the rest as the next record
      ("Bad Record Type found"), and SPECT2 skips the whole record and drops that minute
      (docs/coverage.md, mutation runs by stream E). Only two shapes exceed 5446: all 1280
      channels code 3 (5449 B), or 1279 code 3 plus one code 2 (5447 B); 5448 cannot occur.
      If the instrument uses the smallest code that fits each value (as in the corpus: code 3
      only for values >= 69 679), both need >= 1279 channels above 65535 counts in one
      minute; the format itself does not forbid code 3 for small values. The corpus maximum
      is 912 B (19 code-3 values in all of E1906211). The spec does not reject 5447/5449,
      because nothing shows the instrument cannot write them; a writer should stay at or
      below 5446, and a reader should expect the tools to disagree above it.
    seq:
      - id: width_map
        type: u2
        repeat: expr
        repeat-expr: 160
        doc: 2-bit width code per channel, 8 channels per word, MSB first (channel 8*j+k at bits 15-2k..14-2k of word j).
        -status: oracle-confirmed
        -evidence: decoded counts equal SPECT2 per-minute hi[256]+lo[1024] for all 398 records
      - id: len_values
        type: u2
        doc: Number of value bytes that follow (= payload length - 322). Neither tool reads it.
        -status: consistent
        -evidence: corpus (all 398 records); mut (SPECT2 output unchanged with +1 or 0)
      - id: channels
        type: channel(_index)
        repeat: expr
        repeat-expr: 1280
        -status: oracle-confirmed
        -evidence: matches SPECT2 per-minute spectra exactly; end offset equals record end for all records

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
        -status: oracle-confirmed
        -evidence: SPECT2 per-minute spectra; observed ranges code1 1..255, code2 256..58213, code3 69679..219067
    instances:
      code:
        value: (_parent.width_map[index / 8] >> (14 - 2 * (index % 8))) & 3
        -status: oracle-confirmed
        -evidence: SPECT2 per-minute spectra
      counts:
        value: 'code == 0 ? 0 : value'
        -status: oracle-confirmed
        -evidence: SPECT2 per-minute spectra
      is_high_gain:
        value: index < 256
        -status: oracle-confirmed
        -evidence: SPECT2 l output (256 "Magnified" + 1024 values); sum(hi) == sum(lo) == total cpm
      y_low_kev_um:
        value: 'index < 256 ? index * 0.1 : (index - 256) * 1.5'
        doc: |
          Lower bin edge in keV/um; the bin is [y_low, y_low + bin_width). No file field
          and no oracle output depends on the width; it is physics metadata.
          High gain, 0.1 per channel: gamma_cpm == sum(hi[0:100]) (cut at 10 keV/um), and
          the instrument's own Q table text, "Table 1, for hi gain 0 to 25kev/um 0.1 keV/um
          steps", with values equal to ICRP-60 Q at (j + 0.5) * 0.1.
          Low gain, 1.5 per channel from 0: both corpus files carry the instrument TEXT
          "Table 2, for low gain 0 to 1536 kev/um 1.5 keV/um steps", whose 1024 values equal
          ICRP-60 Q at (j + 0.5) * 1.5 within 0.005 (width 1.0 misses by up to 10.6). On
          E1906211 the low-gain tail above 8 keV/um matches the high-gain tail for a width
          of ~1.4 (heuristic fit) rather than 1.0. SPECT2's "l" header literal also says "@ 1.5 keV/um",
          and the ODZ-UJF calibration scripts use 1.5 (docs/research/2/findings.md). The
          datasheet's 0..1024 keV/um (1.0) is what the v1 file states for itself, so the
          width is an instrument setting recorded in each file's Q table text.
          SPECT2's "t" table labels low-gain channel j as "j to j+1" under a "keV/um"
          header: those are the integer channel index (code 0x1a73, integer Write, no
          scaling), not a width of 1.0. A decoder reproducing SPECT2 text prints the
          index; see RE_NOTES.md §3.
        -status: consistent
        -evidence: >-
          instr (Q table text and values, ICRP-60 fit, both files); corpus (hi/lo tail
          match on E1906211); ext (ODZ-UJF scripts use 1.5); hi gain: gamma_cpm == sum(hi[0:100])
      bin_width_kev_um:
        value: 'index < 256 ? 0.1 : 1.5'
        -status: consistent
        -evidence: instr (see y_low_kev_um)

  pstr:
    doc: |
      Turbo Pascal short string (length byte + chars). As the whole payload of ea/6a/6b it
      fills the payload exactly; inside bod and minute_header it is one field of several.
      Text is 7-bit ASCII; one ea record (offset 339 in both files) contains tab bytes.
    seq:
      - id: len
        type: u1
        -status: consistent
        -evidence: corpus (len + 1 == payload size for every ea/6a/6b record)
      - id: value
        type: str
        size: len
        -status: oracle-confirmed
        -evidence: 6a/6b text appears verbatim in HWK2DAT rows; ea text in the header section

enums:
  rec_type:
    0x0a: bod
    0xea: text
    0x5a: minute_header
    0x6b: row_text
    0x6a: gps_text
    0x1a: spectrum
    0xaa: dose_sample_a
    0x9a: dose_sample_b
    0x4a: doseq_sample_a
    0x3a: doseq_sample_b
    0xff: eod  # code: prints "[ EOD ]" and stops; absent from corpus. Parsed here as a long record with a raw payload; that layout is unverified

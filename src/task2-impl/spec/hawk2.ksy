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
    "mut" = mutation experiment run through the oracle (RE_NOTES.md, Experiments).
doc: |
  A v2 file is a flat stream of records written by the instrument. There is no file
  header and no padding; records follow each other to EOF (both corpus files tokenise to
  EOF with no leftover byte). Two record shapes exist, selected by the first byte (tag):

  * short item (tags 0xaa, 0x9a, 0x4a, 0x3a): 3 bytes, tag + u2 value;
  * long record (any other tag): 7-byte header [tag][run_id][seq][len u2][cksum u2] then
    `len - 7` payload bytes.

  Within one minute the instrument writes: 5a minute header, ea texts, 6b/6a text
  fragments of the CSV row, 15 short items (4-s dose samples) interleaved, and finally a
  1a spectrum record. The last minute of a file has no 1a record.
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
          ratio 0.998..1.003 on E1906211 (8 minutes); whole-file sum 4.609e-6 Gy against
          4.564e-6 Gy on E0001011 (per-minute ratio 0.37..1.59 at ~1 nGy/min, unexplained).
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
    doc: Beginning of data. HWK2DAT requires len == 25 and version == 2, else "This file is not version 2.0 data format".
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
        valid: 2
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
        doc: 0x10fd in almost every minute; 0x0cc6 in the first, 0xf007 seen once. Not printed.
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
      channel), channels 256..1279 low gain. Variable-width packing.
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
        value: 'index < 256 ? index * 0.1 : (index - 256) * 1.0'
        doc: |
          Lower bin edge in keV/um; the bin is [y_low, y_low + bin_width). High gain: 0.1
          keV/um per channel (gamma_cpm == sum(hi[0:100]), cut at 10.0 keV/um). Low gain:
          1.0 keV/um per channel from 0 (lo channel j = [j, j+1)). SPECT2 computes the "t"
          table labels from the channel index this way (code 0x1a73); the "@ 1.5 keV/um"
          in its "l" header is a constant string literal and contradicts its own
          "0 to 1024 keV/um" over 1024 channels.
        -status: oracle-confirmed
        -evidence: SPECT2 t-table label code 0x1a73 (hi branch 0x193e multiplies by Real 0.1); SPECT2 t output
      bin_width_kev_um:
        value: 'index < 256 ? 0.1 : 1.0'
        -status: oracle-confirmed
        -evidence: SPECT2 t-table label code (see y_low_kev_um)

  pstr:
    doc: Turbo Pascal short string (length byte + chars); fills the payload exactly.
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
    0xff: eod  # code: prints "[ EOD ]" and stops; layout unverified, absent from corpus

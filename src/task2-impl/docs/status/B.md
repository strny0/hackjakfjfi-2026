# Stream B status: v2 layout into Kaitai

Updated 2026-12-04 (FRAMING PUSHED).

## Done
- `spec/hawk2.ksy`: covers every byte of both v2 files, with `-status` and `-evidence` on every field.
  - Compiled with ksc 0.11, `-t python --read-write`, with no warnings.
  - Parsing consumes 370 173 / 370 173 B (11 894 records) and 24 390 / 24 390 B (442 records).
  - Writing back gives byte-identical files.
  - Checked with a scratch script; this check is not yet in the repo.
- `spec/RE_NOTES.md`: evidence table, mutation experiments, the oracle's validity checks, and the open bytes.
- `tools/get_ksc.sh`: fetches ksc 0.11 and Temurin JRE 21 into `~/.cache/hawk-ksc`; `compile [OUT]` builds the Python.

## Key numbers and how they were checked
- **Framing.** The header is 7 bytes `[tag][run_id][seq][len u2][cksum u2]`. Short items `aa/9a/4a/3a` are 3 bytes.
  - Checked: 0 bad checksums over 6 032 + 310 long records, and seq is +1 mod 256 everywhere.
  - HWK2DAT's main loop, code 0xa4f, was read.
  - The WORKPLAN "break at 29054/12244" was a misframing.
- **Spectra.** The `1a` decode equals SPECT2's per-minute spectra in 398 of 398 records, from the oracle runs in `~/src/t2-private/B/oracle/`.
- **D is stored, not computed: oracle-confirmed.** D, gamma D, H, Q and the dead-time factor are instrument ASCII in `6b` records, which HWK2DAT concatenates verbatim (mutation tests).
- **Short items.** They are 4-s dose samples, 15 per minute. The value is 10^(v>>11 + (v&0x7ff)/2048 − 15) Gy, read from the HWK2DAT 0x1480 Real arithmetic.
  - Σ/D per minute is 0.998–1.003 on E1906211.
  - Σ/D over the whole file is 1.010 on E0001011, but the per-minute scatter there is unexplained.
- **Low-gain bin width: still unresolved.** The file stores no width. Next step: read SPECT2's label code.

## In progress
- SPECT2 parser: its validity checks and the low-gain width.
- The 5a unknown u2.
- The meaning of aa vs 9a.

## Blockers
None.

## Requests for other streams
- C and G: build on `hawk2.ksy` from `t2-spec`. With read-write classes, call `_read()` after `from_file`. Validate the checksum in the decoder; Kaitai cannot sum a byte range.

## Disk
`~/.cache/hawk-ksc` holds 169 MB (JRE plus ksc). Nothing written under `out/`.

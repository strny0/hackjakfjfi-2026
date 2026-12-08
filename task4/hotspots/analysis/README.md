# hotspots.analysis

The physics, with no web framework. From one gamma survey (H*(10) plus a 1024-channel NaI spectrum per grid point)
it shows where the dose is (L0, L1), which candidate nuclides are really there and which are not, with the
detection power for the absent ones (L2), where each nuclide is (L3), and the hotspots with their burial depth.

Run it (from `task4/`, on the provided dataset in `config.yaml`):

    python -m hotspots run --config config.yaml --out /tmp/run

`examples/nuclide_verdicts.py` prints only the L2 verdicts, `examples/isolines_only.py` only the L1 isolines.

| File | What it does |
|---|---|
| `dose.py` | L0: log-scaled dose overview on an OSM basemap |
| `isolines.py` | L1: H*(10) isolines at the configured levels, the off-limits band |
| `nuclides.py` | L2 entry (`run_l2`): FWHM calibration, the verdict per nuclide |
| `peak_test.py` | L2 presence test on one hot-minus-cold spectrum (peak fit, control energies) |
| `local_scan.py` | L2 local hot sets per nuclide, leak stripping, null-injected scans |
| `detection_limits.py` | Currie limits, global and per L3 cell |
| `injection.py` | injection-recovery: the source strength the L2 test would have found |
| `nuclides_report.py` | L2 figure and Markdown verdict table |
| `unmix.py` | L3 maps (below) and the low-energy excess |
| `spectra.py` | NaI resolution model, windows, side-band net counts, peak fits |
| `hotspots.py` | local maxima of smoothed H*(10), tagged with the dominant nuclide |
| `depth.py` | burial depth from the L3 photopeak profile ([depth-estimation](../../docs/depth-estimation.md)) |
| `synth.py` | synthetic surveys from a real survey's background plus chosen sources |

L3 per nuclide and cell: (1) the line area is fitted on a quadratic continuum (lines emitted together, such as
Co-60 1173 + 1332, jointly; resolved natural lines get their own Gaussian); (2) leaks of other present nuclides
are fitted as k_P * map_P and stripped unless the target shows its own peak there; (3) the median over the cold
area is subtracted as the natural part; (4) contours only through significant cells, and only for nuclides L2
found present.

Tests (from `task4/`):

    .venv/Scripts/python -m pytest -q tests/test_l1.py tests/test_l2_parts.py tests/test_spectra.py \
        tests/test_l3.py tests/test_hotspots.py tests/test_depth.py tests/test_synth.py

`tests/test_layering.py` checks this package imports neither FastAPI nor `hotspots.server`.

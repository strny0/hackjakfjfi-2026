import numpy as np
from hotspots.io import detect_grid, load_survey


def test_detect_grid_spacing(tiny_csv):
    import pandas as pd
    df = pd.read_csv(tiny_csv, usecols=["X", "Y"])
    g = detect_grid(df.X.to_numpy(), df.Y.to_numpy())
    assert g.dx == g.dy == 2.0
    assert len(g.xs) == 7 and len(g.ys) == 5
    assert g.bounds == (458127.0, 5549482.0, 458141.0, 5549492.0)


def test_load_survey_missing_cell_is_nan(tiny_csv):
    s = load_survey(tiny_csv)
    assert np.isnan(s.h10[0, 0])
    assert s.h10[2, 3] == 5e-6
    assert s.spectra.shape == (5, 7, 1024)
    assert s.spectra.dtype == np.float32
    assert s.e_lo[1] == 3.0
    assert s.e_mid[0] == 1.5

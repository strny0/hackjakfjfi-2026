import numpy as np
import pandas as pd
import pytest


@pytest.fixture
def tiny_csv(tmp_path):
    """7x5 grid, 2 m spacing, one hot cell (3,2), cell (0,0) missing."""
    rng = np.random.default_rng(0)
    rows = []
    for j in range(5):
        for i in range(7):
            h = 5e-6 if (i, j) == (3, 2) else 1e-7
            rows.append([458128.0 + 2 * i, 5549483.0 + 2 * j, 1.05, h]
                        + list(rng.poisson(2, 1024)))
    cols = ["X", "Y", "Z", "H10"] + [f"ch_{k}" for k in range(1024)]
    df = pd.DataFrame(rows, columns=cols).drop(index=0)  # cell (0,0)
    p = tmp_path / "tiny.csv"
    df.to_csv(p, index=False)
    return p

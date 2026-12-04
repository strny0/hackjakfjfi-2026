"""Task 3 exploration: load planning CT (pCT) and synthetic CT (sCT) DICOM series, compare geometry and HU.

Run: uv run t3_sct_explore.py   (expects data/sct/ extracted from task3data.zip, Google Drive)
"""

from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pydicom
import SimpleITK as sitk

ROOT = Path(__file__).parent
DATA = ROOT / "data/sct"
OUT = ROOT / "out/t3"


def read_series(folder: Path) -> sitk.Image:
    """Read the largest image series in a folder (pCT folders also hold RTSTRUCT and SEG subfolders)."""
    reader = sitk.ImageSeriesReader()
    ids = reader.GetGDCMSeriesIDs(str(folder))
    files = max((reader.GetGDCMSeriesFileNames(str(folder), i) for i in ids), key=len)
    reader.SetFileNames(files)
    return reader.Execute()


def header(folder: Path) -> str:
    ds = pydicom.dcmread(next(p for p in sorted(folder.glob("*.dcm"))), stop_before_pixels=True)
    keys = ["Modality", "Manufacturer", "ManufacturerModelName", "SeriesDescription", "BodyPartExamined",
            "KVP", "ConvolutionKernel", "RescaleIntercept", "RescaleSlope", "PatientPosition"]
    return ", ".join(f"{k}={getattr(ds, k, '-')}" for k in keys)


def describe(name: str, img: sitk.Image) -> None:
    a = sitk.GetArrayViewFromImage(img)
    print(f"  {name}: size {img.GetSize()}, spacing {np.round(img.GetSpacing(), 3)}, origin "
          f"{np.round(img.GetOrigin(), 1)}, dir diag {np.round(np.diag(np.reshape(img.GetDirection(), (3, 3))), 2)}, "
          f"HU {a.min():.0f}..{a.max():.0f} (p1 {np.percentile(a, 1):.0f}, p99 {np.percentile(a, 99):.0f})")


def structures(pct_dir: Path) -> None:
    for p in pct_dir.rglob("*.dcm"):
        ds = pydicom.dcmread(p, stop_before_pixels=True)
        if ds.Modality == "RTSTRUCT":
            print(f"  RTSTRUCT ROIs: {[r.ROIName for r in ds.StructureSetROISequence]}")
        elif ds.Modality == "SEG":
            print(f"  SEG segments: {[s.SegmentLabel for s in ds.SegmentSequence]}")


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    cases = sorted((DATA / "pCT_Data").glob("pCT_*"))
    fig, axs = plt.subplots(len(cases), 3, figsize=(12, 4 * len(cases)))
    for row, pct_case in zip(axs, cases):
        n = pct_case.name.split("_")[1]
        pct_dir = next(p for p in pct_case.iterdir() if p.is_dir())
        sct_dir = DATA / "sCT_data (deformed)" / f"sCT_{n}"
        print(f"case {n}")
        print(f"  pCT header: {header(pct_dir)}")
        print(f"  sCT header: {header(sct_dir)}")
        pct, sct = read_series(pct_dir), read_series(sct_dir)
        describe("pCT", pct)
        describe("sCT", sct)
        structures(pct_dir)
        # Identity resample of sCT onto the pCT grid: shows how far apart the volumes are before registration.
        sct_on_pct = sitk.Resample(sct, pct, sitk.Transform(), sitk.sitkLinear, -1000.0, sct.GetPixelID())
        a, b = sitk.GetArrayFromImage(pct).astype(float), sitk.GetArrayFromImage(sct_on_pct).astype(float)
        body = a > -500
        print(f"  unregistered MAE in pCT body (HU>-500): {np.abs(a - b)[body].mean():.1f} HU, "
              f"ME {(b - a)[body].mean():.1f} HU")
        z = a.shape[0] // 2
        for ax, im, t in zip(row, [a[z], b[z], b[z] - a[z]], ["pCT", "sCT (identity resample)", "sCT − pCT"]):
            ax.imshow(im, cmap="gray" if "−" not in t else "RdBu_r",
                      vmin=-1000 if "−" not in t else -500, vmax=1500 if "−" not in t else 500)
            ax.set_title(f"case {n}: {t}")
            ax.axis("off")
    fig.tight_layout()
    fig.savefig(OUT / "mid_slices.png", dpi=70)


if __name__ == "__main__":
    main()

# Data licence: Prague REALMAP (Mosaic)

The REALMAP walkthrough (`web/realmap.html`) uses imagery from the **Mosaic Prague REALMAP** dataset.
Only code is committed. Raw images, masks, SfM models and the trained splat (`task4/data/realmap/`,
`task4/realmap/work/`) are gitignored. Screenshots of the walkthrough are not committed either.

## Tracked files derived from REALMAP (exceptions)

These two small files are in git and are derived from the REALMAP data. Like the data they are
CC BY-NC 4.0, © Mosaic (Prague REALMAP). Neither the repository's code licence nor the CC BY-SA 4.0
of `/LICENSE-docs-results.md` covers them:

| File | What it is |
|---|---|
| `task4/realmap/segment.json` | The street segment used: reel, frame range, cameras, local origin |
| `task4/realmap/sfm_report.json` | Structure-from-motion statistics for those frames and the alignment to GPS |

## Licence as verified (2026-12-04)

**Creative Commons Attribution-NonCommercial 4.0 International (CC BY-NC 4.0)**,
<https://creativecommons.org/licenses/by-nc/4.0/>.

| Source | Statement |
|---|---|
| Hugging Face card, [`ishipachev/Prague-REALMAP-Demo`](https://huggingface.co/datasets/ishipachev/Prague-REALMAP-Demo) (the subset used here) | `license: cc-by-nc-4.0` |
| Mosaic announcement, [mosaic51.com, 2024-07-29](https://www.mosaic51.com/featured/mosaic-realmap-explore-prague-in-unprecedented-detail-with-1-26-million-images/) | "available for non-commercial use under the Creative Commons Attribution-NonCommercial 4.0 International (CC BY-NC 4.0)" |
| Portal, [realmap.mosaic51.com](https://realmap.mosaic51.com/) | JavaScript page; no licence text could be read. `/license` and `/terms` return 404. |

Nothing found says ShareAlike (BY-NC-SA), despite the brief's note that sources might disagree.
None of the sources states its own attribution text or separate terms for derived works, so the plain
CC BY-NC 4.0 terms apply. Neither the full 1.26 M-image dataset (registration form on the portal) nor
the April 2025 update article was used or checked.

## What this means here

- **Non-commercial only.** The demo, the splat and anything derived from them must not be used commercially.
- **Attribution.** The viewer always shows **"Prague REALMAP © Mosaic, CC BY-NC 4.0"**. Keep it in screenshots and videos.
- **Derived work.** The trained Gaussian splat (`street.spz`) is an adaptation of the imagery. It is
  served for the demo under the same CC BY-NC 4.0 terms, with the attribution above and a note that it
  was modified (reconstructed as a 3D Gaussian splat of one street segment).
- **No redistribution of raw data from this repo.** Raw images and masks stay in `/mnt/d/realmap_demo`
  and are never committed. Get them from the dataset itself (`realmap/scripts/download.py`).
- **Privacy.** Per the HF card, faces and licence plates are blurred (GDPR) and blur masks are provided.
  The pipeline excludes masked pixels from feature extraction and from the training loss. Nothing ever
  un-blurs or tries to recover anonymised content.

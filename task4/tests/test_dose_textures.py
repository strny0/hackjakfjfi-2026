"""The pipeline's precomputed dose images (export_app.dose_textures) match what the browser computes from
dose_grid.json: sim/sim-core.js doseRgba and sim/splat-tiles.js doseTexture, run in node on the same grid."""
import json
import shutil
import subprocess
from pathlib import Path

import numpy as np
import pytest
from PIL import Image

from hotspots.report.export_app import SPLAT_TEXTURE_WIDTHS, dose_textures

ROOT = Path(__file__).resolve().parents[1]
RESULTS = ROOT / "results"

# Writes the JS images as raw RGBA: sim.rgba (row 0 = north) and splat_<W>.rgba (row 0 = south, as the typed array).
JS = """
globalThis.location ??= { search: '', origin: 'http://localhost', href: 'http://localhost/' };
const [, , resDir, outDir, root, widths] = process.argv;
const { readFileSync, writeFileSync } = await import('node:fs');
const imp = (p) => import(new URL(p, 'file:///' + root.replaceAll('\\\\', '/') + '/').href);
const { decodeDoseGrid } = await imp('web/js/core/overlay-math.js');
const { llToEnu } = await imp('web/js/core/geo.js');
const { doseRgba } = await imp('web/js/sim/sim-core.js');
const { doseTexture } = await imp('web/js/sim/splat-tiles.js');
const m = JSON.parse(readFileSync(resDir + '/manifest.json', 'utf8'));
const L = m.layers.find((l) => l.id === 'dose');
const grid = () => JSON.parse(readFileSync(resDir + '/' + L.data.file, 'utf8'));
const g = decodeDoseGrid(grid());
const min = L.legend?.min > 0 ? L.legend.min : 10 ** g.min, max = L.legend?.max > min ? L.legend.max : 10 ** g.max;
writeFileSync(outDir + '/sim.rgba', doseRgba(g, min, max, 4).data);
const [gcLon, gcLat] = m.grid.center_wgs84;
const cornersG = m.grid.corners_wgs84.map(([lo, la]) => llToEnu(la, lo, { lat: gcLat, lon: gcLon }));
for (const w of JSON.parse(widths)) {
  const t = await doseTexture({ manifest: m, json: async () => grid() }, cornersG, w);
  writeFileSync(outDir + '/splat_' + w + '.rgba', t.tex);
}
"""


@pytest.mark.skipif(shutil.which("node") is None or not (RESULTS / "manifest.json").is_file(),
                    reason="needs node and the committed results/")
def test_dose_textures_match_js(tmp_path):
    m = json.loads((RESULTS / "manifest.json").read_text(encoding="utf-8"))
    dose = next(l for l in m["layers"] if l["id"] == "dose")
    tex = dose_textures(RESULTS / dose["data"]["file"], dose["legend"], m["grid"]["corners_wgs84"],
                        m["grid"]["center_wgs84"], tmp_path / "app")
    assert tex == {"sim": "app/dose_sim.png", **{f"splat_{w}": f"app/dose_splat_{w}.png" for w in SPLAT_TEXTURE_WIDTHS}}

    script = tmp_path / "js.mjs"
    script.write_text(JS, encoding="utf-8")
    subprocess.run(["node", str(script), str(RESULTS), str(tmp_path), str(ROOT), json.dumps(SPLAT_TEXTURE_WIDTHS)],
                   check=True, capture_output=True, text=True)

    def check(png: str, raw: str, flip: bool):
        img = np.asarray(Image.open(tmp_path / png).convert("RGBA"))
        js = np.frombuffer((tmp_path / raw).read_bytes(), np.uint8).reshape(img.shape)
        if flip:
            js = js[::-1]
        diff = np.abs(img.astype(int) - js.astype(int))
        # Allowed: 1 LSB on a rare pixel where libm and V8 round log10/pow differently at a truncation edge.
        assert diff.max() <= 1 and (diff > 0).mean() < 1e-3, (png, int(diff.max()), float((diff > 0).mean()))
        assert img[..., 3].any()

    check("app/dose_sim.png", "sim.rgba", flip=False)
    for w in SPLAT_TEXTURE_WIDTHS:
        check(f"app/dose_splat_{w}.png", f"splat_{w}.rgba", flip=True)

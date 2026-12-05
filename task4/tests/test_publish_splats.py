import importlib.util
from pathlib import Path

_p = Path(__file__).resolve().parents[1] / "realmap" / "scripts" / "publish_splats.py"
_spec = importlib.util.spec_from_file_location("publish_splats", _p)
ps = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(ps)


def _e(sid, rms, enhanced=None, name=None):
    e = {"id": sid, "name": name or sid, "origin": {"lat": 50.1, "lon": 14.39}, "georef": {"rms_m": rms}}
    if enhanced is not None:
        e["enhanced"] = enhanced
    return e


def test_best_georef_first_enhanced_before_plain():
    # The published order that made site3d show the oldest, worst-georeferenced scan.
    old = [_e("ntk-walk", 6.86), _e("ntk-walk-difix", 6.86), _e("dlouhej-3", 0.69), _e("dlouhej-3-difix", 0.69)]
    assert [e["id"] for e in ps.merge_index(old, [])] == ["dlouhej-3-difix", "dlouhej-3", "ntk-walk-difix", "ntk-walk"]


def test_republish_does_not_move_scene_to_end():
    old = [_e("a", 0.5, True), _e("b", 3.0, False)]
    new = [_e("b", 3.0, False)]
    assert [e["id"] for e in ps.merge_index(old, new)] == ["a", "b"]
    assert [e["id"] for e in ps.merge_index(old, [_e("b", 0.2, False)])] == ["b", "a"]


def test_unknown_rms_last_and_enhanced_flag():
    idx = ps.merge_index([_e("x", None), _e("y", float("nan"))], [_e("z", 9.0)])
    assert idx[0]["id"] == "z"
    sc = {"name": "Dlouhej", "origin": {"lat": 0, "lon": 0}, "source": {"tool": "splat-lab (pycolmap + Brush + Difix3D)"}}
    assert ps.index_entry("d", sc, True)["enhanced"] is True
    assert ps.index_entry("d", {**sc, "source": {"tool": "splat-lab (pycolmap + Brush)"}}, True)["enhanced"] is False

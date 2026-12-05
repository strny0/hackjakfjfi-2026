import pytest
from hotspots.config import load_config


def test_config_relative_paths(tmp_path):
    (tmp_path / "sub").mkdir()
    c = tmp_path / "sub" / "c.yaml"
    c.write_text("name: t\ninput: ../d.zip\nout_dir: out\n")
    cfg = load_config(c)
    assert cfg.input == tmp_path / "d.zip"
    assert cfg.out_dir == tmp_path / "sub" / "out"
    assert cfg.live_time_s == 180 and cfg.isoline_levels_uSv_h == [1, 10, 100]
    assert len(cfg.nuclides) == 4
    assert load_config(c, overrides={"input": "/x.zip"}).input.as_posix().endswith("/x.zip")


def test_unknown_key_raises(tmp_path):
    c = tmp_path / "c.yaml"
    c.write_text("name: t\ninput: a\nout_dir: o\nlive_tme_s: 3\n")
    with pytest.raises(ValueError, match="live_tme_s"):
        load_config(c)


def test_synth_passthrough(tmp_path):
    c = tmp_path / "c.yaml"
    c.write_text("name: t\ninput: a\nout_dir: o\nsynth:\n  seed: 1\n")
    assert load_config(c).synth == {"seed": 1}


def test_off_limits_level_is_added_to_isoline_levels(tmp_path):
    """Any isoline levels are allowed: a config listing only its own levels still loads,
    with the off-limits level added so its polygon is in isolines_total.geojson."""
    c = tmp_path / "c.yaml"
    c.write_text("name: t\ninput: a\nout_dir: o\nisoline_levels_uSv_h: [0.5, 2, 5]\n")
    assert load_config(c).isoline_levels_uSv_h == [0.5, 2, 5, 10.0]
    c.write_text("name: t\ninput: a\nout_dir: o\nisoline_levels_uSv_h: [1, 5, 50]\noff_limits_uSv_h: 10\n")
    assert load_config(c).isoline_levels_uSv_h == [1, 5, 10, 50]
    from hotspots.config import Config, validate_config
    with pytest.raises(ValueError, match="off_limits_uSv_h"):  # programmatic configs are still checked
        validate_config(Config(name="t", input="a", out_dir="o", isoline_levels_uSv_h=[1, 5]))
    c.write_text("name: t\ninput: a\nout_dir: o\nisoline_levels_uSv_h: [1, 5, 50]\noff_limits_uSv_h: 5.0\n")
    assert load_config(c).off_limits_uSv_h == 5.0


def test_site_scale_only_allowed_for_room(tmp_path):
    c = tmp_path / "c.yaml"
    c.write_text(
        "name: t\ninput: a\nout_dir: o\nsites:\n  ntk:\n    lat: 50.1\n    lon: 14.39\n    scale: 0.05\n"
    )
    with pytest.raises(ValueError, match="scale"):
        load_config(c)

    c.write_text(
        "name: t\ninput: a\nout_dir: o\nsites:\n  original:\n    scale: 1.0\n"
    )
    with pytest.raises(ValueError, match="scale"):
        load_config(c)

    c.write_text(
        "name: t\ninput: a\nout_dir: o\nsites:\n  room:\n    scale: 0.02\n"
    )
    assert load_config(c).sites["room"]["scale"] == pytest.approx(0.02)

    c.write_text(
        "name: t\ninput: a\nout_dir: o\nsites:\n  room:\n    scale: -0.02\n"
    )
    with pytest.raises(ValueError, match="positive"):
        load_config(c)


def test_unknown_nuclide_line_intensity_rejected_unless_configured(tmp_path):
    c = tmp_path / "c.yaml"
    c.write_text(
        "name: t\ninput: a\nout_dir: o\nnuclides:\n  Cs-137: [661.7]\n  Ba-133: [356.0, 302.9]\n"
    )
    with pytest.raises(ValueError, match="356"):
        load_config(c)

    c.write_text(
        "name: t\ninput: a\nout_dir: o\n"
        "nuclides:\n  Cs-137: [661.7]\n  Ba-133: [356.0, 302.9]\n"
        "line_intensities:\n  356.0: 62.1\n  302.9: 18.3\n"
    )
    cfg = load_config(c)
    assert cfg.line_intensities[356.0] == pytest.approx(62.1)
    assert cfg.line_intensities[661.7] == pytest.approx(85.1)


def test_repo_config_yaml_documents_default_nuclides_unchanged():
    from pathlib import Path
    import yaml
    from hotspots.config import _default_nuclides

    cfg_path = Path(__file__).resolve().parents[1] / "config.yaml"
    cfg = load_config(cfg_path)
    assert cfg.nuclides == _default_nuclides()

    lines = cfg_path.read_text(encoding="utf-8").splitlines()
    start = next(i for i, ln in enumerate(lines) if ln.strip() == "# nuclides:")
    block = []
    for ln in lines[start:]:
        if not ln.startswith("# "):
            break
        block.append(ln[2:])
    parsed = yaml.safe_load("\n".join(block))
    assert parsed == {"nuclides": _default_nuclides()}


def test_isoline_interpolation_default_and_validation(tmp_path):
    c = tmp_path / "c.yaml"
    c.write_text("name: t\ninput: a\nout_dir: o\n")
    assert load_config(c).isoline_interpolation == "log"
    c.write_text("name: t\ninput: a\nout_dir: o\nisoline_interpolation: linear\n")
    assert load_config(c).isoline_interpolation == "linear"
    for bad in ("Log", "cubic"):
        c.write_text(f"name: t\ninput: a\nout_dir: o\nisoline_interpolation: {bad}\n")
        with pytest.raises(ValueError, match="log.*linear|linear.*log"):
            load_config(c)


def test_repo_config_lists_the_ntk_placement_as_a_named_site():
    """config.yaml: the built-in site is shown at default_site (fjfi); the NTK placement stays listed in site
    management as ntk_site, a YAML merge of the ntk placement plus a name."""
    from pathlib import Path
    cfg = load_config(Path(__file__).resolve().parents[1] / "config.yaml")
    ntk, alias = cfg.sites["ntk"], cfg.sites["ntk_site"]
    assert alias["name"] == "NTK site" and "name" not in ntk
    assert {k: v for k, v in alias.items() if k != "name"} == ntk

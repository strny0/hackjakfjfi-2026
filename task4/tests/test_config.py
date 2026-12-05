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


def test_off_limits_must_be_in_isoline_levels(tmp_path):
    c = tmp_path / "c.yaml"
    c.write_text("name: t\ninput: a\nout_dir: o\nisoline_levels_uSv_h: [1, 5, 50]\noff_limits_uSv_h: 10\n")
    with pytest.raises(ValueError, match="off_limits_uSv_h"):
        load_config(c)
    c.write_text("name: t\ninput: a\nout_dir: o\nisoline_levels_uSv_h: [1, 5, 50]\noff_limits_uSv_h: 5.0\n")
    assert load_config(c).off_limits_uSv_h == 5.0

"""Publish data/realmap/<scene>/ folders (scene.json, scene.splat, tiles/) to a public Hugging Face dataset so a
deployed app can load them without this repo carrying ~40 MB per scene. HF `resolve/main/` URLs send
`Access-Control-Allow-Origin: *`, so the browser can fetch them from any origin.

  python realmap/scripts/publish_splats.py <hf-user>/<dataset> scene1 [scene2 ...]
  python realmap/scripts/publish_splats.py <hf-user>/<dataset>            # no scenes: only re-sort index.json

Writes/updates index.json at the dataset root: [{id, name, origin, georef, tiles, enhanced}], the list the
viewers offer. The index is sorted best scan first (see `rank`): site3d keeps only the first scan of
captures within 30 m of each other (`pickScenes`), so the order decides which scan a deployed app shows.
Needs `huggingface_hub` and a write token (HF_TOKEN or ~/.cache/huggingface/token)."""
import json, math, sys, tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2] / "data" / "realmap"


def is_enhanced(sc: dict) -> bool:
    """A Difix3D+ (generative clean-up) variant of a capture: sharper off the walked path."""
    tool = str((sc.get("source") or {}).get("tool", ""))
    return "difix" in tool.lower() or "difix" in str(sc.get("name", "")).lower()


def rank(entry: dict):
    """Sort key, best scan first: better georeference (lower RMS in metres; unknown last), then the enhanced
    variant before the plain one, then the id for a stable order."""
    rms = (entry.get("georef") or {}).get("rms_m")
    rms = float(rms) if isinstance(rms, (int, float)) and math.isfinite(rms) else math.inf
    enhanced = entry.get("enhanced")
    if enhanced is None:  # entries published before the flag existed
        enhanced = "difix" in f"{entry.get('id', '')} {entry.get('name', '')}".lower()
    return (rms, not enhanced, str(entry.get("id", "")))


def index_entry(sid: str, sc: dict, tiles: bool) -> dict:
    return {"id": sid, "name": sc.get("name", sid), "origin": sc["origin"], "georef": sc.get("georef", {}),
            "tiles": tiles, "enhanced": is_enhanced(sc)}


def merge_index(index: list, new: list) -> list:
    """Replace entries with the same id, add the rest, sort best first."""
    ids = {e["id"] for e in new}
    return sorted([e for e in index if e["id"] not in ids] + new, key=rank)


def main(repo: str, scenes: list[str]):
    from huggingface_hub import HfApi, hf_hub_download
    api = HfApi()
    api.create_repo(repo, repo_type="dataset", exist_ok=True, private=False)
    try:
        index = json.loads(Path(hf_hub_download(repo, "index.json", repo_type="dataset",
                                                force_download=True)).read_text())
    except Exception:
        index = []
    new = []
    for sid in scenes:
        d = ROOT / sid
        sc = json.loads((d / "scene.json").read_text())
        api.upload_folder(repo_id=repo, repo_type="dataset", folder_path=str(d), path_in_repo=sid,
                          commit_message=f"scene {sid}")
        new.append(index_entry(sid, sc, (d / "tiles" / "tileset.json").exists()))
        print("uploaded", sid)
    index = merge_index(index, new)
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as f:
        json.dump(index, f, indent=1)
    api.upload_file(path_or_fileobj=f.name, path_in_repo="index.json", repo_id=repo, repo_type="dataset",
                    commit_message="index")
    print("order:", ", ".join(e["id"] for e in index))
    print(f"https://huggingface.co/datasets/{repo}/resolve/main/index.json")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2:])

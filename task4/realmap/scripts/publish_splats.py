"""Publish data/realmap/<scene>/ folders (scene.json, scene.splat, tiles/) to a public Hugging Face dataset so a
deployed app can load them without this repo carrying ~40 MB per scene. HF `resolve/main/` URLs send
`Access-Control-Allow-Origin: *`, so the browser can fetch them from any origin.

  python realmap/scripts/publish_splats.py <hf-user>/<dataset> scene1 [scene2 ...]

Writes/updates index.json at the dataset root: [{id, name, origin, georef}], the list the viewers offer.
Needs `huggingface_hub` and a write token (HF_TOKEN or ~/.cache/huggingface/token)."""
import json, sys, tempfile
from pathlib import Path

from huggingface_hub import HfApi, hf_hub_download

ROOT = Path(__file__).resolve().parents[2] / "data" / "realmap"


def main(repo: str, scenes: list[str]):
    api = HfApi()
    api.create_repo(repo, repo_type="dataset", exist_ok=True, private=False)
    try:
        index = json.loads(Path(hf_hub_download(repo, "index.json", repo_type="dataset")).read_text())
    except Exception:
        index = []
    for sid in scenes:
        d = ROOT / sid
        sc = json.loads((d / "scene.json").read_text())
        api.upload_folder(repo_id=repo, repo_type="dataset", folder_path=str(d), path_in_repo=sid,
                          commit_message=f"scene {sid}")
        index = [e for e in index if e["id"] != sid] + [{
            "id": sid, "name": sc.get("name", sid), "origin": sc["origin"], "georef": sc.get("georef", {}),
            "tiles": (d / "tiles" / "tileset.json").exists()}]
        print("uploaded", sid)
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as f:
        json.dump(index, f, indent=1)
    api.upload_file(path_or_fileobj=f.name, path_in_repo="index.json", repo_id=repo, repo_type="dataset",
                    commit_message="index")
    print(f"https://huggingface.co/datasets/{repo}/resolve/main/index.json")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2:])

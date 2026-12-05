#!/usr/bin/env python3
"""Train the street splat with gsplat's simple_trainer (v1.5.3), lightly patched.

Copies <gsplat-src>/examples to --trainer-dir and applies three checked patches
(each must match exactly once, or the script stops):
  1. `fused_ssim` falls back to a pure-PyTorch SSIM (realmap/trainer/torch_ssim.py);
     the CUDA extension needs nvcc, which this machine doesn't have.
  2. The COLMAP dataset loads a per-image loss mask from
     <data>/masks/<image name>.png (0 = ignore: anonymised people/plates, the
     operator) and returns it as data["loss_mask"].
  3. The training loss ignores masked pixels (rendered colour replaced by the
     target there, so they contribute no gradient). Masked content is never
     reconstructed or recovered.

Then runs, in ENU metres (no world-space normalisation), MCMC densification with
a splat cap, appearance embeddings (per-image exposure/colour), and saves the
final .ply. Writes <result>/train_report.json: wall time, peak VRAM, splat count,
eval PSNR/SSIM/LPIPS.

Must run with the training venv (Python 3.10, torch 2.4, gsplat 1.5.3).

Example:
    ~/gsplat/venv-train/bin/python train.py --data ~/gsplat/work --result ~/gsplat/train/street
"""
import argparse
import json
import shutil
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent

PATCHES = {
    "simple_trainer.py": [
        ("from fused_ssim import fused_ssim\n",
         "try:\n    from fused_ssim import fused_ssim\nexcept ImportError:  # realmap: no nvcc -> pure-torch SSIM\n"
         "    from torch_ssim import fused_ssim\n"),
        ('            masks = data["mask"].to(device) if "mask" in data else None  # [1, H, W]\n',
         '            masks = data["mask"].to(device) if "mask" in data else None  # [1, H, W]\n'
         '            loss_mask = data["loss_mask"].to(device)[..., None] if "loss_mask" in data else None  # realmap\n'),
        ("            l1loss = F.l1_loss(colors, pixels)\n",
         "            if loss_mask is not None:  # realmap: masked pixels give no gradient\n"
         "                colors = torch.where(loss_mask, colors, pixels)\n"
         "            l1loss = F.l1_loss(colors, pixels)\n"),
    ],
    "datasets/colmap.py": [
        ("        mask = self.parser.mask_dict[camera_id]\n",
         "        mask = self.parser.mask_dict[camera_id]\n"
         "        loss_mask = None  # realmap: per-image loss mask, 0 = ignore\n"
         "        _lm = os.path.join(self.parser.data_dir, 'masks', self.parser.image_names[index] + '.png')\n"
         "        if os.path.exists(_lm):\n"
         "            loss_mask = imageio.imread(_lm)\n"
         "            loss_mask = (loss_mask[..., 0] if loss_mask.ndim == 3 else loss_mask) > 127\n"),
        ("            image = image[y : y + self.patch_size, x : x + self.patch_size]\n",
         "            image = image[y : y + self.patch_size, x : x + self.patch_size]\n"
         "            if loss_mask is not None:\n"
         "                loss_mask = loss_mask[y : y + self.patch_size, x : x + self.patch_size]\n"),
        ("        if mask is not None:\n            data[\"mask\"] = torch.from_numpy(mask).bool()\n",
         "        if mask is not None:\n            data[\"mask\"] = torch.from_numpy(mask).bool()\n"
         "        if loss_mask is not None:\n            data[\"loss_mask\"] = torch.from_numpy(loss_mask)\n"),
    ],
}


def build_trainer(src: Path, dst: Path):
    if dst.exists():
        shutil.rmtree(dst)
    shutil.copytree(src / "examples", dst)
    shutil.copy(HERE.parent / "trainer" / "torch_ssim.py", dst / "torch_ssim.py")
    for rel, subs in PATCHES.items():
        p = dst / rel
        s = p.read_text()
        for old, new in subs:
            n = s.count(old)
            if n != 1:
                raise SystemExit(f"patch target found {n}x in {rel}: {old[:60]!r} (gsplat version?)")
            s = s.replace(old, new)
        p.write_text(s)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data", type=Path, default=Path.home() / "gsplat" / "work",
                    help="dir with images/, masks/, sparse/0 (ENU, from sfm.py)")
    ap.add_argument("--result", type=Path, default=Path.home() / "gsplat" / "train" / "street")
    ap.add_argument("--gsplat-src", type=Path, default=Path.home() / "gsplat" / "gsplat-src",
                    help="gsplat git checkout at tag v1.5.3")
    ap.add_argument("--trainer-dir", type=Path, default=Path.home() / "gsplat" / "trainer")
    ap.add_argument("--steps", type=int, default=30000)
    ap.add_argument("--cap-max", type=int, default=2_000_000, help="MCMC splat cap")
    ap.add_argument("--test-every", type=int, default=24, help="hold out every Nth image for eval")
    ap.add_argument("--force", action="store_true", help="retrain even if the final .ply exists")
    ap.add_argument("extra", nargs="*", help="extra simple_trainer args (after --)")
    args = ap.parse_args()

    final_ply = args.result / "ply" / f"point_cloud_{args.steps - 1}.ply"
    if final_ply.exists() and not args.force:
        print(f"[train] {final_ply} exists; use --force to retrain")
        return 0
    build_trainer(args.gsplat_src, args.trainer_dir)
    cmd = [sys.executable, "simple_trainer.py", "mcmc",
           "--data-dir", str(args.data), "--data-factor", "1", "--result-dir", str(args.result),
           "--no-normalize-world-space", "--test-every", str(args.test_every),
           "--max-steps", str(args.steps), "--eval-steps", str(args.steps),
           "--save-steps", str(args.steps), "--save-ply", "--ply-steps", str(args.steps),
           "--app-opt", "--disable-viewer", "--strategy.cap-max", str(args.cap_max), *args.extra]
    print("[train]", " ".join(cmd), flush=True)
    t0 = time.time()
    subprocess.run(cmd, cwd=args.trainer_dir, check=True)
    wall = time.time() - t0

    report = {"wall_s": round(wall), "steps": args.steps, "cap_max": args.cap_max, "cmd": cmd[1:]}
    for f in sorted((args.result / "stats").glob("*.json")):
        report[f.stem] = json.loads(f.read_text())
    plys = sorted((args.result / "ply").glob("*.ply"))
    if plys:
        report["ply"] = {"path": str(plys[-1]), "mb": round(plys[-1].stat().st_size / 2 ** 20, 1)}
    (args.result / "train_report.json").write_text(json.dumps(report, indent=1))
    print(json.dumps(report, indent=1))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

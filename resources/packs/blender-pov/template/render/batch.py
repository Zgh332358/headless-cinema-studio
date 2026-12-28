"""Resumable batch renderer reading exclusively from the frozen snapshot named in render/SCENE.
Strictly requires render/APPROVED to exist before launching a full sequence render.

Usage:
  # Smoke-test 2 frames without render/APPROVED:
  .\\venv\\Scripts\\python.exe render\\batch.py test --frames 1,120 --scale 50 --spp 32

  # Full resumable render (requires render/APPROVED):
  .\\venv\\Scripts\\python.exe render\\batch.py run --exr --spp 48 --scale 100 [--start 1 --end 450 --step 1 --chunk 50]
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(ROOT / "tools"))
import env as E  # noqa: E402


def _opt(av: list[str], name: str, default=None):
    flag = "--" + name
    return av[av.index(flag) + 1] if flag in av else default


def _active_snapshot() -> Path:
    marker = HERE / "SCENE"
    if not marker.is_file():
        raise SystemExit("ERROR: render/SCENE not found. Freeze a snapshot first via `render/freeze.py v1`.")
    snap = HERE / marker.read_text(encoding="utf-8").strip()
    if not (snap / "FROZEN.json").is_file():
        raise SystemExit(f"ERROR: snapshot {snap} missing FROZEN.json.")
    return snap


def _frame_ok(path: Path) -> bool:
    return path.is_file() and path.stat().st_size > 1024


def main() -> int:
    E.init_utf8()
    av = sys.argv[1:]
    if not av or av[0] not in ("test", "run"):
        print("Usage: render/batch.py test|run [--exr] [--spp 48] [--scale 100] [--start 1 --end N --step 1 --chunk 50]", file=sys.stderr)
        return 2

    mode = av[0]
    snap = _active_snapshot()
    cfg = E.load_config(snap)
    total_frames = int(cfg.get("film", {}).get("frames", 450))
    use_exr = "--exr" in av
    ext = ".exr" if use_exr else ".jpg"
    spp = int(_opt(av, "spp", cfg.get("film", {}).get("default_spp", {}).get("final", 48)))
    scale = int(_opt(av, "scale", 50 if mode == "test" else 100))
    # Default chunk=50 amortizes Blender cold-start + BVH build across 50 frames using Cycles persistent_data;
    # on <=18 GB unified-memory Macs, default to chunk=16 so memory is reclaimed cleanly between batches.
    default_chunk = 50
    if sys.platform == "darwin":
        try:
            mem_gb = int(subprocess.check_output(["sysctl", "-n", "hw.memsize"], text=True, timeout=3).strip()) / (2**30)
            if mem_gb <= 18.0:
                default_chunk = 16
        except Exception:
            pass
    chunk = max(1, int(_opt(av, "chunk", default_chunk)))

    if mode == "run":
        if not (HERE / "APPROVED").is_file():
            print("BLOCKED: render/APPROVED does not exist. Only MANAGER may approve full sequence rendering.", file=sys.stderr)
            return 3
        start = int(_opt(av, "start", 1))
        end = int(_opt(av, "end", total_frames))
        step = max(1, int(_opt(av, "step", 1)))
        frames = list(range(start, end + 1, step))
        out_dir = HERE / ("frames_exr" if use_exr else "frames_jpg")
    else:
        raw_frames = _opt(av, "frames", "1,60")
        frames = [int(x) for x in raw_frames.split(",") if x.strip()]
        out_dir = HERE / "test_frames"

    out_dir.mkdir(parents=True, exist_ok=True)
    todo = [f for f in frames if not _frame_ok(out_dir / f"f{f:04d}{ext}")]
    print(f"Batch ({mode}) on {snap.name}: {len(todo)}/{len(frames)} frames remaining -> {out_dir}", flush=True)
    if not todo:
        print("All requested frames already exist.")
        return 0

    t_all = time.time()
    done = 0
    for idx in range(0, len(todo), chunk):
        if (HERE / "STOP").is_file():
            print("STOP sentinel detected; exiting cleanly.")
            return 0
        batch = todo[idx : idx + chunk]
        f_arg = ",".join(str(f) for f in batch)
        cmd = [
            sys.executable,
            str(ROOT / "tools" / "q.py"),
            "gpu",
            "--max",
            str(max(900, len(batch) * 180)),
            "--",
            "blender",
            "-b",
            "-Y",
            "--factory-startup",
            "--python",
            str(snap / "core" / "assemble.py"),
            "--",
            "--frames",
            f_arg,
            "--q",
            "final" if mode == "run" else "draft",
            "--spp",
            str(spp),
            "--scale",
            str(scale),
            "--out",
            str(out_dir),
        ]
        if use_exr:
            cmd.append("--exr")
        if "--layers" in av:
            cmd.append("--layers")

        t0 = time.time()
        rc = subprocess.run(cmd, cwd=str(snap)).returncode
        if rc != 0:
            print(f"ERROR: chunk {batch[0]}..{batch[-1]} exited with code {rc}", file=sys.stderr)
            return rc
        done += len(batch)
        elapsed = time.time() - t_all
        sec_per_frame = elapsed / max(1, done)
        eta_min = (len(todo) - done) * sec_per_frame / 60.0
        print(
            f"Progress: {done}/{len(todo)} frames | chunk {time.time() - t0:.1f}s | avg {sec_per_frame:.1f}s/f | ETA {eta_min:.1f} min",
            flush=True,
        )

    print(f"Completed {done} frames in {(time.time() - t_all) / 60.0:.1f} min.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

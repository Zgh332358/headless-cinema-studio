"""Immutable scene snapshot freezer before final rendering.
Creates render/scene_<TAG>/ containing config.json, core/, publish/, and every referenced texture/asset
at identical relative paths, validates zero greyboxes / zero missing textures, and writes FROZEN.json + render/SCENE.

Usage:
  .\\venv\\Scripts\\python.exe render\\freeze.py v1 [--allow-grey]
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent


def _inside_blender() -> int:
    import bpy

    av = sys.argv[sys.argv.index("--") + 1 :]
    snap = Path(av[0]).resolve()
    allow_grey = "--allow-grey" in av

    sys.path.insert(0, str(snap / "core"))
    import assemble as A  # noqa: E402

    if Path(A.ROOT).resolve() != snap:
        print(f"STOP: assembler ROOT mismatch ({A.ROOT} != {snap})")
        return 3

    def ref_files() -> list[str]:
        s = {os.path.normpath(p) for p in bpy.utils.blend_paths(absolute=True, packed=False, local=False) if p}
        s |= {
            os.path.normpath(bpy.path.abspath(im.filepath, library=im.library))
            for im in bpy.data.images
            if im.source in ("FILE", "SEQUENCE", "MOVIE", "TILED") and im.filepath and not im.packed_file
        }
        return sorted(s)

    snap_norm = os.path.normcase(str(snap)) + os.sep
    inside = lambda p: os.path.normcase(os.path.normpath(p)).startswith(snap_norm)

    A.build(grey=allow_grey)
    needed = ref_files()
    copied_n = 0
    copied_bytes = 0
    bad: list[str] = []

    for p in needed:
        if not inside(p):
            bad.append(f"outside snapshot: {p}")
            continue
        rel = os.path.relpath(p, str(snap))
        src = ROOT / rel
        if os.path.isfile(p):
            continue
        if any(tok in rel for tok in ("<UDIM>", "<UVTILE>")):
            bad.append(f"tiled texture needs manual copy: {rel}")
            continue
        if not src.is_file():
            rel_posix = rel.replace("\\", "/")
            alt = ROOT / "assets" / rel_posix.split("assets/", 1)[1] if "assets/" in rel_posix else None
            if not alt or not alt.is_file():
                bad.append(f"missing referenced file: {rel}")
                continue
            rel = str(alt.relative_to(ROOT))
            src = alt
        dst = snap / rel
        if not dst.is_file():
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dst)
            copied_n += 1
            copied_bytes += dst.stat().st_size

    print(f"FREEZE copied {copied_n} asset file(s), {copied_bytes / 2**20:.1f} MB", flush=True)

    A.PROBLEMS.clear()
    sc, _ = A.build(grey=allow_grey)
    fp = A.fingerprint()
    still_missing = [os.path.relpath(p, str(snap)) for p in ref_files() if inside(p) and not os.path.isfile(p)]
    bad += [f"still missing: {m}" for m in still_missing if not any("repaired" in x for x in A.PROBLEMS)]
    bad += [x for x in A.PROBLEMS if "NOT USED" in x or "MISSING" in x]
    bad += [f"external dependency outside snapshot: {k}" for k in fp if k.startswith("..")]

    have_set = set(str(sc.get("have", "")).split())
    grey_missing = [a for a in A.AREAS if a not in have_set]
    if grey_missing and not allow_grey:
        bad.append(f"unpublished greybox areas: {' '.join(grey_missing)} (pass --allow-grey for smoke test)")

    for note in A.PROBLEMS:
        print("FREEZE note:", note)
    for err in sorted(set(bad)):
        print("FREEZE BAD:", err)

    if not bad:
        (snap / "FROZEN.json").write_text(json.dumps(fp, indent=2), encoding="utf-8")
        print(f"FREEZE OK: {len(fp)} files locked under FROZEN.json", flush=True)
        return 0
    return 1


def _host_cli() -> int:
    sys.path.insert(0, str(ROOT / "tools"))
    import env as E  # noqa: E402

    E.init_utf8()
    av = sys.argv[1:]
    if not av or av[0].startswith("--"):
        print("Usage: render/freeze.py <version_tag> [--allow-grey]", file=sys.stderr)
        return 2

    tag = av[0]
    allow_grey = "--allow-grey" in av
    snap = HERE / f"scene_{tag}"
    if snap.exists():
        print(f"ERROR: {snap} already exists. Snapshots are immutable; bump tag (e.g. v2).", file=sys.stderr)
        return 1

    t0 = time.time()
    snap.mkdir(parents=True)
    shutil.copy2(ROOT / "config.json", snap / "config.json")
    shutil.copytree(
        ROOT / "core",
        snap / "core",
        ignore=shutil.ignore_patterns("__pycache__", "*.tmp", "*.tmp.json", "*.blend1"),
    )
    pub_dst = snap / "publish"
    pub_dst.mkdir()
    pub_src = ROOT / "publish"
    if pub_src.is_dir():
        for f in sorted(pub_src.iterdir()):
            if f.is_file() and f.suffix == ".blend" and f.name[0].isalpha():
                shutil.copy2(f, pub_dst / f.name)

    cmd = [
        sys.executable,
        str(ROOT / "tools" / "q.py"),
        "cpu",
        "--max",
        "600",
        "--",
        "blender",
        "-b",
        "-Y",
        "--factory-startup",
        "--python",
        str(Path(__file__).resolve()),
        "--",
        str(snap),
    ]
    if allow_grey:
        cmd.append("--allow-grey")

    res = subprocess.run(cmd, cwd=str(ROOT), stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace")
    for line in res.stdout.splitlines():
        if line.startswith(("FREEZE", "STOP", "ASSEMBLED", "[q]")) or "Error" in line or "Traceback" in line:
            print(line)

    if (snap / "FROZEN.json").is_file():
        (HERE / "SCENE").write_text(f"scene_{tag}\n", encoding="utf-8")
        total_mb = sum(f.stat().st_size for f in snap.rglob("*") if f.is_file()) / 2**20
        print(f"Frozen as render/scene_{tag} ({total_mb:.1f} MB in {time.time() - t0:.1f}s).")
        return 0

    print(f"NOT frozen: inspect errors above and delete incomplete folder {snap}.", file=sys.stderr)
    return 1


if __name__ == "__main__":
    if "bpy" in sys.modules or os.path.basename(sys.executable).lower().startswith("blender"):
        os._exit(_inside_blender())
    raise SystemExit(_host_cli())
